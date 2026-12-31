import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import { handleCodexTask } from "../lib/channel-codex.js";

const request = "Make the title say Hello";
const show = { kind: "directions", question: "Which one?", cards: [{ title: "Big", note: "Loud", message: "Make it big", html: "" }] };

// A stand-in for the claude program. It answers the way Claude Code does.
const fakeClaude = `#!${process.execPath}
const args = process.argv.slice(2);
if (process.env.ANTHROPIC_API_KEY || process.env.LUMINE_AUTH_TOKEN) process.exit(9);
const answer = value => console.log(JSON.stringify({ is_error: false, structured_output: value }));
if (args[0] === "auth") console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "member@example.com" }));
else {
  let input = "";
  process.stdin.on("data", c => input += c).on("end", () => {
    if (input.includes("Decide whether to show something")) return answer(${JSON.stringify(show)});
    const view = JSON.parse(input.split("\\n").at(-1));
    if (view.proposal) return answer({ verdict:"accept", finding:"" });
    if (!view.excerpts?.length) return answer({ action: "inspect", reply: "", searches: ["Old"], reads: [], edits: [] });
    answer({ action: "edit", reply: "Changed the title.", reads: [], searches: [], edits: [{ path: "index.html", before: "Old", after: "Hello" }] });
  });
}`;

test("a request handled by Claude never starts Codex, from reading to show cards", { skip: process.platform === "win32" }, async t => {
  const workDir = await fs.mkdtemp(path.resolve(".runner-claude-"));
  const original = process.env.PATH;
  t.after(async () => {
    process.env.PATH = original;
    await fs.rm(workDir, { recursive: true, force: true });
  });
  process.env.PATH = workDir;
  await fs.writeFile(path.join(workDir, "claude"), fakeClaude, { mode: 0o700 });
  await fs.writeFile(path.join(workDir, "codex"), `#!${process.execPath}\nrequire("fs").writeFileSync(${JSON.stringify(path.join(workDir, "codex-ran"))}, "")`, { mode: 0o700 });
  const build = { id: 2, ownerUserId: 5, ownerUsername: "owner", role: "owner", canWrite: true };
  const statuses = [];
  let saved, completed, failed;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const route = new URL(input).pathname;
    const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
    if (route === "/cli/session") return Response.json({ userId: 5, scopes: ["build:sdk"] });
    if (route === "/cli/build/2/files") return Response.json({ build, filesHash: "hash", projectFiles: [{ path: "/index.html", content: "<h1>Old</h1>" }] });
    if (route.endsWith("/context")) return Response.json({ hasActiveChannel: true, build, channel: { id: 4 }, messages: [{ id: 23, authorUsername: "owner", origin: "web", content: request }] });
    if (route.endsWith("/progress")) { statuses.push(body.status); return Response.json({ ok: true }); }
    if (route.endsWith("/project-files")) { saved = body; return Response.json({ success: true, projectFiles: body.files, artifactVersion: { versionId: 11, versionNumber: 3 } }); }
    if (route.endsWith("/complete")) { completed = body; return Response.json({ ok: true, taskId: 27, status: "completed" }); }
    if (route.endsWith("/fail")) { failed = body; return Response.json({ ok: true, taskId: 27, status: "failed" }); }
    throw new Error("Unexpected endpoint " + route);
  });
  const exit = await handleCodexTask({
    options: { apiUrl: "https://mock.invalid", timeoutMs: 2000, claude: true }, auth: { token: "mock" }, workDir, stopped: () => false,
    claimed: {
      leaseToken: "private",
      replyShowRules: { when: "w", directions: "d", touch: "t", words: "x", html: "h", shape: {} },
      task: { id: 27, buildId: 2, channelId: 4, sourceMessageId: 23, requestedByUserId: 5, targetOwnerUserId: 5, attemptCount: 1, isTeammateRequest: false, buildPrompt: request },
    },
  });
  assert.equal(exit, 0, JSON.stringify(failed));
  assert.equal(saved.files[0].content, "<h1>Hello</h1>");
  assert.match(saved.summary, /^Claude /);
  assert.deepEqual(completed.show, show);
  assert.ok(statuses.length && !statuses.some(status => /Codex/.test(status)));
  await assert.rejects(fs.access(path.join(workDir, "codex-ran")));
});
