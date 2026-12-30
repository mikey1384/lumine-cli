import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, writeFile, truncate, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commentTarget } from "../lib/post.js";
import { parseArgs } from "../lib/commands.js";

test("posting and confirmation are explicit", () => {
  assert.equal(parseArgs(["login"]).posting, false);
  assert.equal(parseArgs(["login", "--posting"]).posting, true);
  assert.throws(() => parseArgs(["post", "--yes=false"]));
  assert.throws(() => parseArgs(["post", "--yes", "false"]));
  assert.deepEqual(commentTarget("https://www.twinkle.network/comments/9"), { contentType: "comment", contentId: 9 });
  assert.deepEqual(commentTarget("https://twinkle.network/app/17"), { contentType: "build", contentId: 17 });
  assert.throws(() => commentTarget("https://other.invalid/subjects/1"));
  assert.throws(() => commentTarget("subject:0"));
});

test("CLI previews, streams, retries parts, aborts, and never repeats a lost create", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "post-"));
  const path = join(dir, "clip.mp4"), text = join(dir, "text.md");
  const size = 340 * 1024 * 1024, chunk = 5 * 1024 * 1024;
  const meter = join(dir, "meter.cjs");
  await writeFile(meter, 'process.on("exit",()=>console.error("peak",process.resourceUsage().maxRSS))');
  // A small QuickTime location tag followed by a sparse media payload.
  const place = "+00.0000-140.0000+000.000/";
  function box(type, data) {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length + 8);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, data]);
  }
  const header = Buffer.concat([
    box("ftyp", Buffer.from("qt      ")),
    box("moov", box("udta", box("©xyz", Buffer.from(place)))),
    Buffer.from([0, 0, 0, 0, 109, 100, 97, 116]),
  ]);
  await writeFile(path, header);
  await truncate(path, size);
  await writeFile(text, "My story\n");
  const calls = [], attempts = new Map();
  let mode, base, child, bytes = 0, active = 0, peak = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, base);
    const route = url.pathname;
    function send(data, status = 200) {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(data));
    }
    if (route.startsWith("/part/")) {
      assert.equal(req.headers.authorization, undefined);
      peak = Math.max(++active, peak);
      const n = Number(route.split("/").pop());
      attempts.set(n, 1 + (attempts.get(n) || 0));
      if (mode === "interrupt") child.kill("SIGINT");
      let length = 0;
      try {
        for await (const buf of req) {
          if (n === 1 && !length) {
            assert.ok(buf.subarray(0, header.length).includes("free"));
            assert.ok(!buf.includes(place));
          }
          length += buf.length;
        }
      }
      catch { return; }
      finally { active--; }
      if (mode === "fail" || (n === 2 && attempts.get(n) === 1)) return send({}, 503);
      assert.equal(length, chunk);
      bytes += length;
      res.setHeader("etag", '"' + n + '"');
      return send({});
    }
    let raw = "";
    for await (const buf of req) raw += buf;
    const body = raw && JSON.parse(raw);
    calls.push({ route, body, method: req.method });
    if (route === "/cli/device/start") return send({ scopes: body.scopes, deviceCode: "demo", interval: 1 });
    if (route === "/cli/device/token") return send({ error: "access_denied" }, 400);
    if (route === "/cli/session") return send({
      userId: 7, username: "Sample", scopes: mode === "deny" ? ["build:read"] : ["member:post"],
    });
    if (route === "/content/sign-s3") {
      assert.equal(url.searchParams.get("context"), "feed");
      const urls = Array.from({ length: size / chunk }, (_, i) => base + "/part/" + (i + 1));
      return send({ urls, partByteLengths: urls.map(() => chunk), uploadId: "id", uploadToken: "proof", key: "key" });
    }
    if (route === "/content/complete-upload") {
      assert.equal(body.parts.length, size / chunk);
      body.parts.forEach(({ ETag, PartNumber }, i) => {
        assert.equal(PartNumber, i + 1);
        assert.equal(ETag, '"' + PartNumber + '"');
      });
      return send({ success: true, contentLength: bytes });
    }
    if (route === "/content/file") return send({ success: true, file: { fileSize: size } });
    if (route === "/content/thumb") return send(req.method === "POST"
      ? { path: "mine", signedRequest: base + "/poster" } : { thumbUrl: "saved" });
    if (route === "/poster") {
      assert.equal(req.headers.authorization, undefined);
      assert.equal(raw, "123");
      return send({});
    }
    if (route === "/content/abort-upload") return send({ success: true });
    if (mode === "lost") return req.socket.destroy();
    if (route === "/content/comments") return send({ comment: { id: 3 } });
    send({ contentId: 8 });
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    base = "http://127.0.0.1:" + server.address().port;
    async function run(scenario, ...args) {
      mode = scenario;
      calls.length = 0;
      child = spawn(process.execPath, ["--require", meter, "bin/lumine.js", ...args,
        "--api-url", base, "--auth-token", "local", "--json"], { stdio: ["ignore","pipe","pipe"] });
      let stdout = "", stderr = "";
      child.stdout.on("data", buf => stdout += buf);
      child.stderr.on("data", buf => stderr += buf);
      const [code] = await once(child, "close");
      const result = JSON.parse(stdout);
      assert.equal(code, result.error ? 1 : 0, stderr);
      return { ...result, stderr };
    }
    const refused = spawn(process.execPath, ["bin/lumine.js", "login", "--posting", "--no-open",
      "--no-update-check", "--api-url", base, "--auth-file", join(dir, "login.json")]);
    let denial = "";
    refused.stderr.on("data", buf => denial += buf);
    assert.equal((await once(refused, "close"))[0], 1);
    assert.match(denial, /access_denied/);
    assert.deepEqual(calls[0].body.scopes, ["build:read", "build:write", "build:check", "build:publish", "build:sdk", "member:post"]);
    const post = ["post", "--title", "My video", "--file", path, "--text-file", text];
    const preview = await run("preview", ...post);
    assert.equal(preview.preview.username, "Sample");
    assert.equal(preview.preview.body.description, "My story\n");
    assert.equal(calls.length, 1);
    assert.match((await run("deny", ...post, "--yes")).error, /login --posting/);
    assert.equal(calls.length, 1);
    const poster = join(dir, "poster.jpg");
    await writeFile(poster, "123");
    const uploaded = await run("ok", ...post, "--yes", "--made-by-me", "--thumbnail", poster);
    assert.equal(uploaded.result?.contentId, 8, uploaded.stderr);
    const rss = Number(uploaded.stderr.match(/peak (\d+)/)[1]);
    t.diagnostic(`${bytes} bytes, peak RSS ${rss} KiB, concurrency ${peak}`);
    assert.ok(rss < 175 * 1024);
    assert.equal(attempts.get(2), 2);
    assert.equal(bytes, size);
    assert.ok(peak <= 2);
    assert.equal(calls.at(-1).body.byUser, true);
    assert.equal(calls.at(-1).body.thumbUrl, "saved");
    for (const scenario of ["fail", "interrupt"]) {
      assert.ok((await run(scenario, ...post, "--yes")).error);
      assert.equal(calls.at(-1).route, "/content/abort-upload");
    }
    assert.match((await run("lost", "post", "--title", "test", "--yes")).error, /profile/);
    assert.equal(calls.filter(c => c.route === "/content").length, 1);
    await run("reply", "comment", "comment:5", "--text-file", text, "--yes");
    assert.deepEqual(calls.at(-1).body.parent, { contentType: "comment", contentId: 5 });
    await run("edit", "post", "edit", "8", "--title", "Revised", "--yes");
    assert.equal(calls.at(-1).body.editedTitle, "Revised");
    assert.equal(calls.at(-1).method, "PUT");
    const shown = await run("show", "post", "show", "8");
    assert.equal(shown.contentId, 8);
    assert.equal(calls.at(-1).method, "GET");
    const change = await run("preview", "post", "change-video", "8", "--file", path);
    assert.equal(change.preview.body.subjectId, 8);
    assert.equal(calls.length, 1);
    await run("edit", "comment", "edit", "5", "--text-file", text, "--yes");
    assert.equal(calls.at(-1).body.editedComment, "My story\n");
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
