import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { formatReflectionMemoryResult } from "../lib/admin-reflection-memory.js";
import { receiptToKeep } from "../lib/admin-receipts.js";
import { parseAdminOperation } from "../lib/admin.js";
import { parseArgs } from "../lib/commands.js";

const op = (...args) => parseAdminOperation(parseArgs(["admin", "reflection-memory", ...args]));

test("pull goes only to a file; save checks unless --confirm", () => {
  assert.deepEqual(
    [op("pull", "--output", "x.json").path, op("pull", "--output", "x.json").requiresRun],
    ["/cli/admin/reflection-memory/pending", false],
  );
  assert.throws(() => op("pull"), /--output/);
  assert.throws(() => op("pull", "--output", "x.json", "--json"), /without --json/);
  const dir = mkdtempSync(path.join(tmpdir(), "reflection-memory-"));
  try {
    const file = path.join(dir, "updates.json");
    writeFileSync(file, JSON.stringify({ updates: [{ userId: 1 }] }));
    const check = op("save", "--file", file);
    assert.deepEqual([check.body.dryRun, check.mutates], [true, false]);
    const save = op("save", "--file", file, "--confirm");
    assert.deepEqual([save.body.dryRun, save.mutates], [false, true]);
    assert.throws(() => op("save", "--file", file, "--confirm", "--dry-run"), /not both/);
    writeFileSync(file, "[]");
    assert.throws(() => op("save", "--file", file), /1 to 40 updates/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rejections say what to fix, and the kept receipt has no memory key", () => {
  const data = {
    dryRun: false,
    results: [
      { userId: 7, status: "saved", revision: 3, answers: 2 },
      { userId: 8, status: "rejected", code: "Invalid memory entry", key: "friend-robin", fix: "Check kind." },
    ],
  };
  const operation = { name: "reflection-memory.save" };
  const text = formatReflectionMemoryResult({ operation, data }).join("\n");
  assert.match(text, /Saved 1 of 2[\s\S]*REJECTED #8: Invalid memory entry \(key "friend-robin"\)\. Check kind\./);
  assert.ok(!JSON.stringify(receiptToKeep(operation, { ok: true, status: "success", data })).includes("robin"));
});
