// `lumine admin closings ...` (twinkle-api controllers/cli/admin/closings.ts):
// accounts being closed. Every daily run lists them and brings Mikey the ones
// that need him. Nothing is erased by a clock.
//   list                                  what needs Mikey, the rest, and the last 30 days
//   look <userId>                         what erasing it would remove: rows counted, stored files
//                                         named. Reads only
//   start|stop <userId> --reason <why> [--confirm]
//                                         start: signed out at once, 30 days to undo.
//                                         stop: open again as before
//   erase <userId> --reason <why> [--keep-apps <ids>] [--delete-apps <ids>] [--confirm]
//                                         for good. Only after the 30 days, and every app
//                                         others use needs Mikey's keep or delete
export const CLOSINGS_USAGE = "Usage: lumine admin closings list | look <userId> | start|stop|erase <userId> --reason <why> [--keep-apps <ids>] [--delete-apps <ids>] [--confirm]";

const NEEDS = {
  stopped_by_other_parent: "one parent asked, another stopped it: close it or keep it?",
  due: "the 30 days are over: delete it for good or keep it?",
  safety_hold: "under a safety hold, so nothing may be deleted",
  nobody_can_undo: "the parent who asked is no longer connected, so only you can undo it",
};
const STATES = { asked: "waiting for the teen", closing: "closing", review: "stopped by another parent", stopped: "kept", erased: "deleted" };

function invalid(message) {
  const error = new Error(message);
  error.code = "CLI_ADMIN_CLI_VALIDATION";
  return error;
}

function appList(value, flag) {
  if (!value) return [];
  const ids = value.split(",").map((id) => id.trim());
  if (ids.some((id) => !/^[1-9]\d*$/.test(id))) throw invalid(`${flag} takes app numbers, like 12,34.`);
  return ids.map(Number);
}

export function buildClosingsOperation({ action, target, options = {} }) {
  if (options.adminConfirm && options.adminConfirm !== "true") throw invalid("Pass --confirm on its own, without a value.");
  const confirmed = options.adminConfirm === "true";
  if (confirmed && options.adminDryRun) throw invalid("Choose --confirm or --dry-run, not both.");
  const look = (preview) => ({
    name: "closings.list",
    method: "GET",
    path: "/cli/admin/closings",
    body: undefined,
    mutates: false,
    requiresRun: false,
    ...(preview ? { preview } : {}),
  });
  if (!action || action === "list") return look();
  const lookAt = (preview) => ({
    name: "closings.look",
    method: "GET",
    path: `/cli/admin/closings/${target}/look`,
    body: undefined,
    mutates: false,
    requiresRun: false,
    ...(preview ? { preview } : {}),
  });
  const known = /^[1-9]\d*$/.test(String(target || "")) && (options.positional || []).length <= 4;
  if (action === "look" && known) return lookAt();
  const reason = String(options.adminReason || "").trim();
  if (!["start", "stop", "erase"].includes(action) || !known) throw invalid(CLOSINGS_USAGE);
  if (!reason) throw invalid("Say why with --reason <text>.");
  const apps = { keepApps: appList(options.adminKeepApps, "--keep-apps"), deleteApps: appList(options.adminDeleteApps, "--delete-apps") };
  if (action !== "erase" && (apps.keepApps.length || apps.deleteApps.length)) throw invalid("Only erase takes apps.");
  if (!confirmed && action === "erase") return lookAt({ step: action, userId: Number(target) });
  if (!confirmed) return look({ step: action, userId: Number(target) });
  return {
    name: `closings.${action}`,
    method: "POST",
    path: `/cli/admin/closings/${target}/${action}`,
    body: action === "erase" ? { reason, ...apps } : { reason },
    mutates: true,
    requiresRun: false,
  };
}

// Korean dates
const kst = (seconds) => (seconds ? new Date((Number(seconds) + 9 * 3600) * 1000).toISOString().slice(0, 10) : "-");

function closingLines(item) {
  const when = item.state === "closing" ? ` · ${item.daysLeft ? `${item.daysLeft} day(s) left` : "30 days over"}, day ${kst(item.eraseAt)}` : ` · since ${kst(item.changedAt)}`;
  const lines = [`  ${item.username || "account"} (#${item.userId}) · ${STATES[item.state] || item.state}${when} · asked by ${item.askedBy || "someone who left"} on ${kst(item.askedAt)}`];
  if (item.state !== "erased" && item.state !== "stopped") {
    lines.push(`    ${item.xp} XP · ${item.coins} Coins · ${item.publicApps} public app(s) · last active ${kst(item.lastActive)} · other parents ${item.otherParents}`);
  }
  for (const need of item.needs || []) lines.push(`    needs you: ${NEEDS[need] || need}`);
  return lines;
}

