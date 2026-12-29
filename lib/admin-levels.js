// `lumine admin levels ...` (twinkle-api controllers/cli/admin/levels.ts):
// who is a member, a parent, waiting, a Learner or turned down, and which parts
// of Twinkle Learners can open. Looking is free. A change is Mikey's yes for that
// one account or part: without --confirm the command only shows what would change.
//   list                          everyone outside the community, one person's
//                                 accounts together, and the open parts
//   show <userId> [--to <level>]  one account, accounts that look like theirs,
//                                 and what a move would change
//   move <userId> --to member|learner|parent|declined --from <level> --reason <why> [--confirm]
//   undo <userId> --from <level> --reason <why> [--confirm]
//   stop-building <userId> [--refund] --reason <why> [--confirm]
//                                 closes building; --refund ends their plan and
//                                 gives the last payment back
//   let-build <userId> --reason <why> [--confirm]
//   parts [<part> on|off --reason <why> [--confirm]]
// --from is the level the look showed, so an old look can't move anyone.
export const LEVELS_USAGE =
  "Usage: lumine admin levels list | show <userId> [--to <level>] | move <userId> --to member|learner|parent|declined --from <level> --reason <why> [--confirm] | undo <userId> --from <level> --reason <why> [--confirm] | stop-building|let-build <userId> [--refund] --reason <why> [--confirm] | parts [magazine|grammar|stories|exams|app|pay|parent-made on|off --reason <why> [--confirm]]";

const MOVE_TO = ["member", "learner", "parent", "declined"];
const LEVELS = [...MOVE_TO, "waiting"];
const PARTS = {
  magazine: "Twinkle Magazine",
  grammar: "Grammar",
  stories: "Stories",
  exams: "Exam practice",
  app: "grown-up Learners build their own apps with Lumine (off stops everyone, also those who pay)",
  pay: "grown-up Learners can start paying for Lumine (off ends no one's plan)",
  "parent-made": "children of 14 or older start as Learners when a parent makes the account",
};
const NAMES = {
  member: "a member",
  learner: "a Learner",
  parent: "a parent",
  declined: "turned down",
  waiting: "waiting to be let in",
};
const LINKS = { exact_device: "same device", verified_email: "same email", manual_bucket: "joined by hand as one person" };

function invalid(message) {
  const error = new Error(message);
  error.code = "CLI_ADMIN_CLI_VALIDATION";
  return error;
}

const look = (name, path, preview) => ({
  name,
  method: "GET",
  path,
  body: undefined,
  mutates: false,
  requiresRun: false,
  ...(preview ? { preview } : {}),
});
const change = (name, path, body) => ({ name, method: "POST", path, body, mutates: true, requiresRun: false });

