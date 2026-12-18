import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { dailyRunGather, runAdmin } from "../lib/admin-daily.js";
import { summarizeDailyProgress } from "../lib/admin-duties.js";
import { testWorkRoot } from "./helpers/work-directory.js";

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(testWorkRoot(), "build-review-gather-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const page = (items = [], nextCursor = null) => ({ filter: "pending", items, nextCursor });
const read = (dir, file) => JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));

function runner(reviewPage, suggestions = () => ({ channelId: 106, checkpoint: 1, through: 1, nextAfter: null, messages: [] }), inbox = () => ({ items: [], truncated: false })) {
  const calls = [];
  return {
    calls,
    run(args, { outputFile, retryRead }) {
      calls.push(args);
      assert.equal(retryRead, true);
      const data = args[0] === "review" ? reviewPage(args)
        : args[0] === "website-suggestions" ? args[1] === "inbox" ? inbox() : suggestions(args)
        : args[0] === "bot-output" ? { chatMessages: [], comments: [], pagination: { exhausted: true } }
        : args[0] === "arena" && args[1] === "paper-queue" ? { demandBasis: "waiting-published-papers-v1", entries: [], nextCursor: null }
        : args[0] === "arena" && args[1] === "today-queue" ? { members: [], nextCursor: null }
        : args[0] === "reward-diagnostics" ? { coverage: "best_effort", since: Number(args[args.indexOf("--until") + 1]) - 86400, until: Number(args[args.indexOf("--until") + 1]), events: [], nextCursor: null }
        : args[0] === "owner-trace" ? { since: Number(args[args.indexOf("--since") + 1]), until: Number(args[args.indexOf("--until") + 1]), events: [], nextCursor: null, truncated: false }
        : args[0] === "jev-routing" ? { collectionWindow: { since: Number(args[args.indexOf("--since") + 1]), until: Number(args[args.indexOf("--until") + 1]), includeSynthetic: false }, items: [], nextCursor: null, after: null, hasMore: false, coverage: { scope: "page", status: "exhausted" } }
        : args[0] === "app-host" && args[1] === "domain-orders" ? { open: true, count: 0, orders: [] }
        : args[0] === "app-host" && args[1] === "traffic" ? { mode: "fleet", days: 7, startDay: "2026-11-27", endDay: "2026-12-03", surface: "all", totals: { visits: 0, uniqueVisitors: 0, twinkleWebViews: 0, audience: { ownerVisits: 0, botHits: 0 }, engagement: { engagedVisits: 0, engagementRate: 0, avgActiveSeconds: 0 }, funnel: { twinkleSignups: 0, signinTwinkleCompleted: 0, appAccountSignups: 0, twinkleLinks: 0 } }, recent24h: { visits: 0, uniqueVisitors: 0 }, sites: [], topReferrers: [], topCountries: [], alerts: [] }
        : { events: [], truncated: false };
      if (data instanceof Error) {
        // Failed children may leave an earlier successful receipt in place.
        return { ok: false, attempts: 1, durationMs: 1, json: { error: { code: data.message } } };
      }
      const json = { ok: true, status: "ok", data };
      fs.writeFileSync(outputFile, JSON.stringify(json));
      return { ok: true, attempts: 1, durationMs: 1, json };
    },
  };
}

test("gather exhausts one unified pending queue for all Build types without a rewards-only duplicate", async (t) => {
  const dir = fixture(t);
  const items = ["rewards", "project-limit", "storage-limit", "cardcraft", "soundtrack"]
    .map((type, id) => ({ type, id: id + 1 }));
  const stub = runner(args => args.includes("--cursor") ? page(items.slice(3)) : page(items.slice(0, 3), "1700000000.2.3"));
  const result = await dailyRunGather({ adminOutputDir: dir }, stub);
  assert.equal(result.ok, true);
  assert.deepEqual(result.data.buildReviews, { complete: true, pages: 2, items: 5 });
  assert.deepEqual(stub.calls.filter(args => args[0] === "review"), [
    ["review", "list", "--status", "pending"],
    ["review", "list", "--status", "pending", "--cursor", "1700000000.2.3"],
  ]);
  assert.deepEqual(stub.calls.filter(args => args[0] === "website-agent"), [["website-agent", "abilities", "--days", "1"]]);
  assert.ok(!stub.calls.some(args => args[0] === "reward-review"));
  assert.ok(stub.calls.some(args => args[0] === "approvals")); // Different management queue stays.
  const sources = read(dir, "review-state.json").sources.filter(source => source.file.startsWith("build-reviews-"));
  assert.equal(sources.length, 2);
  assert.ok(sources.every(source => source.fetched && source.sha256 && !source.read));
  assert.deepEqual(read(dir, "build-reviews-2.json").data.items, items.slice(3));
});

