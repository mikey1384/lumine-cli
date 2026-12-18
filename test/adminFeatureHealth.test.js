import assert from "node:assert/strict";
import test from "node:test";
import { adminCommand, parseAdminOperation } from "../lib/admin.js";
import { parseArgs } from "../lib/commands.js";

const options = (...flags) => parseArgs(["admin", "insights", "feature-health", ...flags]);

test("feature health accepts a 1–30 day window and defaults to seven days", () => {
  const op = parseAdminOperation(options());
  assert.equal(op.path, "/cli/admin/insights/feature-health?days=7");
  assert.equal(op.requiresRun, false);
  assert.equal(op.mutates, false);
  for (const days of ["1", "30"]) {
    assert.equal(parseAdminOperation(options("--days", days)).path, `/cli/admin/insights/feature-health?days=${days}`);
  }
  for (const args of [["--days", "0"], ["--days", "31"], ["--days", "1.5"], ["--sample-limit", "25"], ["extra"]]) {
    assert.throws(() => parseAdminOperation(options(...args)));
  }
});

test("feature health prints the API report in admin JSON and text formats", async (t) => {
  const report = {
    window: { days: 7 },
    overallStatus: "red",
    alerts: [{ severity: "red", code: "worker_oom", message: "Validation workers ran out of memory.", value: 2 }],
    liveInvariants: { lumineValidation: { available: false } },
    counters: { available: true, rows: [] },
  };
  let response = report;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { pathname, search } = new URL(url);
    if (pathname === "/cli/session") return Response.json({ scopes: ["build:read"] });
    assert.equal(init.method, "GET");
    assert.equal(pathname + search, "/cli/admin/insights/feature-health?days=7");
    return Response.json(response);
  });
  const output = [];
  t.mock.method(console, "log", (...parts) => output.push(parts.join(" ")));
  const run = (...flags) => adminCommand({
    ...options(...flags),
    apiUrl: "https://fixture.invalid",
    authToken: "fixture-token",
  });
  await run("--json");
  assert.deepEqual(JSON.parse(output.pop()), { ok: true, status: "success", data: report });
  await run();
  assert.match(output.join("\n"), /Feature health over 7d: RED/);
  assert.match(output.join("\n"), /RED worker_oom \(2\)/);
  assert.match(output.join("\n"), /"lumineValidation"/);

  response = { overallStatus: "green" };
  await assert.rejects(run("--json"), { code: "CLI_ADMIN_RECEIPT_INVALID" });
});
