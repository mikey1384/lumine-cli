import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import { SourceWindow } from "../lib/channel-source.js";
import { plan, isOwnerTask, directOwnerRequest, editDraft } from "../lib/channel-codex.js";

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


test("project search locates later source and exposes only requested sections", () => {
  const files = new Map([["/theme.css", " ".repeat(90000) + ".Banner { top: 90px }"]]);
  const source = new SourceWindow(files);
  assert.throws(() => editDraft(files, [{ path: "theme.css", before: "90px", after: "4px" }], source.excerpts));
  source.inspect({ searches: [".banner"], reads: [] });
  assert.equal(source.excerpts.length, 0);
  const match = source.results[0].matches[0];
  source.inspect({ reads: [match] });
  assert.match(source.excerpts[0].text, /\.Banner/);
  assert.equal(editDraft(files, [{ path: "theme.css", before: "90px", after: "4px" }], source.excerpts).get("/theme.css").slice(-5), "4px }");
  assert.match(source.inspect({ reads: [{path: "invalid", start: 0}] }), /Unknown/);
});

test("revises missing anchors against original source and rejects follow-up publication", async () => {
  const cwd = await fs.mkdtemp(".runner-test-");
  const files = new Map([["/style.css", "a{color:blue} b{color:blue}"]]);
  const trace = [];
  const args = { cwd, files, task, direct: "Change the second color.", stopped: () => false, trace: e => trace.push(e) };
  const inspect = JSON.stringify({action:"inspect", reads: [], edits: []});
  const bad = JSON.stringify({action:"edit", edits:[{path:"style.css",before:"color:blue",after:"color:red"}]});
  async function simulate(final) {
    const steps = [inspect, bad, final];
    return plan({ ...args, execute: async ({ input }) => {
      if (steps.length === 1) {
        const view = JSON.parse(input.split("\n").at(-1));
        assert.match(view.feedback.error, /More than one/);
        assert.equal(view.excerpts[0].text, files.get("/style.css"));
      }
      return steps.shift();
    }});
  }
  try {
    const result = await simulate(JSON.stringify({action:"edit", edits:[{path:"style.css",before:"b{color:blue}",after:"b{color:red}"}]}));
    assert.equal(result.draft.get("/style.css"), "a{color:blue} b{color:red}");
    assert.deepEqual(trace, ["edit_repair"]);
    await assert.rejects(simulate(JSON.stringify({action:"publish", edits:[]})), /Unexpected publication/);
    await assert.rejects(simulate(JSON.stringify({action:"reply", reply:"Done!", edits:[]})), /No corrected edit/);
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