test("gather identifies waiting exam members before generic inventory and follows empty pages with a cursor", async (t) => {
  const dir = fixture(t);
  const stub = runner(() => page());
  const base = stub.run;
  stub.run = (args, options) => {
    if (args[0] !== "arena" || args[1] !== "paper-queue") return base(args, options);
    stub.calls.push(args);
    const first = args[args.indexOf("--cursor") + 1] === "0";
    const json = { ok: true, data: { demandBasis: "waiting-published-papers-v1", entries: first ? [] : [{ userId: 42 }], nextCursor: first ? 40 : null } };
    fs.writeFileSync(options.outputFile, JSON.stringify(json));
    return { ok: true, json, attempts: 1, durationMs: 1 };
  };
  const result = await dailyRunGather({ adminOutputDir: dir }, stub);
  assert.equal(result.ok, true);
  assert.deepEqual(result.data.paperQueue, { complete: true, pages: 2, waitingTracks: 1, demandBases: ["waiting-published-papers-v1"] });
  assert.ok(stub.calls.findIndex(args => args[1] === "paper-queue") < stub.calls.findIndex(args => args[0] === "math-lab"));
});

test("gather accepts clear-gated Arena pages and preserves each received basis during rollout", async (t) => {
  for (const bases of [["cleared-exhausted-papers-v2", "cleared-exhausted-papers-v2"], ["waiting-published-papers-v1", "cleared-exhausted-papers-v2"]]) {
    const dir = fixture(t);
    const stub = runner(() => page());
    const base = stub.run;
    stub.run = (args, options) => {
      if (args[0] !== "arena" || args[1] !== "paper-queue") return base(args, options);
      const first = args[args.indexOf("--cursor") + 1] === "0";
      const json = { ok: true, data: { demandBasis: bases[first ? 0 : 1], entries: [], nextCursor: first ? 40 : null } };
      fs.writeFileSync(options.outputFile, JSON.stringify(json));
      return { ok: true, json, attempts: 1, durationMs: 1 };
    };
    const result = await dailyRunGather({ adminOutputDir: dir }, stub);
    assert.equal(result.ok, true);
    assert.deepEqual(result.data.paperQueue, { complete: true, pages: 2, waitingTracks: 0, demandBases: [...new Set(bases)] });
  }
});

test("an explicitly exhausted empty queue replaces old page duties but preserves their files", async (t) => {
  const dir = fixture(t);
  const oldFiles = ["rr-pending.json", "build-reviews-2.json", "arena-today-queue-2.json", "bot-output-2.json", "manual-evidence.json"];
  for (const file of oldFiles) fs.writeFileSync(path.join(dir, file), "{}");
  fs.writeFileSync(path.join(dir, "review-state.json"), JSON.stringify({
    protocol: 1, sources: oldFiles.map(file => ({ file, fetched: true, read: true })),
  }));
  const result = await dailyRunGather({ adminOutputDir: dir }, runner(() => page()));
  assert.equal(result.ok, true);
  assert.deepEqual(result.data.buildReviews, { complete: true, pages: 1, items: 0 });
  const sources = read(dir, "review-state.json").sources;
  assert.ok(!sources.some(source => oldFiles.slice(0, -1).includes(source.file)));
  assert.deepEqual(result.data.personalQueue, { complete: true, pages: 1, members: 0 });
  assert.equal(sources.find(source => source.file === "manual-evidence.json").retained, true);
  assert.ok(oldFiles.every(file => fs.existsSync(path.join(dir, file))));
});

test("a failed later page cannot reuse a previous success or stop unrelated daily collection", async (t) => {
  const dir = fixture(t);
  await dailyRunGather({ adminOutputDir: dir }, runner(args => args.includes("--cursor") ? page([{ id: 2 }]) : page([{ id: 1 }], "100")));
  const stub = runner(args => args.includes("--cursor") ? new Error("unavailable") : page([{ id: 1 }], "100"));
  const result = await dailyRunGather({ adminOutputDir: dir }, stub);
  assert.equal(result.status, "partial_failure");
  assert.deepEqual(result.data.buildReviews, { complete: false, pages: 2, items: 1 });
  assert.deepEqual(result.data.failed, ["build-reviews-page-2"]);
  const source = read(dir, "review-state.json").sources.find(s => s.file === "build-reviews-2.json");
  assert.equal(source.fetched, false);
  assert.equal(source.read, false);
  assert.equal(source.sha256, undefined);
  assert.equal(read(dir, "build-reviews-2.json").ok, true); // Old bytes are not proof of success.
  assert.ok(stub.calls.some(args => args[0] === "bot-output"));
});

