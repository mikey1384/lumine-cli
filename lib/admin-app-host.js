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
  "Usage: lumine admin app-host status <app> | reports | domain-orders [--all] | takedown <app> --reason <why> [--confirm] | restore <app> --reason <why> [--confirm] | domain-vendor-prices list [--tld <tld>] | domain-vendor-prices import <file.json> [--apply] [--json]";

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

export function formatAppHostResult({ operation, data = {} }) {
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