const FILE_KINDS = { photo: "profile photos", ai_picture: "AI pictures", story: "AI Story pictures and sound", card: "AI Card art", mission: "mission screenshots", app_cover: "app covers", app_upload: "uploads and documents in those apps", ai_chat: "files in chats with Zero and Ciel" };

// every stored file by name, so nothing goes that Mikey couldn't see first
function fileLines(files) {
  if (!files) return ["The server can't name the stored files yet, so don't erase before its next release."];
  const kinds = Object.entries(files);
  const total = kinds.reduce((sum, [, keys]) => sum + keys.length, 0);
  return [
    `Stored files that would go (${total}, smaller copies included):`,
    ...kinds.flatMap(([kind, keys]) => [`  ${FILE_KINDS[kind] || kind} (${keys.length})`, ...keys.map((key) => `    ${key}`)]),
    "  Apps Mikey still decides on aren't in this list.",
  ];
}

function lookLines({ preview }, data) {
  const { userId, safetyHold, appsThatGo = [], appsToDecide = [], files, erased = [], unplanned = [], missingPermissions = [] } = data;
  const total = erased.reduce((sum, { rows }) => sum + rows, 0);
  return [
    `Erasing #${userId} would delete ${total} rows in ${erased.length} tables, its private chats with Zero and Ciel, its own files and cards, and ${appsThatGo.length} private app(s).`,
    ...erased.slice(0, 40).map(({ table, rows }) => `  ${table}: ${rows}`),
    ...(erased.length > 40 ? [`  and ${erased.length - 40} smaller ones (--json shows all)`] : []),
    ...fileLines(files),
    ...appsToDecide.map(({ id, title, isPublic }) => `  Mikey decides, keep or delete: app ${id} "${title}"${isPublic ? " (public)" : ""}`),
    ...(safetyHold ? ["STOPPED: a safety report or hold is open. Nothing may be erased."] : []),
    ...(unplanned.length ? [`STOPPED: these tables have no plan yet: ${unplanned.join(", ")}`] : []),
    ...(missingPermissions.length ? [`STOPPED: the live server isn't allowed to do ${missingPermissions.length} of the steps yet (--json names them).`] : []),
    "Posts, comments and messages with others stay, without the name.",
    ...(preview ? ["Nothing changed. This can't be undone: add --confirm only after Mikey's yes for this one account."] : []),
  ];
}

export function formatClosingsResult({ operation, data = {} }) {
  if (operation.name === "closings.look") return lookLines(operation, data);
  if (operation.name === "closings.erase") {
    return [`#${data.userId} is erased: ${data.rows} rows, ${data.files} files, ${data.chats} private AI chat(s), apps deleted ${(data.appsDeleted || []).join(", ") || "none"}, apps kept ${(data.appsKept || []).join(", ") || "none"}.`];
  }
  if (operation.name === "closings.start" || operation.name === "closings.stop") {
    if (!data.changed) return [`#${data.userId}: nothing to change, it is ${data.state === "closing" ? "closing already" : "open"}.`];
    return [data.state === "closing" ? `#${data.userId} is closing: signed out now, and yours to decide on ${kst(data.eraseAt)}.` : `#${data.userId} is open again.`];
  }
  const { needsMikey = [], open = [], lately = [] } = data;
  const part = (title, items) => [`${title} (${items.length})`, ...items.flatMap(closingLines), ""];
  const lines = [...part("Needs Mikey", needsMikey), ...part("Closing or waiting", open), ...part("Kept or deleted in the last 30 days", lately)];
  if (data.truncated) lines.push("The list was cut short, so there may be more.", "");
  const { preview } = operation;
  if (preview) {
    lines.push(
      preview.step === "start" ? `#${preview.userId} would be signed out at once, with 30 days to undo.` : `#${preview.userId} would be open again.`,
      "Nothing changed. Add --confirm only after Mikey's yes for this one account.",
    );
  }
  return lines;
}