test("missing or malformed page data never becomes a healthy empty queue", async (t) => {
  for (const data of [undefined, {}, { ...page(), items: null }, { ...page(), nextCursor: undefined },
    { ...page(), nextCursor: "" }, { ...page(), nextCursor: "invalid" }, { ...page(), filter: "queue" }]) {
    const dir = fixture(t);
    const result = await dailyRunGather({ adminOutputDir: dir }, runner(() => data));
    assert.equal(result.status, "partial_failure");
    assert.equal(result.data.buildReviews.complete, false);
    assert.deepEqual(result.data.failed, ["build-reviews-page-1"]);
    assert.equal(read(dir, "review-state.json").sources.find(s => s.file === "build-reviews-1.json").fetched, false);
  }
});

test("repeated and cyclic cursors stop with an explicit coverage failure", async (t) => {
  for (const cursors of [["100", "100"], ["100", "90", "100"]]) {
    const dir = fixture(t);
    let index = 0;
    const result = await dailyRunGather({ adminOutputDir: dir }, runner(() => page([], cursors[index++])));
    assert.equal(index, cursors.length);
    assert.equal(result.status, "partial_failure");
    assert.equal(result.data.buildReviews.complete, false);
    assert.match(result.data.steps.find(s => s.name === "build-reviews-pagination").error, /repeated/);
    const state = read(dir, "review-state.json");
    const progress = summarizeDailyProgress(dir, { ...state, requiredDuties: [] }, {
      protocol: 1,
      reading: state.sources.map(source => ({ ...source, complete: true, readAt: new Date().toISOString() })),
    });
    assert.equal(progress.reading.pending.length, 0);
    assert.deepEqual(progress.collectionFailures, ["build-reviews-pagination"]);
    assert.equal(progress.complete, false); // Reading the available pages cannot exhaust the missing queue.
    await dailyRunGather({ adminOutputDir: dir }, runner(() => page()));
    assert.deepEqual(read(dir, "review-state.json").collectionFailures, []);
  }
});

test("an endless changing cursor is bounded and never reported as exhausted", async (t) => {
  let cursor = 1000;
  const result = await dailyRunGather({ adminOutputDir: fixture(t) }, runner(() => page([], String(cursor--))));
  assert.equal(result.data.buildReviews.pages, 100);
  assert.equal(result.data.buildReviews.complete, false);
  assert.equal(result.status, "partial_failure");
  assert.match(result.data.steps.find(s => s.name === "build-reviews-pagination").error, /100-page limit/);
});

test("unconfirmed review reads retry once; review mutations never auto-retry", () => {
  for (const command of ["list", "approve", "reject", "revoke", "propose"]) {
    let calls = 0;
    const result = runAdmin(["review", command], {
      retryRead: true,
      spawnImpl: () => {
        calls++;
        return { status: 0, stdout: calls === 1 ? "" : JSON.stringify({ ok: true, status: "ok", data: page() }) };
      },
    });
    assert.equal(calls, command === "list" ? 2 : 1);
    assert.equal(result.ok, command === "list");
  }
});

test("an unavailable spending receipt stays incomplete until a fresh read succeeds", async t => {
  const dir = fixture(t);
  const first = runner(() => page());
  const base = first.run;
  first.run = (args, options) => args[0] === "spending"
    ? { ok: false, attempts: 1, json: { status: "partial", data: { spending: { complete: false } } } }
    : base(args, options);
  const result = await dailyRunGather({ adminOutputDir: dir }, first);
  assert.ok(result.data.failed.includes("spending"));
  const second = runner(() => page());
  const resumed = await dailyRunGather({ adminOutputDir: dir, adminResume: true }, second);
  assert.ok(second.calls.some(args => args[0] === "spending"));
  assert.ok(!resumed.data.failed.includes("spending"));
});

