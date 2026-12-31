import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import { assertAuthScope, resolveAuth } from "./auth.js";
import { requestJson } from "./http.js";
import { sleep } from "./util.js";
import { assertNoClientSideSecret } from "./project-channel.js";

// The website's own limit for one chat message (twinkle-api chatMessageLimits.ts).
const MAX_CHARS = 50_000;
const POLL_MS = 3_000;
const WAIT_MS = 15 * 60_000;
const permission =
  "Run `lumine login --posting` and approve posting on Twinkle.";
const flagsFor = {
  ask: ["text", "textFile", "yes", "noWait"],
  answer: ["noWait"],
};
const commonFlags = [
  "apiUrl", "siteUrl", "authToken", "authFile", "timeoutMs", "json",
  "noUpdateCheck", "dir",
];

async function readMessage({ text, textFile }) {
  const question = String(text || "").trim();
  if (!question) throw new Error('Pass --text "<what to ask Lumine>".');
  if (!textFile) return question;
  const info = await stat(textFile);
  if (!info.isFile() || !info.size) {
    throw new Error(`Choose a nonempty text file: ${textFile}`);
  }
  const tooLong = `That is longer than one message (${MAX_CHARS} characters). Add the file to the project with \`lumine save\`, then ask about it.`;
  if (info.size > MAX_CHARS * 4) throw new Error(tooLong);
  const bytes = await readFile(textFile);
  let content;
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    content = "\0";
  }
  if (content.includes("\0")) {
    throw new Error(
      `${basename(textFile)} is not plain text. Add it to the project with \`lumine save\`, then ask about it.`,
    );
  }
  const message = `${question}\n\n${basename(textFile)}:\n${content}`;
  if (message.length > MAX_CHARS) throw new Error(tooLong);
  return message;
}

export async function askLumineCommand({
  action,
  options,
  buildId,
  answerId,
  pollMs = POLL_MS,
  waitMs = WAIT_MS,
}) {
  const flags = options.channelFlags || {};
  const allowed = new Set([...commonFlags, ...flagsFor[action]]);
  for (const key of Object.keys(flags)) {
    if (!allowed.has(key)) throw new Error(`Unexpected option: ${key}`);
  }
  const output = (value) => {
    if (options.json) console.log(JSON.stringify(value));
    else if (value.answer) console.log(value.answer);
    else console.log(value.next);
    return value;
  };
  const auth = await resolveAuth(options);
  const base = `${options.apiUrl}/build/${buildId}`;
  const api = (route, method = "GET", body) =>
    requestJson({
      url: base + route, method, body,
      authToken: auth.token, timeoutMs: options.timeoutMs, redirect: "error",
    });
  const readBack = (id) =>
    `lumine channel answer ${buildId} ${id}`;

  const waitForAnswer = async (id, sent = {}) => {
    const until = Date.now() + waitMs;
    for (;;) {
      let data;
      try {
        data = await api(`/project-channel/context?messageId=${id}`);
      } catch (error) {
        // Reading is safe to repeat; a refusal will not change.
        if (error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)) throw error;
      }
      if (data) {
        const message = (data.messages || []).find((m) => Number(m.id) === id);
        if (!message) {
          throw new Error(`Message #${id} can't be shown here. Open the Team Chat on Twinkle to check it.`);
        }
        if (message.kind !== "lumine_reply") {
          throw new Error(`Message #${id} is not an answer from Lumine.`);
        }
        if (message.proposalStatus !== "building") {
          return output({
            ...sent, answerId: id, finished: true,
            status: message.proposalStatus, answer: message.content,
          });
        }
      }
      if (flags.noWait === true || Date.now() + pollMs > until) {
        return output({
          ...sent, answerId: id, finished: false,
          next: `Lumine is still working. Read the answer with: ${readBack(id)}`,
        });
      }
      await sleep(pollMs);
    }
  };

  if (action === "answer") {
    if (!Number.isSafeInteger(answerId) || answerId <= 0) {
      throw new Error("Usage: lumine channel answer <app> <answerId>");
    }
    return waitForAnswer(answerId);
  }

  const content = await readMessage(flags);
  assertNoClientSideSecret([content]);
  const session = await assertAuthScope({
    options, auth, scope: "member:post",
  }).catch((error) => {
    if (error.status && ![401, 403].includes(error.status)) throw error;
    throw new Error(permission);
  });
  const room = await api("/project-channel/context?limit=1");
  if (!room?.hasActiveChannel) {
    throw new Error("This app has no Team Chat yet. Turn it on from the app's Team tab on Twinkle.");
  }
  const preview = {
    username: session.username,
    app: `${room.build?.title || "Untitled"} (#${buildId})`,
    teamChat: room.channel?.channelName,
    characters: content.length,
    message: content.length > 600 ? `${content.slice(0, 600)}…` : content,
  };
  if (flags.yes !== true) {
    const next = "Nothing was sent. This posts in the Team Chat as this member, and Lumine's work uses their AI Energy. Add --yes to send.";
    if (!options.json) console.log(JSON.stringify(preview, null, 2));
    return output({ preview, sent: false, next });
  }

  let messageId;
  try {
    messageId = Number((await api("/project-channel/messages", "POST", { content })).message?.id);
    if (!(messageId > 0)) throw new Error("No message ID received.");
  } catch (error) {
    if (error.status >= 400 && error.status < 500 && error.status !== 408) throw error;
    throw new Error(`Not confirmed. The message may already be in the Team Chat, so check there before trying again. No retry was sent. ${error.message}`);
  }
  let id;
  try {
    // Built-in Lumine on purpose: the app's default helper could be the very
    // agent running this command.
    const asked = await api("/channel/ask-lumine", "POST", {
      messageId, targetRunner: "builtin",
    });
    id = Number(asked.message?.id);
    if (!(id > 0)) throw new Error("No answer ID received.");
  } catch (error) {
    throw new Error(`The message was posted (#${messageId}), but Lumine may not have started. Check the Team Chat before asking again, so it isn't posted twice. ${error.message}`);
  }
  if (!options.json) console.error(`Asked Lumine as ${session.username}. Waiting for the answer…`);
  return waitForAnswer(id, { sent: true, messageId });
}
