import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../lib/commands.js";
import { parseAdminOperation } from "../lib/admin.js";
import { formatClosingsResult } from "../lib/admin-closings.js";

const op = (...args) => parseAdminOperation(parseArgs(["admin", "closings", ...args]));

test("without --confirm nothing starts or stops", () => {
  assert.deepEqual([op("list").method, op().mutates], ["GET", false]);
  const look = op("start", "5", "--reason", "Mikey said yes");
  assert.deepEqual([look.method, look.preview], ["GET", { step: "start", userId: 5 }]);
  assert.match(formatClosingsResult({ operation: look, data: {} }).join("\n"), /Nothing changed/);
  const sent = op("stop", "5", "--reason", "Mikey said yes", "--confirm");
  assert.deepEqual([sent.method, sent.path, sent.body], ["POST", "/cli/admin/closings/5/stop", { reason: "Mikey said yes" }]);
  for (const args of [["start"], ["start", "5"], ["start", "maple", "--reason", "x"], ["erase", "5"], ["erase", "5", "--reason", "x", "--keep-apps", "one"], ["stop", "5", "--reason", "x", "--keep-apps", "1"], ["start", "5", "--reason", "x", "--confirm", "--dry-run"]]) {
    assert.throws(() => op(...args), args.join(" "));
  }
});

test("what needs Mikey comes first, and a deleted account has no name", () => {
  const item = { userId: 5, username: "maple", state: "closing", askedBy: "mom", askedAt: 1767225600, changedAt: 1767225600, eraseAt: 1769817600, daysLeft: 0, xp: 1, coins: 2, publicApps: 3, otherParents: 0, needs: ["due"] };
  const text = formatClosingsResult({ operation: op("list"), data: { needsMikey: [item], open: [], lately: [{ ...item, username: null, state: "erased", needs: [] }] } }).join("\n");
  assert.match(text, /Needs Mikey \(1\)\n {2}maple \(#5\) · closing · 30 days over/);
  assert.match(text, /delete it for good or keep it\?/);
  assert.match(text, /account \(#5\) · deleted/);
});

test("erase looks first, and sends the apps Mikey decided", () => {
  const first = op("erase", "5", "--reason", "Mikey said yes");
  assert.deepEqual([first.method, first.path, first.mutates], ["GET", "/cli/admin/closings/5/look", false]);
  const data = { userId: 5, safetyHold: true, appsThatGo: [1], appsToDecide: [{ id: 2, title: "Maze", isPublic: true }], erased: [{ table: "users_actions", rows: 3 }], unplanned: [], files: { photo: ["profile/5/me.jpg"] } };
  const text = formatClosingsResult({ operation: first, data }).join("\n");
  assert.match(text, /3 rows in 1 tables/);
  assert.match(text, /keep or delete: app 2 "Maze" \(public\)/);
  assert.match(text, /files that would go \(1.*\n {2}profile photos \(1\)\n {4}profile\/5\/me\.jpg/);
  assert.match(formatClosingsResult({ operation: first, data: { ...data, files: undefined } }).join("\n"), /can't name the stored files yet/);
  assert.match(text, /STOPPED: a safety report/);
  assert.match(text, /can't be undone/);
  assert.equal(op("look", "5").preview, undefined);
  const sent = op("erase", "5", "--reason", "Mikey said yes", "--keep-apps", "2", "--delete-apps", "3,4", "--confirm");
  assert.deepEqual([sent.method, sent.path, sent.body], ["POST", "/cli/admin/closings/5/erase", { reason: "Mikey said yes", keepApps: [2], deleteApps: [3, 4] }]);
});