test("priority collection defers evidence honestly; resume reuses verified receipts without acknowledging reading", async (t) => {
  const dir = fixture(t);
  const first = runner(() => page());
  const result = await dailyRunGather({ adminOutputDir: dir, adminPhase: "priority" }, first);
  assert.equal(result.status, "deferred");
  assert.equal(result.data.failed.length, 0);
  assert.ok(result.data.deferred.some(s => s.name === "bot-output-page-1"));
  assert.ok(!first.calls.some(args => args[0] === "spending"));
  assert.ok(!first.calls.some(args => args[0] === "bot-output"));
  assert.ok(!first.calls.some(args => args[0] === "jev-routing"));
  assert.ok(first.calls.some(args => args[0] === "arena" && args[1] === "today-queue"));
  assert.ok(first.calls.some(args => args[0] === "nonogram"));
  const second = runner(() => page());
  const resumed = await dailyRunGather({ adminOutputDir: dir, adminPhase: "evidence", adminResume: true }, second);
  assert.equal(resumed.status, "success");
  assert.ok(!second.calls.some(args => args[0] === "energy-budget"));
  assert.deepEqual(second.calls.filter(args => args[0] === "spending"), [["spending"]]);
  assert.ok(read(dir, "review-state.json").sources.some(s => s.file === "spending.json" && s.fetched));
  assert.ok(second.calls.some(args => args[0] === "bot-output"));
  assert.ok(second.calls.some(args => args[0] === "jev-routing"));
  assert.equal(resumed.data.collection.id, result.data.collection.id);
  const energy = resumed.data.steps.find(s => s.name === "energy-budget");
  assert.equal(energy.reused, true);
  assert.equal(energy.capturedAt, result.data.steps.find(s => s.name === "energy-budget").capturedAt);
  assert.ok(read(dir, "review-state.json").sources.every(s => !s.read));
});

test("bounded interruption resumes from persisted receipts, and modified or failed receipts are fetched again", async (t) => {
  const dir = fixture(t);
  const result = await dailyRunGather({ adminOutputDir: dir, adminMaxSteps: 2 }, runner(() => page()));
  assert.equal(result.status, "deferred");
  assert.equal(result.data.steps.filter(s => s.capturedAt).length, 2);
  fs.writeFileSync(path.join(dir, "energy-budget.json"), JSON.stringify({ ok: true, status: "ok", data: { wrong: true } }));
  const second = runner(() => page());
  const resumed = await dailyRunGather({ adminOutputDir: dir, adminResume: true }, second);
  assert.equal(resumed.status, "success");
  assert.ok(second.calls.some(args => args[0] === "energy-budget"));
  assert.ok(!second.calls.some(args => args[0] === "news"));
  const progress = summarizeDailyProgress(dir, read(dir, "review-state.json"), {});
  assert.equal(progress.complete, false);
  assert.ok(progress.reading.pending.length > 0);
});

test("closed UTC cost-day validation distinguishes run dates, rejects impossible dates and binds resumes", async (t) => {
  const now = () => Date.parse("2026-10-27T12:00:00Z");
  for (const date of ["2026-10-27", "2026-10-28", "2026-02-30", "2026-1-2"]) {
    const stub = runner(() => page());
    await assert.rejects(dailyRunGather({ adminOutputDir: fixture(t), adminCostDate: date }, { ...stub, now }), /completed UTC day/);
    assert.equal(stub.calls.length, 0);
  }
  const dir = fixture(t);
  const stub = runner(() => page());
  const result = await dailyRunGather({ adminOutputDir: dir, adminDate: "2026-10-26" }, { ...stub, now });
  assert.equal(result.data.costDateUtc, "2026-10-26");
  assert.match(result.data.collection.warnings[0], /legacy alias/);
  assert.ok(stub.calls.some(args => args[0] === "ai-costs" && args[2] === "2026-10-26"));
  await assert.rejects(dailyRunGather({ adminOutputDir: dir, adminResume: true, adminCostDate: "2026-10-25" }, { ...stub, now }), /different cost day/);
});

test("time budget leaves an explicit continuation instead of launching more child commands", async (t) => {
  let elapsed = 0;
  const stub = runner(() => page());
  const result = await dailyRunGather({ adminOutputDir: fixture(t), adminMaxSeconds: 1 }, {
    clock: () => elapsed,
    run(args, opts) { assert.ok(opts.timeoutMs <= 1000); const r = stub.run(args, opts); elapsed += 1000; return r; },
  });
  assert.equal(stub.calls.length, 1);
  assert.equal(result.status, "deferred");
  assert.ok(result.data.deferred.every(s => s.reason === "time-budget"));
});

