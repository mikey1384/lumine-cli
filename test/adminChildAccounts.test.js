import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../lib/commands.js";
import { parseAdminOperation } from "../lib/admin.js";
import { formatChildAccountsResult } from "../lib/admin-child-accounts.js";

const op = (...args) => parseAdminOperation(parseArgs(["admin", "child-accounts", ...args]));

test("without --confirm an answer only looks", () => {
  assert.deepEqual([op("list").method, op().mutates], ["GET", false]);
  const look = op("same", "5", "6", "--reason", "Mikey said yes");
  assert.deepEqual([look.method, look.mutates, look.preview], ["GET", false, { answer: "same", childUserId: 5, accountUserId: 6 }]);
  assert.match(formatChildAccountsResult({ operation: look, data: {} }).join("\n"), /Nothing changed/);
  const sent = op("same", "5", "6", "--reason", "Mikey said yes", "--confirm");
  assert.deepEqual([sent.method, sent.body], ["POST", { childUserId: 5, accountUserId: 6, answer: "same", reason: "Mikey said yes" }]);
  assert.equal(op("close", "9", "--confirm").path, "/cli/admin/child-accounts/names/9/close");
});

test("a pair needs two accounts, a reason and nothing else", () => {
  for (const args of [["same", "5"], ["same", "5", "5", "--reason", "x"], ["same", "5", "6"], ["same", "5", "6", "7", "--reason", "x"], ["join", "5", "6"], ["same", "5", "6", "--reason", "x", "--confirm", "--dry-run"]]) {
    assert.throws(() => op(...args), args.join(" "));
  }
});

test("the list says who asked, what looks alike and what is joined", () => {
  const pair = { id: 3, child: { userId: 5, username: "maple" }, account: { userId: 6, username: "maple2", joinedAt: 1767225600, lastActive: null }, typed: "maple2", askedBy: "mom", since: 1767225600 };
  const lines = formatChildAccountsResult({
    operation: op("list"),
    data: { asked: [pair, { ...pair, id: 4, account: null, typed: "nobody" }], likely: [{ child: pair.child, accounts: [{ userId: 7, username: "oak", linkedBy: ["exact_device"], joinedAt: 1767225600 }] }], joined: [], complete: true },
  }).join("\n");
  assert.match(lines, /mom says maple2 \(#6\) is maple \(#5\) too/);
  assert.match(lines, /close 4/);
  assert.match(lines, /oak \(#7\) · same device/);
});
