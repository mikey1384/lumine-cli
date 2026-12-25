import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { composeShow, formatShowGuidance, isShowRefusal, readShowFile } from "../lib/channel-show.js";

const rules = { when: "WHEN", directions: "DIRECTIONS", touch: "TOUCH", words: "WORDS", html: "HTML", shape: { kind: "directions" } };
const claimed = { task: { id: 12 }, replyShowRules: rules };
const show = { kind: "directions", question: "Which way?", cards: [{ title: "3D", note: "n", message: "Make it 3D", html: "<main></main>" }] };
const base = { claimed, request: "make a car game", reply: "Draft saved.", files: new Map([["/index.html", "<h1>Car</h1>"]]) };

test("guidance arrives only when the server sends the rules", () => {
  assert.equal(formatShowGuidance({ task: { id: 12 } }), "");
  const guidance = formatShowGuidance(claimed);
  for (const part of ["WHEN", "DIRECTIONS", "TOUCH", "WORDS", "HTML", "complete 12", "--show"]) assert.ok(guidance.includes(part), part);
});

test("a show is composed from the request, reply and source", async () => {
  let seen = "";
  assert.deepEqual(await composeShow({ ...base, decide: async input => { seen = input; return show; } }), show);
  assert.ok(seen.includes("make a car game") && seen.includes("<h1>Car</h1>"));
});

test("nothing shown, no rules or any failure leaves a plain reply", async () => {
  assert.equal(await composeShow({ ...base, decide: async () => ({ kind: "none", question: "", cards: [] }) }), null);
  assert.equal(await composeShow({ ...base, decide: async () => { throw new Error("offline"); } }), null);
  let asked = false;
  assert.equal(await composeShow({ ...base, claimed: { task: { id: 1 } }, decide: async () => { asked = true; return show; } }), null);
  assert.equal(asked, false);
});

test("--show files are checked before anything is sent", async t => {
  const dir = await fs.mkdtemp(path.join(import.meta.dirname, "show-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "show.json");
  await assert.rejects(readShowFile(file), /not found/);
  await fs.writeFile(file, "nope");
  await assert.rejects(readShowFile(file), /JSON/);
  await fs.writeFile(file, "{}");
  await assert.rejects(readShowFile(file), /cards/);
  await fs.writeFile(file, JSON.stringify(show));
  assert.deepEqual(await readShowFile(file), show);
});

test("only the server's own refusal counts as one", () => {
  assert.equal(isShowRefusal({ data: { code: "invalid_reply_show" } }), true);
  assert.equal(isShowRefusal(new Error("timeout")), false);
});
