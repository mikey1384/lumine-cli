// `lumine admin app-host status <app> | reports | domain-orders [--all] |
// takedown <app> --reason <why> [--confirm] | restore <app> --reason <why>
// [--confirm] | domain-vendor-prices list [--tld <tld>] |
// domain-vendor-prices import <file.json> [--apply] [--json]`
// (twinkle-api controllers/cli/admin/appHosting.ts). <app> is a build id, a
// slug, <slug>.lumine.app or the app's own domain. A takedown shows the clean
// "taken down" page at every address of the app within seconds and ends its
// signed-in sessions there; the app on twin-kle.com is not changed (unpublish
// it separately if needed). Dry runs without --confirm / --apply; confirmed
// changes are audited.
import { readAdminJsonFile } from "./admin-news.js";

export const APP_HOST_USAGE =
  "Usage: lumine admin app-host status <app> | reports | domain-orders [--all] | traffic [--days 7] [--app <app>] [--surface all|custom_domain|lumine_subdomain] [--json] | errors [--days 7] [--app <app>] [--limit 50] [--json] | takedown <app> --reason <why> [--confirm] | restore <app> --reason <why> [--confirm] | domain-vendor-prices list [--tld <tld>] | domain-vendor-prices import <file.json> [--apply] [--json]";

const VALID_TELEMETRY_SURFACES = new Set(["all", "custom_domain", "lumine_subdomain"]);

function parseBoundedInt(raw, flagName, min, max, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    invalid(`${flagName} must be an integer between ${min} and ${max}.`);
  }
  return parsed;
}

function resolveOptionalAppArg(target, options) {
  const positionalApp = String(target || "").trim();
  const flagApp = String(options.adminApp || options.app || "").trim();
  if (positionalApp && flagApp && positionalApp !== flagApp) {
    invalid("Pass the app either as a positional argument or with --app, not conflicting values.");
  }
  const app = flagApp || positionalApp;
  if (app && /\s/.test(app)) {
    invalid("Supply a valid app target: build id, slug, or domain.");
  }
  return app;
}

const VENDOR_PRICES_USAGE =
  "Usage: lumine admin app-host domain-vendor-prices list [--tld <tld>] | import <file.json> [--apply] [--json]";

const TLD_FILTER_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)?$/;
const MAX_VENDOR_PRICE_IMPORT_ITEMS = 500;
const VENDOR_PRICE_IMPORT_TIMEOUT_MS = 120000;

function invalid(message) {
  const error = new Error(message);
  error.code = "CLI_ADMIN_CLI_VALIDATION";
  throw error;
}

function normalizeTldFilter(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^\.+|\.+$/g, "");
}

