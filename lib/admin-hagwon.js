// `lumine admin hagwon …`: hagwon students (enrolled until marked as left),
// and which supermod to contact at each branch. Mikey only, any time, no daily run.

export const HAGWON_USAGE =
  "Use: lumine admin hagwon [status] | students [--branch <name>] | enroll <username|userId> --branch <name> [--checked] | left <username|userId> | not-ours <username|userId> | contacts | contact <username|userId> --branch <name> [--remove] | email <username|userId> --branch <name> --mode on|off [--json]";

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
  // enroll: Mikey's yes, for now; the branch still looks. --checked: the branch said yes.
  // left: they went and stopped. not-ours: the branch never knew them.
  if (action === "enroll" || action === "left" || action === "not-ours") {
    const user = String(target || "").trim();
    if (!user) throw validationError(HAGWON_USAGE);
    return operation(`hagwon.students.${action === "not-ours" ? "left" : action}`, "POST", `${BASE}/students`, {
      user,
      ...(action === "enroll"
        ? { branch: oneBranch(options.adminBranch), ...(options.adminChecked ? { checked: true } : {}) }
        : { left: true, ...(action === "not-ours" ? { notOurs: true } : {}) }),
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
  // the check email to a branch's contact while students wait
  if (action === "email") {
    const user = String(target || "").trim();
    const mode = String(options.adminMode || "");
    if (!user || (mode !== "on" && mode !== "off")) throw validationError(HAGWON_USAGE);
    return operation("hagwon.contacts.email", "POST", `${BASE}/contacts/email`, {
      user,
      branch: oneBranch(options.adminBranch),
      mode,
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
    const lines = (data.branches || []).map(
      (b) =>
        `${b.branch}: ${(b.contacts || []).map((c) => `${c.username}${c.email ? ` (check email on, last ${day(c.lastEmailAt)})` : ""}`).join(", ") || "no contact confirmed (lumine admin hagwon contacts)"}`,
    );
    // an older server sends no staff: not measured, which is not zero
    if (!data.staff) return lines;
    return [
      ...lines,
      "What branch staff did with our emails (60 days):",
      ...data.staff.map(
        (p) =>
          `  ${p.username} (${p.branch}) · ${p.waiting} waiting · emailed ${p.emails} · opened ${p.opened}${p.lastOpenedAt ? ` (last ${day(p.lastOpenedAt)})` : ""} · yes ${p.yes} · no ${p.no}${p.lastAnswerAt ? ` (last ${day(p.lastAnswerAt)})` : ""} · parents asked ${p.parentAsks}, opened ${p.openedFromAsk}, answered ${p.answeredFromAsk}${p.tooLate ? ` · link too old ${p.tooLate}` : ""}${p.saidNotMe ? ` · not me ${p.saidNotMe}` : ""}`,
      ),
      ...(data.staff.length ? [] : ["  nobody yet"]),
    ];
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
          `  ${w.username} (#${w.userId}) · ${w.branch ? `says ${w.branch}` : "says they don't go anymore"}${w.leftAt ? ` · left ${w.lastBranch} ${day(w.leftAt)}` : w.lastBranch ? ` · enrolled at ${w.lastBranch}` : ""} · since ${day(w.claimedAt)}${w.named === false && w.branch ? " · no name for the branch yet" : ""}`,
      ),
      ...(data.toCheck?.length ? ["", `${data.toCheck.length} in on Mikey's yes, for their branch to check:`] : []),
      ...(data.toCheck || []).map((s) => `  ${s.username} (#${s.userId}) · ${s.branch} · since ${day(s.enrolledAt)}`),
      ...(data.noAnswer || []).map((n) => `${n.branch}: ${n.username} was emailed and reminded (last ${day(n.lastEmailAt)}), and ${n.waiting} still wait. Yours to follow up.`),
      ...(data.answers?.length ? ["", "Answered on the branch page in the last 7 days:"] : []),
      ...(data.answers || []).map((a) => `  ${a.username} (#${a.userId}) · ${a.branch} · ${a.yes ? "confirmed" : a.tookBack ? "Mikey's yes taken back" : "not theirs"} by ${a.by} · ${day(a.at)}`),
    ];
  }
  if (name === "hagwon.students.enroll") {
    return [
      `${data.username} (#${data.userId}) is enrolled at ${data.branch} ${data.toCheck ? "for now. It counts already; the branch can confirm it or take it back." : "until marked as left."}`,
    ];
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
      `${data.username} (#${data.userId}) is ${data.notOurs ? "not that branch's student, and no longer counts as a hagwon student" : "marked as left"}.${data.returned ? " They are a Learner again until a parent passes the card check." : ""}${data.freeForLife ? " Twinkle stays free for them: they joined before December 2026." : ""}`,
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
  if (name === "hagwon.contacts.email") {
    return [
      data.email
        ? `${data.username} gets an email when new students wait at ${data.branch}: weekdays at 1 PM Korea, at most one a day.`
        : `${data.username} gets no more emails about ${data.branch}.`,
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
