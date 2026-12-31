import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { parseArgs } from "../lib/commands.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.resolve(__dirname, "../bin/lumine.js");

test("suggestion commands parse branch notes, inbox targets, and actions", () => {
  const branch = parseArgs(["suggest", "branch", "Ready for review"]);
  assert.equal(branch.suggestionAction, "branch");
  assert.equal(branch.note, "Ready for review");
  assert.equal(branch.target, "");

  const list = parseArgs(["suggestions", "884"]);
  assert.equal(list.suggestionAction, "list");
  assert.equal(list.target, "884");

  const merge = parseArgs(["suggestions", "merge", "44", "--build", "884"]);
  assert.equal(merge.suggestionAction, "merge");
  assert.equal(merge.suggestionId, "44");
  assert.equal(merge.buildIdFlag, "884");

  const nextPage = parseArgs([
    "suggestions",
    "884",
    "--cursor",
    "40",
  ]);
  assert.equal(nextPage.cursor, 40);
});

test("branch authors send both server-issued nudges from the CLI", async (t) => {
  const fixture = await createFixtureServer(t, {
    build: {
      id: 901,
      title: "Edit branch",
      contributionRootBuildId: 884,
      contributionBranchNumber: 4,
      contributionStatus: "draft",
      canWrite: true,
      canPublish: false,
    },
  });

  const branchResult = await runCli([
    "suggest",
    "branch",
    "Ready for review",
    "--target",
    "901",
    ...fixture.cliArgs,
  ]);
  assert.equal(branchResult.code, 0, branchResult.stderr);
  assert.match(branchResult.stdout, /Sent branch #901 to the Team Chat "Beat Studio"/);

  const thumbnailResult = await runCli([
    "suggest",
    "thumbnail",
    "--target",
    "901",
    ...fixture.cliArgs,
  ]);
  assert.equal(thumbnailResult.code, 0, thumbnailResult.stderr);
  assert.match(thumbnailResult.stdout, /Suggested branch #901's thumbnail/);

  const branchRequest = fixture.requests.find(
    (request) =>
      request.method === "POST" &&
      request.url === "/build/884/contributions/901/notify-owner",
  );
  assert.deepEqual(branchRequest?.body, { note: "Ready for review" });

  assert.equal(
    fixture.requests.some(
      (request) =>
        request.method === "POST" &&
        request.url === "/build/884/contributions/901/suggest-thumbnail",
    ),
    true,
  );
});

test("a branch that changes the creator's work is listed, and only an agreed list is sent", async (t) => {
  const fixture = await createFixtureServer(t, {
    build: { id: 901, title: "Edit branch", contributionRootBuildId: 884, contributionBranchNumber: 4, contributionStatus: "draft", canWrite: true, canPublish: false },
    creatorCheck: {
      status: "ready",
      checkKey: "k1",
      changes: [
        { what: "Speedrun leaderboard", yours: "counts records", theirs: "counts crowns", isPoint: false },
        { what: "Profile page", yours: "none", theirs: "a new page", isPoint: true },
      ],
    },
  });
  const args = ["suggest", "branch", "Profile page", "--target", "901", ...fixture.cliArgs];
  const asked = await runCli(args);
  assert.equal(asked.code, 0, asked.stderr);
  assert.match(asked.stdout, /Speedrun leaderboard\n\s+yours: counts crowns\n\s+theirs: counts records/);
  assert.doesNotMatch(asked.stdout, /a new page|Sent branch/);
  assert.match(asked.stdout, /Not sent\..*--agree k1/);
  const sent = await runCli([...args, "--agree", "k1"]);
  assert.match(sent.stdout, /Sent branch #901/, sent.stderr);
});

test("owners list and act on exact open suggestions", async (t) => {
  const suggestedThumbnailUrl = "https://images.example/frozen.png";
  const fixture = await createFixtureServer(t, {
    build: {
      id: 884,
      title: "Twinkle Book Maker",
      contributionStatus: "none",
      canWrite: true,
      canPublish: true,
    },
    suggestions: [
      {
        id: 44,
        type: "branch",
        rootBuildId: 884,
        branchBuildId: 901,
        branchNumber: 4,
        contributorUsername: "Cloudstar",
        note: "Ready for review",
        diffSummary: { total: 2 },
        creatorChanges: { items: [{ what: "Speedrun board", yours: "counts records", theirs: "counts crowns" }], isComplete: true },
        createdAt: 100,
      },
      {
        id: 45,
        type: "thumbnail",
        rootBuildId: 884,
        branchBuildId: 901,
        branchNumber: 4,
        contributorUsername: "Cloudstar",
        suggestedThumbnailUrl,
        currentThumbnailUrl: "https://images.example/current.png",
        createdAt: 110,
      },
    ],
  });

  const listResult = await runCli(["suggestions", "884", ...fixture.cliArgs]);
  assert.equal(listResult.code, 0, listResult.stderr);
  assert.match(listResult.stdout, /\[#44\] Cloudstar submitted branch 4/);
  assert.match(listResult.stdout, /also changes your Speedrun board\n\s+yours: counts records\n\s+theirs: counts crowns/);
  assert.match(
    listResult.stdout,
    /lumine suggestions replace-main 44 --build 884/,
  );
  assert.match(listResult.stdout, /\[#45\] Cloudstar suggested a thumbnail/);

  const mergeResult = await runCli([
    "suggestions",
    "merge",
    "44",
    "--build",
    "884",
    ...fixture.cliArgs,
  ]);
  assert.equal(mergeResult.code, 0, mergeResult.stderr);
  assert.match(mergeResult.stdout, /Merged branch #901/);

  const thumbnailResult = await runCli([
    "suggestions",
    "adopt-thumbnail",
    "45",
    "--build",
    "884",
    "--yes",
    ...fixture.cliArgs,
  ]);
  assert.equal(thumbnailResult.code, 0, thumbnailResult.stderr);
  assert.match(thumbnailResult.stdout, /Applied thumbnail suggestion #45/);

  assert.equal(
    fixture.requests.some(
      (request) =>
        request.method === "GET" &&
        request.url === "/build/884/suggestions?suggestionId=44",
    ),
    true,
  );
  assert.equal(
    fixture.requests.some(
      (request) =>
        request.method === "POST" &&
        request.url === "/build/884/contributions/901/merge",
    ),
    true,
  );
  const adoptRequest = fixture.requests.find(
    (request) =>
      request.method === "POST" &&
      request.url === "/build/884/contributions/901/adopt-thumbnail",
  );
  assert.deepEqual(adoptRequest?.body, {
    suggestionMessageId: 45,
    thumbnailUrl: suggestedThumbnailUrl,
  });
});

test("teammates suggest a name and owners adopt it by suggestion id", async (t) => {
  const teammate = await createFixtureServer(t, {
    build: {
      id: 901,
      title: "Edit branch",
      contributionRootBuildId: 884,
      contributionBranchNumber: 4,
      contributionStatus: "draft",
      canWrite: true,
      canPublish: false,
    },
  });
  const parsed = parseArgs(["suggest", "title", "Beat", "Buddies", "--note", "Shorter"]);
  assert.equal(parsed.suggestionAction, "title");
  assert.equal(parsed.note, "Shorter");
  const missing = await runCli(["suggest", "title", "--target", "901", ...teammate.cliArgs]);
  assert.notEqual(missing.code, 0);
  assert.match(missing.stderr, /Pass the name/);
  const sent = await runCli([
    "suggest", "title", "Beat", "Buddies", "--note", "Shorter",
    "--target", "901", ...teammate.cliArgs,
  ]);
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stdout, /Suggested the name "Beat Buddies"/);
  const sendRequest = teammate.requests.find(
    (request) => request.method === "POST" && request.url === "/build/884/contributions/901/suggest-title",
  );
  assert.deepEqual(sendRequest?.body, { title: "Beat Buddies", note: "Shorter" });

  const owner = await createFixtureServer(t, {
    build: { id: 884, title: "Groove Lab", contributionStatus: "none", canWrite: true, canPublish: true },
    suggestions: [
      {
        id: 46,
        type: "title",
        rootBuildId: 884,
        branchBuildId: 901,
        branchNumber: 4,
        contributorUsername: "Cloudstar",
        note: "Shorter",
        suggestedTitle: "Beat Buddies",
        currentTitle: "Groove Lab",
        createdAt: 120,
      },
    ],
  });
  const list = await runCli(["suggestions", "884", ...owner.cliArgs]);
  assert.equal(list.code, 0, list.stderr);
  assert.match(list.stdout, /\[#46\] Cloudstar suggested a new name/);
  assert.match(list.stdout, /"Groove Lab" → "Beat Buddies"/);
  assert.match(list.stdout, /lumine suggestions adopt-title 46 --build 884/);
  assert.doesNotMatch(list.stdout, /also changes your/);
  const adopted = await runCli([
    "suggestions", "adopt-title", "46", "--build", "884", "--yes", ...owner.cliArgs,
  ]);
  assert.equal(adopted.code, 0, adopted.stderr);
  assert.match(adopted.stdout, /Renamed Build #884 to "Beat Buddies"/);
  const adoptRequest = owner.requests.find(
    (request) => request.method === "POST" && request.url === "/build/884/contributions/901/adopt-title",
  );
  assert.deepEqual(adoptRequest?.body, { suggestionMessageId: 46 });
});

test("owners decline branch, thumbnail and name suggestions from the CLI", async (t) => {
  const parsed = parseArgs(["suggestions", "decline", "47", "--build", "884", "--yes"]);
  assert.equal(parsed.suggestionAction, "decline");
  assert.equal(parsed.suggestionId, "47");
  assert.equal(parsed.buildIdFlag, "884");

  const owner = await createFixtureServer(t, {
    build: { id: 884, title: "Groove Lab", contributionStatus: "none", canWrite: true, canPublish: true },
    suggestions: [
      {
        id: 47,
        type: "branch",
        rootBuildId: 884,
        branchBuildId: 901,
        branchNumber: 4,
        contributorUsername: "Cloudstar",
        note: "Added a boss level",
        diffSummary: { total: 2 },
        createdAt: 130,
      },
      {
        id: 46,
        type: "title",
        rootBuildId: 884,
        branchBuildId: 902,
        branchNumber: 5,
        contributorUsername: "Cloudstar",
        suggestedTitle: "Beat Buddies",
        currentTitle: "Groove Lab",
        createdAt: 120,
      },
      {
        id: 45,
        type: "thumbnail",
        rootBuildId: 884,
        branchBuildId: 903,
        branchNumber: 6,
        contributorUsername: "Cloudstar",
        suggestedThumbnailUrl: "https://images.example/suggested.png",
        createdAt: 110,
      },
    ],
  });
  const list = await runCli(["suggestions", "884", ...owner.cliArgs]);
  assert.equal(list.code, 0, list.stderr);
  for (const id of [45, 46, 47]) {
    assert.match(
      list.stdout,
      new RegExp(`decline: lumine suggestions decline ${id} --build 884`),
    );
  }

  // Without --yes and without a TTY nothing is sent.
  const unconfirmed = await runCli(["suggestions", "decline", "46", "--build", "884", ...owner.cliArgs]);
  assert.equal(unconfirmed.code, 0, unconfirmed.stderr);
  assert.match(unconfirmed.stdout, /re-run with --yes/);
  assert.equal(
    owner.requests.some((request) => request.url.endsWith("/decline-suggestion")),
    false,
  );

  const expected = [
    [47, 901, /Declined suggestion #47 \(updates from branch 4\) on Build #884/],
    [46, 902, /Declined suggestion #46 \(name "Beat Buddies"\) on Build #884/],
    [45, 903, /Declined suggestion #45 \(thumbnail\) on Build #884/],
  ];
  for (const [id, branchBuildId, message] of expected) {
    const declined = await runCli([
      "suggestions", "decline", String(id), "--build", "884", "--yes", ...owner.cliArgs,
    ]);
    assert.equal(declined.code, 0, declined.stderr);
    assert.match(declined.stdout, message);
    const request = owner.requests.find(
      (entry) =>
        entry.method === "POST" &&
        entry.url === `/build/884/contributions/${branchBuildId}/decline-suggestion`,
    );
    assert.deepEqual(request?.body, { suggestionMessageId: id });
  }

  const missing = await runCli([
    "suggestions", "decline", "99", "--build", "884", "--yes", ...owner.cliArgs,
  ]);
  assert.notEqual(missing.code, 0);
  assert.match(missing.stderr, /Open suggestion #99 was not found/);
});

async function createFixtureServer(t, { build, suggestions = [], creatorCheck = null }) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lumine-suggestions-"));
  const authFile = path.join(tmpDir, "auth.json");
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const body = await readRequestBody(req);
    requests.push({ method: req.method, url: req.url, body });
    res.setHeader("Content-Type", "application/json");
    if (req.method === "GET" && req.url === "/cli/session") {
      res.end(
        JSON.stringify({
          userId: 7,
          username: "cli-user",
          scopes: ["build:read", "build:write"],
        }),
      );
      return;
    }
    if (
      req.method === "GET" &&
      req.url === `/cli/build/${build.id}/files?includeContent=0`
    ) {
      res.end(JSON.stringify({ build }));
      return;
    }
    if (
      req.method === "GET" &&
      req.url.startsWith("/build/884/suggestions")
    ) {
      const requestUrl = new URL(req.url, "http://127.0.0.1");
      const suggestionId = Number(
        requestUrl.searchParams.get("suggestionId") || 0,
      );
      res.end(
        JSON.stringify({
          buildId: 884,
          suggestions: suggestionId
            ? suggestions.filter(
                (suggestion) => Number(suggestion.id) === suggestionId,
              )
            : suggestions,
          hasMore: false,
          nextCursor: null,
        }),
      );
      return;
    }
    if (req.method === "POST" && req.url.endsWith("/notify-owner")) {
      if (creatorCheck && body?.agreedCheckKey !== creatorCheck.checkKey) {
        res.statusCode = 409;
        res.end(
          JSON.stringify({
            error: "Look at the list, then send again.",
            code: "build_contribution_creator_changes",
            check: creatorCheck,
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          message: { id: 51 },
          delivery: "team",
          channel: { id: 9, channelName: "Beat Studio" },
        }),
      );
      return;
    }
    if (req.method === "POST" && req.url.endsWith("/suggest-thumbnail")) {
      res.end(JSON.stringify({ message: { id: 52 } }));
      return;
    }
    if (req.method === "POST" && req.url.endsWith("/suggest-title")) {
      res.end(JSON.stringify({ message: { id: 53 } }));
      return;
    }
    if (req.method === "POST" && req.url.endsWith("/adopt-title")) {
      res.end(
        JSON.stringify({
          success: true,
          build: { id: 884, title: "Beat Buddies" },
        }),
      );
      return;
    }
    if (req.method === "POST" && req.url.endsWith("/decline-suggestion")) {
      res.end(
        JSON.stringify({ success: true, status: "declined", declinedAt: 200 }),
      );
      return;
    }
    if (req.method === "POST" && req.url.endsWith("/merge")) {
      res.end(JSON.stringify({ success: true, projectFiles: [] }));
      return;
    }
    if (req.method === "POST" && req.url.endsWith("/adopt-thumbnail")) {
      res.end(
        JSON.stringify({
          success: true,
          build: { id: 884, thumbnailUrl: "https://images.example/adopted.png" },
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "not found" }));
  });
  t.after(() => {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  const apiUrl = `http://127.0.0.1:${port}`;
  fs.writeFileSync(
    authFile,
    JSON.stringify({ token: "test-token", apiUrl }),
    "utf8",
  );
  return {
    requests,
    cliArgs: [
      "--api-url",
      apiUrl,
      "--auth-file",
      authFile,
      "--no-update-check",
    ],
  };
}

async function readRequestBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (chunks.length === 0) return null;
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function runCli(args) {
  const child = spawn(process.execPath, [cliPath, ...args], {
    cwd: path.resolve(__dirname, ".."),
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const [code] = await once(child, "close");
  return { code, stdout, stderr };
}
