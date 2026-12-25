import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// The member's own signed-in Claude Code, used like the Codex helper: text in
// over stdin, one structured answer out. No tools, project settings, plugins,
// MCP servers or saved sessions. API keys are not passed on and settings files
// (which can hold one) are ignored, so a request only uses the subscription.
// The CLI alone owns files, network and leases.

// Claude Code loads files named with @ in a prompt even without tools, so
// "@/Users/me/.env" in a chat message would reach the model. --restricted and
// the deny rule each stop that.
const ISOLATION = ["--restricted", "--safe-mode", "--setting-sources", "",
  "--settings", '{"permissions":{"deny":["Read"]}}', "--tools", "", "--strict-mcp-config", "--no-session-persistence"];
const REQUIRED_FLAGS = [...ISOLATION.filter(arg => arg.startsWith("--")), "--json-schema"];

export function runClaude({ args, cwd, input = "", timeout, onChild }) {
  return new Promise((resolve, reject) => {
    const env = {};
    for (const key of ["HOME", "USER", "USERPROFILE", "PATH", "CLAUDE_CONFIG_DIR", "SystemRoot", "APPDATA", "LOCALAPPDATA", "LANG", "TMPDIR", "TEMP"]) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const child = spawn("claude", args, { cwd, env, stdio: ["pipe", "pipe", "ignore"], timeout });
    onChild?.(child);
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      if (out.length > 2_000_000) child.kill();
      else out += chunk;
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    child.on("error", reject);
    child.on("close", code => {
      onChild?.(null);
      if (code !== 0) reject(new Error("Claude did not finish."));
      else resolve(out);
    });
  });
}

// Claude Code tells the model the account email and folder; neither may reach
// the chat or a draft.
export function claudeAnswer(output, { email, cwd } = {}) {
  const result = JSON.parse(output);
  if (result?.is_error || !result?.structured_output || typeof result.structured_output !== "object") {
    throw new Error("Claude did not return an answer.");
  }
  let answer = JSON.stringify(result.structured_output);
  for (const secret of [email, cwd && path.resolve(cwd), os.homedir()]) {
    const text = JSON.stringify(secret || "").slice(1, -1);
    if (text.length > 3) answer = answer.replace(new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "[private]");
  }
  return answer;
}

function unavailable(message) {
  return Object.assign(new Error(message), { code: "helper_unavailable" });
}

async function claudeAccount(cwd, run) {
  let status;
  try { status = JSON.parse(await run({ args: ["auth", "status", "--json"], cwd, timeout: 15000 })); } catch { /* signed out */ }
  if (!status?.loggedIn) throw unavailable("Claude Code is signed out on this helper's computer. Sign in with claude auth login, then ask again.");
  // An API key or cloud account would bill per use instead.
  if (status.authMethod !== "claude.ai") throw unavailable("Claude Code on this helper's computer isn't using a Claude subscription. Sign in with claude auth login, then ask again.");
  return status;
}

export async function executeClaude({ cwd, input, timeout, onChild, schemaFile, run = runClaude }) {
  const { email } = await claudeAccount(cwd, run);
  let output;
  try {
    output = await run({
      cwd, input, timeout, onChild,
      args: ["-p", ...ISOLATION, "--output-format", "json", "--json-schema", await fs.readFile(schemaFile, "utf8")],
    });
    return claudeAnswer(output, { email, cwd });
  } catch {
    throw unavailable("Claude couldn’t answer. It may have reached its usage limit. Try again later.");
  }
}

export async function checkClaude(cwd, run = runClaude) {
  let help;
  try { help = await run({ args: ["--help"], cwd, timeout: 15000 }); } catch { help = ""; }
  if (!REQUIRED_FLAGS.every(flag => help.includes(flag))) {
    throw new Error("Install the latest Claude Code and sign in with claude auth login before connecting.");
  }
  await claudeAccount(cwd, run);
}
