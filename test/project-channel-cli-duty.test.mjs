import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { EXCLUDED_UPLOAD_DIRS } from "../lib/constants.js";
import { launch, parseArgs, resolveBuildForSave } from "../lib/commands.js";
import { loadLumineCliVersionInfo, publishBuild, saveProjectFiles } from "../lib/api.js";
import {
  sendCliWatcherHeartbeat,
  ACTIVE_TASK_DIR,
  ACTIVE_TASK_FILE,
  CHANNEL_HELP,
  assertNoClientSideSecret,
  clearActiveTaskState,
  failCliChannelTask,
  formatTaskPromptForAgent,
  suggestionLabel,
  getActiveTaskFilePath,
  projectChannelCommand,
  readActiveTaskState,
  resolveTaskLeaseToken,
  scrubCliMirrorText,
  sendCliChannelTaskProgress,
  writeActiveTaskState,
} from "../lib/project-channel.js";

const scratchBase = await fs.mkdtemp(path.resolve(".cli-duty-test-"));

test("EXCLUDED_UPLOAD_DIRS excludes .lumine so active-task.json is never uploaded", () => {
  assert.equal(EXCLUDED_UPLOAD_DIRS.has(".lumine"), true);
});

test("parseArgs parses all new lumine channel subcommands and save --task flags", () => {
  const assignArgs = parseArgs([
    "channel",
    "assign",
    "42",
    "--agent",
    "Antigravity",
    "--provider",
    "Google",
    "--daily-limit",
    "25",
    "--set-default",
    "--json",
  ]);
  assert.equal(assignArgs.command, "channel");
  assert.deepEqual(assignArgs.positional, ["assign", "42"]);
  assert.equal(assignArgs.agent, "Antigravity");
  assert.equal(assignArgs.provider, "Google");
  assert.equal(assignArgs.dailyLimit, 25);
  assert.equal(assignArgs.setDefault, true);
  assert.equal(assignArgs.json, true);

  const watchArgs = parseArgs([
    "channel",
    "watch",
    "--all",
    "--agent",
    "Claude Code",
    "--exec",
    "echo ok",
    "--once",
  ]);
  assert.equal(watchArgs.all, true);
  assert.equal(watchArgs.agent, "Claude Code");
  assert.equal(watchArgs.exec, "echo ok");
  assert.equal(watchArgs.once, true);

  const progressArgs = parseArgs([
    "channel",
    "progress",
    "501",
    "--phase",
    "working",
    "--status",
    "Editing game.js",
    "--thinking",
    "Checking collision",
    "--thinking-complete",
    "--tool",
    "edit game.js",
    "--reply-delta",
    "Added jump",
  ]);
  assert.deepEqual(progressArgs.positional, ["progress", "501"]);
  assert.equal(progressArgs.phase, "working");
  assert.equal(progressArgs.status, "Editing game.js");
  assert.equal(progressArgs.thinking, "Checking collision");
  assert.equal(progressArgs.thinkingComplete, true);
  assert.equal(progressArgs.tool, "edit game.js");
  assert.equal(progressArgs.replyDelta, "Added jump");

  const saveArgs = parseArgs([
    "save",
    "--task",
    "501",
    "--lease-token",
    "deadbeef",
    "--summary",
    "Updated level",
  ]);
  assert.equal(saveArgs.command, "save");
  assert.equal(saveArgs.task, 501);
  assert.equal(saveArgs.leaseToken, "deadbeef");
});

