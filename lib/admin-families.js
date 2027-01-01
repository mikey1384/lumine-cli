// `lumine admin families ...` (twinkle-api controllers/cli/admin/families.ts):
// parents, and grown-ups waiting to be let in, for the owner and the daily run.
//   list                            everyone, newest first, and where each is held up
//   note <userId> [--suggestion let_in|parent|decline|ask_more] --note <evidence>
//                                   a recommendation Mikey sees; --suggestion is
//                                   only for someone who is waiting
//   approve-reply <request> --from <email>
//                                   a parent answered "I agree" to an under-14
//                                   sign-up email, and someone read it. The
//                                   address must be the one that was asked.
//   add-reply <request> --from <email> --message <their words> --at <time>
//                                   a reply that landed in another inbox: an
//                                   agent reads it and Mikey gets the card.
//                                   Approves nothing. --at: when it arrived,
//                                   e.g. 2026-12-25T22:46+09:00
//   reply-mail on|off               whether parents' replies come straight to
//                                   Twinkle's server (owner only)
//   card-check on|off               whether approving an under-14 sign-up takes
//                                   a card or an emailed reply (owner only)
//   connect|disconnect <parentUserId> --child <childUserId> --reason <why>
//                                   only with Mikey's yes for these two. The
//                                   child is told; a teen is asked first.
// The rest lets nobody in, connects no child and writes to no one. Mikey
// answers on the approval cards. No daily run is needed.
export const FAMILIES_USAGE =
  "Usage: lumine admin families list | note <userId> [--suggestion let_in|parent|decline|ask_more] --note <evidence> | approve-reply <request> --from <email> | add-reply <request> --from <email> --message <their words> --at <time> | connect|disconnect <parentUserId> --child <childUserId> --reason <why> | card-check on|off | reply-mail on|off";

const SUGGESTIONS = {
  let_in: "let them in",
  parent: "make it a parent account",
  decline: "don't let them in",
  ask_more: "ask them more first",
};
const STUCK = {
  email_not_confirmed: "has not confirmed their email",
  no_child_added: "has not added a child",
  child_has_not_answered: "their child has not answered",
  waiting_for_mikey: "waiting for Mikey's answer on the card",
  card_check_not_done: "asked for a card check, not done yet",
};

function invalid(message) {
  const error = new Error(message);
  error.code = "CLI_ADMIN_CLI_VALIDATION";
  return error;
}