function buildDomainVendorPricesOperation({ target, options = {} }) {
  const subcommand = String(target || "list").trim().toLowerCase();
  if (subcommand === "list") {
    if (Array.isArray(options.positional) && options.positional.length > 3) {
      invalid(
        `Unexpected argument "${options.positional[3]}". Pass a TLD filter with --tld <tld>.`,
      );
    }
    const rawTld = options.adminTld || options.tld || "";
    const tld = normalizeTldFilter(rawTld);
    if (rawTld && (!tld || !TLD_FILTER_RE.test(tld))) {
      invalid(`Invalid --tld value "${String(rawTld).trim()}". Pass a TLD such as com, io, or co.uk.`);
    }
    const path = tld
      ? `/cli/admin/app-host/domain-vendor-prices?tld=${encodeURIComponent(tld)}`
      : "/cli/admin/app-host/domain-vendor-prices";
    return {
      name: "app-host.domain-vendor-prices.list",
      method: "GET",
      path,
      mutates: false,
      requiresRun: false,
    };
  }
  if (subcommand === "import") {
    if (Array.isArray(options.positional) && options.positional.length > 4) {
      invalid(
        `Unexpected argument "${options.positional[4]}". Pass a single JSON file to import.`,
      );
    }
    const positionalFile = String(options.positional?.[3] || "").trim();
    const flagAdminFile = String(options.adminFile || "").trim();
    const flagFile = String(options.file || "").trim();
    if (flagAdminFile && flagFile && flagAdminFile !== flagFile) {
      invalid("Pass a single JSON file path, not conflicting file flags.");
    }
    const flagFilePath = flagAdminFile || flagFile;
    if (positionalFile && flagFilePath) {
      invalid("Pass the JSON file either as a positional argument or with --file, not both.");
    }
    const filePath = positionalFile || flagFilePath;
    if (!filePath) {
      invalid("Pass the JSON file to import: lumine admin app-host domain-vendor-prices import <file.json> [--apply].");
    }
    const apply = Boolean(options.adminApply || options.apply);
    if (apply && options.adminDryRun) {
      invalid("Pass either --apply or --dry-run, not both.");
    }
    const parsed = readAdminJsonFile(filePath, "vendor prices JSON file");
    const items = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray(parsed.items)
        ? parsed.items
        : null;
    if (!items || items.length === 0) {
      invalid("Vendor prices JSON file must be a non-empty array or an object with a non-empty items array.");
    }
    if (items.length > MAX_VENDOR_PRICE_IMPORT_ITEMS) {
      invalid(
        `Vendor prices JSON file must hold at most ${MAX_VENDOR_PRICE_IMPORT_ITEMS} items per import.`,
      );
    }
    return {
      name: apply
        ? "app-host.domain-vendor-prices.import"
        : "app-host.domain-vendor-prices.import.preview",
      method: "POST",
      path: "/cli/admin/app-host/domain-vendor-prices/import",
      body: { items, dryRun: !apply },
      mutates: apply,
      requiresRun: false,
      timeoutMs: VENDOR_PRICE_IMPORT_TIMEOUT_MS,
    };
  }
  invalid(VENDOR_PRICES_USAGE);
}

export function buildAppHostOperation({ action, target, options = {} }) {
  if (action === "domain-vendor-prices") {
    return buildDomainVendorPricesOperation({ target, options });
  }
  if (action === "domain-orders") {
    if (target || (Array.isArray(options.positional) && options.positional.length > 2)) {
      const extra = target || options.positional[2];
      invalid(`Unexpected argument "${extra}". Usage: lumine admin app-host domain-orders [--all] [--json]`);
    }
    const includeAll = Boolean(options.adminAll);
    return {
      name: "app-host.domain-orders",
      method: "GET",
      path: includeAll
        ? "/cli/admin/app-host/domain-orders?open=0"
        : "/cli/admin/app-host/domain-orders?open=1",
      mutates: false,
      requiresRun: false,
      handlesAll: true,
    };
  }
  if (action === "traffic") {
    if (Array.isArray(options.positional) && options.positional.length > 3) {
      invalid(`Unexpected argument "${options.positional[3]}". Usage: lumine admin app-host traffic [--days 7] [--app <app>] [--surface all|custom_domain|lumine_subdomain] [--json]`);
    }
    const days = parseBoundedInt(options.adminDays, "--days", 1, 90, 7);
    const surface = String(options.adminSurface || "all").trim().toLowerCase() || "all";
    if (!VALID_TELEMETRY_SURFACES.has(surface)) {
      invalid('--surface must be one of: all, custom_domain, lumine_subdomain.');
    }
    const app = resolveOptionalAppArg(target, options);
    const params = new URLSearchParams();
    params.set("days", String(days));
    if (surface !== "all") params.set("surface", surface);
    if (app) params.set("app", app);
    return {
      name: "app-host.traffic",
      method: "GET",
      path: `/cli/admin/app-host/traffic?${params.toString()}`,
      mutates: false,
      requiresRun: false,
    };
  }
  if (action === "errors") {
    if (Array.isArray(options.positional) && options.positional.length > 3) {
      invalid(`Unexpected argument "${options.positional[3]}". Usage: lumine admin app-host errors [--days 7] [--app <app>] [--limit 50] [--json]`);
    }
    const days = parseBoundedInt(options.adminDays, "--days", 1, 30, 7);
    const limit = parseBoundedInt(options.adminLimit, "--limit", 1, 100, 50);
    const app = resolveOptionalAppArg(target, options);
    const params = new URLSearchParams();
    params.set("days", String(days));
    params.set("limit", String(limit));
    if (app) params.set("app", app);
    return {
      name: "app-host.errors",
      method: "GET",
      path: `/cli/admin/app-host/errors?${params.toString()}`,
      mutates: false,
      requiresRun: false,
    };
  }
  if (action === "reports") {
    return { name: "app-host.reports", method: "GET", path: "/cli/admin/app-host/reports?open=1", mutates: false, requiresRun: false };
  }
  const app = String(target || "").trim();
  if (action === "status") {
    if (!app) invalid("Supply the app: a build id, slug or address.");
    return { name: "app-host.status", method: "GET", path: `/cli/admin/app-host/status?app=${encodeURIComponent(app)}`, mutates: false, requiresRun: false };
  }
  if (!["takedown", "restore"].includes(action)) invalid(APP_HOST_USAGE);
  if (!app || /\s/.test(app)) invalid("Supply the app: a build id, slug or address.");
  const reason = String(options.adminReason || options.reason || "").trim();
  if (!reason) invalid("Pass --reason with why.");
  if (options.adminConfirm !== "" && options.adminConfirm !== undefined && options.adminConfirm !== "true")
    invalid("Pass --confirm on its own, without a value.");
  const confirm = options.adminConfirm === "true";
  return {
    name: `app-host.${action}${confirm ? "" : ".preview"}`,
    method: "POST",
    path: `/cli/admin/app-host/${action}`,
    body: { app, reason, dryRun: !confirm },
    mutates: confirm,
    requiresRun: false,
  };
}

