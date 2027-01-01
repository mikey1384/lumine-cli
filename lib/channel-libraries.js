import { DEFAULT_API_URL } from "./constants.js";
import { assertNoClientSideSecret } from "./project-channel.js";

// Only public versioned entry points on Twinkle. Neither project text nor
// model output can choose a host, query string, redirect or arbitrary file.
const entry = /(["'`])(\/build\/vendor\/([a-z-]+)\/\d{1,3}\.\d{1,3}\.\d{1,3}\/([a-z.]+\.js))\1/g;
const entryFiles = new Map([
  ["twinkle-engine", ["index.js"]],
  ["twinkle-world-atlas", ["index.js"]],
  ["twinkle-mc-engine", ["index.js"]],
  ["three", ["three.module.js", "three.module.min.js"]],
  ["groove-lab", ["player.js"]],
  ["katex", ["katex.js"]],
]);
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_LIBRARIES = 8;

async function publicSource(name, signal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, 8000);
  signal?.addEventListener("abort", abort, { once: true });
  try {
    signal?.throwIfAborted();
    const response = await fetch(DEFAULT_API_URL + name, {
      redirect: "error", credentials: "omit", signal: controller.signal,
    });
    if (response.status !== 200 || !/^(text|application)\/javascript(;|$)/i.test(response.headers.get("content-type") || "") ||
        Number(response.headers.get("content-length")) > MAX_BYTES) return null;
    const chunks = [];
    let total = 0;
    for await (const chunk of response.body) {
      total += chunk.length;
      if (total > MAX_BYTES) return null;
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    assertNoClientSideSecret([text]);
    return text || null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    abort();
  }
}

// Keep the dependency names separate from the writable project snapshot.
// A task has a bounded, lazy cache; missing modules never become edit targets.
export class ChannelLibraries {
  constructor(files, apiUrl = DEFAULT_API_URL) {
    this.available = new Map();
    if (apiUrl !== DEFAULT_API_URL) return;
    for (const [filePath, text] of files) {
      if (!/\.(?:[cm]?[jt]sx?|html?)$/i.test(filePath)) continue;
      for (const [, , name, library, file] of text.matchAll(entry)) {
        if (!entryFiles.get(library)?.includes(file)) continue;
        if (!files.has(name)) this.available.set(name, { path: name, status: "unread" });
        if (this.available.size === MAX_LIBRARIES) return;
      }
    }
  }

  async load(name, signal) {
    const info = this.available.get(name);
    if (info?.status !== "unread") return;
    info.status = "unavailable";
    const text = await publicSource(name, signal).catch(() => null);
    signal?.throwIfAborted();
    if (text) {
      info.status = "loaded";
      info.length = text.length;
      return text;
    }
  }
}