export function buildFamiliesOperation({ action, target, options = {} }) {
  if (!action || action === "list") {
    return {
      name: "families.list",
      method: "GET",
      path: "/cli/admin/families",
      body: undefined,
      mutates: false,
      requiresRun: false,
    };
  }
  if (action === "note") {
    const userId = String(target || "").trim();
    if (!/^[1-9]\d*$/.test(userId)) throw invalid(FAMILIES_USAGE);
    const suggestion = String(options.familySuggestion || "").trim();
    if (suggestion && !Object.hasOwn(SUGGESTIONS, suggestion)) {
      throw invalid(`--suggestion is one of: ${Object.keys(SUGGESTIONS).join(", ")}.`);
    }
    const note = String(options.note || "").trim();
    if (!note) throw invalid("Write the evidence with --note <text>.");
    return {
      name: "families.note",
      method: "POST",
      path: `/cli/admin/families/${userId}/note`,
      body: { ...(suggestion ? { suggestion } : {}), note },
      mutates: true,
      requiresRun: false,
    };
  }
  if (action === "connect" || action === "disconnect") {
    const parent = String(target || "").trim();
    const child = String(options.familyChild || "").trim();
    const reason = String(options.adminReason || "").trim();
    if (![parent, child].every((id) => /^[1-9]\d*$/.test(id)) || !reason) throw invalid(FAMILIES_USAGE);
    return {
      name: `families.${action}`,
      method: "POST",
      path: `/cli/admin/families/${parent}/${action}`,
      body: { childUserId: Number(child), reason },
      mutates: true,
      requiresRun: false,
    };
  }
  if (action === "card-check" || action === "reply-mail") {
    const mode = String(target || "").trim();
    if (mode !== "on" && mode !== "off") throw invalid(FAMILIES_USAGE);
    return {
      name: `families.${action.replace("-", "_")}`,
      method: "POST",
      path: `/cli/admin/families/${action}`,
      body: { mode },
      mutates: true,
      requiresRun: false,
    };
  }
  if (action === "add-reply") {
    const request = String(target || "").trim();
    const from = String(options.familyFrom || "").trim();
    const text = String(options.adminMessage || "").trim();
    const receivedAt = Math.floor(Date.parse(String(options.familyAt || "")) / 1000);
    if (!/^[1-9]\d*$/.test(request) || !from.includes("@") || !text) throw invalid(FAMILIES_USAGE);
    // without a zone the time would mean something else on another computer
    if (!receivedAt || !/(Z|[+-]\d\d:?\d\d)$/.test(options.familyAt)) {
      throw invalid("Say when it arrived, with the time zone: --at 2026-12-25T22:46+09:00");
    }
    return {
      name: "families.add_reply",
      method: "POST",
      path: `/cli/admin/families/requests/${request}/add-reply`,
      body: { from, text, receivedAt },
      mutates: true,
      requiresRun: false,
    };
  }
  if (action === "approve-reply") {
    const request = String(target || "").trim();
    const from = String(options.familyFrom || "").trim();
    if (!/^[1-9]\d*$/.test(request) || !from.includes("@")) throw invalid(FAMILIES_USAGE);
    return {
      name: "families.approve_reply",
      method: "POST",
      path: `/cli/admin/families/requests/${request}/approve-reply`,
      body: { from },
      mutates: true,
      requiresRun: false,
    };
  }
  throw invalid(FAMILIES_USAGE);
}

const day = (seconds) => (seconds ? new Date(Number(seconds) * 1000).toISOString().slice(0, 10) : "-");

function personLines(person) {
  const lines = [
    `${person.username} (#${person.userId}) · joined ${day(person.joinedAt)} (${person.days} day(s) ago)${person.kind === "parent" ? "" : ` · last active ${day(person.lastActive)}`} · email ${person.emailConfirmed ? "confirmed" : "not confirmed"}${person.age ? ` · age ${person.age}` : ""}`,
  ];
  if (person.reason) lines.push(`  says: ${person.reason.choice}${person.reason.detail ? ` - ${person.reason.detail}` : ""}`);
  if (person.namedMembers?.length) {
    lines.push(`  members they named: ${person.namedMembers.map((member) => member.username ?? member).join(", ")}`);
  }
  for (const child of person.children || []) {
    lines.push(`  child ${child.username} (#${child.userId}) · ${child.state} since ${day(child.since)}${child.age ? ` · age ${child.age}` : ""} · last active ${day(child.lastActive)}`);
  }
  if (person.stuckAt) lines.push(`  held up: ${STUCK[person.stuckAt] || person.stuckAt}`);
  if (person.note) {
    lines.push(`  note ${day(person.note.at)}${person.note.suggestion ? ` (${SUGGESTIONS[person.note.suggestion] || person.note.suggestion})` : ""}: ${person.note.note}`);
  }
  return lines;
}

const PARTS = {
  connect: "connected a child", password: "child's password", hagwon: "hagwon", limits: "time limit or bedtime",
  chat: "chat setting", pause: "pause", accounts: "child's other account", invite: "invited the other parent", idea: "sent an idea",
};
const HAGWON = { confirmed: "hagwon, confirmed", says: "says hagwon", outside: "says no hagwon", not_known: "hagwon not known" };
// Korean dates
const kst = (seconds) => (seconds ? new Date((Number(seconds) + 9 * 3600) * 1000).toISOString().slice(0, 10) : "-");

