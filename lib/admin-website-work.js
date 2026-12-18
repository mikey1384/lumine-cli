import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { requestJson } from "./http.js";
import { readAdminJsonFile } from "./admin-news.js";

export const dialogueFlags = Object.fromEntries(
  ["ask", "plan", "update", "work", "recover"].map(key => [key, ["confirm", "file", "dutyId"]]),
);

const progress = {
  started: "I started a local task.",
  completed: "The local task succeeded.",
  failed: "The local task did not finish successfully.",
};

function invalid(message) {
  throw Object.assign(new Error(message), { code: "CLI_ADMIN_CLI_VALIDATION" });
}

export function dialogueBody(action, options) {
  const task = action === "work" || action === "recover";
  const fields = ["sourceFingerprint", "operationId", "expectedSequence"];
  if (!task) fields.push("text");
  if (action === "recover") fields.push("outcome");
  const input = readAdminJsonFile(options.adminFile, "a private dialogue file with --file", { maxBytes: 8192 });
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(key => !fields.includes(key)))
    invalid("Supply only " + fields.join(", ") + ".");
  const { sourceFingerprint, operationId, expectedSequence } = input;
  if (typeof sourceFingerprint !== "string" || !/^[a-f0-9]{64}$/.test(sourceFingerprint) ||
      !Number.isSafeInteger(expectedSequence) || expectedSequence < 0 ||
      typeof operationId !== "string" || !/^[a-zA-Z0-9._:-]{8,100}$/.test(operationId) ||
      (task ? operationId.length > 93 : /:start$|:finish$/.test(operationId)))
    invalid("Check the reviewed sourceFingerprint, expectedSequence and unique operationId.");
  if (!expectedSequence && action !== "ask" && action !== "plan")
    invalid("Start the private thread with ask or plan.");
  if (task) {
    const start = action === "work";
    if (start && (!options.adminWebsiteTask?.[0]?.trim() || options.adminWebsiteTask[0].startsWith("-") ||
        options.adminWebsiteTask.some(arg => arg.includes("\0"))))
      invalid("Supply the trusted local executable and its arguments after --.");
    if (!start && !["completed", "failed"].includes(input.outcome))
      invalid("Verify the local result and set outcome to completed or failed in the recovery file.");
    const kind = start ? "started" : input.outcome;
    return { sourceFingerprint, expectedSequence, kind, text: progress[kind],
      operationId: operationId + (start ? ":start" : ":finish") };
  }
  const text = typeof input.text === "string" ? input.text.replace(/\r\n/g, "\n") : "";
  if (!text.trim() || text.length > 1000 || /[\x00-\x09\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ud800-\udfff]/u.test(text))
    invalid("Supply 1–1000 characters of plain text without control characters.");
  return { sourceFingerprint, expectedSequence, operationId, kind: action === "ask" ? "question" : action, text: text.trim() };
}

function runLocal([executable, ...argv]) {
  // Explicit operator input only. No admin env, dialogue, stdin or shell interpolation.
  const env = {};
  for (const key of ["PATH", "LANG", "TMPDIR", "TEMP", "SystemRoot"])
    if (process.env[key]) env[key] = process.env[key];
  return new Promise(resolve => {
    const child = spawn(executable, argv, { shell: false, env, stdio: ["ignore", 2, 2] });
    child.once("error", () => resolve(false));
    child.once("close", code => resolve(code === 0));
  }).catch(() => false);
}

export async function runWebsiteSuggestionWork({ options, operation, authToken }) {
  const start = operation.body;
  const messageId = Number(options.positional[2]);
  // Never reuse an HTTP receipt that could contain appended:true. The API
  // atomically claims each stable operation ID and reports replays explicitly.
  const request = body => requestJson({
    url: options.apiUrl + operation.path, authToken, redirect: "error",
    timeoutMs: options.timeoutMs, method: body ? "POST" : "GET", body,
    headers: body ? { "x-lumine-idempotency-key": "cli:" + randomUUID() } : {},
  });
  const matches = receipt => receipt?.ok === true && receipt.data?.messageId === messageId &&
    receipt.data.sourceFingerprint === start.sourceFingerprint && Array.isArray(receipt.data.entries) &&
    receipt.data.entries.length === receipt.data.sequence;
  const claim = await request(start);
  if (matches(claim) && claim.data.appended === false)
    throw new Error("Task already recorded. Nothing ran on this attempt. Check thread for its outcome.");
  if (!matches(claim) || claim.data.appended !== true ||
      claim.data.sequence !== start.expectedSequence + 1 || claim.data.entries.at(-1)?.kind !== "started")
    throw new Error("Task start unconfirmed. Nothing ran. Check thread before recovery.");

  const succeeded = await runLocal(options.adminWebsiteTask);
  const kind = succeeded ? "completed" : "failed";
  const finish = { ...start, operationId: start.operationId.slice(0, -6) + ":finish",
    expectedSequence: claim.data.sequence, kind, text: progress[kind] };
  try {
    const result = await recordFinish({ request, matches, finish });
    if (!matches(result) || result.data.entries[finish.expectedSequence]?.kind !== kind)
      throw new Error("Invalid terminal receipt.");
    if (succeeded) return result;
  } catch {
    throw new Error(progress[kind] + " Final progress unconfirmed. Inspect thread and recover with outcome " +
      kind + " if still running there. Do not rerun.");
  }
  throw new Error("The local task failed. The failure was recorded in the private thread.");
}

// Only terminal requests enter the retry loop. A lost success response is
// safe to replay with the same task ID, outcome, fingerprint and sequence.
async function recordFinish({ request, matches, finish }) {
  let transientRetries = 0;
  let answerRaces = 0;
  async function send(body) {
    for (;;) {
      try {
        return await request(body);
      } catch (error) {
        const transient = error.status == null || error.status === 408 || error.status === 429 ||
          error.status >= 500 || error.code === "lumine_http_invalid_response";
        if (!transient || transientRetries >= 2) throw error;
        await delay(200 * 2 ** transientRetries++);
      }
    }
  }
  for (;;) {
    try {
      return await send(finish);
    } catch (error) {
      if (error.status !== 409 || answerRaces++ >= 3) throw error;
      const latest = await send();
      // Rebase only over owner answers. A different source, recovered job
      // or replacement task must never receive this completion.
      if (!matches(latest) || latest.data.sequence <= finish.expectedSequence ||
          latest.data.entries.slice(finish.expectedSequence).some(row => row.kind !== "answer")) throw error;
      finish.expectedSequence = latest.data.sequence;
    }
  }
}
