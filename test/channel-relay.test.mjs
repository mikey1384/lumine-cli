import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import { createCodexRelay } from "../lib/channel-relay.js";
import { parseArgs } from "../lib/commands.js";
import { projectChannelCommand } from "../lib/project-channel.js";

const uuid = "01901234-abcd-7000-9000-000000000001";
const args = ["channel", "watch", "2", "--agent-id", "7", "--codex", "--once"];
const options = parseArgs([...args, "--notify-codex"]);
const task = { id: 17, buildId: 2, targetOwnerUserId: 5, requestedByUserId: 5,
  targetAgentId: 7, channelId: 4, isTeammateRequest: true, buildPrompt: "private task" };

function fakes(thread = uuid) {
  const calls = [], logs = [];
  return { calls, logs, platform: "darwin", env: { CODEX_THREAD_ID: thread },
    log: text => logs.push(text), run: async (...call) => { calls.push(call); return true; } };
}

test("reports require explicit opt-in and exact thread identity", async () => {
  const fake = fakes("private thread");
  assert.equal(createCodexRelay(parseArgs(args), fake), null);
  for (const flags of [["--notify-codex=false"], ["--notify-codex", "off"]]) {
    assert.throws(() => parseArgs([...args, ...flags]));
  }
  assert.throws(() => createCodexRelay({ ...options, codexThread: "last" }, fake));
  assert.throws(() => createCodexRelay({ ...options, codex: false }, fake));
  const relay = createCodexRelay(options, fake);
  relay.start(task)({ outcome: "failed", acknowledged: true });
  await relay.flush();
  assert.deepEqual(fake.calls.map(c => c[0]), ["/usr/bin/osascript", "/usr/bin/osascript"]);
  assert.match(fake.calls[1][1].at(-1), /Request failed/);
  assert.doesNotMatch(JSON.stringify(fake.calls), /private/);
});

test("reports once per claim, even with a stalled desktop and a broken queue", async () => {
  const fake = fakes("another thread");
  let release;
  const stalled = new Promise(resolve => { release = resolve; });
  fake.run = async (...call) => {
    fake.calls.push(call);
    if (call[0] === "codex") throw new Error("private");
    return stalled;
  };
  const relay = createCodexRelay(parseArgs([...args, "--notify-codex", "--codex-thread", uuid]), fake);
  const finish = relay.start(task);
  assert.equal(relay.start(task), undefined);
  finish({ outcome: "published", versionId: 53, acknowledged: true });
  finish({ outcome: "private" });
  release(true);
  await relay.flush();
  assert.equal(fake.calls.length, 3);
  assert.equal(fake.calls[1][1][2], uuid);
  assert.match(fake.calls[2][1].at(-1), /Published.*version ID 53/);
  assert.doesNotMatch(JSON.stringify(fake), /private/);
});

test("automatic watcher reports verified Studio files and handles mismatched responses", {
  skip: process.platform === "win32",
}, async t => {
  const dir = await fs.mkdtemp(path.resolve(".relay-test-"));
  const originalPath = process.env.PATH;
  t.after(async () => {
    process.env.PATH = originalPath;
    await fs.rm(dir, { recursive: true, force: true });
  });
  await fs.writeFile(path.join(dir, "codex"), `#!${process.execPath}
    if (process.argv[2] === "login") process.exit(0);
    if (process.argv.includes("--help")) console.log("--ignore-user-config --ignore-rules --output-schema --no-subagents");
    else {
      let input = "";
      for await (const chunk of process.stdin) input += chunk;
      const view = JSON.parse(input.split("\\n").at(-1));
      console.log(JSON.stringify(view.proposal ? { verdict:"accept", finding:"" } : view.excerpts.length ?
        {action:"edit", edits:[{path:"index.html", before:"Lemon", after:"Mango"}], reply:"private answer"} :
        {action:"inspect", reads:[{path:"index.html",start:0}], edits:[]}));
    }
  `, { mode: 0o700 });
  process.env.PATH = dir;
  const build = { id: 2, ownerUserId: 5, role: "owner", canWrite: true };
  let scenario, saved, settled;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const route = new URL(url).pathname;
    const send = data => Response.json(data);
    if (route === "/cli/session") return send({ user: { id: 5 }, scopes: ["build:read","build:write"] });
    if (route === "/cli/build/2/files") return send({ build, filesHash: "private",
      projectFiles: [{path:"/index.html",content:"<h1>Lemon</h1>"}] });
    if (route.endsWith("/heartbeat")) return send({agentId:7});
    if (init.method === "DELETE" || route.endsWith("/progress")) return send({ok:true});
    if (route.endsWith("/tasks")) return send({tasks:[task]});
    if (route.endsWith("/claim")) return send({task, leaseToken:"private lease"});
    if (route.endsWith("/project-files")) {
      saved = JSON.parse(init.body).files;
      return send({success:true, projectFiles:scenario === "mismatch" ? [] : saved,
        artifactVersion:{versionId:14,versionNumber:3}});
    }
    if (route.endsWith("/complete") || route.endsWith("/fail")) {
      settled = route.endsWith("/complete") ? "completed" : "failed";
      return send({ok:true, taskId:scenario === "wrong ack" ? 99 : task.id, status:settled});
    }
    throw new Error(route);
  });
  for (scenario of ["ok", "mismatch", "wrong ack"]) {
    saved = settled = null;
    const fake = fakes();
    await projectChannelCommand({ ...options, authToken:"private auth", apiUrl:"https://mock.invalid", dir, json:true },
      { resolveRequiredBuildIdOrSelected: async () => 2, relayOptions: fake });
    assert.equal(saved?.[0]?.content, "<h1>Mango</h1>");
    assert.equal(settled, scenario === "mismatch" ? "failed" : "completed");
    assert.deepEqual(fake.calls.map(c => c[0]), ["/usr/bin/osascript", "codex"]);
    const message = fake.calls[1][1].at(-1);
    assert.deepEqual(fake.calls[1][1], ["queue", "--thread", uuid, "--message", message]);
    assert.match(message, /Do not perform any actions.*Twinkle app #2.*request #17/);
    assert.match(message, scenario === "mismatch" ? /Outcome unconfirmed/ : /Draft v3 saved. Not published/);
    assert.equal(message.includes("reply unconfirmed"), scenario === "wrong ack");
    assert.doesNotMatch(JSON.stringify(fake), /private|Mango|Lemon/);
  }
});