/** Do parents come back to their page, and what do they use there? */
export function parentUseLines(use) {
  if (!use) return ["Parents' visits: this server doesn't record them yet (not measured, not zero)."];
  if (use.status === "unavailable") return ["Parents' visits could not be read (not checked, not zero)."];
  if (use.status === "not_recording") return ["Parents' visits: nothing recorded yet."];
  const group = (name, g) =>
    `${name}: ${g.parents} parents (${g.new7d} new in 7 days) · ${g.withChild} have a child · ${g.seen7d} opened the page in 7 days · ${g.cameBack} came back on a later day, ${g.neverCameBack} never did, ${g.notRecorded} joined before visits were recorded · ${g.usedSomething} used something · ${g.childUsedIt} have a child who signed in`;
  const came = {
    yes: "came back", no: "never came back", joined_today: "joined today", not_recorded: "joined before visits were recorded",
  };
  return [
    `Parents' visits, recorded since ${kst(use.recordingSince)} (Korean dates)`,
    group("Hagwon families", use.hagwon),
    group("Everyone else", use.others),
    ...use.parents.map(
      (p) =>
        `  ${p.username} (#${p.userId}) · joined ${kst(p.joinedAt)} · ${HAGWON[p.hagwon] || p.hagwon} · ${came[p.cameBack] || p.cameBack}${p.daysSeen ? `, seen on ${p.daysSeen} day(s), last ${kst(p.lastSeenAt)}` : ""} · used: ${p.used.map((part) => PARTS[part] || part).join(", ") || "nothing yet"} · ${p.children ? `${p.childrenActive} of ${p.children} children signed in, ${p.childrenActive7d} in 7 days` : "no child connected"}${p.stuckAt ? ` · held up: ${STUCK[p.stuckAt] || p.stuckAt}` : ""}`,
    ),
  ];
}

/** How many hagwon students under 18 have a parent connected? */
export function hagwonParentLines(count) {
  if (!count) return ["Hagwon students with a parent: this server doesn't count them yet (not measured, not zero)."];
  if (count.status !== "ok") return ["Hagwon students with a parent could not be counted (not checked, not zero)."];
  return [
    `Hagwon students under 18 with a parent connected: ${count.withParent} of ${count.students} · joined in the last 14 days: ${count.new14dWithParent} of ${count.new14d}`,
  ];
}

// Preserve older servers' activity counts without inventing cohort outcomes.
function childAccountLines(report) {
  if (!["ok", "alert"].includes(report?.status)) return ["Child signups unavailable."];
  const count = (v) => Number.isSafeInteger(v) && v >= 0 ? v : "unknown";
  const lines = ["Child signups", ...(report.alerts || [])];
  if (Array.isArray(report.needsHelp)) {
    for (const row of report.needsHelp) {
      lines.push(`  ${row.username} · ${row.at}${row.approvalEndsAt ? " · approval ends " + kst(row.approvalEndsAt) + " KST" : ""}`);
    }
  } else {
    lines.push("Priority help list unavailable. Check individual holds.");
  }
  for (const [label, window] of [["24 hours", report.last24h], ["7 days", report.last7d]]) {
    if (!window) {
      lines.push(`${label} · signup activity unavailable`);
      continue;
    }
    lines.push(
      `${label} · form ${count(window.parentsOpenedForm)} · card page ${count(window.parentsOpenedCardPage)} · passed ${count(window.parentsPassedCard)} · email requested ${count(window.parentsAskedForEmail)} · agreed by email ${count(window.parentsAgreedByEmail)} · accounts made ${count(window.accountsMade)} · under 14 made ${count(window.accountsMadeUnder14)}`,
    );
    const c = window.cardCohort;
    if (!c) {
      lines.push("  Card cohort and return tracking unavailable.");
      continue;
    }
    lines.push(
      `  Card starts ${count(c.starts)} · parents ${count(c.parents)} · passed and linked ${count(c.passedAndLinked)} · linked without a pass ${count(c.linkedWithoutCardPass)} · no active link ${count(c.noActiveLink)} · return unknown ${count(c.unknownReturn)}`,
    );
    const r = c.cancelOrBack;
    lines.push(r
      ? `  Cancel or Back ${count(r.parents)} · email visible ${count(r.emailVisible)} · requested ${count(r.emailRequested)} · approved ${count(r.emailApproved)} · completed ${count(r.emailCompleted)}`
      : "  Cancel or Back outcomes unavailable.");
  }
  if (Array.isArray(report.attempts)) {
    lines.push(`Requests in 14 days (${report.attempts.length})`);
    for (const a of report.attempts) {
      lines.push(`  ${a.username} · #${a.approvalId} · ${a.route} · ${a.outcome} · ${a.connection}`);
    }
  } else lines.push("Request history unavailable.");
  return lines;
}

