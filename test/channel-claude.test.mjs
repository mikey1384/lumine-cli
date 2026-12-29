import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { checkClaude, claudeAnswer, executeClaude, runClaude } from "../lib/channel-claude.js";
import { checkCodexWatcher, helperName, plan } from "../lib/channel-codex.js";
import { parseArgs } from "../lib/commands.js";

const account = (changes = {}) => JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "Member@example.com", ...changes });

test("Claude runs without tools, project settings, plugins or saved sessions", async t => {
  const dir = await fs.mkdtemp(".runner-claude-");
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const schemaFile = dir + "/response.json";
  await fs.writeFile(schemaFile, '{"type":"object"}');
  let seen;
  const answer = await executeClaude({ cwd: dir, input: "hello", timeout: 5, schemaFile, run: async call => {
    if (call.args[0] === "auth") return account();
    seen = call;
    return JSON.stringify({ is_error: false, structured_output: { action: "reply" } });
  } });
  assert.equal(answer, '{"action":"reply"}');
  assert.equal(seen.input, "hello");
  assert.ok(!seen.args.includes("hello"));
  assert.equal(seen.args[seen.args.indexOf("--tools") + 1], "");
  assert.equal(seen.args[seen.args.indexOf("--setting-sources") + 1], "");
  // Without these, "@/path/to/file" in a chat message loads that file.
  assert.deepEqual(JSON.parse(seen.args[seen.args.indexOf("--settings") + 1]), { permissions: { deny: ["Read"] }, disableAllHooks: true });
  for (const flag of ["--restricted", "--safe-mode", "--strict-mcp-config", "--no-session-persistence", "--no-chrome", "--disable-slash-commands"]) assert.ok(seen.args.includes(flag));
  // It runs in an empty temporary folder that is gone afterwards.
  assert.notEqual(path.resolve(seen.cwd), path.resolve(dir));
  await assert.rejects(fs.access(seen.cwd));
});

test("a failed or unstructured Claude answer is never used", () => {
  for (const output of [{ is_error: true, structured_output: { action: "publish" } }, { result: "hi" }, {}]) {
    assert.throws(() => claudeAnswer(JSON.stringify(output)));
  }
});

test("the member's email and home folder never leave in an answer", () => {
  const answer = claudeAnswer(JSON.stringify({ structured_output: {
    reply: `I am member@example.com in ${os.homedir()}/project`, edits: [{ after: "MEMBER@EXAMPLE.COM" }],
  } }), { email: "Member@example.com" });
  assert.deepEqual(JSON.parse(answer), { reply: "I am [private] in [private]/project", edits: [{ after: "[private]" }] });
});

test("connecting needs a current Claude Code signed in with a subscription", async () => {
  const flags = "--restricted --safe-mode --setting-sources --settings --tools --strict-mcp-config --json-schema --no-session-persistence --mcp-config --no-chrome --disable-slash-commands --permission-mode";
  const cli = (status, help) => async ({ args }) => args[0] === "auth" ? account(status) : help;
  await checkClaude(cli({}, flags));
  await assert.rejects(checkClaude(cli({ loggedIn: false }, flags)), /claude auth login/);
  await assert.rejects(checkClaude(cli({ authMethod: "api_key_helper" }, flags)), /subscription/);
  await assert.rejects(checkClaude(cli({}, flags.replace("--restricted", ""))), /latest Claude Code/);
});

test("a request never runs on an API key, and a failed run says why", async t => {
  const dir = await fs.mkdtemp(".runner-claude-");
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const schemaFile = dir + "/response.json";
  await fs.writeFile(schemaFile, "{}");
  const calls = [];
  const go = status => executeClaude({ cwd: dir, input: "hi", timeout: 5, schemaFile, run: async ({ args }) => {
    calls.push(args[0]);
    if (args[0] === "auth") return account(status);
    throw new Error("exit 1");
  } });
  await assert.rejects(go({ authMethod: "api_key_helper" }), { code: "helper_unavailable", message: /subscription/ });
  assert.deepEqual(calls, ["auth"]);
  await assert.rejects(go({ apiProvider: "bedrock" }), { code: "helper_unavailable", message: /subscription/ });
  await assert.rejects(go({}), { code: "helper_unavailable", message: /couldn’t answer/ });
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

test("each way a run can fail gives its own reason", async t => {
  const dir = await fs.mkdtemp(".runner-claude-");
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const schemaFile = dir + "/response.json";
  await fs.writeFile(schemaFile, "{}");
  const go = details => executeClaude({ input: "hi", timeout: 50, schemaFile, run: async ({ args }) => {
    if (args[0] === "auth") return account();
    throw Object.assign(new Error("x"), { cause: "failed", ...details });
  } });
  const report = changes => ({ output: JSON.stringify({ is_error: true, ...changes }) });
  await assert.rejects(go(report({ api_error_status: 429, result: "Too many" })), /usage limit/);
  await assert.rejects(go(report({ result: "You've hit your limit" })), /usage limit/);
  await assert.rejects(go(report({ api_error_status: 401, result: "Expired" })), /signed out/);
  await assert.rejects(go(report({ api_error_status: 500, result: "Oops" })), /Try again in a moment/);
  await assert.rejects(go(report({ is_error: false, result: "Here is your login screen with a rate limit" })), /Try again in a moment/);
  await assert.rejects(go({ cause: "timeout" }), /ran out of time/);
  await assert.rejects(go({ cause: "too_long" }), /too long/);
  await assert.rejects(go({ cause: "stopped" }), error => error.message === "Stopped." && !error.code);
});

test("Windows folders are hidden with either slash", () => {
  const answer = claudeAnswer(JSON.stringify({ structured_output: { reply: "In C:/Work/Kid/a and C:\\Work\\Kid\\b" } }), { folders: ["C:\\Work\\Kid"] });
  assert.deepEqual(JSON.parse(answer), { reply: "In [private]/a and [private]\\b" });
});

test("stopping, running too long or printing too much ends the real program", { skip: process.platform === "win32" }, async t => {
  const dir = await fs.mkdtemp(path.resolve(".runner-claude-"));
  const original = process.env.PATH;
  t.after(async () => { process.env.PATH = original; await fs.rm(dir, { recursive: true, force: true }); });
  process.env.PATH = dir;
  // Ignores a polite request to stop, like a stuck program would.
  await fs.writeFile(dir + "/claude", `#!${process.execPath}
process.on("SIGTERM", () => {});
if (process.argv[2] === "flood") setInterval(() => process.stdout.write("x".repeat(500000)), 1); else setInterval(() => {}, 1000);`, { mode: 0o700 });
  let child;
  const start = options => runClaude({ args: [], cwd: dir, onChild: value => { child = value || child; }, ...options });
  const cancel = new AbortController();
  const running = start({ signal: cancel.signal, timeout: 20000 });
  setTimeout(() => cancel.abort(), 200);
  await assert.rejects(running, { cause: "stopped" });
  assert.equal(child.signalCode, "SIGKILL");
  child = null;
  await assert.rejects(start({ signal: cancel.signal }), { cause: "stopped" });
  assert.equal(child, null);
  await assert.rejects(start({ timeout: 200 }), { cause: "timeout" });
  await assert.rejects(start({ args: ["flood"], timeout: 20000 }), { cause: "too_long" });
});
