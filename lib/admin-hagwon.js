// `lumine admin hagwon …`: hagwon students (enrolled until marked as left),
// and which supermod to contact at each branch. Mikey only, any time, no daily run.

export const HAGWON_USAGE =
  "Use: lumine admin hagwon [status] | students [--branch <name>] | enroll <username|userId> --branch <name> | left <username|userId> | contacts | contact <username|userId> --branch <name> [--remove] [--json]";

const BASE = "/cli/admin/hagwon";

function validationError(message) {
  const error = new Error(message);
  error.code = "CLI_ADMIN_CLI_VALIDATION";
  return error;
}

const operation = (name, method, path, body, extra = {}) => ({
  name,
  method,
  path,
  body,
  mutates: method !== "GET",
  requiresRun: false,
  ...extra,
});

function oneBranch(raw) {
  const names = String(raw || "").split(",").map((name) => name.trim()).filter(Boolean);
  if (names.length !== 1) throw validationError("Name exactly one --branch <name>.");
  return names[0];
}

export function buildHagwonOperation({ action, target, options }) {
  if (!action || action === "status") {
    return operation("hagwon.status", "GET", `${BASE}/contacts`);
  }
  if (action === "students") {
    const branch = options.adminBranch ? `?branch=${encodeURIComponent(oneBranch(options.adminBranch))}` : "";
    return operation("hagwon.students.list", "GET", `${BASE}/students${branch}`);
  }
  if (action === "enroll" || action === "left") {
    const user = String(target || "").trim();
    if (!user) throw validationError(HAGWON_USAGE);
    return operation(`hagwon.students.${action}`, "POST", `${BASE}/students`, {
      user,
      ...(action === "left" ? { left: true } : { branch: oneBranch(options.adminBranch) }),
    });
  }
  if (action === "contacts") {
    return operation("hagwon.contacts.suggest", "GET", `${BASE}/contacts/suggest`, undefined, {
      timeoutMs: 150000,
    });
  }
  if (action === "contact") {
    const user = String(target || "").trim();
    if (!user) throw validationError(HAGWON_USAGE);
    return operation("hagwon.contacts.set", "POST", `${BASE}/contacts`, {
      user,
      branch: oneBranch(options.adminBranch),
      ...(options.adminRemove ? { remove: true } : {}),
    });
  }
  throw validationError(HAGWON_USAGE);
}

// Korean dates
const day = (seconds) =>
  Number(seconds) > 0
    ? new Date((Number(seconds) + 9 * 3600) * 1000).toISOString().slice(0, 10)
    : "-";

export function hagwonResultLines({ operation: { name }, data }) {
  if (name === "hagwon.status") {
    return (data.branches || []).map(
      (b) =>
        `${b.branch}: ${(b.contacts || []).map((c) => c.username).join(", ") || "no contact confirmed (lumine admin hagwon contacts)"}`,
    );
  }
  if (name === "hagwon.students.list") {
    const students = data.students || [];
    const enrolled = students.filter((s) => !s.leftAt);
    return [
      `${enrolled.length} enrolled, ${students.length - enrolled.length} left`,
      ...enrolled.map((s) => `  ${s.username} (#${s.userId}) · ${s.branch} · since ${day(s.enrolledAt)} · last active ${day(s.lastActive)}`),
      ...(data.waiting?.length ? ["", `${data.waiting.length} waiting for Mikey:`] : []),
      ...(data.waiting || []).map(
        (w) =>
          `  ${w.username} (#${w.userId}) · ${w.branch ? `says ${w.branch}` : "says they don't go anymore"}${w.leftAt ? ` · left ${w.lastBranch} ${day(w.leftAt)}` : w.lastBranch ? ` · enrolled at ${w.lastBranch}` : ""} · since ${day(w.claimedAt)}`,
      ),
    ];
  }
  if (name === "hagwon.students.enroll") {
    return [`${data.username} (#${data.userId}) is enrolled at ${data.branch} until marked as left.`];
  }
  if (name === "hagwon.students.left") {
    if (!data.wasEnrolled) {
      return [
        data.claimTurnedDown
          ? `${data.username} (#${data.userId}) was only waiting, and is off the list now.`
          : `Nothing changed: ${data.username} (#${data.userId}) wasn't enrolled.`,
      ];
    }
    return [
      `${data.username} (#${data.userId}) is marked as left.${data.freeForLife ? " Twinkle stays free for them: they joined before December 2026." : ""}`,
    ];
  }
  if (name === "hagwon.contacts.suggest") {
    const lines = (data.supermods || []).map((s) => {
      const where = (s.branches || []).map((b) => b.displayName).join(" or ");
      const seen =
        s.status === "assigned"
          ? `${where} (${s.share}% over ${s.days} days)`
          : s.status === "not_read"
            ? "not read this time, run it again"
            : `${where ? `${where}? ` : ""}${s.reason || "unknown"}`;
      return `${s.username} (#${s.userId}): ${seen}, last active ${day(s.lastActive)}`;
    });
    return [
      ...(lines.length ? lines : ["No supermods."]),
      "",
      "These are guesses. Confirm one: lumine admin hagwon contact <username> --branch <name>",
    ];
  }
  if (name === "hagwon.contacts.set") {
    return [
      data.removed
        ? `${data.username} is no longer the contact for ${data.branch}.`
        : `Contact ${data.username} about ${data.branch}.`,
    ];
  }
  return [JSON.stringify(data, null, 2)];
}