test("a resumable page boundary follows the saved cursor, while semantic failures must be fetched again", async (t) => {
  const dir = fixture(t);
  let pageReads = 0;
  const first = runner(args => { pageReads++; return args.includes("--cursor") ? page([{ id: 2 }]) : page([{ id: 1 }], "100"); });
  // Stop immediately after the first review page; do not depend on the plan's length.
  let elapsed = 0;
  await dailyRunGather({ adminOutputDir: dir, adminMaxSeconds: 1 }, {
    clock: () => elapsed,
    run(args, opts) { const r = first.run(args, opts); if (args[0] === "review") elapsed = 1000; return r; },
  });
  assert.equal(pageReads, 1);
  const second = runner(args => { assert.ok(args.includes("--cursor")); return {}; });
  const failed = await dailyRunGather({ adminOutputDir: dir, adminResume: true }, second);
  assert.equal(failed.status, "partial_failure");
  assert.equal(read(dir, "gather-checkpoint.json").entries["build-reviews-page-2"].ok, false);
  const third = runner(args => { assert.ok(args.includes("--cursor")); return page([{ id: 2 }]); });
  const finished = await dailyRunGather({ adminOutputDir: dir, adminResume: true }, third);
  assert.equal(finished.status, "success");
  assert.deepEqual(finished.data.buildReviews, { complete: true, pages: 2, items: 2 });
  assert.equal(third.calls.length, 1);
});

