import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createSubscriptionAgentEnvironment } from "./agent/providers/environment.js";

// The member's own signed-in Claude Code, used like the Codex helper: text in
// over stdin, one structured answer out. No tools, project settings, plugins,
// MCP servers or saved sessions. API keys are not passed on and settings files
// (which can hold one) are ignored, so a request only uses the subscription.
// The CLI alone owns files, network and leases.

// Claude Code loads files named with @ in a prompt even without tools, so
// "@/Users/me/.env" in a chat message would reach the model. --restricted and
// the deny rule each stop that.
const ISOLATION = ["--restricted", "--safe-mode", "--setting-sources", "",
  "--settings", '{"permissions":{"deny":["Read"]},"disableAllHooks":true}', "--tools", "",
  "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--no-chrome", "--disable-slash-commands",
  "--permission-mode", "dontAsk", "--no-session-persistence"];
const REQUIRED_FLAGS = [...ISOLATION.filter(arg => arg.startsWith("--")), "--json-schema"];

const MAX_OUTPUT_CHARS = 2_000_000;

// A run that ends early says why, with whatever it printed. Claude has no tools
// and so no child processes of its own: ending it at once is safe.
export function runClaude({ args, cwd, input = "", timeout, onChild, signal }) {
  return new Promise((resolve, reject) => {
    const fail = (cause, output = "") => reject(Object.assign(new Error("Claude did not finish."), { cause, output }));
    if (signal?.aborted) return fail("stopped");
    const env = createSubscriptionAgentEnvironment();
    // Windows spells these "Path" and "Temp"; reading them by name finds either.
    for (const key of ["PATH", "TEMP", "TMP", "USERPROFILE", "SystemRoot", "APPDATA", "LOCALAPPDATA"]) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const child = spawn("claude", args, { cwd, env, stdio: ["pipe", "pipe", "ignore"] });
    let cause = "";
    let out = "";
    const end = why => {
      cause ||= why;
      child.kill("SIGKILL");
    };
    const stop = () => end("stopped");
    const timer = timeout ? setTimeout(() => end("timeout"), timeout) : null;
    signal?.addEventListener("abort", stop, { once: true });
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      onChild?.(null);
    };
    onChild?.(child);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      if (cause) return;
      out += chunk;
      if (out.length <= MAX_OUTPUT_CHARS) return;
      out = "";
      end("too_long");
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    child.on("error", () => {
      finish();
      fail(cause || "missing");
    });
    child.on("close", code => {
      finish();
      if (cause || code !== 0) fail(cause || "failed", out);
      else resolve(out);
    });
  });
}

// Claude Code tells the model the account email and folder; neither may reach
// the chat or a draft.
export function claudeAnswer(output, { email, folders = [] } = {}) {
  const result = JSON.parse(output);
  if (result?.is_error || !result?.structured_output || typeof result.structured_output !== "object") {
    throw new Error("Claude did not return an answer.");
  }
  // Windows folders can come back with either slash.
  const secrets = new Set([email, ...[...folders, os.homedir()].flatMap(folder => [folder, folder.replaceAll("\\", "/")])]);
  let answer = JSON.stringify(result.structured_output);
  for (const secret of [...secrets].sort((a, b) => (b?.length || 0) - (a?.length || 0))) {
    const text = JSON.stringify(secret || "").slice(1, -1);
    if (text.length > 3) answer = answer.replace(new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "[private]");
  }
  return answer;
}

function unavailable(message) {
  return Object.assign(new Error(message), { code: "helper_unavailable" });
}

const SIGNED_OUT = "Claude Code is signed out on this helper's computer. Sign in with claude auth login, then ask again.";

function failureReason(error) {
  if (error?.cause === "timeout") return "Claude ran out of time. Nothing was saved from this step. Try asking for one change first.";
  if (error?.cause === "too_long") return "Claude’s answer was too long to use. Try asking for one change first.";
  if (error?.cause === "missing") return "Claude Code isn’t installed on this helper's computer.";
  let result = {};
  try { result = JSON.parse(error?.output || "") || {}; } catch { /* no report */ }
  // Only Claude Code's own errors count. An ordinary answer may mention logins.
  if (result.is_error !== true) return "Claude couldn’t answer. Try again in a moment.";
  const text = String(result.result || "");
  if (Number(result.api_error_status) === 401 || /log ?in|authenticat|signed out/i.test(text)) return SIGNED_OUT;
  if (Number(result.api_error_status) === 429 || /(usage|rate|session|weekly|hour|your) limit/i.test(text)) return "Claude has reached its usage limit on this helper's computer. Try again later.";
  return "Claude couldn’t answer. Try again in a moment.";
}

async function claudeAccount(cwd, run, { signal, timeout = 15000 } = {}) {
  let status;
  try {
    status = JSON.parse(await run({ args: ["auth", "status", "--json"], cwd, signal, timeout: Math.min(15000, timeout) }));
  } catch (error) {
    if (error?.cause === "stopped") throw new Error("Stopped.");
    if (error?.cause === "timeout" || error?.cause === "missing") throw unavailable(failureReason(error));
  }
  if (!status?.loggedIn) throw unavailable(SIGNED_OUT);
  // An API key or cloud account would bill per use instead.
  if (status.authMethod !== "claude.ai" || (status.apiProvider && status.apiProvider !== "firstParty")) {
    throw unavailable("Claude Code on this helper's computer isn't using a Claude subscription. Sign in with claude auth login, then ask again.");
  }
  return status;
}

// Claude is told which folder it runs in. An empty temporary one says nothing
// about the member's project folders and holds no settings files.
async function inEmptyFolder(work) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "lumine-claude-"));
  try {
    return await work(folder, [folder, await fs.realpath(folder)]);
  } finally {
    await fs.rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}

export async function executeClaude({ input, timeout, onChild, schemaFile, signal, run = runClaude }) {
  const deadline = Date.now() + timeout;
  const schema = await fs.readFile(schemaFile, "utf8");
  return inEmptyFolder(async (cwd, folders) => {
    const { email } = await claudeAccount(cwd, run, { signal, timeout });
    let output;
    try {
      output = await run({
        cwd, input, onChild, signal, timeout: Math.max(1, deadline - Date.now()),
        args: ["-p", ...ISOLATION, "--output-format", "json", "--json-schema", schema],
      });
      return claudeAnswer(output, { email, folders });
    } catch (error) {
      if (error?.cause === "stopped") throw new Error("Stopped.");
      throw unavailable(failureReason(error?.cause ? error : { output }));
    }
  });
}

export async function checkClaude(run = runClaude) {
  await inEmptyFolder(async cwd => {
    let help;
    try { help = await run({ args: ["--help"], cwd, timeout: 15000 }); } catch { help = ""; }
    if (!REQUIRED_FLAGS.every(flag => help.includes(flag))) {
      throw new Error("Install the latest Claude Code and sign in with claude auth login before connecting.");
    }
    await claudeAccount(cwd, run);
  });
}