test("scrubCliMirrorText strips delimited local paths and assertNoClientSideSecret blocks ANSI-split, JWT, gho_, .env, toolName, and fail reason secrets", async () => {
  const scrubbed = scrubCliMirrorText(
    "Fixed PATH=/Users/mikey/secret/index.html:/home/alice/key.pem and [/etc/hosts]",
  );
  assert.ok(!scrubbed.includes("/Users/mikey"));
  assert.ok(!scrubbed.includes("/etc/hosts"));
  assert.ok(!scrubbed.includes("/home/alice"));
  assert.ok(scrubbed.includes("[local-path]"));

  const secretInputs = [
    "token sk-proj-\x1b[32mabcdefghijklmnopqrstuvwxyz1234567890\x1b[0m",
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
    "gho_abcdefghijklmnopqrstuvwxyz123456",
    "OPENAI_API_KEY=sk-proj-abcdef1234567890xyz",
    "DATABASE_URL=postgres://user:pass123@db.internal:5432/prod",
    "JWT_SECRET=superSecretSigningValue123456",
  ];
  for (const sample of secretInputs) {
    assert.throws(
      () => assertNoClientSideSecret([sample]),
      (err) => err?.code === "secret_detected",
      `Expected secret_detected for ${sample}`,
    );
  }

  await assert.rejects(
    () =>
      sendCliChannelTaskProgress({
        options: { apiUrl: "https://mock.twinkle.local", timeoutMs: 2000 },
        auth: { token: "tok" },
        taskId: 501,
        leaseToken: "lease",
        tool: "helper",
        toolName: "gho_abcdefghijklmnopqrstuvwxyz123456",
      }),
    (err) => err?.code === "secret_detected",
  );

  await assert.rejects(
    () =>
      failCliChannelTask({
        options: { apiUrl: "https://mock.twinkle.local", timeoutMs: 2000 },
        auth: { token: "tok" },
        taskId: 501,
        leaseToken: "lease",
        reason: "Failed with DATABASE_URL=mysql://root:pass1234@localhost/db",
      }),
    (err) => err?.code === "secret_detected",
  );
});