export function formatFamiliesResult({ operation, data = {} }) {
  if (operation.name === "families.note") {
    return [`Noted for #${data.userId}${data.suggestion ? `: ${SUGGESTIONS[data.suggestion] || data.suggestion}` : ""}. Mikey decides on the card.`];
  }
  if (operation.name === "families.connect") {
    if (!data.changed) return [`#${data.parentUserId} and #${data.childUserId} are connected already.`];
    return [data.state === "active" ? `#${data.parentUserId} sees #${data.childUserId} now. The child was told.` : `#${data.childUserId} is asked first: a teen, or a child who ended this before.`];
  }
  if (operation.name === "families.disconnect") return [`#${data.parentUserId} and #${data.childUserId} are no longer connected.`];
  if (operation.name === "families.approve_reply") {
    return [`Request ${data.consentId} is approved. The child can finish signing up.`];
  }
  if (operation.name === "families.add_reply") {
    return [`Added to request ${data.consentId}. Mikey gets the card within a minute or two.`];
  }
  if (operation.name === "families.reply_mail") {
    return [data.mode === "on" ? "Parents' replies now come straight to Twinkle's server." : "Parents' replies go to the notification inbox."];
  }
  if (operation.name === "families.card_check") {
    return [`Parents ${data.mode === "on" ? "now approve under-14 sign-ups with a card or an emailed reply" : "approve under-14 sign-ups with the button in the email"}.`];
  }
  const requests = data.requests || [];
  const waiting = data.waiting || [];
  const parents = data.parents || [];
  return [
    `Waiting to be let in (${waiting.length})`,
    ...waiting.flatMap(personLines),
    "",
    `Parents (${parents.length})`,
    ...parents.flatMap(personLines),
    "",
    ...parentUseLines(data.parentUse),
    ...hagwonParentLines(data.hagwonStudents),
    "",
    ...childAccountLines(data.childAccounts),
    "",
    `Under-14 sign-ups waiting for a parent (${requests.length})${data.cardCheck ? ` · card check ${data.cardCheck}` : ""}`,
    ...requests.map((request) => `Request ${request.id} · ${request.childFirstName} · sent to ${request.guardianEmail} · asked ${day(request.askedAt)} · open until ${day(request.expiresAt)}`),
    ...(Array.isArray(data.replies)
      ? [
          "",
          `Parents' replies that still need someone (${data.replies.length}) · straight to the server: ${data.replyMail || "off"}`,
          ...data.replies.map((reply) => `Request ${reply.requestId} · ${reply.childFirstName} · came ${day(reply.receivedAt)} · ${reply.says} · waiting for ${reply.waitingFor}${reply.stuck ? " · STUCK" : ""}`),
        ]
      : data.replies ? ["", "Parents' replies could not be read."] : []),
    ...(data.truncated ? ["", "The list was cut at 200 people."] : []),
    ...(data.reminder ? ["", data.reminder] : []),
  ];
}
