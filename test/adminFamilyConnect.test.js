import assert from "node:assert/strict";
import test from "node:test";
import { buildFamiliesOperation, formatFamiliesResult } from "../lib/admin-families.js";

test("connecting names one parent, one child and why", () => {
  const op = buildFamiliesOperation({ action: "connect", target: "5", options: { familyChild: "9", adminReason: "asked by email" } });
  assert.deepEqual([op.path, op.body, op.mutates], ["/cli/admin/families/5/connect", { childUserId: 9, reason: "asked by email" }, true]);
  assert.throws(() => buildFamiliesOperation({ action: "connect", target: "5", options: { familyChild: "9" } }));
  assert.match(formatFamiliesResult({ operation: op, data: { parentUserId: 5, childUserId: 9, state: "child", changed: true } })[0], /asked first/);
});
