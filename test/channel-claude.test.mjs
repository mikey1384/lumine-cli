import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import { checkClaude, claudeAnswer, executeClaude } from "../lib/channel-claude.js";
import { checkCodexWatcher, helperName, plan } from "../lib/channel-codex.js";
import { parseArgs } from "../lib/commands.js";

test("Claude runs without tools, project settings, plugins or saved sessions", async t => {
  const dir = await fs.mkdtemp(".runner-claude-");
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const schemaFile = dir + "/response.json";
  await fs.writeFile(schemaFile, '{"type":"object"}');
  let seen;
  const answer = await executeClaude({ cwd: dir, input: "hello", timeout: 5, schemaFile, run: async call => {
    seen = call;
    return JSON.stringify({ is_error: false, structured_output: { action: "reply" } });
  } });
  assert.equal(answer, '{"action":"reply"}');
  assert.equal(seen.input, "hello");
  assert.ok(!seen.args.includes("hello"));
  assert.equal(seen.args[seen.args.indexOf("--tools") + 1], "");
  for (const flag of ["--safe-mode", "--strict-mcp-config", "--no-session-persistence"]) assert.ok(seen.args.includes(flag));
});

test("a failed or unstructured Claude answer is never used", () => {
  for (const output of [{ is_error: true, structured_output: { action: "publish" } }, { result: "hi" }, {}]) {
    assert.throws(() => claudeAnswer(JSON.stringify(output)));
  }
});

test("connecting needs a signed-in, current Claude Code", async () => {
  const flags = "--safe-mode --tools --strict-mcp-config --json-schema --no-session-persistence";
  const cli = (loggedIn, help) => async ({ args }) => args[0] === "auth" ? JSON.stringify({ loggedIn }) : help;
  await checkClaude(".", cli(true, flags));
  await assert.rejects(checkClaude(".", cli(false, flags)), /claude auth login/);
  await assert.rejects(checkClaude(".", cli(true, "--tools")), /latest Claude Code/);
});

test("the flag parses alone and cannot be combined with Codex", async () => {
  const args = parseArgs(["channel", "watch", "42", "--agent-id", "7", "--claude"]);
  assert.equal(args.claude, true);
  assert.equal(args.codex, false);
  assert.equal(helperName(args), "Claude");
  assert.equal(helperName({ codex: true }), "Codex");
  await assert.rejects(checkCodexWatcher({ ...args, codex: true }, ".", 42, {}), /either/);
});

test("Claude uses its own name and does not promise artwork", async t => {
  const cwd = await fs.mkdtemp(".runner-claude-");
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  let prompt;
  await plan({
    cwd, helper: "Claude", task: { id: 1, targetOwnerUserId: 5, requestedByUserId: 5, buildPrompt: "Hi", isTeammateRequest: false },
    direct: "Hi", files: new Map([["/index.html", "go"]]), stopped: () => false, trace: () => {},
    execute: async ({ input }) => { prompt = input; return JSON.stringify({ action: "reply", reply: "Hello", edits: [] }); },
  });
  assert.match(prompt, /selected Claude helper/);
  assert.match(prompt, /cannot generate images/);
  assert.doesNotMatch(prompt, /Codex can make art/);
});
