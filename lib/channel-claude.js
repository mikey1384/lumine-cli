import { spawn } from "node:child_process";
import fs from "node:fs/promises";

// The member's own signed-in Claude Code, used like the Codex helper: text in
// over stdin, one structured answer out. No tools, project settings, plugins,
// MCP servers or saved sessions. API keys are not passed on, so a request can
// only use the subscription. The CLI alone owns files, network and leases.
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

export function claudeAnswer(output) {
  const result = JSON.parse(output);
  if (result?.is_error || !result?.structured_output || typeof result.structured_output !== "object") {
    throw new Error("Claude did not return an answer.");
  }
  return JSON.stringify(result.structured_output);
}

export async function executeClaude({ cwd, input, timeout, onChild, schemaFile, run = runClaude }) {
  return claudeAnswer(await run({
    cwd, input, timeout, onChild,
    args: ["-p", "--safe-mode", "--tools", "", "--strict-mcp-config", "--no-session-persistence",
      "--output-format", "json", "--json-schema", await fs.readFile(schemaFile, "utf8")],
  }));
}

export async function checkClaude(cwd, run = runClaude) {
  try {
    const status = JSON.parse(await run({ args: ["auth", "status", "--json"], cwd, timeout: 15000 }));
    const help = await run({ args: ["--help"], cwd, timeout: 15000 });
    if (!status.loggedIn || !["--safe-mode", "--tools", "--strict-mcp-config", "--json-schema", "--no-session-persistence"].every(flag => help.includes(flag))) throw new Error();
  } catch {
    throw new Error("Install the latest Claude Code and sign in with claude auth login before connecting.");
  }
}
