import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../lib/commands.js";
import { parseAdminOperation } from "../lib/admin.js";
import { formatLevelsResult } from "../lib/admin-levels.js";

const op = (...args) => parseAdminOperation(parseArgs(["admin", "levels", ...args]));
const person = { userId: 42, username: "maple", level: "waiting", before: null, since: 1767225600, joinedAt: 1767225600, lastActive: null, emailConfirmed: true, xp: 0, coins: 0, openRequest: 7, parent: null, children: 0, waitsForCard: false };

test("levels list and show only look", () => {
  assert.deepEqual([op("list").method, op("list").path, op("list").mutates], ["GET", "/cli/admin/levels", false]);
  assert.equal(op().path, "/cli/admin/levels");
  assert.equal(op("show", "42", "--to", "learner").path, "/cli/admin/levels/42?to=learner");
  assert.equal(op("show", "42").path, "/cli/admin/levels/42");
});

test("a move or an undo changes nothing without --confirm", () => {
  const move = ["move", "42", "--to", "learner", "--from", "waiting", "--reason", "Asked to look around"];
  assert.deepEqual([op(...move).method, op(...move).mutates, op(...move).path], ["GET", false, "/cli/admin/levels/42?to=learner"]);
  const done = op(...move, "--confirm");
  assert.deepEqual([done.method, done.path, done.mutates], ["POST", "/cli/admin/levels/42/move", true]);
  assert.deepEqual(done.body, { to: "learner", from: "waiting", reason: "Asked to look around" });
  const undo = ["undo", "42", "--from", "learner", "--reason", "Mistake"];
  assert.deepEqual([op(...undo).method, op(...undo).path], ["GET", "/cli/admin/levels/42"]);
  assert.deepEqual([op(...undo, "--confirm").path, op(...undo, "--confirm").body], ["/cli/admin/levels/42/undo", { from: "learner", reason: "Mistake" }]);
});

test("levels refuses a missing id, level, reason or an unknown one", () => {
  assert.throws(() => op("move", "maple", "--to", "learner", "--from", "waiting", "--reason", "x"), /Usage/);
  assert.throws(() => op("move", "42", "--to", "admin", "--from", "waiting", "--reason", "x"), /--to/);
  assert.throws(() => op("move", "42", "--to", "learner", "--reason", "x"), /--from/);
  assert.throws(() => op("move", "42", "--from", "waiting", "--reason", "x"), /Usage/);
  assert.throws(() => op("move", "42", "--to", "learner", "--from", "waiting", "--confirm"), /--reason/);
  assert.throws(() => op("undo", "42", "--to", "member", "--from", "learner", "--reason", "x"), /no --to/);
  assert.throws(() => op("ban", "42"), /Usage/);
});

test("levels parts looks, previews and changes one part", () => {
  assert.deepEqual([op("parts").method, op("parts").path], ["GET", "/cli/admin/levels/parts"]);
  const off = ["parts", "stories", "off", "--reason", "Checking the list"];
  assert.equal(op(...off).mutates, false);
  const done = op(...off, "--confirm");
  assert.deepEqual([done.path, done.body, done.mutates], ["/cli/admin/levels/parts/stories", { mode: "off", reason: "Checking the list" }, true]);
  assert.throws(() => op("parts", "chat", "on", "--reason", "x", "--confirm"), /Usage/);
  assert.throws(() => op("parts", "stories", "maybe", "--reason", "x"), /Usage/);
});

test("the look says who, what changes, and that nothing changed yet", () => {
  const operation = op("move", "42", "--to", "learner", "--from", "waiting", "--reason", "x");
  const data = { person, related: { complete: true, accounts: [{ userId: 43, username: "maple2", linkedBy: ["exact_device"], joinedAt: 1767225600 }] }, to: "learner", changes: ["Chat closes."] };
  const text = formatLevelsResult({ operation, data }).join("\n");
  for (const part of ["maple (#42)", "waiting to be let in", "maple2 (#43) · same device", "Chat closes.", "Nothing changed"]) assert.ok(text.includes(part), part);
  const moved = formatLevelsResult({ operation, data: { ...data, person: { ...person, level: "member" } } }).join("\n");
  assert.match(moved, /a member now, not waiting/);
});

