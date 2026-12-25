import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../lib/commands.js";
import { parseAdminOperation } from "../lib/admin.js";
import { formatPreviewGpuResult } from "../lib/admin-preview-gpu.js";

const op = (...args) => parseAdminOperation(parseArgs(["admin", "preview-gpu", ...args]));

test("preview-gpu reads its status and switches only to a known mode and limit", () => {
  assert.equal(op().path, "/cli/admin/preview-gpu/status");
  assert.equal(op("status").mutates, false);
  assert.deepEqual(op("switch", "--mode", "owner").body, { mode: "owner" });
  assert.deepEqual(op("switch", "--mode", "on", "--daily-cents", "100").body, { mode: "on", dailyCents: 100 });
  assert.throws(() => op("switch"), /--mode is on, owner or off/);
  assert.throws(() => op("switch", "--mode", "on", "--daily-cents", "1.5"), /whole number/);
  assert.throws(() => op("restart"), /Usage: lumine admin preview-gpu/);
});

test("preview-gpu results say who it is on for and what is missing", () => {
  const show = (name, data) => formatPreviewGpuResult({ operation: { name }, data }).join("\n");
  assert.match(show("preview-gpu.switch", { mode: "owner", dailyLimitCents: 100 }), /the owner's own Lumine jobs only\), confirmed.*\$1\.00/);
  assert.match(show("preview-gpu.status", { mode: "off", dailyLimitCents: 150, configured: false, ledgerReady: false }), /No RunPod key[\s\S]*spending table/);
  assert.match(show("preview-gpu.status", { mode: "owner", dailyLimitCents: 100, configured: true, ledgerReady: true,
    byDay: [{ day: "2026-12-25", jobs: 1, looks: "3", fallbacks: "0", costUsd: "0.0700", averageStartMs: "16000" }], endReasons: [{ endReason: "finished", jobs: 1 }] }),
  /1 job\(s\), 3 look\(s\).*\$0\.07, start 16 s[\s\S]*finished 1/);
});
