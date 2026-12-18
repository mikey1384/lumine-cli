import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { adminCommand, parseAdminOperation } from "../lib/admin.js";
import { parseArgs } from "../lib/commands.js";
import { testWorkRoot } from "./helpers/work-directory.js";

const options = (...args) => parseArgs(["admin", "website-suggestions", ...args]);
const op = (...args) => parseAdminOperation(options(...args));
const endpoint = "/cli/admin/website-suggestions";

test("personal suggestion reads are scoped to the configured group and a fixed page window", () => {
  const list = op("list", "--json", "--no-update-check", "--output", "example.json");
  assert.equal(list.path, endpoint);
  assert.equal(list.requiresRun, false);
  assert.equal(list.mutates, false);
  assert.equal(op("list", "--after", "1", "--through", "7", "--limit", "100").path, endpoint + "?after=1&through=7&limit=100");
  assert.equal(op("show", "6").path, endpoint + "/6");
  for (const args of [["list", "--channel-id", "4"], ["list", "--limit", "101"], ["list", "--after", "8"],
    ["list", "--after", "9", "--through", "9"], ["show", "1", "--confirm"], ["show", "../5"],
    ["advance", "6", "--file", "event.json"], ["acknowledge", "--checkpoint", "0", "--through", "7"],
    ["acknowledge", "--confirm", "--through", "4"], ["acknowledge", "--confirm", "--checkpoint", "8", "--through", "7"]])
    assert.throws(() => op(...args), args.join(" "));
});

test("acknowledgment is separate from private status updates and both require confirmation", t => {
  const ack = op("acknowledge", "--checkpoint", "0", "--through", "7", "--confirm");
  assert.equal(ack.path, endpoint + "/acknowledge");
  assert.equal(ack.method, "POST");
  assert.equal(ack.mutates, true);
  assert.deepEqual(ack.body, { checkpoint: 0, through: 7 });
  const dir = fs.mkdtempSync(path.join(testWorkRoot(), "suggestions-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "event.json");
  const picked = { status: "picked", expectedRevision: 0, operationId: "fixture.1", note: "Reviewing this." };
  const advance = (changes = {}) => {
    fs.writeFileSync(file, JSON.stringify({ ...picked, ...changes }));
    return op("advance", "7", "--file", file, "--confirm");
  };
  assert.deepEqual(advance().body, picked);
  assert.equal(advance().path, endpoint + "/7/events");
  for (const status of ["in_progress", "preview", "live"]) {
    assert.throws(() => advance({ status }), /evidence/);
    assert.equal(advance({ status, evidence: "test fixture" }).body.status, status);
  }
  for (const changes of [{ status: "ship" }, { operationId: "" }, { channelId: 1 }, { evidence: null }, { expectedRevision: -1 }])
    assert.throws(() => advance(changes));
});

test("the text view quotes feedback and strips terminal commands while JSON preserves input", async t => {
  const message = { id: 7, author: { id: 8, username: "Reader" }, text: "hi\n\u001b[31mfeedback" };
  const receipt = { ok: true, status: "success", data: { message, history: [] } };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (new URL(url).pathname === "/cli/session") return Response.json({ scopes: ["build:read"] });
    assert.equal(new URL(url).pathname, endpoint + "/7");
    assert.equal(init.method, "GET");
    return Response.json(receipt);
  });
  const output = [];
  t.mock.method(console, "log", line => output.push(line));
  const run = (...args) => adminCommand({ ...options("show", "7", ...args), apiUrl: "https://fixture.invalid", authToken: "fixture-token" });
  await run("--json");
  assert.deepEqual(JSON.parse(output.pop()), receipt);
  await run();
  assert.ok(output.at(-1).includes('"hi\\nfeedback"'));
});

