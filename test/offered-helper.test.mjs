import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseArgs } from "../lib/commands.js";
import {
  CLI_PROTOCOL_VERSION,
  claimCliChannelTask,
  pollCliChannelTasks,
  sendCliWatcherHeartbeat,
} from "../lib/project-channel.js";
import {
  directOwnerRequest,
  isBranchTask,
  isOfferedHelperTask,
  isOwnerTask,
  plan,
} from "../lib/channel-codex.js";
import {
  publishRequestedDraft,
  PublicLaunchError,
} from "../lib/project-channel-publish.js";

test("parseArgs parses --offered-helper and numeric --branch cleanly", () => {
  const offered = parseArgs([
    "channel",
    "watch",
    "42",
    "--agent-id",
    "8",
    "--codex",
    "--offered-helper",
  ]);
  assert.equal(offered.command, "channel");
  assert.equal(offered.codex, true);
  assert.equal(offered.offeredHelper, true);
  assert.equal(offered.agentId, 8);
  assert.equal(offered.branchBuildId, 0);

  const branchWatch = parseArgs([
    "channel",
    "watch",
    "42",
    "--branch",
    "501",
    "--agent-id",
    "12",
    "--codex",
  ]);
  assert.equal(branchWatch.branchBuildId, 501);
  assert.equal(branchWatch.offeredHelper, false);
});

test("watcher heartbeat, poll, and claim send protocolVersion: 2 and offeredHelperOptIn", async () => {
  const requests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({
      url: String(url),
      method: init.method || "GET",
      body: init.body ? JSON.parse(String(init.body)) : null,
    });
    return new Response(JSON.stringify({ ok: true, tasks: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  try {
    const options = {
      apiUrl: "https://api.example.test",
      timeoutMs: 5000,
      codex: true,
      offeredHelper: true,
      lumineCli: { version: "0.4.35" },
    };
    const auth = { token: "tok_test" };

    await sendCliWatcherHeartbeat({
      options,
      auth,
      buildId: 42,
      agentId: 8,
      watcherId: "w-test",
    });
    await pollCliChannelTasks({
      options,
      auth,
      buildId: 42,
      agentId: 8,
    });
    await claimCliChannelTask({
      options,
      auth,
      taskId: 901,
    });

    assert.equal(CLI_PROTOCOL_VERSION, 2);
    assert.equal(requests[0].body.protocolVersion, 2);
    assert.equal(requests[0].body.offeredHelperOptIn, true);
    assert.equal(requests[0].body.autoClaim, true);

    assert.match(requests[1].url, /protocolVersion=2/);
    assert.match(requests[1].url, /offeredHelperOptIn=1/);

    assert.equal(requests[2].body.protocolVersion, 2);
    assert.equal(requests[2].body.offeredHelperOptIn, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("isOfferedHelperTask and isBranchTask enforce strict draft-only capabilities", () => {
  const offeredTask = {
    id: 701,
    buildId: 42,
    targetAgentId: 8,
    requestedByUserId: 10,
    targetOwnerUserId: 22,
    subchannelId: 0,
    canPublish: false,
    permittedOutput: "main_draft",
    isTeammateRequest: false,
  };
  assert.equal(isOfferedHelperTask(offeredTask, 42, 8), true);
  assert.equal(isOwnerTask(offeredTask, 42, 8), false);
  // Reject if task claims canPublish: true or permittedOutput: main_publish
  assert.equal(
    isOfferedHelperTask({ ...offeredTask, canPublish: true }, 42, 8),
    false,
  );
  assert.equal(
    isOfferedHelperTask({ ...offeredTask, permittedOutput: "main_publish" }, 42, 8),
    false,
  );

  const branchTask = {
    id: 702,
    buildId: 501,
    rootBuildId: 42,
    targetAgentId: 12,
    requestedByUserId: 22,
    targetOwnerUserId: 22,
    subchannelId: 88,
    canPublish: false,
    permittedOutput: "branch_draft",
    isTeammateRequest: false,
  };
  assert.equal(isBranchTask(branchTask, 501, 12), true);
  assert.equal(isOwnerTask(branchTask, 501, 12), false);
  assert.equal(isOfferedHelperTask(branchTask, 501, 12), false);
});

test("directOwnerRequest, plan, and publishRequestedDraft refuse publishing on offered-helper and branch tasks", async () => {
  const build = {
    id: 42,
    role: "collaborator",
    ownerUserId: 10,
    ownerUsername: "remy",
    canPublish: false,
    updatedAt: 100,
  };
  const offeredTask = {
    id: 701,
    buildId: 42,
    channelId: 99,
    sourceMessageId: 500,
    requestedByUserId: 10,
    targetOwnerUserId: 22,
    isTeammateRequest: false,
    canPublish: false,
    permittedOutput: "main_draft",
    buildPrompt: "Publish the app now",
    createdAt: 200,
  };
  const context = {
    hasActiveChannel: true,
    build: { id: 42 },
    channel: { id: 99 },
    subchannelId: 0,
    messages: [
      { id: 500, authorUsername: "remy", content: "Publish the app now", origin: "web" },
    ],
  };

  // directOwnerRequest MUST return null for offered-helper task!
  assert.equal(directOwnerRequest({ task: offeredTask, build, context }), null);

  // publishRequestedDraft MUST reject with PublicLaunchError!
  await assert.rejects(
    () =>
      publishRequestedDraft({
        options: {},
        auth: { token: "tok" },
        task: offeredTask,
        leaseToken: "lease_123",
        filesHash: "abc123",
        build: { ...build, role: "owner", canPublish: true },
      }),
    (err) => err instanceof PublicLaunchError,
  );

  // plan MUST omit "publish" from the schema and reject any "publish" response!
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lumine-offered-test-"));
  try {
    let observedSchema = null;
    await assert.rejects(
      () =>
        plan({
          task: offeredTask,
          direct: null,
          cwd: tmpDir,
          files: new Map([["/index.html", "<h1>Hi</h1>"]]),
          stopped: () => false,
          trace: () => {},
          execute: async () => {
            observedSchema = JSON.parse(
              await fs.readFile(path.join(tmpDir, "response.json"), "utf8"),
            );
            return JSON.stringify({
              action: "publish",
              reply: "Publishing now",
              searches: [],
              reads: [],
              edits: [],
            });
          },
        }),
      /Unexpected publication/,
    );
    assert.ok(observedSchema);
    assert.equal(
      observedSchema.properties.action.enum.includes("publish"),
      false,
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