function when(seconds) {
  if (
    seconds === null ||
    seconds === undefined ||
    seconds === "" ||
    typeof seconds === "boolean"
  ) {
    return "?";
  }
  const num = Number(seconds);
  if (!Number.isFinite(num) || num <= 0) return "?";
  const d = new Date(num * 1000);
  return Number.isFinite(d.getTime())
    ? d.toISOString().slice(0, 16).replace("T", " ")
    : "?";
}

export function resolveDomainOrdersCount(rawCount, fallbackLength) {
  return typeof rawCount === "number" &&
    Number.isSafeInteger(rawCount) &&
    rawCount >= 0
    ? rawCount
    : fallbackLength;
}

function usd(cents) {
  if (cents === null || cents === undefined || !Number.isFinite(Number(cents))) return "-";
  return `$${(Number(cents) / 100).toFixed(2)}`;
}

function formatVerifySummary(verification) {
  if (!verification || typeof verification !== "object") return "verify unknown";
  const state = String(verification.state || "unknown");
  if (state === "verified") return "verify verified";
  if (state === "paused") return "verify paused (0d left)";
  if (state === "pending") {
    const days =
      verification.daysLeft !== null &&
      verification.daysLeft !== undefined &&
      Number.isFinite(Number(verification.daysLeft))
        ? `${Number(verification.daysLeft)}d left`
        : "days left unknown";
    return `verify pending (${days})`;
  }
  return "verify unknown";
}

export function formatDomainOrderLine(order) {
  const domain = String(order?.domain || "?");
  const stage = String(order?.stage || order?.status || "?");
  const waiting = order?.waitingOn ? `waiting on ${order.waitingOn}` : "waiting on none";
  const since = `since ${when(order?.since)}`;
  const verify = formatVerifySummary(order?.verification);
  const parts = [domain, stage, waiting, since, verify];
  if (order?.stuck) parts.push("STUCK");
  return parts.join(" · ");
}

export function formatDomainOrdersReportSection(data, { unavailableReason } = {}) {
  const lines = ["## Domain purchases still open", ""];
  if (unavailableReason) {
    lines.push(`Unavailable (${unavailableReason}). Do not treat as 0 open domain purchases.`);
    return lines.join("\n") + "\n";
  }
  const orders = Array.isArray(data?.orders) ? data.orders : [];
  const count = resolveDomainOrdersCount(data?.count, orders.length);
  lines.push(`Count: ${count}`);
  for (const order of orders) {
    lines.push(`- ${formatDomainOrderLine(order)}`);
  }
  return lines.join("\n") + "\n";
}