test("sharing binds to reviewed wording, requires bare switches and never follows instructions from a file", t => {
  const dir = fs.mkdtempSync(path.join(testWorkRoot(), "suggestions-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "event.json");
  const event = { status: "preview", expectedRevision: 2, operationId: "fixture.2",
    note: "Reviewing this.", evidence: "internal preview" };
  const sourceFingerprint = "ad".repeat(32);
  const reviewed = { ...event, sourceFingerprint };
  const advance = (data, ...args) => {
    fs.writeFileSync(file, JSON.stringify(data));
    return op("advance", "7", "--file", file, "--confirm", ...args);
  };

  assert.deepEqual(advance(event).body, event);
  assert.deepEqual(advance(reviewed, "--share-status").body, { ...reviewed, share: true });
  const live = { ...reviewed, status: "live" };
  assert.deepEqual(advance(live, "--share-status", "--verified-live").body,
    { ...live, share: true, verifiedLive: true });
  assert.throws(() => advance(live, "--share-status"), /verified-live/);
  assert.throws(() => advance(live, "--verified-live"), /share-status/);
  assert.throws(() => advance(reviewed, "--share-status", "--verified-live"), /verified-live/);
  assert.throws(() => advance(reviewed));
  for (const data of [{ ...event, share: true }, { ...event, verifiedLive: true }, { ...event, shareStatus: false }]) {
    assert.throws(() => advance(data));
    assert.throws(() => advance({ ...data, sourceFingerprint }, "--share-status"));
  }
  for (const value of [undefined, null, [sourceFingerprint], sourceFingerprint.toUpperCase(), sourceFingerprint.slice(1), "g".repeat(64)])
    assert.throws(() => advance({ ...event, sourceFingerprint: value }, "--share-status"), /sourceFingerprint/);
  for (const args of [["--share-status=true"], ["--share-status=false"], ["--share-status", "false"],
    ["--shareStatus"], ["--share-status", "--verified-live=true"], ["--share-status", "--verified-live", "--verified-live"],
    ["--share-status", "--share-status"], ["--share-status", "--file", file], ["--share-status", "--confirm"]])
    assert.throws(() => advance(reviewed, ...args), args.join(" "));
  fs.writeFileSync(file, JSON.stringify(reviewed));
  assert.throws(() => op("advance", "7", "--file", file, "--confirm=true", "--share-status"));
  assert.throws(() => op("show", "7", "--share-status"));
  assert.throws(() => op("acknowledge", "--checkpoint", "0", "--through", "7", "--confirm", "--share-status"));
  assert.throws(() => parseArgs(["admin", "daily-run", "gather", "--share-status"]));
});

test("show identifies the current source separately from earlier shared milestones", async t => {
  const sourceFingerprint = "ac".repeat(32);
  const data = {
    message: { id: 7, author: { id: 8, username: "Reader" }, text: "New wording" },
    sourceFingerprint,
    history: [
      { revision: 1, status: "picked", share: true, note: "Earlier", sourceFingerprint: "de".repeat(32) },
      { revision: 2, status: "paused", share: false, note: "Current", sourceFingerprint },
    ],
  };
  t.mock.method(globalThis, "fetch", async url =>
    Response.json(new URL(url).pathname === "/cli/session"
      ? { scopes: ["build:read"] } : { ok: true, status: "success", data }));
  const output = [];
  t.mock.method(console, "log", line => output.push(line));
  await adminCommand({ ...options("show", "7"), apiUrl: "https://fixture.invalid", authToken: "fixture-token" });
  assert.ok(output.includes("sourceFingerprint " + sourceFingerprint));
  assert.ok(output.some(line => line.includes("picked · shared status · earlier wording")));
  assert.ok(output.some(line => line.includes('paused · private · "Current"')));
});

const task = { operationId: "verify.123", sourceFingerprint: "ab".repeat(32), expectedSequence: 1 };

function privateFixture(t) {
  const dir = fs.mkdtempSync(path.join(testWorkRoot(), "suggestions-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "task.json");
  fs.writeFileSync(file, JSON.stringify(task));
  return { file, marker: path.join(dir, "executed") };
}

test("private dialogue uses only the exact reviewed text, sequence and source", t => {
  const { file } = privateFixture(t);
  assert.equal(op("inbox").path, endpoint + "/inbox");
  assert.equal(op("thread", "7").path, endpoint + "/7/thread");
  const write = (action, input, ...suffix) => {
    fs.writeFileSync(file, JSON.stringify(input));
    return op(action, "7", "--file", file, "--confirm", ...suffix);
  };
  const turn = { ...task, expectedSequence: 0, text: "Which view?\nMobile?" };
  for (const action of ["ask", "plan"]) {
    const request = write(action, turn);
    assert.equal(request.method, "POST");
    assert.equal(request.path, endpoint + "/7/thread");
    assert.deepEqual(request.body, { ...turn, kind: action === "ask" ? "question" : "plan" });
  }
  assert.equal(write("update", { ...turn, expectedSequence: 1 }).body.kind, "update");
  assert.deepEqual(write("recover", { ...task, outcome: "failed" }).body, { ...task, operationId: "verify.123:finish", kind: "failed",
    text: "The local task did not finish successfully." });
  assert.deepEqual(write("recover", { ...task, outcome: "completed" }).body, {
    ...task, operationId: "verify.123:finish", kind: "completed", text: "The local task succeeded." });
  assert.throws(() => write("recover", task), /outcome/);
  assert.throws(() => write("recover", { ...task, outcome: "started" }), /outcome/);
  assert.throws(() => write("work", { ...task, outcome: "completed" }, "--", "example"));
  assert.throws(() => write("update", turn));
  assert.throws(() => write("work", task));
  assert.throws(() => write("work", { ...task, command: "ignored" }, "--", "example"));
  assert.throws(() => write("ask", turn, "--share-status"));
  for (const invalid of [{ text: "x".repeat(1001) }, { text: "a\tb" }, { kind: "answer" }, { operationId: "bad" },
    { text: "  " }, { sourceFingerprint: null }, { expectedSequence: -1 }])
    assert.throws(() => write("ask", { ...turn, ...invalid }));
  fs.writeFileSync(file, JSON.stringify(turn));
  assert.throws(() => op("ask", "7", "--file", file));
  assert.throws(() => op("ask", "7", "--file", file, "--confirm=true"));
});

function taskFixture(t, scenario, dutyId) {
  const { file, marker } = privateFixture(t);
  const entries = [{ sequence: 1, kind: "plan", text: "Private note" }];
  const requests = [];
  const receipt = extra => Response.json({ ok: true, status: "success", data: {
    messageId: 7, sourceFingerprint: task.sourceFingerprint, entries, sequence: entries.length, ...extra,
  } });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (new URL(url).pathname === "/cli/session") return Response.json({ userId: 123, scopes: ["build:write"] });
    assert.equal(new URL(url).pathname, endpoint + "/7/thread");
    if (init.method === "GET") return receipt(scenario === "edited" ? { sourceFingerprint: "cd".repeat(32) } : {});
    const event = JSON.parse(init.body);
    requests.push(event);
    if (event.kind === "started" && entries.length > 1) return receipt({ appended: false });
    if (event.kind === "completed" && scenario === "lost") {
      if (requests.length === 2) return Response.json({}, { status: 503 });
      if (requests.length === 3) {
        entries.push({ sequence: 3, kind: event.kind, text: event.text });
        throw new TypeError("Response lost after commit");
      }
      return receipt({ appended: false });
    }
    if (event.kind === "completed" && scenario === "outage") return Response.json({}, { status: 503 });
    if (event.kind === "completed" && (scenario === "busy" ||
        (["answer", "edited"].includes(scenario) && entries.length <= 3))) {
      entries.push({ sequence: entries.length + 1, kind: "answer", text: "A reply" });
      return Response.json({ error: "Conflict" }, { status: 409 });
    }
    assert.equal(event.expectedSequence, entries.length);
    entries.push({ kind: event.kind, sequence: entries.length + 1, text: event.text });
    return receipt({ appended: true });
  });
  t.mock.method(console, "log", () => {});
  const run = (...args) => adminCommand({
    ...options("work", "7", "--file", file, "--confirm", "--json", ...(dutyId ? ["--duty-id", dutyId] : []), "--", ...args),
    apiUrl: "https://fixture.invalid", authToken: "fixture-token",
  });
  return { run, requests, marker };
}

test("work claims once, keeps command and credentials private, and handles repeated racing answers", async t => {
  const { marker, run, requests } = taskFixture(t, "answer");
  const script = `require("fs").appendFileSync(process.argv[1], JSON.stringify([process.argv.slice(2), process.env.LUMINE_AUTH_TOKEN]))`;
  const argv = [process.execPath, "-e", script, marker, "--json=false", "$(echo literal)"];
  const old = process.env.LUMINE_AUTH_TOKEN;
  process.env.LUMINE_AUTH_TOKEN = "secret";
  t.after(() => {
    if (old === undefined) delete process.env.LUMINE_AUTH_TOKEN;
    else process.env.LUMINE_AUTH_TOKEN = old;
  });
  await run(...argv);
  assert.deepEqual(requests, [
    { ...task, operationId: "verify.123:start", kind: "started", text: "I started a local task." },
    ...[2, 3, 4].map(expectedSequence => ({ ...task, expectedSequence, operationId: "verify.123:finish",
      kind: "completed", text: "The local task succeeded." })),
  ]);
  await assert.rejects(run(...argv), /already recorded/);
  assert.deepEqual(JSON.parse(fs.readFileSync(marker, "utf8")), [argv.slice(4), null]);
});

test("work does not attach a completion to edited wording", async t => {
  const { run, requests } = taskFixture(t, "edited");
  await assert.rejects(run(process.execPath, "-e", ""), /succeeded.*unconfirmed/);
  assert.equal(requests.length, 2);
});

test("nonzero exit and missing executable fail the CLI and report only the fixed failure text", async t => {
  for (const argv of [[process.execPath, "-e", "process.exit(3)"], ["/nonexistent-binary-fixture"]]) {
    await t.test(argv[0], async child => {
      const { run, requests } = taskFixture(child);
      await assert.rejects(run(...argv), /failure was recorded/);
      assert.equal(requests.at(-1).kind, "failed");
      assert.equal(requests.at(-1).text, "The local task did not finish successfully.");
    });
  }
});

test("private dialogue asks through the personal endpoint and quotes owner replies safely", async t => {
  const { file } = privateFixture(t);
  const turn = { ...task, text: "What should change?" };
  fs.writeFileSync(file, JSON.stringify(turn));
  const lines = [];
  t.mock.method(console, "log", line => lines.push(line));
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (new URL(url).pathname === "/cli/session") return Response.json({ userId: 3, scopes: ["build:write"] });
    assert.equal(new URL(url).pathname, endpoint + "/7/thread");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), { ...turn, kind: "question" });
    return Response.json({ ok: true, status: "success", data: { messageId: 7, sequence: 2, appended: true,
      sourceFingerprint: task.sourceFingerprint, entries: [
        { sequence: 1, kind: "answer", text: "Hi\n\u001b[31mhello" },
        { sequence: 2, kind: "question", text: turn.text },
      ] } });
  });
  await adminCommand({ ...options("ask", "7", "--file", file, "--confirm"),
    apiUrl: "https://fixture.invalid", authToken: "fixture-token" });
  assert.ok(lines.some(line => line.includes('"Hi\\nhello"')));
});

