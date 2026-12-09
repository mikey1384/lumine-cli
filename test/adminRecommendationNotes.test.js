import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../lib/commands.js";
import { parseAdminOperation } from "../lib/admin.js";

const operation = (...args) =>
  parseAdminOperation(parseArgs(["admin", "insights", "recommendation-notes", ...args]));

test("recommendation-note insights are a bounded delegated admin read", () => {
  const op = operation("--days", "14", "--sample-limit", "50", "--json");
  assert.equal(op.method, "GET");
  assert.equal(op.requiresRun, false);
  assert.equal(op.path, "/cli/admin/insights/recommendation-notes?days=14&sampleLimit=50");
  assert.equal(operation().path, "/cli/admin/insights/recommendation-notes?days=1&sampleLimit=25");
  for (const args of [["--days", "0"], ["--sample-limit", "51"], ["--sample-limit", "1.5"], ["extra"]]) {
    assert.throws(() => operation(...args));
  }
});
