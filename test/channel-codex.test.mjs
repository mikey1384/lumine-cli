import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import { LUMINE_TWINKLE_ENGINE_VENDOR_GUIDANCE } from "../lib/platformRules.generated.js";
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

test("only an immediate owner request may publish, even if a queued model chooses publication", async () => {
  const cwd = await fs.mkdtemp(".runner-test-");
  try {
    const args = {
      cwd, files: new Map([["/index.html", "new draft"]]),
      direct: "Publish this draft.", stopped: () => false, trace: () => {},
      execute: async () => JSON.stringify({action:"publish", edits:[]})
    };
    for (const immediate of [task, {...task, canPublish:true}]) {
      assert.equal((await plan({...args, task:immediate})).action, "publish");
    }
    const waiting = {...task, canPublish:false};
    await assert.rejects(plan({...args, task:waiting}), /Unexpected publication/);
    const reply = await plan({...args, task:waiting, execute:async ({input}) => {
      assert.match(input,/draft-only/);
      assert.ok(input.includes(LUMINE_TWINKLE_ENGINE_VENDOR_GUIDANCE));
      return JSON.stringify({action:"reply", reply:"Review first.", edits:[]});
    }});
    assert.equal(reply.action, "reply");
  } finally {
    await fs.rm(cwd,{recursive:true,force:true});
  }
});

test("owner previews use the saved draft, never new files or publication, and reject unsafe steps", async () => {
  const cwd = await fs.mkdtemp(".runner-test-");
  try {
    let saved = false;
    const run = (decisions, direct = "Show me the win screen") => plan({
      cwd, files: new Map([["/index.html", "<button>Go</button><p hidden>You won</p>"]]),
      task, direct, teamPreviewRules: { kinds:["playable","overview","feature"], steps:["click","expect"] }, stopped: () => false, trace: () => {}, saveDraft: () => { saved = true; },
      execute: async () => JSON.stringify({ edits: [], ...decisions.shift() })
    });
    const preview = await run([{action:"playable"}], "Send me a preview");
    assert.deepEqual(preview.previewRequest, {kind:"playable"});
    assert.equal((await run([{action:"overview"}])).previewRequest.kind, "overview");
    const start = {action:"feature"};
    const inspect = {action:"inspect",reads:[{path:"index.html",start:0}]};
    const steps = [{type:"click",text:"Go"}, {type:"expect",text:"You won",state:"in_view"}];
    const feature = await run([start, inspect, {action:"feature",steps}]);
    assert.deepEqual(feature.previewRequest, {kind:"feature",actions:[steps[0], {...steps[1], state:"in_view"}]});
    const unsafe = await run([start, inspect, {action:"feature",steps:[{type:"type",text:"private"},steps[1]]}]);
    assert.equal(unsafe.previewRequest.actions, undefined);
    await assert.rejects(run([start,{action:"edit"}]), /read-only/);
    await assert.rejects(run([start,{action:"publish"}]), /read-only/);
    await assert.rejects(run([{action:"playable"}], null), /Invalid preview/);
    assert.equal(saved, false);
  } finally {
    await fs.rm(cwd,{recursive:true,force:true});
  }
});