test("the list keeps one person's accounts together", () => {
  const text = formatLevelsResult({
    operation: { name: "levels.list" },
    data: { people: [{ accounts: [person, { ...person, userId: 44, username: "birch", level: "parent" }], alsoTheirs: [] }], parts: { stories: { mode: "on", updatedAt: null } }, truncated: false },
  }).join("\n");
  for (const part of ["(1 person)", "One person, 2 accounts", "birch (#44) · a parent", "stories: on"]) assert.ok(text.includes(part), part);
});

test("nothing on the line is dropped without a word", () => {
  const rest = ["--to", "learner", "--from", "waiting", "--reason", "x"];
  assert.throws(() => op("move", "42", "43", ...rest, "--confirm"), /Usage/);
  assert.throws(() => op("show", "42", "learner"), /Usage/);
  assert.throws(() => op("list", "42"), /Usage/);
  assert.throws(() => op("parts", "stories", "off", "exams", "--reason", "x", "--confirm"), /Usage/);
  assert.throws(() => op("move", "42", ...rest, "--confirm", "--dry-run"), /not both/);
});

test("an undo with nothing to undo never asks for a yes", () => {
  const operation = op("undo", "42", "--from", "waiting", "--reason", "x");
  const text = formatLevelsResult({ operation, data: { person, related: { complete: true, accounts: [] } } }).join("\n");
  assert.match(text, /no move to undo/);
  assert.doesNotMatch(text, /--confirm/);
});

test("a saved preview says it is one", async () => {
  const source = await (await import("node:fs/promises")).readFile(new URL("../lib/admin.js", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("async function finishAdminOutput("));
  assert.ok(body.indexOf("changed: false, preview") < body.indexOf("writeAdminResultOutput("));
});

test("a card check is asked on the connection's own request", () => {
  const operation = parseAdminOperation(parseArgs(["admin", "approvals", "card-check", "675"]));
  assert.equal(operation.path, "/cli/admin/approvals/675");
  assert.equal(operation.body.decision, "card-check");
});

test("stopping a Learner from building, with their payment given back", () => {
  const stop = ["stop-building", "42", "--refund", "--reason", "Worrying app"];
  const seen = op(...stop);
  assert.deepEqual([seen.method, seen.path, seen.mutates], ["GET", "/cli/admin/levels/42", false]);
  const building = { apps: [{ buildId: 9, title: "Trains" }], closed: false, spentCents: 120, plan: { monthlyCents: 2900, paidUntil: 1767225600, ending: false, late: false } };
  const text = formatLevelsResult({ operation: seen, data: { person: { ...person, level: "learner" }, related: { complete: true, accounts: [] }, building } }).join("\n");
  assert.match(text, /pays \$29\.00 a month/);
  assert.match(text, /last payment would go back in full/);
  assert.match(text, /Nothing changed/);
  const done = op(...stop, "--confirm");
  assert.deepEqual([done.path, done.body, done.mutates], ["/cli/admin/levels/42/stop-building", { reason: "Worrying app", refund: true }, true]);
  assert.match(formatLevelsResult({ operation: done, data: { userId: 42, closed: true, stopped: true, refundedCents: 2900, stillPays: false } }).join("\n"), /\$29\.00 went back/);
  assert.match(formatLevelsResult({ operation: op("stop-building", "42", "--reason", "x"), data: { person: { ...person, level: "learner" }, building } }).join("\n"), /GO ON PAYING/);
  assert.throws(() => op("let-build", "42", "--refund", "--reason", "x"), /no --refund/);
  assert.throws(() => op("stop-building", "42"), /--reason/);
});