function pct(rate) {
  const n = Number(rate || 0);
  if (!Number.isFinite(n) || n <= 0) return "0%";
  return `${Math.round(n * 100)}%`;
}

function fmtDuration(seconds) {
  const s = Math.max(0, Math.round(Number(seconds || 0)));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem ? `${m}m ${rem}s` : `${m}m`;
}

export function formatAppHostTrafficReportSection(data, { unavailableReason } = {}) {
  const lines = ["## Custom domains & hosted apps", ""];
  if (unavailableReason) {
    lines.push(`Unavailable (${unavailableReason}). Do not treat as 0 hosted-site visits.`);
    return lines.join("\n") + "\n";
  }
  const totals = data?.totals || {};
  const recent = data?.recent24h || {};
  const sites = Array.isArray(data?.sites) ? data.sites : [];
  const customSites = sites.filter((s) => s.surface === "custom_domain");
  const topRefs = (Array.isArray(data?.topReferrers) ? data.topReferrers : []).slice(0, 5);
  const topCountries = (Array.isArray(data?.topCountries) ? data.topCountries : []).slice(0, 5);
  const alerts = Array.isArray(data?.alerts) ? data.alerts : [];

  lines.push(
    `Window: ${data?.startDay || "?"}..${data?.endDay || "?"} (${data?.days || 7}d) · Outside visits: ${totals.visits || 0} (${totals.uniqueVisitors || 0} uniques, ${pct(totals.engagement?.engagementRate)} engaged, avg ${fmtDuration(totals.engagement?.avgActiveSeconds)}) · Recent 24h: ${recent.visits || 0} visits (${recent.uniqueVisitors || 0} uniques) · Twinkle /app/:id views: ${totals.twinkleWebViews || 0}`
  );
  lines.push(
    `Conversions (${data?.days || 7}d): ${totals.funnel?.twinkleSignups || 0} new Twinkle accounts · ${totals.funnel?.signinTwinkleCompleted || 0} Twinkle sign-ins · ${totals.funnel?.appAccountSignups || 0} app accounts · ${totals.funnel?.twinkleLinks || 0} links · owner self-visits excluded: ${totals.audience?.ownerVisits || 0} · bots filtered: ${totals.audience?.botHits || 0}`
  );
  if (customSites.length > 0) {
    lines.push("", "Live custom domains:");
    for (const s of customSites) {
      const errPct = pct(s.health?.jsErrorRate);
      const bootPct = pct(s.health?.bootRate);
      const webViews = s.twinkleWeb?.dailyViews ?? 0;
      lines.push(
        `- ${s.host} (#${s.buildId} ${s.title || ""}): ${s.visits || 0} visits (${s.recent24h?.visits || 0} 24h, ${s.uniqueVisitors || 0} uniques, ${pct(s.engagement?.engagementRate)} engaged, avg ${fmtDuration(s.engagement?.avgActiveSeconds)}) · signups ${s.funnel?.twinkleSignups || 0} · boot ${bootPct} · JS err ${errPct} · /app/${s.buildId}: ${webViews} views`
      );
    }
  } else {
    lines.push("- No live custom domains reported in window.");
  }
  if (topRefs.length > 0) {
    lines.push(
      `Top referrers: ${topRefs.map((r) => `${r.bucket} (${r.visits}, ${pct(r.engagementRate)} eng)`).join(", ")}`
    );
  }
  if (topCountries.length > 0) {
    lines.push(
      `Top countries: ${topCountries.map((c) => `${c.bucket} (${c.visits})`).join(", ")}`
    );
  }
  if (alerts.length > 0) {
    lines.push(
      `Alerts: ${alerts.map((a) => `${a.host} (#${a.buildId}) ${a.kind}=${pct(a.rate)} on ${a.visits} visits`).join("; ")}`
    );
  } else {
    lines.push("Alerts: none.");
  }
  return lines.join("\n") + "\n";
}

export function formatAppHostResult({ operation, data = {} }) {
  if (operation.name === "app-host.traffic") {
    if (data.mode === "app") {
      const t = data.totals || {};
      const lines = [
        `App #${data.buildId} "${data.title || ""}" (${data.startDay}..${data.endDay}, ${data.days}d, surface=${data.surface || "all"}):`,
        `  Outside: ${t.visits || 0} visits · ${t.uniqueVisitors || 0} uniques (guest ${t.audience?.guestUniques || 0}, member ${t.audience?.memberUniques || 0}, app-acct ${t.audience?.appAccountUniques || 0}) · owner ${t.audience?.ownerVisits || 0} · bots ${t.audience?.botHits || 0}`,
        `  Engagement: ${pct(t.engagement?.engagementRate)} (${t.engagement?.engagedVisits || 0}/${t.visits || 0}) · avg ${fmtDuration(t.engagement?.avgActiveSeconds)} · dwell <10s:${t.engagement?.dwellBuckets?.under10s || 0} 10-60s:${t.engagement?.dwellBuckets?.s10To60 || 0} 1-5m:${t.engagement?.dwellBuckets?.m1To5 || 0} >5m:${t.engagement?.dwellBuckets?.over5m || 0}`,
        `  Funnel: badge ${t.funnel?.badgeOpens || 0} · open-twinkle ${t.funnel?.clickOpenOnTwinkle || 0} · make-own ${t.funnel?.clickMakeYourOwn || 0} · share ${t.funnel?.clickShare || 0} · signin-open ${t.funnel?.clickSigninOpen || 0} · ai-cta ${t.funnel?.clickAiBannerCta || 0} -> signin ${t.funnel?.signinTwinkleCompleted || 0} · new-twinkle ${t.funnel?.twinkleSignups || 0} · app-acct ${t.funnel?.appAccountSignups || 0} · links ${t.funnel?.twinkleLinks || 0}`,
        `  Health: boot ${pct(t.health?.bootRate)} · avg boot ${t.health?.avgBootMs != null ? `${t.health.avgBootMs}ms` : "-"} · slow>3s ${t.health?.bootSlowOver3s || 0} · JS err ${pct(t.health?.jsErrorRate)} (${t.health?.visitsWithJsError || 0} visits, ${t.health?.jsErrorEvents || 0} events)`,
        `  Twinkle /app/${data.buildId} comparison: ${data.twinkleWeb?.dailyViews || 0} daily views (member ${data.twinkleWeb?.memberViews || 0}, anon ${data.twinkleWeb?.anonViews || 0})`,
      ];
      if (Array.isArray(data.hosts) && data.hosts.length > 0) {
        lines.push("  Hosts:");
        for (const h of data.hosts) {
          lines.push(`    ${h.host} [${h.surface}]: ${h.visits} visits (${h.uniqueVisitors} uniques, ${pct(h.engagement?.engagementRate)} eng, avg ${fmtDuration(h.engagement?.avgActiveSeconds)})`);
        }
      }
      const refs = data.breakdowns?.referrers || [];
      if (refs.length > 0) {
        lines.push(`  Top referrers: ${refs.slice(0, 8).map((r) => `${r.bucket}:${r.visits}(${pct(r.engagementRate)})`).join(", ")}`);
      }
      const countries = data.breakdowns?.countries || [];
      if (countries.length > 0) {
        lines.push(`  Top countries: ${countries.slice(0, 8).map((c) => `${c.bucket}:${c.visits}`).join(", ")}`);
      }
      const devices = data.breakdowns?.devices || [];
      const os = data.breakdowns?.os || [];
      const browsers = data.breakdowns?.browsers || [];
      if (devices.length || os.length || browsers.length) {
        lines.push(
          `  Tech mix: device[${devices.map((d) => `${d.bucket}:${d.visits}`).join(",")}] os[${os.map((o) => `${o.bucket}:${o.visits}`).join(",")}] browser[${browsers.slice(0, 6).map((b) => `${b.bucket}:${b.visits}`).join(",")}]`
        );
      }
      if (Array.isArray(data.errors) && data.errors.length > 0) {
        lines.push("  Top JS errors:");
        for (const e of data.errors.slice(0, 5)) {
          lines.push(`    v${e.versionId} ${e.host} [${e.kind}] ${e.affectedVisits}v/${e.occurrences}x: ${e.messageSample}${e.sourceSample ? ` (${e.sourceSample})` : ""}`);
        }
      }
      return lines;
    }

    const t = data.totals || {};
    const sites = Array.isArray(data.sites) ? data.sites : [];
    const lines = [
      `Hosted app traffic (${data.startDay}..${data.endDay}, ${data.days}d, surface=${data.surface || "all"}):`,
      `  Total outside: ${t.visits || 0} visits · ${t.uniqueVisitors || 0} uniques · ${pct(t.engagement?.engagementRate)} engaged · avg ${fmtDuration(t.engagement?.avgActiveSeconds)} · new Twinkle signups ${t.funnel?.twinkleSignups || 0} · /app/:id views ${t.twinkleWebViews || 0}`,
      `  Excluded: ${t.audience?.ownerVisits || 0} owner self-visits · ${t.audience?.botHits || 0} bot hits`,
    ];
    if (!sites.length) {
      lines.push("  No hosted app traffic or live custom domains in window.");
    } else {
      for (const s of sites) {
        lines.push(
          `  ${s.host} (#${s.buildId} "${s.title || ""}" [${s.surface}]): ${s.visits} visits (${s.uniqueVisitors} uniq, ${pct(s.engagement?.engagementRate)} eng, avg ${fmtDuration(s.engagement?.avgActiveSeconds)}) · funnel badge:${s.funnel?.badgeOpens || 0} open:${s.funnel?.clickOpenOnTwinkle || 0} signin:${s.funnel?.signinTwinkleCompleted || 0} signup:${s.funnel?.twinkleSignups || 0} · boot ${pct(s.health?.bootRate)} err ${pct(s.health?.jsErrorRate)} · /app/${s.buildId}: ${s.twinkleWeb?.dailyViews || 0} views`
        );
      }
    }
    if (Array.isArray(data.topReferrers) && data.topReferrers.length > 0) {
      lines.push(`  Referrers: ${data.topReferrers.slice(0, 8).map((r) => `${r.bucket}:${r.visits}`).join(", ")}`);
    }
    if (Array.isArray(data.topCountries) && data.topCountries.length > 0) {
      lines.push(`  Countries: ${data.topCountries.slice(0, 8).map((c) => `${c.bucket}:${c.visits}`).join(", ")}`);
    }
    if (Array.isArray(data.alerts) && data.alerts.length > 0) {
      lines.push(`  Alerts: ${data.alerts.map((a) => `${a.host} ${a.kind}=${pct(a.rate)}`).join("; ")}`);
    }
    return lines;
  }
  if (operation.name === "app-host.errors") {
    const errors = Array.isArray(data.errors) ? data.errors : [];
    const bootAlerts = Array.isArray(data.bootAlerts) ? data.bootAlerts : [];
    const lines = [
      `Hosted app JS errors & boot health (${data.startDay}..${data.endDay}, ${data.days}d${data.buildId ? `, build #${data.buildId}` : ""}):`,
    ];
    if (!errors.length) {
      lines.push("  No JS errors recorded in window.");
    } else {
      for (const e of errors) {
        lines.push(
          `  #${e.buildId} v${e.versionId} ${e.host} [${e.kind}] ${e.affectedVisits}/${e.hostVisits || "?"} visits (${pct(e.affectedVisitRate)}, ${e.occurrences}x) · ${e.messageSample}${e.sourceSample ? ` (${e.sourceSample})` : ""} · last ${when(e.lastSeenAt)}`
        );
      }
    }
    if (bootAlerts.length > 0) {
      lines.push("  Boot / error-rate alerts:");
      for (const a of bootAlerts) {
        lines.push(
          `    #${a.buildId} ${a.host} "${a.title || ""}": ${a.visits} visits · boot ${pct(a.bootRate)} · JS err ${pct(a.jsErrorRate)} · avg boot ${a.avgBootMs != null ? `${a.avgBootMs}ms` : "-"}`
        );
      }
    }
    return lines;
  }
  if (operation.name === "app-host.domain-orders") {
    const orders = Array.isArray(data.orders) ? data.orders : [];
    const count = resolveDomainOrdersCount(data.count, orders.length);
    if (!orders.length) {
      return [data.open === false ? "No domain purchases recorded." : "No open domain purchases."];
    }
    return [
      `${count} ${data.open === false ? "" : "open "}domain purchase(s):`,
      ...orders.map((order) => `  #${order.id} ${formatDomainOrderLine(order)}`),
    ];
  }
  if (operation.name === "app-host.domain-vendor-prices.list") {
    const items = Array.isArray(data.items) ? data.items : [];
    if (!items.length) {
      return [
        data.tld
          ? `No domain vendor prices recorded for .${data.tld}.`
          : "No domain vendor prices recorded.",
      ];
    }
    return [
      `${data.count ?? items.length} vendor price(s)${data.tld ? ` for .${data.tld}` : ""}:`,
      ...items.map((row) => {
        const reg = row.registrationCents ? ` · reg ${usd(row.registrationCents)}` : "";
        const freshness = row.fresh === false ? "stale" : "fresh";
        return `  .${row.tld} · ${row.vendor} · renew ${usd(row.renewalCents)}${reg} · ${row.source} (${freshness}) · checked ${when(row.checkedAt)}`;
      }),
    ];
  }
  if (
    operation.name === "app-host.domain-vendor-prices.import" ||
    operation.name === "app-host.domain-vendor-prices.import.preview"
  ) {
    const items = Array.isArray(data.items) ? data.items : [];
    const header = data.dryRun
      ? `Dry run: would import ${data.count ?? items.length} checked vendor price(s). Nothing was written. Add --apply to write.`
      : `Imported ${data.count ?? items.length} checked vendor price(s):`;
    return [
      header,
      ...items.map((entry) => {
        const beforeDesc = entry.before
          ? `${usd(entry.before.renewalCents)} (${entry.before.source})`
          : "none";
        const afterDesc = entry.after
          ? `${usd(entry.after.renewalCents)} (${entry.after.source})`
          : "-";
        const tag = !entry.before ? "new" : entry.changed ? "updated" : "unchanged";
        return `  .${entry.tld} · ${entry.vendor} · ${beforeDesc} -> ${afterDesc} [${tag}]`;
      }),
    ];
  }
  if (operation.name === "app-host.reports") {
    if (!data.reports?.length) return ["No open app reports."];
    return [
      `${data.count} open report(s):`,
      ...data.reports.map((r) => `  #${r.id} app ${r.buildId} "${r.title || ""}" · ${r.reason}${r.details ? `: ${r.details}` : ""} · ${r.pageHost || ""} · ${when(r.createdAt)}`),
    ];
  }
  if (operation.name === "app-host.status") {
    const addresses = [data.activeSlug, ...(data.domains || [])].filter(Boolean).join(", ") || "none";
    return [`App ${data.buildId}: ${data.status} · version ${data.versionId ?? "-"} · addresses: ${addresses}${data.site?.takedownAt ? ` · taken down ${when(data.site.takedownAt)}` : ""}`];
  }
  const restoring = operation.name.startsWith("app-host.restore");
  if (data.dryRun) {
    return [`Dry run: would ${restoring ? "restore" : "take down"} app ${data.buildId} (now ${data.current}) at ${(data.addresses || []).filter(Boolean).join(", ") || "its addresses"}. Nothing was written. Add --confirm to apply.`];
  }
  return [`${restoring ? "Restored" : "Took down"} app ${data.buildId} at every lumine.app address and its own domains (within seconds).${restoring ? "" : " Its signed-in sessions there ended. twin-kle.com is unchanged."}`];
}