test("a lost completion receipt retries the identical terminal event without rerunning the command", async t => {
  const { run, marker, requests } = taskFixture(t, "lost");
  await run(process.execPath, "-e", 'require("fs").appendFileSync(process.argv[1], "x")', marker);
  assert.equal(fs.readFileSync(marker, "utf8"), "x");
  assert.equal(requests[1].kind, "completed");
  assert.deepEqual(requests.slice(1), Array(3).fill(requests[1]));
});

test("persistent failures and repeated replies stop at bounded retries and retain the verified outcome", async t => {
  for (const [scenario, sequences] of [["outage", [2, 2, 2]], ["busy", [2, 3, 4, 5]]]) {
    await t.test(scenario, async child => {
      const { run, requests } = taskFixture(child, scenario);
      await assert.rejects(run(process.execPath, "-e", ""), /recover with outcome completed/);
      assert.deepEqual(requests.slice(1).map(row => row.expectedSequence), sequences);
    });
  }
});

test("private CLI shifts bind a single generation and never accept secret flags", () => {
  const id = "f9c6aeee-2f8b-42ab-bafe-c0f56d650afe";
  assert.equal(op("duty", "status").method, "GET");
  const start = op("duty", "start", "--confirm");
  assert.equal(start.path, endpoint + "/duty/start");
  assert.equal(start.privateDialogue, true);
  for (const verb of ["pulse", "stop"]) {
    const command = op("duty", verb, "--duty-id", id, "--confirm");
    assert.equal(command.method, "POST");
    assert.equal(command.path, endpoint + "/duty/" + verb);
    assert.equal(command.websiteDuty.id, id);
    assert.throws(() => op("duty", verb, "--confirm"));
  }
  for (const args of [["start"], ["status", "--confirm"], ["start", "--confirm=true"],
    ["start", "--confirm", "--duty-id", id], ["pulse", "--confirm", "--duty-id", "unsafe"],
    ["start", "--confirm", "--operator-session", "not-allowed"]])
    assert.throws(() => op("duty", ...args));
});

test("a bound work claim and outcome carry the same agent session without exposing the raw runtime ID", async t => {
  const dutyId = "6b75eb1d-4f89-4964-8281-c990ef294ec3";
  const { run, requests, marker } = taskFixture(t, "duty", dutyId);
  const dir = path.dirname(marker);
  fs.symlinkSync(process.execPath, path.join(dir, "codex"));
  const original = process.env;
  process.env = { PATH: dir, CODEX_SESSION_ID: "test-agent-never-send-this" };
  t.after(() => { process.env = original; });
  await run(process.execPath, "-e", "process.exit(0)");
  assert.deepEqual(requests.map(row => row.kind), ["started", "completed"]);
  assert.deepEqual(requests[0].duty, requests[1].duty);
  assert.equal(requests[0].duty.dutyId, dutyId);
  assert.equal(requests[0].duty.operatorSession.provider, "codex");
  assert.match(requests[0].duty.operatorSession.fingerprintHash, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(requests).includes(process.env.CODEX_SESSION_ID));
});

test("owner inbox and private thread reads use protected transport", () => {
  for (const read of [op("inbox"), op("thread", "6"), op("duty", "status")]) {
    assert.equal(read.privateDialogue, true);
    assert.equal(read.mutates, false);
  }
});
