import test from "node:test";
import assert from "node:assert/strict";
import { formatFamiliesResult } from "../lib/admin-families.js";

const show = (childAccounts) => formatFamiliesResult({
  operation: { name: "families.list" }, data: { childAccounts },
}).join("\n");

test("partial signup evidence never reports a missing measurement as zero", () => {
  for (const receipt of [undefined, { status: "unavailable" }]) {
    assert.match(show(receipt), /Child signups unavailable/);
  }
  const legacy = show({ status: "alert", alerts: ["needs help"], last24h: { accountsMade: 0 } });
  assert.match(legacy, /needs help/);
  assert.match(legacy, /accounts made 0 · under 14 made unknown/);
  assert.match(legacy, /Card cohort and return tracking unavailable/);
  assert.match(legacy, /7 days · signup activity unavailable/);
  assert.match(legacy, /Request history unavailable/);
});

test("sibling requests and independent links stay separate from completed consent", () => {
  const text = show({
    status: "ok", needsHelp: [], last7d: {
      cardCohort: {
        starts: 2, parents: 1, passedAndLinked: 0, linkedWithoutCardPass: 1,
        noActiveLink: 0, unknownReturn: 0,
        cancelOrBack: { parents: 1, emailVisible: 1, emailRequested: 1, emailApproved: 1, emailCompleted: 0 },
      },
    },
    attempts: [1, 2].map(approvalId => ({
      username: "parent", approvalId, route: "card", outcome: "expired", connection: "linked_separately",
    })),
  });
  assert.match(text, /Card starts 2 · parents 1/);
  assert.match(text, /approved 1 · completed 0/);
  assert.match(text, /Requests in 14 days \(2\)/);
  assert.equal((text.match(/expired · linked_separately/g) || []).length, 2);
  assert.doesNotMatch(text, /undefined/);
});
