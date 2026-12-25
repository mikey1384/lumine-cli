// `lumine admin preview-gpu status|switch` (twinkle-api
// controllers/cli/admin/previewGpu.ts): the owner's switch and daily limit for
// Lumine's looks at heavy 3D apps on a rented graphics machine.
//   status                                     switch, limit, last 7 days
//   switch --mode on|owner|off [--daily-cents N]   owner only, no deploy
// Owner means only the owner account's own Lumine jobs use it, for testing.
export const PREVIEW_GPU_USAGE =
  "Usage: lumine admin preview-gpu status | switch --mode on|owner|off [--daily-cents <n>]";

function invalid(message) {
  const error = new Error(message);
  error.code = "CLI_ADMIN_CLI_VALIDATION";
  return error;
}

export function buildPreviewGpuOperation({ action, options = {} }) {
  if (!action || action === "status") {
    return { name: "preview-gpu.status", method: "GET", path: "/cli/admin/preview-gpu/status",
      body: undefined, mutates: false, requiresRun: false };
  }
  if (action === "switch") {
    const mode = String(options.adminMode || "");
    if (!["on", "owner", "off"].includes(mode)) throw invalid("--mode is on, owner or off.");
    const cents = String(options.adminDailyCents || "");
    if (cents && !/^\d{1,5}$/.test(cents)) throw invalid("--daily-cents is a whole number of US cents.");
    return { name: "preview-gpu.switch", method: "POST", path: "/cli/admin/preview-gpu/switch",
      body: { mode, ...(cents ? { dailyCents: Number(cents) } : {}) }, mutates: true, requiresRun: false };
  }
  throw invalid(PREVIEW_GPU_USAGE);
}

const MODE_TEXT = {
  on: "every member's heavy 3D apps",
  owner: "the owner's own Lumine jobs only",
  off: "nobody; our own server does every look",
};

export function formatPreviewGpuResult({ operation, data = {} }) {
  const used = `RunPod previews: ${data.mode || "unknown"} (${MODE_TEXT[data.mode] || "unknown"})`;
  if (operation.name === "preview-gpu.switch") {
    return [
      `${used}, confirmed by reading it back.${data.dailyLimitCents === undefined ? "" : ` Daily limit $${(data.dailyLimitCents / 100).toFixed(2)}.`}`,
      `New jobs follow within ${data.effectiveWithinSeconds ?? 30} s; a running job lets its machine go within about a minute.`,
    ];
  }
  const lines = [`${used}. Daily limit $${(Number(data.dailyLimitCents || 0) / 100).toFixed(2)}.`];
  if (data.source === "store_unavailable") lines.push("  The switch table could not be read, so the default applies.");
  if (!data.configured) lines.push("  No RunPod key is saved on the server, so no machine can start.");
  if (!data.ledgerReady) lines.push("  The spending table could not be read, so no machine can start.");
  for (const day of data.byDay || []) {
    lines.push(`  ${day.day}: ${day.jobs} job(s), ${day.looks} look(s), ${day.fallbacks} done by our server instead, $${Number(day.costUsd).toFixed(2)}, start ${day.averageStartMs === null ? "n/a" : `${Math.round(day.averageStartMs / 1000)} s`}`);
  }
  if (data.endReasons?.length) lines.push(`  Ended: ${data.endReasons.map((row) => `${row.endReason} ${row.jobs}`).join(", ")}`);
  if (data.ledgerReady && !data.byDay?.length) lines.push("  No jobs in the last 7 days.");
  return lines;
}
