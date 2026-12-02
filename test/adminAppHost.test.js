import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "../lib/commands.js";
import { parseAdminOperation } from "../lib/admin.js";
import {
  formatAppHostResult,
  formatAppHostTrafficReportSection,
  formatDomainOrderLine,
  formatDomainOrdersReportSection,
} from "../lib/admin-app-host.js";

const op = (...args) => parseAdminOperation(parseArgs(["admin", ...args]));

function withTempJson(payload, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lumine-app-host-test-"));
  const filePath = path.join(dir, "prices.json");
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), "utf8");
  try {
    return fn(filePath);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("app-host domain-vendor-prices list builds GET operation with optional --tld filter", () => {
  const all = op("app-host", "domain-vendor-prices", "list");
  assert.equal(all.name, "app-host.domain-vendor-prices.list");
  assert.equal(all.method, "GET");
  assert.equal(all.path, "/cli/admin/app-host/domain-vendor-prices");
  assert.equal(all.mutates, false);
  assert.equal(all.requiresRun, false);

  const filtered = op("app-host", "domain-vendor-prices", "list", "--tld", ".COM");
  assert.equal(filtered.name, "app-host.domain-vendor-prices.list");
  assert.equal(filtered.path, "/cli/admin/app-host/domain-vendor-prices?tld=com");
  assert.equal(filtered.mutates, false);

  const twoLevel = op("app-host", "domain-vendor-prices", "list", "--tld", "co.uk");
  assert.equal(twoLevel.path, "/cli/admin/app-host/domain-vendor-prices?tld=co.uk");

  assert.throws(
    () => op("app-host", "domain-vendor-prices", "list", "--tld", "bad/tld"),
    /Invalid --tld/,
  );
  assert.throws(
    () => op("app-host", "domain-vendor-prices", "list", "--tld", "."),
    /Invalid --tld/,
  );
  assert.throws(
    () => op("app-host", "domain-vendor-prices", "list", "--tld", "..."),
    /Invalid --tld/,
  );
  assert.throws(
    () => op("app-host", "domain-vendor-prices", "list", "com"),
    /Unexpected argument "com"/,
  );
});

test("app-host domain-vendor-prices import defaults to dry-run and writes only with --apply", () => {
  const sampleItems = [
    {
      tld: "com",
      vendor: "GoDaddy",
      renewalCents: 2299,
      url: "https://www.godaddy.com/tlds/com-domain",
    },
    {
      tld: "com",
      vendor: "Squarespace Domains",
      renewalCents: 2000,
      url: "https://domains.squarespace.com/tlds/com",
    },
  ];

  withTempJson(sampleItems, (filePath) => {
    const preview = op("app-host", "domain-vendor-prices", "import", filePath);
    assert.equal(preview.name, "app-host.domain-vendor-prices.import.preview");
    assert.equal(preview.method, "POST");
    assert.equal(preview.path, "/cli/admin/app-host/domain-vendor-prices/import");
    assert.equal(preview.mutates, false);
    assert.equal(preview.requiresRun, false);
    assert.equal(preview.timeoutMs, 120000);
    assert.deepEqual(preview.body, { items: sampleItems, dryRun: true });

    const viaFlag = op("app-host", "domain-vendor-prices", "import", "--file", filePath);
    assert.equal(viaFlag.name, "app-host.domain-vendor-prices.import.preview");
    assert.equal(viaFlag.timeoutMs, 120000);
    assert.deepEqual(viaFlag.body, { items: sampleItems, dryRun: true });

    const applied = op("app-host", "domain-vendor-prices", "import", filePath, "--apply");
    assert.equal(applied.name, "app-host.domain-vendor-prices.import");
    assert.equal(applied.method, "POST");
    assert.equal(applied.path, "/cli/admin/app-host/domain-vendor-prices/import");
    assert.equal(applied.mutates, true);
    assert.equal(applied.requiresRun, false);
    assert.equal(applied.timeoutMs, 120000);
    assert.deepEqual(applied.body, { items: sampleItems, dryRun: false });

    assert.throws(
      () => op("app-host", "domain-vendor-prices", "import", filePath, "--apply", "--dry-run"),
      /not both/,
    );
    assert.throws(
      () => op("app-host", "domain-vendor-prices", "import", filePath, "other.json", "--apply"),
      /Unexpected argument "other\.json"/,
    );
    assert.throws(
      () => op("app-host", "domain-vendor-prices", "import", filePath, "--file", "other.json", "--apply"),
      /not both/,
    );
  });

  // Also accepts { items: [...] } wrapper format.
  withTempJson({ items: sampleItems }, (filePath) => {
    const preview = op("app-host", "domain-vendor-prices", "import", filePath);
    assert.deepEqual(preview.body, { items: sampleItems, dryRun: true });
  });

  // Rejects > 500 items client-side before sending or writing a pending intent.
  const tooManyItems = Array.from({ length: 501 }, (_, i) => ({
    tld: `t${i}aa`,
    vendor: "GoDaddy",
    renewalCents: 2299,
    url: `https://www.godaddy.com/tlds/t${i}aa-domain`,
  }));
  withTempJson(tooManyItems, (filePath) => {
    assert.throws(
      () => op("app-host", "domain-vendor-prices", "import", filePath, "--apply"),
      /at most 500 items/,
    );
  });

  // Validation errors: missing path, empty items, unknown subcommand.
  assert.throws(
    () => op("app-host", "domain-vendor-prices", "import"),
    /Pass the JSON file/,
  );
  withTempJson([], (filePath) => {
    assert.throws(
      () => op("app-host", "domain-vendor-prices", "import", filePath),
      /non-empty array/,
    );
  });
  assert.throws(
    () => op("app-host", "domain-vendor-prices", "unknown"),
    /Usage: lumine admin app-host domain-vendor-prices/,
  );
});

test("app-host domain-vendor-prices result formatting covers list, dry-run import, and applied import", () => {
  const listLines = formatAppHostResult({
    operation: { name: "app-host.domain-vendor-prices.list" },
    data: {
      count: 2,
      tld: "com",
      items: [
        {
          tld: "com",
          vendor: "GoDaddy",
          renewalCents: 2299,
          registrationCents: null,
          source: "checked",
          fresh: true,
          checkedAt: 1795910400,
        },
        {
          tld: "com",
          vendor: "Namecheap",
          renewalCents: 1716,
          registrationCents: 1416,
          source: "api",
          fresh: false,
          checkedAt: 1795000000,
        },
      ],
    },
  });
  assert.match(listLines[0], /2 vendor price\(s\) for \.com:/);
  assert.match(listLines[1], /GoDaddy · renew \$22\.99 · checked \(fresh\)/);
  assert.match(listLines[2], /Namecheap · renew \$17\.16 · reg \$14\.16 · api \(stale\)/);

  const previewLines = formatAppHostResult({
    operation: { name: "app-host.domain-vendor-prices.import.preview" },
    data: {
      dryRun: true,
      count: 1,
      items: [
        {
          tld: "com",
          vendor: "GoDaddy",
          before: { renewalCents: 2299, source: "checked" },
          after: { renewalCents: 2399, source: "checked" },
          changed: true,
        },
      ],
    },
  });
  assert.match(previewLines[0], /Dry run: would import 1 checked vendor price\(s\)/);
  assert.match(previewLines[0], /--apply/);
  assert.match(previewLines[1], /\$22\.99 \(checked\) -> \$23\.99 \(checked\) \[updated\]/);

  const appliedLines = formatAppHostResult({
    operation: { name: "app-host.domain-vendor-prices.import" },
    data: {
      dryRun: false,
      count: 1,
      items: [
        {
          tld: "com",
          vendor: "Squarespace Domains",
          before: null,
          after: { renewalCents: 2000, source: "checked" },
          changed: true,
        },
      ],
    },
  });
  assert.match(appliedLines[0], /Imported 1 checked vendor price\(s\):/);
  assert.match(appliedLines[1], /none -> \$20\.00 \(checked\) \[new\]/);
});

test("existing app-host status, reports, takedown, and restore commands still parse", () => {
  const reports = op("app-host", "reports");
  assert.equal(reports.name, "app-host.reports");
  const status = op("app-host", "status", "42");
  assert.equal(status.path, "/cli/admin/app-host/status?app=42");
  const takedown = op("app-host", "takedown", "42", "--reason", "policy");
  assert.equal(takedown.name, "app-host.takedown.preview");
  assert.equal(takedown.mutates, false);
});

test("app-host domain-orders parses default open, --all, --json, and rejects extra positional args", () => {
  const openOnly = op("app-host", "domain-orders");
  assert.equal(openOnly.name, "app-host.domain-orders");
  assert.equal(openOnly.method, "GET");
  assert.equal(openOnly.path, "/cli/admin/app-host/domain-orders?open=1");
  assert.equal(openOnly.mutates, false);
  assert.equal(openOnly.requiresRun, false);
  assert.equal(openOnly.handlesAll, true);

  const allArgs = parseArgs(["admin", "app-host", "domain-orders", "--all", "--json"]);
  assert.equal(allArgs.adminAll, true);
  assert.equal(allArgs.json, true);
  const allOp = parseAdminOperation(allArgs);
  assert.equal(allOp.name, "app-host.domain-orders");
  assert.equal(allOp.path, "/cli/admin/app-host/domain-orders?open=0");
  assert.equal(allOp.handlesAll, true);

  assert.throws(
    () => op("app-host", "domain-orders", "extra"),
    /Unexpected argument "extra"/,
  );
});

test("app-host domain-orders result formatting and daily report section include all required fields", () => {
  const emptyOpen = formatAppHostResult({
    operation: { name: "app-host.domain-orders" },
    data: { open: true, count: 0, orders: [] },
  });
  assert.deepEqual(emptyOpen, ["No open domain purchases."]);

  const emptyAll = formatAppHostResult({
    operation: { name: "app-host.domain-orders" },
    data: { open: false, count: 0, orders: [] },
  });
  assert.deepEqual(emptyAll, ["No domain purchases recorded."]);

  const sampleOrders = [
    {
      id: 11,
      domain: "kidapp.com",
      stage: "one_step_left",
      waitingOn: "parent",
      since: 1796000000,
      verification: { state: "pending", verifyBy: 1797200000, daysLeft: 12, remindersSent: 1 },
      stuck: false,
    },
    {
      id: 12,
      domain: "pausedapp.com",
      stage: "paused_verification",
      waitingOn: "parent",
      since: 1795900000,
      verification: { state: "paused", verifyBy: 1795800000, daysLeft: 0, remindersSent: 4 },
      stuck: false,
    },
    {
      id: 13,
      domain: "stuckapp.com",
      stage: "setting_up",
      waitingOn: "system",
      since: 1795980000,
      verification: { state: "unknown", verifyBy: null, daysLeft: null, remindersSent: 0 },
      stuck: true,
    },
  ];

  const lines = formatAppHostResult({
    operation: { name: "app-host.domain-orders" },
    data: { open: true, count: 3, orders: sampleOrders },
  });
  assert.equal(lines[0], "3 open domain purchase(s):");
  assert.match(lines[1], /#11 kidapp\.com · one_step_left · waiting on parent · since \d{4}-\d{2}-\d{2} \d{2}:\d{2} · verify pending \(12d left\)$/);
  assert.match(lines[2], /#12 pausedapp\.com · paused_verification · waiting on parent · since \d{4}-\d{2}-\d{2} \d{2}:\d{2} · verify paused \(0d left\)$/);
  assert.match(lines[3], /#13 stuckapp\.com · setting_up · waiting on system · since \d{4}-\d{2}-\d{2} \d{2}:\d{2} · verify unknown · STUCK$/);

  const singleLine = formatDomainOrderLine(sampleOrders[0]);
  assert.match(singleLine, /^kidapp\.com · one_step_left · waiting on parent · since .* · verify pending \(12d left\)$/);

  const report = formatDomainOrdersReportSection({ count: 3, orders: sampleOrders });
  assert.match(report, /^## Domain purchases still open\n\nCount: 3\n/);
  assert.match(report, /- kidapp\.com · one_step_left · waiting on parent · since .* · verify pending \(12d left\)\n/);
  assert.match(report, /- stuckapp\.com · setting_up · waiting on system · since .* · verify unknown · STUCK\n/);

  const unavailable = formatDomainOrdersReportSection(null, { unavailableReason: "collection failed: 500" });
  assert.match(unavailable, /## Domain purchases still open/);
  assert.match(unavailable, /Unavailable \(collection failed: 500\)\. Do not treat as 0 open domain purchases\./);
});

test("domain-orders formatters fall back to orders.length for null/empty/invalid count and guard invalid since timestamps", () => {
  const orders = [
    {
      id: 21,
      domain: "bad-iso.com",
      stage: "one_step_left",
      waitingOn: "parent",
      since: "2026-12-01T00:00:00Z",
      verification: { state: "pending", verifyBy: 1797200000, daysLeft: 10, remindersSent: 1 },
      stuck: false,
    },
    {
      id: 22,
      domain: "huge-ts.com",
      stage: "setting_up",
      waitingOn: "system",
      since: 1e20,
      verification: { state: "unknown", verifyBy: null, daysLeft: null, remindersSent: 0 },
      stuck: true,
    },
  ];

  for (const badCount of [null, "", false, undefined, -1, Number.NaN, 1.5]) {
    const report = formatDomainOrdersReportSection({ count: badCount, orders });
    assert.match(report, /^## Domain purchases still open\n\nCount: 2\n/);
    assert.match(report, /- bad-iso\.com · one_step_left · waiting on parent · since \? · verify pending \(10d left\)\n/);
    assert.match(report, /- huge-ts\.com · setting_up · waiting on system · since \? · verify unknown · STUCK\n/);

    const lines = formatAppHostResult({
      operation: { name: "app-host.domain-orders" },
      data: { open: true, count: badCount, orders },
    });
    assert.equal(lines[0], "2 open domain purchase(s):");
    assert.match(lines[1], /since \?/);
    assert.match(lines[2], /since \?/);
  }

  for (const badSince of ["not-a-timestamp", "2026-12-01T00:00:00Z", 1e20, Number.NaN, true, false, "", null, 0]) {
    const line = formatDomainOrderLine({
      domain: "safe.com",
      stage: "setting_up",
      waitingOn: "system",
      since: badSince,
      verification: { state: "unknown", verifyBy: null, daysLeft: null, remindersSent: 0 },
      stuck: false,
    });
    assert.match(line, /· since \? ·/);
  }
});

test("app-host traffic and errors build validated GET operations and format fleet, app drilldown, errors, and daily report", () => {
  const fleetOp = op("app-host", "traffic");
  assert.equal(fleetOp.name, "app-host.traffic");
  assert.equal(fleetOp.method, "GET");
  assert.equal(fleetOp.path, "/cli/admin/app-host/traffic?days=7");

  const filteredOp = op("app-host", "traffic", "--days", "14", "--app", "redsquareadventure.com", "--surface", "custom_domain");
  assert.equal(
    filteredOp.path,
    "/cli/admin/app-host/traffic?days=14&surface=custom_domain&app=redsquareadventure.com"
  );

  const posOp = op("app-host", "traffic", "themathlab.app", "--days", "30");
  assert.equal(posOp.path, "/cli/admin/app-host/traffic?days=30&app=themathlab.app");

  assert.throws(() => op("app-host", "traffic", "--days", "999"), /--days must be an integer/);
  assert.throws(() => op("app-host", "traffic", "--surface", "bogus"), /--surface must be one of/);

  const errOp = op("app-host", "errors", "--days", "7", "--app", "2460", "--limit", "25");
  assert.equal(errOp.name, "app-host.errors");
  assert.equal(errOp.path, "/cli/admin/app-host/errors?days=7&limit=25&app=2460");

  const sampleFleet = {
    mode: "fleet",
    days: 7,
    startDay: "2026-11-27",
    endDay: "2026-12-03",
    surface: "all",
    totals: {
      visits: 40,
      uniqueVisitors: 30,
      twinkleWebViews: 120,
      audience: { ownerVisits: 5, botHits: 12 },
      engagement: { engagedVisits: 24, engagementRate: 0.6, avgActiveSeconds: 95 },
      funnel: { twinkleSignups: 3, signinTwinkleCompleted: 6, appAccountSignups: 2, twinkleLinks: 1 },
      health: { bootRate: 0.95, jsErrorRate: 0.025 }
    },
    recent24h: { visits: 10, uniqueVisitors: 8, engagedVisits: 6, twinkleSignups: 1 },
    sites: [
      {
        buildId: 2,
        host: "redsquareadventure.com",
        surface: "custom_domain",
        title: "Red Square Adventure",
        visits: 40,
        uniqueVisitors: 30,
        recent24h: { visits: 10 },
        engagement: { engagementRate: 0.6, avgActiveSeconds: 95 },
        funnel: { badgeOpens: 8, clickOpenOnTwinkle: 4, signinTwinkleCompleted: 6, twinkleSignups: 3 },
        health: { bootRate: 0.95, jsErrorRate: 0.025 },
        twinkleWeb: { dailyViews: 120 }
      }
    ],
    topReferrers: [{ bucket: "kakaotalk", visits: 18, engagementRate: 0.72 }],
    topCountries: [{ bucket: "KR", visits: 32 }],
    alerts: []
  };

  const fleetLines = formatAppHostResult({ operation: fleetOp, data: sampleFleet });
  assert.match(fleetLines.join("\n"), /redsquareadventure\.com/);
  assert.match(fleetLines.join("\n"), /\/app\/2: 120 views/);

  const md = formatAppHostTrafficReportSection(sampleFleet);
  assert.match(md, /^## Custom domains & hosted apps/);
  assert.match(md, /redsquareadventure\.com \(#2 Red Square Adventure\)/);
  assert.match(md, /kakaotalk \(18, 72% eng\)/);

  const unavailableMd = formatAppHostTrafficReportSection(null, { unavailableReason: "503" });
  assert.match(unavailableMd, /Unavailable \(503\)\. Do not treat as 0 hosted-site visits\./);

  const errLines = formatAppHostResult({
    operation: errOp,
    data: {
      days: 7,
      startDay: "2026-11-27",
      endDay: "2026-12-03",
      buildId: 2460,
      count: 1,
      errors: [
        {
          buildId: 2460,
          versionId: 3,
          host: "themathlab.app",
          kind: "error",
          affectedVisits: 4,
          hostVisits: 20,
          affectedVisitRate: 0.2,
          occurrences: 9,
          messageSample: "ReferenceError: x",
          sourceSample: "app.js:10",
          lastSeenAt: 1796299000
        }
      ],
      bootAlerts: []
    }
  });
  assert.match(errLines.join("\n"), /themathlab\.app/);
  assert.match(errLines.join("\n"), /ReferenceError: x/);
});