export function buildLevelsOperation({ action, target, value, options = {} }) {
  if (options.adminConfirm && options.adminConfirm !== "true") {
    throw invalid("Pass --confirm on its own, without a value.");
  }
  const confirmed = options.adminConfirm === "true";
  if (confirmed && options.adminDryRun) throw invalid("Choose --confirm or --dry-run, not both.");
  // A second account or part on the line would be left out without a word.
  const words = { list: 0, show: 1, move: 1, undo: 1, "stop-building": 1, "let-build": 1, parts: 2 }[action || "list"];
  if ((options.positional || []).slice(2).length > words) {
    throw invalid(LEVELS_USAGE);
  }
  const reason = String(options.adminReason || "").trim();
  if (!action || action === "list") return look("levels.list", "/cli/admin/levels");

  if (action === "parts") {
    const part = String(target || "").trim();
    if (!part) return look("levels.parts", "/cli/admin/levels/parts");
    const mode = String(value || "").trim();
    if (!Object.hasOwn(PARTS, part) || (mode !== "on" && mode !== "off")) throw invalid(LEVELS_USAGE);
    if (!reason) throw invalid("Say why with --reason <text>.");
    if (!confirmed) return look("levels.parts", "/cli/admin/levels/parts", { part, mode });
    return change("levels.part", `/cli/admin/levels/parts/${part}`, { mode, reason });
  }

  const userId = String(target || "").trim();
  if (!["show", "move", "undo", "stop-building", "let-build"].includes(action) || !/^[1-9]\d*$/.test(userId)) throw invalid(LEVELS_USAGE);
  const to = String(options.levelTo || "").trim();
  if (to && !MOVE_TO.includes(to)) throw invalid(`--to is one of: ${MOVE_TO.join(", ")}.`);
  const path = `/cli/admin/levels/${userId}`;
  if (action === "show") return look("levels.show", to ? `${path}?to=${to}` : path);

  if (action === "stop-building" || action === "let-build") {
    const refund = Boolean(options.levelRefund);
    if (refund && action === "let-build") throw invalid("let-build takes no --refund.");
    if (!reason) throw invalid("Say why with --reason <text>.");
    if (!confirmed) return look("levels.show", path, { building: action, refund });
    return change("levels.building", `${path}/${action}`, { reason, ...(refund ? { refund } : {}) });
  }

  const from = String(options.familyFrom || "").trim();
  if (!LEVELS.includes(from)) throw invalid(`Say the level you saw with --from: ${LEVELS.join(", ")}.`);
  if (!reason) throw invalid("Say why with --reason <text>.");
  if (action === "move") {
    if (!to) throw invalid(LEVELS_USAGE);
    if (!confirmed) return look("levels.show", `${path}?to=${to}`, { from, to });
    return change("levels.move", `${path}/move`, { to, from, reason });
  }
  if (to) throw invalid("undo puts them back where they were, so it takes no --to.");
  if (!confirmed) return look("levels.show", path, { from, undo: true });
  return change("levels.undo", `${path}/undo`, { from, reason });
}

const day = (seconds) => (seconds ? new Date(Number(seconds) * 1000).toISOString().slice(0, 10) : "-");
const dollars = (cents) => `$${(Number(cents || 0) / 100).toFixed(2)}`;
const nameOf = (level) => NAMES[level] || level;

function accountLine(person) {
  return [
    `${person.username} (#${person.userId}) · ${nameOf(person.level)}${person.since ? ` since ${day(person.since)}` : ""}`,
    `joined ${day(person.joinedAt)}`,
    `last active ${day(person.lastActive)}`,
    `email ${person.emailConfirmed ? "confirmed" : "not confirmed"}`,
    ...(person.openRequest ? [`open request ${person.openRequest}`] : []),
    ...(person.parent ? [`parent ${person.parent}`] : []),
    ...(person.children ? [`${person.children} child(ren)`] : []),
    ...(person.waitsForCard ? ["opens when the parent passes the card check"] : []),
  ].join(" · ");
}

const otherLine = (other) =>
  `  also looks like theirs: ${other.username} (#${other.userId}) · ${[].concat(other.linkedBy || []).map((by) => LINKS[by] || by).join(", ") || "linked"} · joined ${day(other.joinedAt)}${other.age ? ` · age ${other.age}` : ""}${other.isTeacherOrStaff ? " · TEACHER OR STAFF" : ""}${other.banned ? " · banned" : ""}`;

function partLines(parts = {}) {
  return Object.entries(parts).map(([part, { mode, updatedAt }]) => `  ${part}: ${mode} · ${PARTS[part] || part}${updatedAt ? ` · changed ${day(updatedAt)}` : ""}`);
}

