// `lumine admin reply-shows status|switch` (twinkle-api
// controllers/cli/admin/replyShows.ts): Lumine's idea cards. Counts only.
//   status [--days 1..30]          made, seen, played, picked, misses and cost
//   switch --mode on|owner|off     owner only, no deploy
// The full daily run reads `status --days 7 --json` into reply-shows.json.
export const REPLY_SHOWS_USAGE =
  "Usage: lumine admin reply-shows status [--days 1..30] | switch --mode on|owner|off";

function invalid(message) {
  const error = new Error(message);
  error.code = "CLI_ADMIN_CLI_VALIDATION";
  return error;
}

export function buildReplyShowsOperation({ action, options = {} }) {
  if (!action || action === "status") {
    const days = options.adminDays === "" || options.adminDays == null ? 7 : Number(options.adminDays);
    if (!Number.isInteger(days) || days < 1 || days > 30) throw invalid("--days must be 1 to 30.");
    return { name: "reply-shows.status", method: "GET", path: `/cli/admin/reply-shows/status?days=${days}`,
      body: undefined, mutates: false, requiresRun: false };
  }
  if (action === "switch") {
    const mode = String(options.adminMode || "");
    if (!["on", "owner", "off"].includes(mode)) throw invalid("--mode is on, owner or off.");
    return { name: "reply-shows.switch", method: "POST", path: "/cli/admin/reply-shows/switch",
      body: { mode }, mutates: true, requiresRun: false };
  }
  throw invalid(REPLY_SHOWS_USAGE);
}

const MODE_TEXT = { on: "everyone", owner: "the owner's own projects only", off: "nobody" };
const SOURCE_TEXT = { lumine: "built-in Lumine", agent: "duty agents" };

export function formatReplyShowsResult({ operation, data = {} }) {
  const mode = `Idea cards: ${data.mode || "unknown"} (${MODE_TEXT[data.mode] || "unknown"})`;
  if (operation.name === "reply-shows.switch") {
    return [`${mode}, confirmed by reading it back. New replies follow within ${data.effectiveWithinSeconds ?? 30} s.`];
  }
  const lines = [`${mode}. Built-in Lumine makes at most ${data.dailyLimit} a day.`];
  if (!data.measured) return [...lines, "  The report could not be read: this is unmeasured, not a quiet week."];
  for (const row of data.shows || []) {
    lines.push(`  ${row.day} ${SOURCE_TEXT[row.source] || row.source}: ${row.shows} made for ${row.creators} creator(s) in ${row.builds} project(s), ${row.seen} seen, ${row.touched} played, ${row.picked} picked, ${row.keptTheirs} kept theirs${row.averageMs === null ? "" : `, ready in ${Math.round(row.averageMs / 1000)} s`}`);
  }
  if (!data.shows?.length) lines.push(`  None made in the last ${data.days} days.`);
  for (const row of data.misses || []) {
    lines.push(`  ${row.day} ${SOURCE_TEXT[row.source] || row.source}: ${row.misses} without cards, ${row.reason}`);
  }
  for (const row of data.costs || []) lines.push(`  ${row.day} cost: $${row.costUsd.toFixed(2)} in ${row.calls} AI call(s)`);
  return lines;
}
