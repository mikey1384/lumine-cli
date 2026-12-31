import assert from "node:assert/strict";
import { createServer } from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { askLumineCommand } from "../lib/channel-ask.js";
import { parseArgs } from "../lib/commands.js";

async function setup(t, { scopes = ["build:read", "build:write", "member:post"], ask, statuses = ["building", "preview_ready"], active = true } = {}) {
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    const send = (data, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (req.url.includes("session")) return send({ userId: 5, username: "sam", scopes });
    calls.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null });
    if (req.url.endsWith("/project-channel/messages")) return send({ message: { id: 70 } });
    if (req.url.endsWith("/channel/ask-lumine")) return ask ? send(...ask) : send({ message: { id: 71 } });
    if (req.url.includes("messageId=71")) {
      const proposalStatus = statuses.length > 1 ? statuses.shift() : statuses[0];
      return send({ messages: [{ id: 71, kind: "lumine_reply", proposalStatus, content: "Velvet Pelican" }] });
    }
    if (req.url.includes("messageId=")) return send({ messages: [] });
    return send({ hasActiveChannel: active, build: { title: "Golf" }, channel: { channelName: "Golf Studio" }, messages: [] });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const dir = await fs.mkdtemp(path.join(import.meta.dirname, "ask-"));
  const log = console.log;
  console.log = () => {};
  t.after(async () => {
    console.log = log;
    server.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const run = (action, flags = {}, extra = {}) => askLumineCommand({
    action, buildId: 42, pollMs: 5, ...extra,
    options: { apiUrl: `http://127.0.0.1:${server.address().port}`, authToken: "t", timeoutMs: 5000, json: true, channelFlags: flags },
  });
  return { calls, dir, run, posts: () => calls.filter((c) => c.method === "POST") };
}

test("without --yes nothing is sent", async (t) => {
  const { run, posts } = await setup(t);
  const result = await run("ask", { text: "Hi" });
  assert.equal(result.sent, false);
  assert.equal(result.preview.username, "sam");
  assert.equal(posts().length, 0);
});

test("--yes posts once, asks built-in Lumine once and returns the answer", async (t) => {
  const { run, posts, dir } = await setup(t);
  const file = path.join(dir, "course.txt");
  await fs.writeFile(file, `${"hole ".repeat(6000)}Velvet Pelican`);
  const result = await run("ask", { text: "Last hole?", textFile: file, yes: true });
  assert.equal(result.answer, "Velvet Pelican");
  assert.equal(result.finished, true);
  assert.deepEqual(posts().map((c) => c.url), ["/build/42/project-channel/messages", "/build/42/channel/ask-lumine"]);
  assert.ok(posts()[0].body.content.endsWith("Velvet Pelican"));
  assert.deepEqual(posts()[1].body, { messageId: 70, targetRunner: "builtin" });
});

test("a failed ask says the message is already posted and is not repeated", async (t) => {
  const { run, posts } = await setup(t, { ask: [{ error: "Out of AI Energy" }, 403] });
  await assert.rejects(run("ask", { text: "Hi", yes: true }), /posted \(#70\).*Out of AI Energy/);
  assert.equal(posts().length, 2);
});

test("a long job hands back the command to read it later", async (t) => {
  const { run } = await setup(t, { statuses: ["building"] });
  const result = await run("ask", { text: "Hi", yes: true }, { waitMs: 20 });
  assert.equal(result.finished, false);
  assert.match(result.next, /lumine channel answer 42 71/);
  assert.equal((await run("answer", { noWait: true }, { answerId: 71 })).finished, false);
});

test("refusals happen before anything is sent", async (t) => {
  const { run, posts, dir } = await setup(t);
  const zip = path.join(dir, "a.zip"), long = path.join(dir, "long.txt");
  await fs.writeFile(zip, Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0xff]));
  await fs.writeFile(long, "a".repeat(50_001));
  await assert.rejects(run("ask", { text: "Hi", textFile: zip, yes: true }), /not plain text/);
  await assert.rejects(run("ask", { text: "Hi", textFile: long, yes: true }), /longer than one message/);
  await assert.rejects(run("ask", { yes: true }), /--text/);
  await assert.rejects(run("ask", { text: "Hi", yess: true }), /Unexpected option/);
  await assert.rejects(run("answer", {}, { answerId: 99 }), /can't be shown/);
  assert.equal(posts().length, 0);
});

test("an ordinary login and an app without Team Chat are refused", async (t) => {
  const plain = await setup(t, { scopes: ["build:read", "build:write"] });
  await assert.rejects(plain.run("ask", { text: "Hi", yes: true }), /lumine login --posting/);
  assert.equal(plain.posts().length, 0);
  const off = await setup(t, { active: false });
  await assert.rejects(off.run("ask", { text: "Hi", yes: true }), /no Team Chat/);
  assert.equal(off.posts().length, 0);
});

test("the command line is read as written", () => {
  const args = parseArgs(["channel", "ask", "42", "--text", "Last hole?", "--yes", "--no-wait", "--json"]);
  assert.deepEqual(args.positional, ["ask", "42"]);
  assert.deepEqual(args.channelFlags, { text: "Last hole?", yes: true, noWait: true, json: true });
});