test("Gate 2 P1-3 & P2-4: resolveBuildForSave skips branch redirect with cliTaskId and unassign matches caller-owned agent first", async () => {
  const originalFetch = globalThis.fetch;
  const seenRequests = [];
  globalThis.fetch = async (urlInput, init = {}) => {
    const u = new URL(String(urlInput));
    const method = String(init.method || "GET").toUpperCase();
    const headers = Object.fromEntries(
      Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]),
    );
    seenRequests.push({ method, url: `${u.pathname}${u.search}`, headers });
    const respond = (payload, status = 200) =>
      new Response(JSON.stringify(payload), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    if (method === "GET" && u.pathname === "/cli/build/42/files") {
      return respond({
        build: {
          id: 42,
          title: "Space Dash",
          role: "collaborator",
          canWrite: false,
        },
        projectFiles: [],
      });
    }
    if (method === "GET" && u.pathname === "/cli/session") {
      return respond({
        user: { id: 22, username: "alex" },
        scopes: ["build:read", "build:write"],
      });
    }
    if (method === "GET" && u.pathname === "/build/42/channel/cli-agents") {
      return respond({
        defaultCliAgentId: 7,
        agents: [
          { id: 7, ownerUserId: 10, ownerUsername: "mikey", agentName: "Antigravity" },
          { id: 9, ownerUserId: 22, ownerUsername: "alex", agentName: "Antigravity" },
        ],
      });
    }
    if (method === "DELETE" && u.pathname === "/build/42/channel/cli-agents/9") {
      return respond({ success: true, defaultCliAgentId: 7, agents: [] });
    }
    return respond({ error: "unexpected_route" }, 404);
  };

  try {
    // P1-3: resolveBuildForSave with cliTaskId forwards task lease headers and does NOT create a branch
    const resolved = await resolveBuildForSave({
      options: { apiUrl: "https://mock.twinkle.local", timeoutMs: 5000 },
      auth: { token: "teammate-token" },
      buildId: 42,
      localProject: null,
      cliTaskId: 501,
      cliTaskLeaseToken: "lease-501",
    });
    assert.equal(resolved.id, 42);
    const filesReq = seenRequests.find((r) =>
      r.url.startsWith("/cli/build/42/files"),
    );
    assert.ok(filesReq.url.includes("taskId=501"));
    assert.equal(filesReq.headers["x-lumine-task-id"], "501");
    assert.equal(filesReq.headers["x-lumine-task-lease"], "lease-501");
    assert.ok(
      !seenRequests.some((r) => r.url.includes("/contributions/default-branch")),
    );

    // P2-4: unassign --agent "Antigravity" picks caller #22's agent #9 instead of founder #10's agent #7
    await projectChannelCommand(
      {
        apiUrl: "https://mock.twinkle.local",
        authToken: "teammate-token",
        dir: process.cwd(),
        timeoutMs: 5000,
        json: true,
        positional: ["unassign", "42"],
        agent: "Antigravity",
      },
      { resolveRequiredBuildIdOrSelected: async () => 42 },
    );
    assert.ok(
      seenRequests.some(
        (r) =>
          r.method === "DELETE" && r.url === "/build/42/channel/cli-agents/9",
      ),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("active-task.json is written with mode 0600 and resolved cleanly by resolveTaskLeaseToken", async () => {
  const dir = path.join(scratchBase, `lease-perm-${Date.now()}`);
  await fs.mkdir(dir, { recursive: true });
  try {
    const writtenPath = await writeActiveTaskState(dir, {
      taskId: 501,
      buildId: 42,
      channelId: 900,
      leaseToken: "abc123lease",
      agentLabel: "Antigravity",
    });
    assert.equal(writtenPath, getActiveTaskFilePath(dir));
    assert.ok(writtenPath.endsWith(path.join(ACTIVE_TASK_DIR, ACTIVE_TASK_FILE)));
    const st = await fs.stat(writtenPath);
    assert.equal(st.mode & 0o777, 0o600);

    const saved = await readActiveTaskState(dir);
    assert.equal(saved.taskId, 501);
    assert.equal(saved.leaseToken, "abc123lease");

    assert.equal(
      await resolveTaskLeaseToken({ dir, taskId: 501, env: {} }),
      "abc123lease",
    );
    assert.equal(
      await resolveTaskLeaseToken({
        dir,
        taskId: 501,
        env: { LUMINE_TASK_LEASE: "from-env" },
      }),
      "from-env",
    );
    assert.equal(
      await resolveTaskLeaseToken({
        dir,
        taskId: 501,
        explicitLeaseToken: "from-flag",
        env: { LUMINE_TASK_LEASE: "from-env" },
      }),
      "from-flag",
    );

    await clearActiveTaskState(dir, 501);
    assert.equal(await readActiveTaskState(dir), null);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("formatTaskPromptForAgent wraps teammate messages with explicit untrusted-input notice", () => {
  const teammate = formatTaskPromptForAgent({
    isTeammateRequest: true,
    sourceAuthorUsername: "alex",
    buildPrompt: "Add a rainbow trail to the player",
  });
  assert.ok(teammate.includes("UNTRUSTED TEAMMATE MESSAGE"));
  assert.ok(teammate.includes("@alex"));
  assert.ok(teammate.includes("Add a rainbow trail"));

  const founder = formatTaskPromptForAgent({
    isTeammateRequest: false,
    buildPrompt: "Add a rainbow trail",
  });
  assert.equal(founder, "Add a rainbow trail");
});

test("a running watcher stops when its agent is removed, but survives other heartbeat failures", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const dir = path.join(scratchBase, "removed-agent");
  await fs.mkdir(dir, { recursive: true });
  const heartbeats = [
    [200, { ok: true, agentId: 7, agentName: "Antigravity" }],
    [503, { error: "Try again" }],
    [404, { error: "No active Project Channel for this build" }],
    [404, { error: "No matching CLI agent found", code: "cli_agent_not_found" }],
  ];
  let sent = 0;
  let removed = 0;
  const sentAgentIds = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (urlInput, init = {}) => {
    const url = new URL(String(urlInput)).pathname;
    let status = 200;
    let payload = { tasks: [] };
    if (url === "/cli/session") {
      payload = { user: { id: 10, username: "mikey" }, scopes: ["build:read", "build:write"] };
    } else if (url === "/build/cli/channel/watchers/heartbeat") {
      [status, payload] = heartbeats[sent++];
      sentAgentIds.push(JSON.parse(init.body).agentId);
    } else if (init.method === "DELETE") {
      removed++;
      payload = { ok: true };
    }
    return new Response(JSON.stringify(payload), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
  try {
    let outcome = null;
    const watching = projectChannelCommand({
      ...parseArgs(["channel", "watch", "42", "--json"]),
      dir,
      authToken: "test-token",
      apiUrl: "https://api.test",
      forumPollMs: 1000,
    }, { resolveRequiredBuildIdOrSelected: async () => 42 }).then(
      () => { outcome = "returned"; },
      (error) => { outcome = error; },
    );
    await settle();
    assert.equal(sent, 1);
    for (const expected of [2, 3]) {
      t.mock.timers.tick(20_000);
      await settle();
      assert.equal(sent, expected);
      assert.equal(removed, 0);
      assert.equal(outcome, null);
    }
    t.mock.timers.tick(20_000);
    await watching;
    assert.match(outcome?.message || "", /agent was removed from the project/);
    assert.match(outcome.message, /channel assign 42 --agent "Antigravity"/);
    // Pinned after the first heartbeat, so a pause or rename keeps matching by id.
    assert.deepEqual(sentAgentIds, [undefined, 7, 7, 7]);
    assert.equal(removed, 1);
    t.mock.timers.tick(60_000);
    await settle();
    assert.equal(sent, 4);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a long request keeps the rules and the newest message, not only the oldest chat", () => {
  const newest = "## Latest Prompt\n#99 owner\nWhat do you think?";
  const chat = `RULES\n${"old chat ".repeat(1200)}\n${newest}`;
  assert.equal(formatTaskPromptForAgent({ buildPrompt: chat }), chat);
  const huge = formatTaskPromptForAgent({ buildPrompt: `RULES\n${"old chat ".repeat(6000)}\n${newest}` });
  assert.ok(huge.length < 31_000);
  assert.ok(huge.startsWith("RULES"));
  assert.ok(huge.includes("[Older messages left out]"));
  assert.ok(huge.endsWith(newest));
  // One extra letter in front splits the first cut, one behind splits the second.
  for (const text of ["a" + "😀".repeat(40_000), "😀".repeat(40_000) + "a"]) assert.doesNotMatch(formatTaskPromptForAgent({ buildPrompt: text }), /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
});

test("chat context names an open suggestion and marks an old one", () => {
  const text = "I suggested a change to the project.";
  const open = { hasMore: false, suggestions: [{ id: 12, type: "branch", branchNumber: 11, diffSummary: { total: 10 } }] };
  assert.equal(suggestionLabel({ id: 12, content: text }, open), " [open suggestion: branch 11, not in Main, 10 files changed]");
  const moved = { ...open, suggestions: [{ ...open.suggestions[0], hasNewerWorkSinceSubmission: true }] };
  assert.match(suggestionLabel({ id: 12, content: text }, moved), /more saved since, and merging takes the latest\]$/);
  assert.match(suggestionLabel({ id: 9, content: text }, open), /no longer open/);
  assert.equal(suggestionLabel({ id: 9, content: text }, { ...open, hasMore: true }), "");
  assert.equal(suggestionLabel({ id: 9, content: "Hello" }, open), "");
  assert.equal(suggestionLabel({ id: 12, content: text }, null), "");
});

test("end-to-end assign -> agents -> watch --once -> claim -> progress -> save --task -> complete flow against mocked HTTP transport", async () => {
  const dir = path.join(scratchBase, `e2e-${Date.now()}`);
  await fs.mkdir(dir, { recursive: true });
  const requests = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (urlInput, init = {}) => {
    const parsedUrl = new URL(String(urlInput));
    const method = String(init.method || "GET").toUpperCase();
    const pathnameWithQuery = `${parsedUrl.pathname}${parsedUrl.search}`;
    const bodyText = typeof init.body === "string" ? init.body : "";
    const body = bodyText ? JSON.parse(bodyText) : null;
    const headers = Object.fromEntries(
      Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]),
    );
    requests.push({ method, url: pathnameWithQuery, headers, body });

    const respond = (payload, status = 200) =>
      new Response(JSON.stringify(payload), {
        status,
        headers: { "Content-Type": "application/json" },
      });

    if (method === "GET" && pathnameWithQuery === "/cli/session") {
      return respond({
        user: { id: 10, username: "mikey" },
        scopes: ["build:read", "build:write"],
      });
    }
    if (method === "POST" && pathnameWithQuery === "/build/42/channel/cli-agents") {
      return respond({
        defaultCliAgentId: 7,
        agent: {
          id: 7,
          buildId: 42,
          ownerUserId: 10,
          ownerUsername: "mikey",
          agentName: body.agentName,
          isEnabled: true,
          isOnline: false,
        },
        agents: [
          {
            id: 7,
            buildId: 42,
            ownerUserId: 10,
            ownerUsername: "mikey",
            agentName: body.agentName,
            isEnabled: true,
            isOnline: false,
          },
        ],
      });
    }
    if (method === "GET" && pathnameWithQuery === "/build/42/channel/cli-agents") {
      return respond({
        defaultCliAgentId: 7,
        agents: [
          {
            id: 7,
            buildId: 42,
            ownerUserId: 10,
            ownerUsername: "mikey",
            agentName: "Antigravity",
            isEnabled: true,
            isOnline: true,
          },
        ],
      });
    }
    if (
      method === "POST" &&
      pathnameWithQuery === "/build/cli/channel/watchers/heartbeat"
    ) {
      return respond({
        ok: true,
        watcherId: body.watcherId,
        buildId: 42,
        agentId: 7,
        agentName: "Antigravity",
        expiresAt: 1_800_000_045,
      });
    }
    if (
      method === "DELETE" &&
      pathnameWithQuery.startsWith("/build/cli/channel/watchers/")
    ) {
      return respond({ ok: true, deleted: true });
    }
    if (
      method === "GET" &&
      pathnameWithQuery.startsWith("/build/cli/channel/tasks")
    ) {
      return respond({
        tasks: [
          {
            id: 501,
            buildId: 42,
            channelId: 900,
            agentLabel: "Antigravity",
            isTeammateRequest: true,
            sourceAuthorUsername: "alex",
            buildPrompt: "Add double jump",
          },
        ],
      });
    }
    if (
      method === "POST" &&
      pathnameWithQuery === "/build/cli/channel/tasks/501/claim"
    ) {
      return respond({
        task: {
          id: 501,
          buildId: 42,
          channelId: 900,
          agentLabel: "Antigravity",
          isTeammateRequest: false,
          buildPrompt: "Add double jump",
          claimedAt: 1_800_000_000,
        },
        leaseToken: "mock-lease-token-501",
        buildContext: { title: "Space Dash" },
      });
    }
    if (
      method === "POST" &&
      pathnameWithQuery === "/build/cli/channel/tasks/501/progress"
    ) {
      return respond({
        ok: true,
        taskId: 501,
        emittedCount: 2,
        followUps: [{ messageId: 77, text: "Make it blue too, like /home/theme", draftOnly: true }],
      });
    }
    if (method === "PUT" && pathnameWithQuery === "/build/42/project-files") {
      return respond({
        success: true,
        cliTaskId: body.cliTaskId,
        artifactVersion: { versionId: 14, versionNumber: 14 },
      });
    }
    if (
      method === "POST" &&
      pathnameWithQuery === "/build/cli/channel/tasks/501/complete"
    ) {
      // A message that joined but was never handed over stops the completion once.
      if (!body.seenFollowUpIds?.includes(78)) {
        return respond(
          {
            error: "New messages joined this task.",
            code: "task_new_messages",
            followUps: [{ messageId: 78, text: "Late message", draftOnly: true }],
          },
          409,
        );
      }
      return respond({ ok: true, taskId: 501, status: "completed" });
    }
    return respond({ error: "not_found" }, 404);
  };

  const baseOptions = {
    apiUrl: "https://mock.twinkle.local",
    authToken: "mock-auth-token",
    dir,
    timeoutMs: 5000,
    json: true,
  };
  baseOptions.lumineCli = await loadLumineCliVersionInfo({ options: baseOptions });
  assert.ok(baseOptions.lumineCli.version);
  const resolveBuild = async (opts) => Number(opts.target || 42);

  try {
    // 1. Assign
    await projectChannelCommand(
      {
        ...baseOptions,
        positional: ["assign", "42"],
        agent: "Antigravity",
        setDefault: true,
      },
      { resolveRequiredBuildIdOrSelected: resolveBuild },
    );

    // 2. Watch --once (heartbeat + poll + clean watcher DELETE)
    const watchRes = await projectChannelCommand(
      {
        ...baseOptions,
        positional: ["watch", "42"],
        agentId: 7,
        once: true,
      },
      { resolveRequiredBuildIdOrSelected: resolveBuild },
    );
    assert.equal(watchRes.tasks.length, 1);
    const heartbeat = requests.find((r) => r.url.endsWith("/heartbeat"));
    assert.equal(heartbeat.body.agentId, 7);
    assert.equal(heartbeat.body.cliVersion, baseOptions.lumineCli.version);
    assert.equal(heartbeat.body.autoClaim, false);
    assert.ok(requests.some(r => r.url.endsWith("tasks?buildId=42&agentId=7&protocolVersion=2")));
    assert.ok(!requests.some(r => r.url.endsWith("/claim")));
    for (const [flags, auto] of [[[], false], [["--codex"], true], [["--codex", "--once"], false], [["--exec", "handler"], true], [["--exec", "handler", "--once"], false]]) {
      const args = parseArgs(["channel", "watch", "42", "--agent-id", "7", ...flags]);
      assert.equal(args.agentId, 7);
      await sendCliWatcherHeartbeat({
        options: { ...args, ...baseOptions }, auth: { token: "mock" },
        buildId: 42, agentId: args.agentId, watcherId: "watch-test",
      });
      assert.equal(requests.at(-1).body.autoClaim, auto);
    }
    assert.ok(
      requests.some(
        (r) =>
          r.method === "POST" && r.url === "/build/cli/channel/watchers/heartbeat",
      ),
    );
    assert.ok(
      requests.some(
        (r) =>
          r.method === "DELETE" &&
          r.url.startsWith("/build/cli/channel/watchers/"),
      ),
    );

    // 3. Claim -> writes 0600 active-task.json
    await projectChannelCommand(
      { ...baseOptions, positional: ["claim", "501"] },
      { resolveRequiredBuildIdOrSelected: resolveBuild },
    );
    const claim = requests.find(r => r.url.endsWith("/501/claim"));
    assert.equal(claim.body.cliVersion, baseOptions.lumineCli.version);
    const activeTask = await readActiveTaskState(dir);
    assert.equal(activeTask.leaseToken, "mock-lease-token-501");

    // 4. Progress (scrubs local path before upload)
    await projectChannelCommand(
      {
        ...baseOptions,
        positional: ["progress", "501"],
        phase: "working",
        status: "Editing /Users/mikey/game.js",
        tool: "edit game.js",
      },
      { resolveRequiredBuildIdOrSelected: resolveBuild },
    );
    const progressReq = requests.find((r) => r.url.endsWith("/501/progress"));
    assert.equal(progressReq.headers["x-lumine-task-lease"], "mock-lease-token-501");
    assert.ok(!progressReq.body.status.includes("/Users/mikey"));
    assert.equal(progressReq.body.acceptsFollowUps, true);

    // New messages print once, even though the server repeats them.
    const printed = [];
    const log = console.log;
    console.log = (line) => printed.push(String(line));
    try {
      await fs.rm(path.join(dir, ".lumine/shown-follow-ups.json"), { force: true });
      for (let i = 0; i < 2; i++) {
        await projectChannelCommand(
          { ...baseOptions, json: false, positional: ["progress", "501"], status: "Still going" },
          { resolveRequiredBuildIdOrSelected: resolveBuild },
        );
      }
    } finally {
      console.log = log;
    }
    assert.equal(printed.filter((line) => line.includes("Make it blue too, like /home/theme")).length, 1);
    assert.equal((await readActiveTaskState(dir)).leaseToken, "mock-lease-token-501");

    // 5. Save --task forwards cliTaskId & cliTaskLeaseToken
    const saveRes = await saveProjectFiles({
      options: baseOptions,
      auth: { token: "mock-auth-token" },
      buildId: 42,
      files: [{ path: "/index.html", content: "<h1>v14</h1>" }],
      summary: "Added double jump",
      baseFilesHash: "abc",
      cliTaskId: 501,
      cliTaskLeaseToken: activeTask.leaseToken,
    });
    assert.equal(saveRes.cliTaskId, 501);
    const saveReq = requests.find((r) => r.url === "/build/42/project-files");
    assert.equal(saveReq.headers["x-lumine-task-id"], "501");
    assert.equal(saveReq.headers["x-lumine-task-lease"], "mock-lease-token-501");

    // 6. An unseen message is handed over first; completing again then works
    // and clears active-task.json.
    const complete = () =>
      projectChannelCommand(
        {
          ...baseOptions,
          positional: ["complete", "501"],
          reply: "Added double-jump and saved v14!",
          version: 14,
        },
        { resolveRequiredBuildIdOrSelected: resolveBuild },
      );
    const handedOver = [];
    const log2 = console.log;
    console.log = (line) => handedOver.push(String(line));
    try {
      await assert.rejects(complete(), /New messages joined/);
    } finally {
      console.log = log2;
    }
    assert.equal(JSON.parse(handedOver[0]).followUps[0].text, "Late message");
    assert.ok(await readActiveTaskState(dir));
    await complete();
    assert.equal(await readActiveTaskState(dir), null);
  } finally {
    globalThis.fetch = originalFetch;
    await fs.rm(scratchBase, { recursive: true, force: true });
  }
});

test("publishBuild and launch forward CLI task lease headers (--task and auto-read active-task.json)", async () => {
  assert.match(CHANNEL_HELP, /lumine save --task <taskId> \[--publish\]/);
  assert.match(CHANNEL_HELP, /lumine launch --task <taskId>/);

  const publishScratch =
    "/Users/mikey/Developer/twinkle/work/feat-20261220-lumine-publish/cli-test-scratch";
  const dir = path.join(publishScratch, "workspace-launch");
  await fs.rm(publishScratch, { recursive: true, force: true });
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, ".lumine-project.json"),
    JSON.stringify({ buildId: 42, apiUrl: "https://api.example.test" }),
    "utf8",
  );
  await writeActiveTaskState(dir, {
    taskId: 509,
    buildId: 42,
    channelId: 900,
    leaseToken: "lease-token-509",
    agentLabel: "Antigravity",
  });

  const requests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const parsed = new URL(String(url));
    const headers = Object.fromEntries(
      Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]),
    );
    const body = init.body ? JSON.parse(String(init.body)) : null;
    requests.push({
      method: init.method || "GET",
      pathname: parsed.pathname,
      search: parsed.search,
      headers,
      body,
    });

    if (parsed.pathname === "/cli/build/42/launch-check") {
      return new Response(
        JSON.stringify({
          ok: true,
          launchOk: true,
          build: { id: 42, isPublic: true, publishedArtifactVersionId: 391 },
          checks: {
            canonicalBuild: { ok: true },
            publishPermission: { ok: true, canPublish: true },
            projectFiles: { ok: true, fileCount: 1, hasIndex: true },
            conflictMarkers: { ok: true, paths: [] },
            toolchain: { ok: true, count: 0, diagnostics: [] },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (parsed.pathname === "/build/42/publish") {
      return new Response(
        JSON.stringify({
          success: true,
          build: {
            id: 42,
            isPublic: true,
            publishedArtifactVersionId: 391,
            releaseStatus: { state: "live", publishedArtifactVersionId: 391 },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (
      parsed.pathname === "/app/42" ||
      parsed.pathname === "/build/preview/build/42/version/391"
    ) {
      return new Response("<html>ok</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    return new Response(JSON.stringify({ error: "not mocked" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    // 1. Direct publishBuild with cliTaskId & cliTaskLeaseToken (used by lumine save --task --publish)
    const pubRes = await publishBuild({
      options: { apiUrl: "https://api.example.test", timeoutMs: 5000 },
      buildId: 42,
      auth: { token: "tok-1" },
      cliTaskId: 509,
      cliTaskLeaseToken: "lease-token-509",
    });
    assert.equal(pubRes.skipped, false);
    assert.equal(pubRes.build?.publishedArtifactVersionId, 391);
    const directPubReq = requests.find((r) => r.pathname === "/build/42/publish");
    assert.equal(directPubReq.headers["x-lumine-task-id"], "509");
    assert.equal(directPubReq.headers["x-lumine-task-lease"], "lease-token-509");
    assert.equal(directPubReq.body.cliTaskId, 509);
    assert.equal(directPubReq.body.cliTaskLeaseToken, "lease-token-509");

    // 2. lumine launch WITHOUT explicit --task auto-reads matching .lumine/active-task.json!
    requests.length = 0;
    const prevExitCode = process.exitCode;
    process.exitCode = 0;
    await launch({
      apiUrl: "https://api.example.test",
      siteUrl: "https://www.example.test",
      authToken: "tok-1",
      dir,
      target: "42",
      timeoutMs: 5000,
    });
    assert.equal(process.exitCode, 0);
    process.exitCode = prevExitCode;

    const launchCheckReq = requests.find(
      (r) => r.pathname === "/cli/build/42/launch-check",
    );
    assert.ok(launchCheckReq, "launch must call launch-check");
    assert.equal(launchCheckReq.headers["x-lumine-task-id"], "509");
    assert.equal(launchCheckReq.headers["x-lumine-task-lease"], "lease-token-509");
    assert.equal(launchCheckReq.search, "?taskId=509");

    const launchPubReq = requests.find((r) => r.pathname === "/build/42/publish");
    assert.ok(launchPubReq, "launch must call /publish");
    assert.equal(launchPubReq.headers["x-lumine-task-id"], "509");
    assert.equal(launchPubReq.headers["x-lumine-task-lease"], "lease-token-509");

    // 3. lumine launch WITH explicit --task 509 --lease-token override
    requests.length = 0;
    await launch({
      apiUrl: "https://api.example.test",
      siteUrl: "https://www.example.test",
      authToken: "tok-1",
      dir,
      target: "42",
      task: "509",
      leaseToken: "explicit-lease-override",
      timeoutMs: 5000,
    });
    const explicitPubReq = requests.find(
      (r) => r.pathname === "/build/42/publish",
    );
    assert.equal(explicitPubReq.headers["x-lumine-task-lease"], "explicit-lease-override");
  } finally {
    globalThis.fetch = originalFetch;
    await fs.rm(publishScratch, { recursive: true, force: true });
  }
});
