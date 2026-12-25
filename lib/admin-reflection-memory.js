import { readAdminJsonFile } from "./admin-news.js";

// `lumine admin reflection-memory pull|save` (twinkle-api
// controllers/cli/admin/reflectionMemory.ts): the daily management agent writes
// members' Daily Reflection memory updates itself, with no paid model call.
//   pull --output <private.json>    members with answers waiting: the writing
//                                   rules, each memory, and the new answers
//   save --file <updates.json>      check the written updates; saves nothing
//   save --file <updates.json> --confirm
//                                   save them; a rejected member never stops
//                                   the others
// The pulled file holds private answers: keep it in a private folder and
// delete it afterwards. No daily run is needed.
export const REFLECTION_MEMORY_USAGE =
  "Usage: lumine admin reflection-memory pull --output <private.json> | save --file <updates.json> [--confirm] [--json]";

const BASE = "/cli/admin/reflection-memory";
const MAX_UPDATES = 40;

function invalid(message) {
  const error = new Error(message);
  error.code = "CLI_ADMIN_CLI_VALIDATION";
  return error;
}

export function buildReflectionMemoryOperation({ action, target, options = {} }) {
  if (target) throw invalid(REFLECTION_MEMORY_USAGE);
  if (action === "pull") {
    // Never onto the screen or into a session log.
    if (!String(options.adminOutput || "").trim() || options.json) {
      throw invalid("Pass --output <private.json>, without --json: the pull holds private answers and is only written to that file.");
    }
    return {
      name: "reflection-memory.pull",
      method: "GET",
      path: `${BASE}/pending`,
      body: undefined,
      mutates: false,
      requiresRun: false,
      timeoutMs: 120000,
    };
  }
  if (action === "save") {
    const file = readAdminJsonFile(options.adminFile, "--file <updates.json>", {
      maxBytes: 4 * 1024 * 1024,
    });
    const updates = Array.isArray(file) ? file : file?.updates;
    if (!Array.isArray(updates) || !updates.length || updates.length > MAX_UPDATES) {
      throw invalid(`The file must hold 1 to ${MAX_UPDATES} updates as {"updates": [...]}.`);
    }
    const confirm = options.adminConfirm;
    // absent is "", a bare --confirm is "true"
    if (confirm && confirm !== "true") {
      throw invalid("Pass --confirm on its own, without a value.");
    }
    if (confirm && options.adminDryRun) {
      throw invalid("Use --confirm to save, or leave it out for a dry run; not both.");
    }
    return {
      name: confirm ? "reflection-memory.save" : "reflection-memory.save.preview",
      method: "POST",
      path: `${BASE}/save`,
      body: { updates, dryRun: !confirm },
      mutates: Boolean(confirm),
      requiresRun: false,
      timeoutMs: 300000,
    };
  }
  throw invalid(REFLECTION_MEMORY_USAGE);
}

const WAITING = {
  fresh_failed_answer: "a failed answer from the last 10 minutes; next time",
  failed_answers_await_passed_answer: "full memory and only failed answers; waits for a passed answer",
  unavailable: "could not be read; pull again",
};

export function formatReflectionMemoryResult({ operation, data = {} }) {
  if (operation.name === "reflection-memory.pull") {
    const members = data.members || [];
    const answers = members.reduce((sum, member) => sum + (member.sources || []).length, 0);
    return [
      `${members.length} member(s) with ${answers} answer(s) to write up. Follow "rules" in the file.`,
      ...members
        .filter((member) => member.answersLeft > 0)
        .map((member) => `  #${member.userId}: ${member.answersLeft} more answer(s) after this update; pull again then`),
      ...(data.waiting || []).map((item) => `  #${item.userId} not included: ${WAITING[item.reason] || item.reason}`),
      ...(data.membersLeft ? [`${data.membersLeft} more member(s) did not fit; pull again after saving.`] : []),
      "Private answers inside: keep the file private and delete it after saving.",
    ];
  }
  const results = data.results || [];
  const count = (status) => results.filter((result) => result.status === status).length;
  const rejected = results.filter((result) => result.status === "rejected");
  return [
    data.dryRun
      ? `Dry run: ${count("valid")} of ${results.length} would save.`
      : `Saved ${count("saved")} of ${results.length}.`,
    ...(count("already_saved") ? [`${count("already_saved")} already saved earlier.`] : []),
    ...rejected.map(
      (result) =>
        `REJECTED ${result.userId ? `#${result.userId}` : `update ${result.position}`}: ${result.code}${result.key ? ` (key "${result.key}")` : ""}. ${result.fix}`,
    ),
    ...(data.dryRun ? ["Nothing was written. Add --confirm to save."] : []),
  ];
}

// The kept receipt: ids and outcomes. A memory key can name a private person.
export function reflectionMemoryReceipt(data = {}) {
  return {
    dryRun: data.dryRun ?? null,
    results: (data.results || []).map((result) => ({
      userId: result.userId ?? null,
      status: result.status ?? null,
      code: result.code ?? null,
      revision: result.revision ?? null,
      answers: result.answers ?? null,
    })),
  };
}
