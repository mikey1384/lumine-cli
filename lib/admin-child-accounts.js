// `lumine admin child-accounts ...` (twinkle-api controllers/cli/admin/
// childAccounts.ts): accounts that may belong to a child whose parent is
// connected. Accounts Mikey says are one child's share the parent's time limit,
// bedtime, chat setting and pause, with one daily time. Looking joins nothing.
//   list                               asked by parents, likely ones, and joined
//   same|other|undo <child> <account> --reason <why> [--confirm]
//   close <request>  [--confirm]       a name a parent typed that is nobody's, or that same account
export const CHILD_ACCOUNTS_USAGE =
  "Usage: lumine admin child-accounts list | same|other|undo <child-user-id> <account-user-id> --reason <why> [--confirm] | close <request-id> [--confirm]";

const LINKS = { exact_device: "same device", verified_email: "same email", manual_bucket: "joined by hand as one person" };
const PREVIEWS = {
  same: "would share the parent's limits and one daily time with",
  other: "would be kept apart, and not listed again, from",
  undo: "would have your last answer taken back about",
};

function invalid(message) {
  const error = new Error(message);
  error.code = "CLI_ADMIN_CLI_VALIDATION";
  return error;
}

export function buildChildAccountsOperation({ action, target, value, options = {} }) {
  if (options.adminConfirm && options.adminConfirm !== "true") throw invalid("Pass --confirm on its own, without a value.");
  const confirmed = options.adminConfirm === "true";
  if (confirmed && options.adminDryRun) throw invalid("Choose --confirm or --dry-run, not both.");
  const words = new Map([["list", 0], ["same", 2], ["other", 2], ["undo", 2], ["close", 1]]).get(action || "list");
  if (words === undefined || (options.positional || []).slice(2).length > words) throw invalid(CHILD_ACCOUNTS_USAGE);
  const look = (preview) => ({
    name: "childAccounts.list",
    method: "GET",
    path: "/cli/admin/child-accounts",
    body: undefined,
    mutates: false,
    requiresRun: false,
    ...(preview ? { preview } : {}),
  });
  if (!action || action === "list") return look();
  const idOf = (text) => (/^[1-9]\d*$/.test(String(text || "")) ? Number(text) : 0);
  const childUserId = idOf(target);
  if (action === "close") {
    if (!childUserId) throw invalid(CHILD_ACCOUNTS_USAGE);
    if (!confirmed) return look({ close: childUserId });
    return { name: "childAccounts.close", method: "POST", path: `/cli/admin/child-accounts/names/${childUserId}/close`, body: {}, mutates: true, requiresRun: false };
  }
  const accountUserId = idOf(value);
  if (!childUserId || !accountUserId || childUserId === accountUserId) throw invalid(CHILD_ACCOUNTS_USAGE);
  const reason = String(options.adminReason || "").trim();
  if (!reason) throw invalid("Say why with --reason <text>.");
  if (!confirmed) return look({ answer: action, childUserId, accountUserId });
  return {
    name: "childAccounts.answer",
    method: "POST",
    path: "/cli/admin/child-accounts",
    body: { childUserId, accountUserId, answer: action, reason },
    mutates: true,
    requiresRun: false,
  };
}

const day = (seconds) => (seconds ? new Date(Number(seconds) * 1000).toISOString().slice(0, 10) : "-");
const person = ({ userId, username }) => `${username || "account"} (#${userId})`;

export function formatChildAccountsResult({ operation, data = {} }) {
  if (operation.name === "childAccounts.answer") {
    return [`${data.account} (#${data.accountUserId}) and ${data.child} (#${data.childUserId}): was ${data.before || "not answered"}, now ${data.after || "not answered"}.`];
  }
  if (operation.name === "childAccounts.close") return [`Request ${data.closed} is closed.`];
  const { asked = [], likely = [], joined = [], complete } = data;
  const lines = [`Parents told us (${asked.length})`];
  for (const pair of asked) {
    lines.push(
      pair.own
        ? `  ${pair.askedBy || "a parent"} typed "${pair.typed}" for ${person(pair.child)}, which is that same account · close ${pair.id}`
        : pair.account
        ? `  ${pair.askedBy || "a parent"} says ${person(pair.account)} is ${person(pair.child)} too · joined ${day(pair.account.joinedAt)} · last active ${day(pair.account.lastActive)}`
        : `  ${pair.askedBy || "a parent"} typed "${pair.typed}" for ${person(pair.child)}: nobody has that name · close ${pair.id}`,
    );
  }
  lines.push("", `Likely the same child (${likely.length})`);
  for (const { child, accounts } of likely) {
    lines.push(`  ${person(child)}`);
    for (const account of accounts) {
      lines.push(
        `    ${person(account)} · ${[].concat(account.linkedBy || []).map((by) => LINKS[by] || by).join(", ")} · joined ${day(account.joinedAt)} · last active ${day(account.lastActive)}${account.age ? ` · age ${account.age}` : ""}${account.banned ? " · banned" : ""}`,
      );
    }
  }
  lines.push("", `Joined (${joined.length})`, ...joined.map((pair) => `  ${person(pair.account)} with ${person(pair.child)} since ${day(pair.since)}`));
  if (!complete) lines.push("", "The look was cut short, so there may be more.");
  const { preview } = operation;
  if (preview) {
    lines.push(
      "",
      preview.close
        ? `Request ${preview.close} would be closed.`
        : `#${preview.accountUserId} ${PREVIEWS[preview.answer]} #${preview.childUserId}.`,
      "Nothing changed. Brothers and sisters often share a device: add --confirm only after Mikey's yes for these two.",
    );
  }
  return lines;
}
