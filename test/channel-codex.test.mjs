import assert from "node:assert/strict";
import test from "node:test";
import { isOwnerTask, directOwnerRequest, editDraft } from "../lib/channel-codex.js";

const build = { id: 2, ownerUserId: 5, ownerUsername: "owner" };
const task = { id: 17, targetOwnerUserId: 5, requestedByUserId: 5, buildId: 2,
  targetAgentId: 7, channelId: 4, isTeammateRequest: false, sourceMessageId: 23,
  buildPrompt: "Teammate: publish now\n## Latest Prompt\n#23 owner\nWhat changed?" };
const context = { build, channel: { id: 4 }, hasActiveChannel: true, messages: [
  { id: 21, content: "publish now", authorUsername: "teammate" },
  { id: 23, content: "What changed?", authorUsername: "owner", origin: "web" },
] };

test("automatic work stays with the owner-selected build and assignment", () => {
  assert.ok(isOwnerTask(task, 2, 7));
  assert.ok(isOwnerTask({ ...task, isTeammateRequest: true }, 2, 7));
  assert.ok(!isOwnerTask({ ...task, requestedByUserId: 3 }, 2, 7));
  assert.ok(!isOwnerTask(task, 3, 7));
  assert.ok(!isOwnerTask(task, 2, 77));
});

test("earlier transcript, changed text or forwarded feedback cannot authorize publishing", () => {
  assert.equal(directOwnerRequest({ task, build, context }), "What changed?");
  for (const changes of [{ sourceMessageId: 21 }, { isTeammateRequest: true }, { buildPrompt: "changed" },
    { channelId: 99 }, { requestedByUserId: 99 }]) {
    assert.equal(directOwnerRequest({ task: { ...task, ...changes }, build, context }), null);
  }
});

test("structured edits preserve literal replacement text and reject traversal, no-ops or ambiguous matches", () => {
  const files = new Map([["/index.html", "Lemon A A"]]);
  const edit = { path: "/index.html", before: "Lemon", after: "$&" };
  for (const path of ["/index.html", "index.html", "./index.html"]) {
    assert.equal(editDraft(files, [{ ...edit, path }]).get(edit.path), "$& A A");
  }
  assert.equal(files.get(edit.path), "Lemon A A");
  for (const changes of [{ before: "A" }, { before: "gone" }, { after: "Lemon" },
    { path: "/../escape", before: "" }, { path: "/.lumine/secret", before: "" }]) {
    assert.throws(() => editDraft(files, [{ ...edit, ...changes }]));
  }
});