function showLines({ data, preview }) {
  const { person, related, progress, building, to, changes } = data;
  const lines = [accountLine(person)];
  if (person.xp || person.coins) lines.push(`  ${person.xp} XP · ${person.coins} Coins`);
  if (person.before) lines.push(`  before that: ${nameOf(person.before)}`);
  for (const [part, done] of Object.entries(progress || {})) {
    lines.push(`  ${PARTS[part] || part}: ${done.rounds} round(s), ${done.correct} of ${done.total} right`);
  }
  if (building?.apps?.length || building?.plan) {
    const { apps, closed, spentCents, plan } = building;
    lines.push(`  building: ${apps.length} app(s)${closed ? ", CLOSED" : ""} · Lumine has cost ${dollars(spentCents)}`);
    if (plan) {
      lines.push(`  pays ${dollars(plan.monthlyCents)} a month · paid until ${day(plan.paidUntil)}${plan.ending ? " · ends then" : ""}${plan.late ? " · LAST PAYMENT FAILED" : ""}`);
    }
  }
  if (related?.accounts?.length) lines.push(...related.accounts.map(otherLine));
  else lines.push("  no other account looks like theirs");
  if (related && !related.complete) lines.push("  the look for other accounts was cut short");
  if (to) lines.push("", `Moving them to ${to} would mean:`, ...(changes || []).map((change) => `  ${change}`));
  if (preview?.undo) {
    lines.push("", person.before ? `Undo would make them ${nameOf(person.before)} again.` : "There is no move to undo.");
  }
  if (preview?.building) {
    const pays = Boolean(building?.plan);
    lines.push(
      "",
      preview.building === "let-build" ? "This would let them build again." : "This would stop them from building. Their apps and files stay theirs, and their public links close.",
      ...(preview.refund ? [pays ? "Their plan would end now, and the last payment would go back in full." : "They don't pay, so there is nothing to refund."] : []),
      ...(pays && !preview.refund && preview.building === "stop-building" ? ["They would GO ON PAYING. Add --refund to end the plan too."] : []),
      "Nothing changed. Show this to Mikey, and add --confirm only after their yes for this account.",
    );
  } else if (preview && preview.from !== person.level) {
    lines.push("", `They are ${nameOf(person.level)} now, not ${nameOf(preview.from)}. Look again before you ask.`);
  } else if (preview && !(preview.undo && !person.before)) {
    lines.push("", "Nothing changed. Show this to Mikey, and add --confirm only after their yes for this account.");
  }
  return lines;
}

export function formatLevelsResult({ operation, data = {} }) {
  if (operation.name === "levels.show") return showLines({ data, preview: operation.preview });
  if (operation.name === "levels.move" || operation.name === "levels.undo") {
    return [`${data.username} (#${data.userId}) was ${nameOf(data.before)} and is now ${nameOf(data.after)}.`];
  }
  if (operation.name === "levels.building") {
    return [
      `Building is ${data.closed ? "closed" : "open"} for #${data.userId}.`,
      ...(data.stopped ? [`Their plan ended, and ${dollars(data.refundedCents)} went back to their card.`] : []),
      ...(data.closed && data.stillPays ? ["They still pay every month. Run it again with --refund to end that."] : []),
    ];
  }
  if (operation.name === "levels.part") {
    return [`${data.part} was ${data.before} and is now ${data.mode}. It reaches everyone within a minute.`];
  }
  if (operation.name === "levels.parts") {
    const { preview } = operation;
    return [
      "Parts",
      ...partLines(data.parts),
      ...(preview
        ? ["", `This would turn ${preview.part} ${preview.mode}. Nothing changed. Add --confirm only after Mikey's yes.`]
        : []),
    ];
  }
  const people = data.people || [];
  return [
    `Outside the community (${people.length} ${people.length === 1 ? "person" : "people"})`,
    ...people.flatMap(({ accounts, alsoTheirs }) => [
      ...(accounts.length > 1 ? [`One person, ${accounts.length} accounts:`] : []),
      ...accounts.map((account) => `${accounts.length > 1 ? "  " : ""}${accountLine(account)}`),
      ...(alsoTheirs || []).map(otherLine),
    ]),
    ...(data.truncated ? ["The list was cut at 200 accounts."] : []),
    "",
    "Parts",
    ...partLines(data.parts),
  ];
}
