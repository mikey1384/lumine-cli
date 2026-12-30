import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import { extname } from "node:path";
import { planVideoLocationRemoval } from "./videoLocation.generated.js";
import http from "node:http";
import https from "node:https";

// The website reader asks for small slices, never the entire movie.
async function locationPlan(file) {
  const handle = await open(file.path);
  try {
    return await planVideoLocationRemoval({
      size: file.size, name: file.name,
      slice: (start, end) => ({
        async arrayBuffer() {
          const bytes = Buffer.alloc(end - start);
          const result = await handle.read(bytes, 0, bytes.length, start);
          if (result.bytesRead !== bytes.length) throw new Error("File changed.");
          return bytes.buffer;
        },
      }),
    });
  } finally {
    await handle.close();
  }
}

async function sendBytes(request, path, start, length, patches, signal) {
  const handle = await open(path);
  try {
    const buffer = Buffer.alloc(256 * 1024);
    const end = start + length;
    let i = 0;
    while (start < end) {
      signal.throwIfAborted();
      const { bytesRead } = await handle.read(buffer, 0, Math.min(end - start, buffer.length), start);
      if (!bytesRead) throw new Error("File changed during upload.");
      while (i < patches.length && patches[i].end <= start) i++;
      for (let j = i; j < patches.length && patches[j].start < start + bytesRead; j++) {
        const patch = patches[j];
        const from = Math.max(start, patch.start);
        const to = Math.min(start + bytesRead, patch.end);
        if (patch.text === undefined) buffer.fill(patch.fill ?? 0, from - start, to - start);
        else buffer.write(patch.text.slice(from - patch.start), from - start, to - from, "latin1");
      }
      // Wait until the socket releases these bytes before reusing the buffer.
      await new Promise((resolve, reject) => {
        request.write(buffer.subarray(0, bytesRead), error => error ? reject(error) : resolve());
      });
      start += bytesRead;
    }
    request.end();
  } finally {
    await handle.close();
  }
}

// Signed URLs carry their own authority. Never forward the member token.
async function putRange(url, path, start, length, signal, timeout, patches = []) {
  const client = new URL(url).protocol === "https:" ? https : http;
  const request = client.request(url, {
    method: "PUT", signal, headers: { "Content-Length": length },
  });
  request.setTimeout(timeout, () => request.destroy(new Error("Upload stalled.")));
  const response = new Promise((resolve, reject) => {
    request.once("error", reject);
    request.once("response", (res) => {
      res.resume();
      if (res.statusCode >= 200 && res.statusCode < 300) resolve(res.headers.etag);
      else reject(new Error(`Upload returned HTTP ${res.statusCode}.`));
    });
  });
  try {
    const [etag] = await Promise.all([response, sendBytes(request, path, start, length, patches, signal)]);
    return etag;
  } catch (error) {
    request.destroy();
    throw error;
  }
}

export async function uploadPostFile({ api, file, thumbnail, rootType, timeout }) {
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => controller.abort(new Error("Upload interrupted."));
  process.on("SIGINT", cancel);
  try {
    const { path, size } = file;
    const plan = await locationPlan(file);
    if (["failed", "not_covered"].includes(plan.status)) {
      console.error("Video location tags could not be fully checked.");
    }
    signal.throwIfAborted();
    const fileName = randomUUID() + extname(file.name);
    const filePath = randomUUID();
    const query = new URLSearchParams({ context: "feed", path: filePath, fileName, fileSize: size });
    // Wait for the upload ID even if interrupted while signing so it can be aborted.
    const { uploadToken, uploadId, key, urls, partByteLengths } =
      await api("/content/sign-s3?" + query);
    const identity = { uploadToken, uploadId, key };
    try {
      let offset = 0;
      const ranges = partByteLengths.map((length) => {
        const start = offset;
        if (!Number.isSafeInteger(length) || length <= 0) throw new Error("Invalid part size.");
        offset += length;
        return { start, length };
      });
      if (offset !== size || urls.length !== ranges.length) throw new Error("Invalid upload plan.");
      let next = 0, sent = 0;
      const parts = [];
      async function worker() {
        while (next < urls.length) {
          const i = next++;
          const { start, length } = ranges[i];
          for (let attempt = 1; ; attempt++) {
            signal.throwIfAborted();
            try {
              const ETag = await putRange(urls[i], path, start, length, signal, timeout, plan.patches);
              if (!ETag) throw new Error("Missing part receipt.");
              parts[i] = { ETag, PartNumber: i + 1 };
              sent += length;
              console.error(`Uploaded ${sent}/${size} bytes`);
              break;
            } catch (error) {
              signal.throwIfAborted();
              if (attempt >= 3) throw error;
              console.error(`Retrying part ${i + 1}…`);
            }
          }
        }
      }
      await Promise.all([worker(), worker()]);
      signal.throwIfAborted();
      const done = await api("/content/complete-upload", "POST", { ...identity, parts }, signal);
      if (!done.success || done.contentLength !== size) throw new Error("Upload size unconfirmed.");
    } catch (error) {
      controller.abort();
      try {
        await api("/content/abort-upload", "POST", identity);
      } catch {
        console.error("Could not confirm upload cancellation.");
      }
      throw error;
    }
    const saved = await api("/content/file", "POST", {
      uploadId, uploadToken, fileName, filePath, actualFileName: file.name, rootType,
    }, signal);
    if (!saved.success || saved.file?.fileSize !== size) throw new Error("File registration unconfirmed.");
    const fields = { fileName, filePath, fileSize: size };
    if (thumbnail) {
      const thumb = await api("/content/thumb", "POST", { fileSize: thumbnail.size }, signal);
      await putRange(thumb.signedRequest, thumbnail.path, 0, thumbnail.size, signal, timeout);
      const result = await api("/content/thumb", "PUT", { path: thumb.path }, signal);
      if (!result.thumbUrl) throw new Error("Thumbnail unconfirmed.");
      fields.thumbUrl = result.thumbUrl;
    }
    signal.throwIfAborted();
    return fields;
  } finally {
    process.off("SIGINT", cancel);
  }
}