test("gather writes domain-orders.json and the 'Domain purchases still open' report section", async (t) => {
  const dir = fixture(t);
  const openOrders = [
    {
      id: 41,
      domain: "kidspace.com",
      stage: "one_step_left",
      waitingOn: "parent",
      since: 1796000000,
      verification: { state: "pending", verifyBy: 1797200000, daysLeft: 10, remindersSent: 1 },
      stuck: false,
    },
    {
      id: 42,
      domain: "stucksite.com",
      stage: "setting_up",
      waitingOn: "system",
      since: 1795950000,
      verification: { state: "unknown", verifyBy: null, daysLeft: null, remindersSent: 0 },
      stuck: true,
    },
  ];
  const stub = runner(() => page());
  const base = stub.run;
  stub.run = (args, opts) => {
    if (args[0] === "app-host" && args[1] === "domain-orders") {
      stub.calls.push(args);
      const json = { ok: true, status: "ok", data: { open: true, count: openOrders.length, orders: openOrders } };
      fs.writeFileSync(opts.outputFile, JSON.stringify(json));
      return { ok: true, attempts: 1, durationMs: 1, json };
    }
    return base(args, opts);
  };

  const result = await dailyRunGather({ adminOutputDir: dir }, stub);
  assert.equal(result.ok, true);
  assert.ok(stub.calls.some((args) => args[0] === "app-host" && args[1] === "domain-orders"));
  assert.equal(result.data.domainOrders.complete, true);
  assert.equal(result.data.domainOrders.count, 2);
  assert.equal(result.data.domainOrders.stuckCount, 1);
  assert.equal(result.data.domainOrders.reportFile, path.join(dir, "domain-orders-summary.md"));

  const savedJson = read(dir, "domain-orders.json");
  assert.equal(savedJson.data.count, 2);
  assert.equal(savedJson.data.orders.length, 2);

  const reportMd = fs.readFileSync(path.join(dir, "domain-orders-summary.md"), "utf8");
  assert.match(reportMd, /^## Domain purchases still open\n\nCount: 2\n/);
  assert.match(reportMd, /- kidspace\.com · one_step_left · waiting on parent · since .* · verify pending \(10d left\)\n/);
  assert.match(reportMd, /- stucksite\.com · setting_up · waiting on system · since .* · verify unknown · STUCK\n/);
  assert.equal(result.data.domainOrders.section, reportMd);

  const source = read(dir, "review-state.json").sources.find((s) => s.file === "domain-orders.json");
  assert.ok(source);
  assert.equal(source.fetched, true);
  assert.ok(source.sha256);
});

test("domain-orders runs in priority phase, reuses cached receipt on resume, retries transient reads, and flags failures honestly", async (t) => {
  // Transient read retry for app-host domain-orders
  let calls = 0;
  const retried = runAdmin(["app-host", "domain-orders"], {
    retryRead: true,
    spawnImpl: () => {
      calls++;
      return {
        status: 0,
        stdout: calls === 1 ? "" : JSON.stringify({ ok: true, status: "ok", data: { open: true, count: 0, orders: [] } }),
      };
    },
  });
  assert.equal(calls, 2);
  assert.equal(retried.ok, true);

  // Priority phase collects domain-orders; evidence resume reuses it without re-calling.
  const dir = fixture(t);
  const first = runner(() => page());
  const prio = await dailyRunGather({ adminOutputDir: dir, adminPhase: "priority" }, first);
  assert.equal(prio.status, "deferred");
  assert.ok(first.calls.some((args) => args[0] === "app-host" && args[1] === "domain-orders"));
  assert.equal(prio.data.domainOrders.complete, true);

  const second = runner(() => page());
  const resumed = await dailyRunGather({ adminOutputDir: dir, adminPhase: "evidence", adminResume: true }, second);
  assert.equal(resumed.status, "success");
  assert.ok(!second.calls.some((args) => args[0] === "app-host" && args[1] === "domain-orders"));
  assert.equal(resumed.data.domainOrders.complete, true);
  assert.equal(resumed.data.steps.find((s) => s.name === "domain-orders").reused, true);

  // Failure and malformed payload never fabricate 0 open orders.
  for (const mode of ["error", "malformed"]) {
    const failDir = fixture(t);
    const stub = runner(() => page());
    const base = stub.run;
    stub.run = (args, opts) => {
      if (args[0] === "app-host" && args[1] === "domain-orders") {
        stub.calls.push(args);
        if (mode === "error") {
          return { ok: false, attempts: 1, durationMs: 1, json: { error: { code: "API_DOWN", message: "service unavailable" } } };
        }
        const json = { ok: true, status: "ok", data: { unexpected: true } };
        fs.writeFileSync(opts.outputFile, JSON.stringify(json));
        return { ok: true, attempts: 1, durationMs: 1, json };
      }
      return base(args, opts);
    };
    const res = await dailyRunGather({ adminOutputDir: failDir }, stub);
    assert.equal(res.status, "partial_failure");
    assert.ok(res.data.failed.includes("domain-orders"));
    assert.equal(res.data.domainOrders.complete, false);
    assert.equal(res.data.domainOrders.count, null);
    const md = fs.readFileSync(path.join(failDir, "domain-orders-summary.md"), "utf8");
    assert.match(md, /## Domain purchases still open/);
    assert.match(md, /Unavailable/);
    assert.match(md, /Do not treat as 0 open domain purchases/);
  }
});

test("gather rejects pre-upgrade domain-orders responses and tolerates null count or non-numeric since", async (t) => {
  const preUpgradePayloads = [
    { count: 0, orders: [] },
    { open: false, count: 0, orders: [] },
    { open: true, count: 1, orders: [{ id: 1, domain: "legacy.com", status: "registered" }] },
    {
      open: true,
      count: 1,
      orders: [{ id: 1, domain: "legacy.com", stage: "setting_up", stuck: false, verification: null }],
    },
  ];
  for (const payload of preUpgradePayloads) {
    const failDir = fixture(t);
    const stub = runner(() => page());
    const base = stub.run;
    stub.run = (args, opts) => {
      if (args[0] === "app-host" && args[1] === "domain-orders") {
        stub.calls.push(args);
        const json = { ok: true, status: "ok", data: payload };
        fs.writeFileSync(opts.outputFile, JSON.stringify(json));
        return { ok: true, attempts: 1, durationMs: 1, json };
      }
      return base(args, opts);
    };
    const res = await dailyRunGather({ adminOutputDir: failDir }, stub);
    assert.equal(res.status, "partial_failure");
    assert.ok(res.data.failed.includes("domain-orders"));
    assert.equal(res.data.domainOrders.complete, false);
    assert.equal(res.data.domainOrders.count, null);
    assert.equal(res.data.domainOrders.stuckCount, null);
    const md = fs.readFileSync(path.join(failDir, "domain-orders-summary.md"), "utf8");
    assert.match(md, /Unavailable \(invalid domain-orders response\)\. Do not treat as 0 open domain purchases\./);
  }

  // Valid projected payload with count: null and non-numeric / out-of-range since does not coerce to 0 or crash gather.
  const okDir = fixture(t);
  const orders = [
    {
      id: 51,
      domain: "iso-since.com",
      stage: "one_step_left",
      waitingOn: "parent",
      since: "2026-12-01T00:00:00Z",
      verification: { state: "pending", verifyBy: 1797200000, daysLeft: 9, remindersSent: 1 },
      stuck: false,
    },
    {
      id: 52,
      domain: "huge-since.com",
      stage: "setting_up",
      waitingOn: "system",
      since: 1e20,
      verification: { state: "unknown", verifyBy: null, daysLeft: null, remindersSent: 0 },
      stuck: true,
    },
  ];
  const stub = runner(() => page());
  const base = stub.run;
  stub.run = (args, opts) => {
    if (args[0] === "app-host" && args[1] === "domain-orders") {
      stub.calls.push(args);
      const json = { ok: true, status: "ok", data: { open: true, count: null, orders } };
      fs.writeFileSync(opts.outputFile, JSON.stringify(json));
      return { ok: true, attempts: 1, durationMs: 1, json };
    }
    return base(args, opts);
  };
  const res = await dailyRunGather({ adminOutputDir: okDir }, stub);
  assert.equal(res.status, "success");
  assert.equal(res.data.domainOrders.complete, true);
  assert.equal(res.data.domainOrders.count, 2);
  assert.equal(res.data.domainOrders.stuckCount, 1);
  const md = fs.readFileSync(path.join(okDir, "domain-orders-summary.md"), "utf8");
  assert.match(md, /^## Domain purchases still open\n\nCount: 2\n/);
  assert.match(md, /- iso-since\.com · one_step_left · waiting on parent · since \? · verify pending \(9d left\)\n/);
  assert.match(md, /- huge-since\.com · setting_up · waiting on system · since \? · verify unknown · STUCK\n/);
  assert.ok(fs.existsSync(path.join(okDir, "review-state.json")));
});

test("gather collects app-host traffic summary and treats failures as unavailable evidence", async (t) => {
  const failDir = fixture(t);
  const failStub = runner(() => page());
  const failBase = failStub.run;
  failStub.run = (args, opts) => {
    if (args[0] === "app-host" && args[1] === "traffic") {
      failStub.calls.push(args);
      return { ok: false, attempts: 1, durationMs: 1, json: { error: { code: "CLI_ADMIN_SITE_TELEMETRY_UNAVAILABLE", message: "not installed" } } };
    }
    return failBase(args, opts);
  };
  const failRes = await dailyRunGather({ adminOutputDir: failDir }, failStub);
  assert.equal(failRes.status, "partial_failure");
  assert.ok(failRes.data.failed.includes("app-host-traffic"));
  assert.equal(failRes.data.appHostTraffic.complete, false);
  assert.equal(failRes.data.appHostTraffic.visits7d, null);
  const failMd = fs.readFileSync(path.join(failDir, "app-host-traffic-summary.md"), "utf8");
  assert.match(failMd, /Unavailable \(collection failed: not installed\)\. Do not treat as 0 hosted-site visits\./);

  const okDir = fixture(t);
  const okRes = await dailyRunGather({ adminOutputDir: okDir }, runner(() => page()));
  assert.equal(okRes.status, "success");
  assert.equal(okRes.data.appHostTraffic.complete, true);
  assert.equal(okRes.data.appHostTraffic.visits7d, 0);
  const okMd = fs.readFileSync(path.join(okDir, "app-host-traffic-summary.md"), "utf8");
  assert.match(okMd, /^## Custom domains & hosted apps/);
});

test("gather follows an empty suggestions page, saving only private feedback without acknowledgment", async t => {
  const dir = fixture(t);
  const message = { id: 8, author: { id: 5, username: "Reader" }, text: "Private fixture feedback", createdAt: 100, replyTo: null };
  const window = { channelId: 106, checkpoint: 0, through: 9 };
  const stub = runner(() => page(), args => args.includes("--after")
    ? { ...window, nextAfter: null, messages: [message] }
    : { ...window, nextAfter: 7, initialSince: 90, messages: [] });
  const result = await dailyRunGather({ adminOutputDir: dir }, stub);
  assert.equal(result.ok, true);
  assert.deepEqual(stub.calls.filter(args => args[0] === "website-suggestions"), [
    ["website-suggestions", "list", "--limit", "50"],
    ["website-suggestions", "list", "--limit", "50", "--after", "7", "--through", "9"],
    ["website-suggestions", "inbox"],
  ]);
  const file = "website-suggestions.json";
  assert.deepEqual(result.data.websiteSuggestions, {
    ...window, initialSince: 90, complete: true, pages: 2, messageCount: 1, readFile: path.join(dir, file),
  });
  assert.deepEqual(read(dir, file).messages, [message]);
  assert.equal(fs.statSync(path.join(dir, file)).mode & 0o777, 0o600);
  for (const other of ["bot-chats.txt", "gather.json", "review-state.json"])
    assert.equal(fs.readFileSync(path.join(dir, other), "utf8").includes(message.text), false);
  const sources = read(dir, "review-state.json").sources.filter(source => source.file.startsWith("website-suggestions"));
  assert.equal(sources.length, 1);
  assert.ok(sources[0].fetched && !sources[0].read);
});

test("a missing suggestions endpoint, changed checkpoint or stuck cursor never certifies empty coverage", async t => {
  const dir = fixture(t);
  const start = { channelId: 106, checkpoint: 1, through: 9, nextAfter: 7, messages: [] };
  await dailyRunGather({ adminOutputDir: dir }, runner(() => page()));
  for (const last of [new Error("CLI_ADMIN_UNAVAILABLE"), { ...start, checkpoint: 2, nextAfter: null }, start]) {
    const stub = runner(() => page(), args => args.includes("--after") ? last : start);
    const result = await dailyRunGather({ adminOutputDir: dir }, stub);
    assert.equal(result.ok, true);
    assert.equal(result.data.websiteSuggestions.complete, false);
    assert.equal(result.data.websiteSuggestions.readFile, null);
    assert.equal(read(dir, "website-suggestions.json").complete, false);
    assert.ok(result.data.collection.warnings.some(w => w.includes("Website suggestions unavailable")));
    assert.ok(!read(dir, "review-state.json").sources.some(s => s.file === "website-suggestions.json"));
  }
});

test("a priority gather retires the previous suggestions file until an evidence resume", async t => {
  const dir = fixture(t);
  await dailyRunGather({ adminOutputDir: dir }, runner(() => page()));
  const stub = runner(() => page());
  const result = await dailyRunGather({ adminOutputDir: dir, adminPhase: "priority" }, stub);
  assert.equal(result.data.websiteSuggestions.deferred, true);
  assert.equal(result.data.websiteSuggestionInbox.deferred, true);
  assert.equal(read(dir, "website-suggestions.json").complete, false);
  assert.ok(!stub.calls.some(args => args[0] === "website-suggestions"));
  const resumed = await dailyRunGather({ adminOutputDir: dir, adminPhase: "evidence", adminResume: true }, stub);
  assert.equal(resumed.data.websiteSuggestions.complete, true);
  assert.equal(resumed.data.websiteSuggestionInbox.complete, true);
  assert.equal(read(dir, "website-suggestions.json").complete, true);
});

test("a failed website window restarts at page one and reports remaining feedback", async t => {
  const dir = fixture(t);
  const start = { channelId: 106, checkpoint: 1, through: 9, nextAfter: 7, messages: [] };
  const failed = runner(() => page(), args => args.includes("--after")
    ? new Error("CLI_ADMIN_SUGGESTIONS_UNAVAILABLE") : start);
  await dailyRunGather({ adminOutputDir: dir }, failed);
  const stub = runner(() => page(), () => ({ ...start, checkpoint: 8, nextAfter: null, backlog: true }));
  const resumed = await dailyRunGather({ adminOutputDir: dir, adminResume: true }, stub);
  assert.deepEqual(stub.calls.filter(args => args[0] === "website-suggestions"),
    [["website-suggestions", "list", "--limit", "50"]]);
  assert.equal(resumed.data.steps.find(step => step.name === "website-suggestion-inbox").reused, true);
  assert.equal(resumed.data.websiteSuggestions.checkpoint, 8);
  assert.equal(resumed.data.websiteSuggestions.backlog, true);
  assert.ok(resumed.data.collection.warnings.some(w => w.includes("More website suggestions")));
});

test("private replies stay separate from the suggestion window and never imply complete coverage on partial or failed reads", async t => {
  const dir = fixture(t);
  const row = { messageId: 42, sequence: 2, kind: "answer", createdAt: 123 };
  const collect = value => dailyRunGather({ adminOutputDir: dir }, runner(() => page(), undefined, () => value));
  const file = "website-suggestion-inbox.json";
  const result = await collect({ items: [row], truncated: true });
  assert.equal(result.data.websiteSuggestionInbox.complete, false);
  assert.equal(result.data.websiteSuggestionInbox.truncated, true);
  assert.deepEqual(read(dir, file).items, [row]);
  assert.equal(fs.statSync(path.join(dir, file)).mode & 0o777, 0o600);
  assert.ok(read(dir, "review-state.json").sources.some(s => s.file === file && s.fetched && !s.read));
  for (const invalid of [{ items: [null], truncated: false }, new Error("CLI_ADMIN_UNAVAILABLE")]) {
    const next = await collect(invalid);
    assert.equal(next.ok, true);
    assert.equal(next.data.websiteSuggestions.complete, true);
    assert.equal(next.data.websiteSuggestionInbox.readFile, null);
    assert.equal(read(dir, file).items, undefined);
    assert.ok(next.data.collection.warnings.some(w => w.includes("inbox unavailable")));
    assert.ok(!read(dir, "review-state.json").sources.some(s => s.file === file));
  }
  assert.throws(() => runAdmin(["website-suggestions", "work", "7", "--", "example"]), /operator/);
});
