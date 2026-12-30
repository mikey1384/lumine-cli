import { stat, readFile } from "node:fs/promises";
import { basename } from "node:path";
import { assertAuthScope, resolveAuth } from "./auth.js";
import { requestJson } from "./http.js";
import { uploadPostFile } from "./post-upload.js";

const permission = "Run `lumine login --posting` and approve posting on Twinkle.";

function positiveId(value) {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error("Expected a positive post ID.");
  }
  return Number(value);
}

export function commentTarget(value) {
  let match = /^(subject|comment|build):(\d+)$/.exec(value);
  if (!match && /^https:\/\//.test(value)) {
    const url = new URL(value);
    if (url.protocol === "https:" && /^(www\.)?(twinkle\.network|twin-kle\.com|lumine\.network)$/.test(url.hostname)) {
      match = /^\/(subject|comment|build|app)s?\/(\d+)\/?$/.exec(url.pathname);
    }
  }
  if (!match) throw new Error("Use a Twinkle URL or subject:ID, comment:ID or build:ID.");
  return { contentType: match[1] === "app" ? "build" : match[1], contentId: positiveId(match[2]) };
}

async function localFile(path) {
  if (!path) return;
  const info = await stat(path);
  if (!info.isFile() || !info.size) throw new Error(`Choose a nonempty file: ${path}`);
  return { path, name: basename(path), size: info.size };
}

export async function postCommand(options) {
  const { command, positional, postFlags: flags, title, timeoutMs } = options;
  const comment = command === "comment";
  const [first, second] = positional;
  const edit = first === "edit";
  const change = !comment && first === "change-video";
  const show = !comment && first === "show";
  if (positional.length !== (edit || change || show ? 2 : comment ? 1 : 0)) {
    throw new Error("Check the command and target with lumine --help.");
  }
  const allowed = new Set(["apiUrl", "siteUrl", "authToken", "authFile", "timeoutMs", "json", "noUpdateCheck"]);
  if (!show) {
    allowed.add("yes");
    if (!change) allowed.add("textFile");
    if (!comment && !change) allowed.add("title");
    if (!edit) {
      allowed.add("file");
      allowed.add("thumbnail");
      if (!comment && !change) allowed.add("madeByMe");
    }
  }
  for (const key of Object.keys(flags)) {
    if (!allowed.has(key) || flags[key] === "") throw new Error(`Unexpected or empty option: ${key}`);
  }
  const id = second && positiveId(second);
  if (flags.textFile && (await stat(flags.textFile)).size > 8 * 1024 * 1024) {
    throw new Error("Text is too long. Use --file for attachments.");
  }
  const text = flags.textFile ? await readFile(flags.textFile, "utf8") : undefined;
  if (comment && !text?.trim()) throw new Error("Pass --text-file with a comment.");
  if (!comment && !change && !show && !title && (!edit || text === undefined)) {
    throw new Error(edit ? "Pass --title or --text-file." : "Pass --title.");
  }
  if (flags.title && !title) throw new Error("Please enter a title.");
  if ((change || flags.thumbnail) && !flags.file) throw new Error("Pass --file.");
  const file = await localFile(flags.file);
  const thumbnail = await localFile(flags.thumbnail);
  const auth = await resolveAuth(options).catch((error) => {
    if (error.message.includes("lumine login")) throw new Error(permission);
    throw error;
  });
  const api = (route, method = "GET", body, signal) => requestJson({
    url: options.apiUrl + route, method, authToken: auth.token, body,
    timeoutMs, signal, redirect: "error",
  });
  const session = await assertAuthScope({ options, auth, scope: "member:post" }).catch((error) => {
    if ([401, 403].includes(error.status)) throw new Error(permission);
    throw error;
  });
  if (!session.userId || !session.username) throw new Error(permission);
  const output = (value) => console.log(JSON.stringify(value, null, options.json ? 0 : 2));
  if (show) return output(await api(`/content?contentType=subject&contentId=${id}`));

  const rootType = comment ? "comment" : "subject";
  const body = edit
    ? { contentType: rootType, contentId: id, ...(comment
      ? { editedComment: text } : { editedTitle: title || undefined, editedDescription: text }) }
    : change ? { subjectId: id }
    : comment ? { parent: commentTarget(first), content: text }
    : { title, description: text ?? "", byUser: flags.madeByMe === true };
  const preview = {
    username: session.username, userId: session.userId,
    action: edit || change ? first : command, body: { ...body }, file, thumbnail,
  };
  if (flags.yes !== true) return output({ preview, sent: false, next: "Review, then add --yes to send." });
  console.error(JSON.stringify({ preview }, null, 2));
  if (file) Object.assign(body, await uploadPostFile({ api, file, thumbnail, rootType, timeout: timeoutMs }));
  const route = change ? "/content/subjects/attachment" : comment && !edit ? "/content/comments" : "/content";
  let result;
  try {
    result = await api(route, edit || change ? "PUT" : "POST", body);
    if (!edit && !change && !(comment ? result.comment?.id : result.contentId)) {
      throw new Error("No new post ID received.");
    }
    if (change && !result.success) throw new Error("No replacement receipt received.");
  } catch (error) {
    if (error.status === 401) throw new Error(permission);
    if (error.status >= 400 && error.status < 500 && error.status !== 408) throw error;
    const check = comment ? "Check the conversation on Twinkle" :
      id ? `Run lumine post show ${id}` : "Check your profile on Twinkle";
    throw new Error(`Save unconfirmed. It may already be live. ${check} before trying again. No retry was sent. ${error.message}`);
  }
  output({ preview, result });
}
