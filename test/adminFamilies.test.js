import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../lib/commands.js";
import { parseAdminOperation } from "../lib/admin.js";
import { formatFamiliesResult } from "../lib/admin-families.js";

const op = (...args) => parseAdminOperation(parseArgs(["admin", ...args]));

test("families list reads, note writes a recommendation", () => {
  const list = op("families", "list");
  assert.deepEqual([list.method, list.path, list.mutates], ["GET", "/cli/admin/families", false]);
  const note = op("families", "note", "42", "--suggestion", "let_in", "--note", "Names a teacher here");
  assert.deepEqual([note.method, note.path, note.mutates], ["POST", "/cli/admin/families/42/note", true]);
  assert.deepEqual(note.body, { suggestion: "let_in", note: "Names a teacher here" });
  assert.deepEqual(op("families", "note", "42", "--note", "Settled in").body, { note: "Settled in" });
});

test("families refuses a missing id, note or unknown suggestion", () => {
  assert.throws(() => op("families", "note", "someone", "--note", "x"), /Usage/);
  assert.throws(() => op("families", "note", "42"), /--note/);
  assert.throws(() => op("families", "note", "42", "--suggestion", "approve", "--note", "x"), /--suggestion/);
  assert.throws(() => op("families", "approve", "42"), /Usage/);
});

test("families list says who waits and where a parent is held up", () => {
  const base = { joinedAt: 1767225600, days: 3, lastActive: null, emailConfirmed: true, note: null, namedMembers: [] };
  const text = formatFamiliesResult({
    operation: { name: "families.list" },
    data: {
      waiting: [{ ...base, userId: 1, username: "maple", age: 34, reason: { choice: "referral", detail: "by oak" }, namedMembers: [{ userId: 9, username: "oak" }], note: { suggestion: "let_in", note: "checks out", at: 1767225600 } }],
      parents: [{ ...base, userId: 2, username: "birch", stuckAt: "child_has_not_answered", children: [{ userId: 3, username: "acorn", state: "child", since: 1767225600, lastActive: null, age: 9 }] }],
      truncated: false,
      reminder: "Look at each one.",
    },
  }).join("\n");
  for (const part of ["Waiting to be let in (1)", "maple (#1)", "age 34", "members they named: oak", "(let them in): checks out", "Parents (1)", "child acorn (#3)", "their child has not answered", "Look at each one."]) {
    assert.ok(text.includes(part), part);
  }
});

test("families approve-reply names the request and the address that answered", () => {
  const reply = op("families", "approve-reply", "77", "--from", "p@example.com");
  assert.deepEqual([reply.method, reply.path, reply.mutates], ["POST", "/cli/admin/families/requests/77/approve-reply", true]);
  assert.deepEqual(reply.body, { from: "p@example.com" });
  assert.throws(() => op("families", "approve-reply", "77"), /Usage/);
  const text = formatFamiliesResult({
    operation: { name: "families.list" },
    data: { requests: [{ id: 77, childFirstName: "Mina", guardianEmail: "p@example.com", askedAt: 1767225600, expiresAt: 1767830400 }] },
  }).join("\n");
  assert.match(text, /Request 77 · Mina · sent to p@example\.com/);
});

test("families card-check says on or off", () => {
  const on = op("families", "card-check", "on");
  assert.deepEqual([on.method, on.path, on.body, on.mutates], ["POST", "/cli/admin/families/card-check", { mode: "on" }, true]);
  assert.throws(() => op("families", "card-check", "maybe"), /Usage/);
});

test("families add-reply needs the words, the address and a time with its zone", () => {
  const args = ["families", "add-reply", "77", "--from", "p@example.com", "--message", "I agree"];
  const added = op(...args, "--at", "2026-12-25T22:46+09:00");
  assert.equal(added.path, "/cli/admin/families/requests/77/add-reply");
  assert.deepEqual(added.body, { from: "p@example.com", text: "I agree", receivedAt: 1798206360 });
  assert.throws(() => op(...args, "--at", "2026-12-25T22:46"), /time zone/);
  assert.equal(op("families", "reply-mail", "on").path, "/cli/admin/families/reply-mail");
});
