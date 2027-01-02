import assert from "node:assert/strict";
import test from "node:test";
import { hagwonResultLines } from "../lib/admin-hagwon.js";
import { parseAdminOperation } from "../lib/admin.js";
import { parseArgs } from "../lib/commands.js";

const op = (...args) => parseAdminOperation(parseArgs(["admin", "hagwon", ...args]));

test("hagwon commands map to API requests that need no daily run", () => {
  assert.deepEqual([op().method, op().path, op().mutates, op().requiresRun], ["GET", "/cli/admin/hagwon/contacts", false, false]);
  assert.equal(op("contacts").path, "/cli/admin/hagwon/contacts/suggest");
  assert.deepEqual(op("contact", "desk1", "--branch", "Mapo").body, { user: "desk1", branch: "Mapo" });
  assert.deepEqual(op("contact", "desk1", "--branch", "Mapo", "--remove").body, { user: "desk1", branch: "Mapo", remove: true });
  assert.throws(() => op("contact", "desk1"), /exactly one --branch/);
  assert.throws(() => op("contact", "--branch", "Mapo"), /Use: lumine admin hagwon/);
  assert.throws(() => op("code", "--branch", "Mapo"), /Use: lumine admin hagwon/);
});

test("status names each branch's contact, or says it has none", () => {
  const data = { branches: [{ branch: "Mapo", contacts: [{ username: "desk1" }] }, { branch: "Ilsan", contacts: [] }] };
  assert.deepEqual(hagwonResultLines({ operation: { name: "hagwon.status" }, data }), [
    "Mapo: desk1",
    "Ilsan: no contact confirmed (lumine admin hagwon contacts)",
  ]);
});

test("students: enroll at one branch, mark as left, list", () => {
  assert.deepEqual(op("enroll", "kid1", "--branch", "Mapo").body, { user: "kid1", branch: "Mapo" });
  assert.deepEqual(op("left", "kid1").body, { user: "kid1", left: true });
  assert.equal(op("students", "--branch", "Twinkle U").path, "/cli/admin/hagwon/students?branch=Twinkle%20U");
  assert.throws(() => op("enroll", "kid1"), /exactly one --branch/);
  assert.throws(() => op("left"), /Use: lumine admin hagwon/);
  const [line] = hagwonResultLines({ operation: { name: "hagwon.students.left" }, data: { username: "kid1", userId: 7, wasEnrolled: true, freeForLife: true } });
  assert.match(line, /marked as left\. Twinkle stays free/);
});

test("the student list shows who is waiting to be confirmed", () => {
  const text = hagwonResultLines({ operation: { name: "hagwon.students.list" }, data: {
    students: [{ username: "kid1", userId: 7, branch: "Mapo" }],
    waiting: [{ username: "kid2", userId: 8, branch: "Ilsan" }, { username: "kid3", userId: 9, branch: "Ilsan", lastBranch: "Mapo", leftAt: 1798090000 }, { username: "kid4", userId: 10, branch: null, lastBranch: "Mapo" }],
  } }).join("\n");
  assert.match(text, /1 enrolled, 0 left[\s\S]*3 waiting for Mikey[\s\S]*kid2 \(#8\) · says Ilsan · since[\s\S]*left Mapo 2026-12-24/);
});

test("left says so when there was nothing to end", () => {
  const line = (data) => hagwonResultLines({ operation: { name: "hagwon.students.left" }, data: { username: "kid1", userId: 7, ...data } })[0];
  assert.match(line({}), /Nothing changed/);
  assert.match(line({ claimTurnedDown: true }), /only waiting/);
});

test("the check email is turned on for one person at one branch", () => {
  assert.deepEqual(op("email", "desk1", "--branch", "Mapo", "--mode", "on").body, { user: "desk1", branch: "Mapo", mode: "on" });
  assert.equal(op("email", "desk1", "--branch", "Mapo", "--mode", "off").path, "/cli/admin/hagwon/contacts/email");
  assert.throws(() => op("email", "desk1", "--branch", "Mapo"), /Use: lumine admin hagwon/);
});

test("the student list says who answered, and which branch never did", () => {
  const text = hagwonResultLines({ operation: { name: "hagwon.students.list" }, data: {
    students: [], waiting: [{ username: "kid2", userId: 8, branch: "Ilsan", named: false }],
    answers: [{ username: "kid1", userId: 7, branch: "Mapo", yes: true, by: "desk1", at: 1798090000 }],
    noAnswer: [{ branch: "Ilsan", username: "desk2", waiting: 1, lastEmailAt: 1798090000 }],
  } }).join("\n");
  assert.match(text, /kid2 .*no name for the branch yet[\s\S]*Ilsan: desk2 was emailed and reminded[\s\S]*kid1 \(#7\) · Mapo · confirmed by desk1/);
});

test("a yes is for now unless the branch gave it, and can be taken back", () => {
  assert.deepEqual(op("enroll", "kid1", "--branch", "Mapo", "--checked").body, { user: "kid1", branch: "Mapo", checked: true });
  assert.deepEqual(op("not-ours", "kid1").body, { user: "kid1", left: true, notOurs: true });
  assert.equal(op("not-ours", "kid1").name, "hagwon.students.left");
  const say = (name, data) => hagwonResultLines({ operation: { name }, data: { username: "kid1", userId: 7, branch: "Mapo", ...data } }).join("\n");
  assert.match(say("hagwon.students.enroll", { toCheck: true }), /for now\. It counts already/);
  assert.match(say("hagwon.students.enroll", {}), /until marked as left/);
  assert.match(say("hagwon.students.left", { wasEnrolled: true, notOurs: true, returned: true }), /not that branch's student.*Learner again/);
  assert.match(say("hagwon.students.list", { students: [], toCheck: [{ username: "kid9", userId: 9, branch: "Mapo", enrolledAt: 1798090000 }] }), /1 in on Mikey's yes[\s\S]*kid9 \(#9\) · Mapo/);
});

test("hagwon status says what staff did with our emails, and nothing when the server can't say", () => {
  const show = (data) => hagwonResultLines({ operation: { name: "hagwon.status" }, data });
  assert.deepEqual(show({ branches: [] }), []);
  const person = { username: "kim", branch: "Mokdong", waiting: 4, emails: 2, opened: 1, lastOpenedAt: 1798761600, yes: 3, no: 0, lastAnswerAt: null, parentAsks: 1, openedFromAsk: 0, answeredFromAsk: 0, tooLate: 0, saidNotMe: 0 };
  const [, line] = show({ branches: [], staff: [person] });
  assert.match(line, /kim \(Mokdong\) · 4 waiting · emailed 2 · opened 1 \(last .+\) · yes 3 · no 0 · parents asked 1, opened 0, answered 0$/);
});
