import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../lib/commands.js";
import { parseAdminOperation } from "../lib/admin.js";
import { formatReplyShowsResult } from "../lib/admin-reply-shows.js";

const op = (...args) => parseAdminOperation(parseArgs(["admin", "reply-shows", ...args]));

test("reply-shows reads its report and switches only to a known mode", () => {
  assert.equal(op().path, "/cli/admin/reply-shows/status?days=7");
  assert.equal(op("status", "--days", "3").path, "/cli/admin/reply-shows/status?days=3");
  assert.deepEqual(op("switch", "--mode", "off").body, { mode: "off" });
  assert.throws(() => op("status", "--days", "31"), /1 to 30/);
  assert.throws(() => op("switch"), /--mode is on, owner or off/);
  assert.throws(() => op("restart"), /Usage: lumine admin reply-shows/);
});

test("reply-shows says what happened, and never calls an unread report quiet", () => {
  const show = (data) => formatReplyShowsResult({ operation: { name: "reply-shows.status" }, data: { mode: "on", dailyLimit: 100, days: 7, ...data } }).join("\n");
  assert.match(show({ measured: false }), /unmeasured, not a quiet week/);
  assert.match(show({ measured: true, shows: [] }), /None made in the last 7 days/);
  assert.match(show({ measured: true,
    shows: [{ day: "2026-12-26", source: "agent", shows: 4, creators: 2, builds: 3, seen: 3, touched: 2, picked: 1, keptTheirs: 1, averageMs: null }],
    misses: [{ day: "2026-12-26", source: "lumine", reason: "nothing", misses: 5 }],
    costs: [{ day: "2026-12-26", calls: 6, costUsd: 0.25 }] }),
  /duty agents: 4 made[\s\S]*3 seen, 2 played, 1 picked, 1 kept theirs\n[\s\S]*5 without cards, nothing[\s\S]*\$0\.25 in 6/);
});
