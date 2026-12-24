import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { saveProjectFiles, validateExternalAgentCandidate } from "../lib/api.js";
import { computeProjectFileHashes } from "../lib/workspace.js";

async function saves({ replies, ...save }) {
  const bodies = [];
  const server = http.createServer((req, res) => {
    let text = "";
    req.on("data", (part) => (text += part));
    req.on("end", () => {
      bodies.push(JSON.parse(text));
      const [status, body] = replies[bodies.length - 1];
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const result = await saveProjectFiles({
      options: { apiUrl: `http://127.0.0.1:${server.address().port}`, timeoutMs: 5000 },
      auth: { token: "test" },
      buildId: 7,
      summary: "Test",
      ...save,
    }).catch((error) => error);
    return { bodies, result };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const before = [{ path: "/index.html", content: "<p>one</p>" }, { path: "/a.js", content: "a" }];
const files = [before[0], { path: "/a.js", content: "new" }, { path: "/b.js", content: "b" }];
const savedFileHashes = computeProjectFileHashes(before);

test("a save sends only changed files and names the rest", async () => {
  const { bodies } = await saves({ files, savedFileHashes, baseFilesHash: "base", replies: [[200, { success: true }]] });
  assert.equal(bodies.length, 1);
  assert.equal("files" in bodies[0], false);
  assert.deepEqual(bodies[0].changedFiles, files.slice(1));
  assert.deepEqual(bodies[0].unchangedFiles, [
    { path: "/index.html", contentHash: savedFileHashes["/index.html"] },
  ]);
  assert.equal(bodies[0].baseFilesHash, "base");
});

test("a server that can't use it gets the whole app; any other refusal stands", async () => {
  for (const refusal of [{ error: "Files must be an array" }, { error: "x", code: "build_partial_save_invalid" }]) {
    const { bodies, result } = await saves({
      files, savedFileHashes, baseFilesHash: "base", replies: [[400, refusal], [200, { success: true }]],
    });
    assert.deepEqual(bodies[1].files, files);
    assert.equal(result.success, true);
  }
  const { bodies, result } = await saves({
    files, savedFileHashes, baseFilesHash: "base",
    replies: [[409, { error: "changed", code: "build_project_files_stale" }]],
  });
  assert.equal(bodies.length, 1);
  assert.equal(result.data.code, "build_project_files_stale");
});

test("a forced save, an older checkout or a save that changes every file sends the whole app", async () => {
  for (const save of [{ savedFileHashes: null, baseFilesHash: "base" }, { savedFileHashes, baseFilesHash: null },
    { savedFileHashes, baseFilesHash: "base", force: true }, { savedFileHashes: {}, baseFilesHash: "base" }]) {
    const { bodies } = await saves({ files, ...save, replies: [[200, { success: true }]] });
    assert.equal(bodies.length, 1);
    assert.deepEqual(bodies[0].files, files);
  }
});

test("a check sends whole files to a server that hasn't said it reads shared contents", async () => {
  for (const sharedContents of [false, true]) {
    let body;
    const server = http.createServer((req, res) => {
      let text = "";
      req.on("data", (part) => (text += part));
      req.on("end", () => { body = JSON.parse(text); res.end("{}"); });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      await validateExternalAgentCandidate({
        options: { apiUrl: `http://127.0.0.1:${server.address().port}`, timeoutMs: 5000 }, auth: { token: "test" }, buildId: 7,
        validationBaseFiles: before, scopeBaseFiles: before, candidateFiles: files, sharedContents,
      });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    if (!sharedContents) assert.deepEqual([body.validationBaseFiles, body.candidateFiles, body.fileContents], [before, files, undefined]);
    else assert.equal(Object.keys(body.fileContents).length, 4);
  }
});
