import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { plan, StudioSaveError } from "../lib/channel-codex.js";
import { candidateIssues, proposalExcerpts, saveErrorCode, rejectedProposal } from "../lib/channel-save.js";

const name = "/index.html";
const base = new Map([[name, "before"]]);
const layout = "build_project_preview_layout_invalid";
const storage = "build_published_storage_limit_exceeded";
const limit = { maxFilesPerProject: 500, maxProjectBytes: 5242880, maxFileLines: 500 };
const inspect = { action: "inspect", reads: [{ path: name, start: 0 }] };
const edit = after => ({ action: "edit", edits: [{ path: name, before: "before", after }], reply: "Edited." });
const rejection = (code, status = 400) => new StudioSaveError({
  status, data: {
    code, error: "NEVER FORWARD", diagnostics: [
      { filePath: name, line: 2, message: "NEVER FORWARD" },
      { filePath: "NEVER FORWARD", line: 1 },
    ],
  },
});

test("only known definitive validation failures permit revision", () => {
  assert.equal(saveErrorCode(rejection("NEVER FORWARD")), undefined);
  assert.equal(saveErrorCode(rejection(storage)), storage);
  for (const err of [rejection(storage), rejection("invalid"), rejection(layout, 503),
    rejection("build_project_files_stale", 409), rejection("cli_task_lease_invalid", 403)]) {
    assert.equal(rejectedProposal(err, base), null);
  }
  assert.deepEqual(rejectedProposal(rejection(layout), base).locations, [{ path: name, line: 2 }]);
});

test("CLI draft preflight uses canonical limits and permits unchanged legacy files", () => {
  const files = new Map(Array.from({ length: 271 }, (_, i) => ["/file" + i, "a"]));
  files.set("/file0", "line\n".repeat(501));
  const draft = new Map(files);
  draft.set("/file1", "b");
  assert.equal(candidateIssues(draft, files, limit), null);
  draft.set("/file0", "line\n".repeat(502));
  assert.match(candidateIssues(draft, files, limit).problems[0], /500 effective lines/);
});

test("corrected proposal retains trusted diagnostics after inspection and never repeats the rejected write", async () => {
  const cwd = await fs.mkdtemp(".runner-save-");
  async function simulate(error, correction) {
    const writes = [];
    const steps = [inspect, edit("first"), inspect, correction];
    const args = {
      task: { buildPrompt: "Change the page" }, cwd, files: base, projectLimits: limit,
      stopped: () => false, trace: () => {},
      execute: async ({ input }) => {
        const view = JSON.parse(input.split("\n").at(-1));
        if (view.proposal) return JSON.stringify({ verdict: "accept", finding: "" });
        if (writes.length) {
          assert.doesNotMatch(input, /NEVER FORWARD/);
          assert.deepEqual(view.validation.previousEdits, [{ path: name, before: "before", after: "first", truncated: false }]);
          assert.match(view.validation.problems[0], /Twinkle.preview/);
        }
        return JSON.stringify({ edits: [], ...steps.shift() });
      },
      saveDraft: async draft => {
        writes.push(draft.get(name));
        if (writes.length === 1) throw error;
        return 19;
      },
    };
    return { writes, run: () => plan(args) };
  }
  try {
    const correction = await simulate(rejection(layout), edit("fixed"));
    assert.equal((await correction.run()).artifactVersionId, 19);
    assert.deepEqual(correction.writes, ["first", "fixed"]);
    for (const [error, proposal] of [
      [rejection(layout), edit("first")], [rejection(storage), edit("other")],
      [rejection("unknown"), edit("other")], [rejection(layout, 503), edit("other")],
      [rejection(layout, 200), edit("other")], [new Error("Unverified accepted snapshot"), edit("other")],
      [rejection(layout), { action: "publish" }], [new Error("timeout"), edit("other")],
    ]) {
      const scenario = await simulate(error, proposal);
      await assert.rejects(scenario.run());
      assert.deepEqual(scenario.writes, ["first"]);
    }
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test("prior proposal context is bounded and retains changes after long prefixes", () => {
  const prefix = "x".repeat(2000);
  const item = { path: name, before: prefix + "old", after: prefix + "new" + prefix };
  const excerpts = proposalExcerpts(Array(30).fill(item));
  assert.equal(excerpts.length, 8);
  assert.ok(excerpts[0].truncated && excerpts[0].after.length <= 800);
  assert.match(excerpts[0].before, /old/);
  assert.match(excerpts[0].after, /new/);
});
