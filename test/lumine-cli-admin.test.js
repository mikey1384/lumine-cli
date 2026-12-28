import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import { testWorkRoot } from "./helpers/work-directory.js";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  adminCommand,
  assertAdminOperationAllowedForRunScope,
  assertAiBucketChangeResult,
  assertAiEmailPolicySetResult,
  assertComposedCommentDraftResult,
  assertComposedCommentEditResult,
  assertAdminTodoHandoffResult,
  assertRecommendationWindowResult,
  assertSubjectWindowResult,
  assertBuildWindowResult,
  canonicalAdminRunScope,
  filterListResultByOperatorView,
  filterRecommendationQueueResult,
  formatAdminJsonError,
  formatTeacherAuditSummary,
  formatTeacherReviewLine,
  mergeTeacherAuditPages,
  parseTeacherExpect,
  planExpectedReview,
  runTeacherWorkflow,
  teachersToReview,
  normalizeAdminBuildCandidatesResult,
  adminOperationUsesCommentSession,
  parseAdminOperation,
  parseOperatorViewFilter,
  parseRecommendationContentTypes,
  parseRecommendationWindow,
  parseRecommendationTarget,
  parseSubjectWindow,
  resolveOperatorViewFilter,
  shouldRecordAdminQueueCoverage,
} from "../lib/admin.js";
import { receiptToKeep } from "../lib/admin-receipts.js";
import {
  createNewsEditorialScaffold,
  readAdminJsonFile,
  validateNewsEditorial,
  writeAdminJsonFile,
} from "../lib/admin-news.js";
import {
  getPaginatedResultStorage,
  readBatchSkipTargets,
  runAutomaticPagination,
  writePaginatedResultJson,
} from "../lib/admin-workflows.js";
import { parseBuildReviewReceipt } from "../lib/build-review.js";
import { parseArgs } from "../lib/commands.js";
import { adminWorkDirectory } from "../lib/admin-work-directory.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.resolve(__dirname, "../bin/lumine.js");

async function materializePaginatedResult(result) {
  let json = "";
  await writePaginatedResultJson({
    result,
    write: async (chunk) => {
      json += chunk;
    },
  });
  return JSON.parse(json);
}

function legacyPaginationFingerprint({ runId, operation, apiUrl = "" }) {
  const requestUrl = new URL(operation.path, "https://lumine.invalid");
  requestUrl.searchParams.delete("cursor");
  return createHash("sha256")
    .update(
      JSON.stringify({
        workflowSchemaVersion: 2,
        runId,
        apiUrl: String(apiUrl).replace(/\/$/, ""),
        name: operation.name,
        path: `${requestUrl.pathname}${requestUrl.search}`,
        pagination: {
          collectionKey: operation.pagination.collectionKey,
          coverageQueue: operation.pagination.coverageQueue || null,
          coverageMode: operation.pagination.coverageMode || null,
          after: operation.pagination.after ?? null,
          filters: operation.pagination.filters || {},
        },
      }),
    )
    .digest("hex");
}

test("admin parsing preserves opaque cursors and explicit noninteractive flags", () => {
  const options = parseArgs([
    "admin",
    "subjects",
    "list",
    "--cursor",
    "eyJ2ZXJzaW9uIjoxfQ",
    "--after",
    "2026-08-01T00:00:00Z",
    "--effort",
    "unassigned",
    "--json",
  ]);
  assert.equal(options.command, "admin");
  assert.equal(options.adminCursor, "eyJ2ZXJzaW9uIjoxfQ");
  assert.equal(options.adminAfter, "2026-08-01T00:00:00Z");
  assert.equal(options.adminEffort, "unassigned");
  assert.equal(options.json, true);
  assert.match(parseAdminOperation(options).path, /cursor=eyJ2ZXJzaW9uIjoxfQ/);
});

test("recommendation content filters exclude AI Stories without changing pagination", () => {
  const options = parseArgs([
    "admin",
    "recommendations",
    "list",
    "--content-types",
    "comment,dailyReflection",
  ]);
  assert.deepEqual(parseRecommendationContentTypes(options.adminContentTypes), [
    "comment",
    "dailyReflection",
  ]);
  assert.match(
    parseAdminOperation(options).path,
    /contentTypes=comment%2CdailyReflection/,
  );
  assert.throws(
    () => parseRecommendationContentTypes("comment,subject"),
    /accepts comment, aiStory, and dailyReflection/,
  );
  const result = filterRecommendationQueueResult({
    result: {
      ok: true,
      status: "success",
      data: {
        items: [
          { contentType: "comment", contentId: 1 },
          { contentType: "aiStory", contentId: 2 },
          { contentType: "dailyReflection", contentId: 3 },
        ],
        pagination: { nextCursor: "opaque", exhausted: false },
      },
    },
    contentTypes: ["comment", "dailyReflection"],
  });
  assert.deepEqual(
    result.data.items.map((item) => item.contentId),
    [1, 3],
  );
  assert.equal(result.data.pagination.nextCursor, "opaque");
  assert.deepEqual(result.data.clientFilter, {
    contentTypes: ["comment", "dailyReflection"],
    excludedItems: 1,
  });
});

test("recommendation scans default to the run window and require explicit legacy scope", () => {
  const current = parseArgs(["admin", "recommendations", "list", "--all"]);
  assert.equal(parseRecommendationWindow(current).mode, "since-run");
  assert.match(parseAdminOperation(current).path, /sinceRun=true/);
  assert.equal(current.adminAll, true);

  const bounded = parseArgs([
    "admin",
    "recommendations",
    "list",
    "--after",
    "2026-08-14T00:00:00Z",
    "--checkpoint",
    "/tmp/recommendations.json",
    "--resume",
  ]);
  assert.equal(parseRecommendationWindow(bounded).mode, "after");
  assert.match(
    parseAdminOperation(bounded).path,
    /after=2026-08-14T00%3A00%3A00Z/,
  );
  assert.equal(bounded.adminResume, true);

  const legacy = parseArgs([
    "admin",
    "recommendations",
    "list",
    "--include-legacy",
  ]);
  assert.equal(parseRecommendationWindow(legacy).mode, "legacy");
  assert.match(parseAdminOperation(legacy).path, /includeLegacy=true/);
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "recommendations",
          "list",
          "--since-run",
          "--include-legacy",
        ]),
      ),
    /Choose one recommendation window/,
  );

  const operation = parseAdminOperation(current);
  assert.doesNotThrow(() =>
    assertRecommendationWindowResult({
      operation,
      result: {
        data: {
          pagination: {
            after: 1_723_680_000,
            snapshotTimeStamp: 1_723_680_100,
          },
        },
      },
    }),
  );
  assert.throws(
    () =>
      assertRecommendationWindowResult({
        operation,
        result: { data: { pagination: { exhausted: false } } },
      }),
    /did not confirm the bounded recommendation window/,
  );
});

test("Subject scans default to a bounded run window and require explicit legacy scope", () => {
  const current = parseArgs(["admin", "subjects", "candidates", "--all"]);
  const operation = parseAdminOperation(current);
  assert.equal(parseSubjectWindow(current).mode, "since-run");
  assert.match(operation.path, /sinceRun=true/);
  assert.doesNotThrow(() =>
    assertSubjectWindowResult({
      operation,
      result: {
        data: {
          pagination: {
            after: 1_725_000_000,
            snapshotTimeStamp: 1_725_000_100,
          },
        },
      },
    }),
  );

  const legacy = parseAdminOperation(
    parseArgs(["admin", "subjects", "candidates", "--include-legacy"]),
  );
  assert.equal(legacy.pagination.coverageMode, "legacy");
  assert.match(legacy.path, /includeLegacy=true/);
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "subjects",
          "candidates",
          "--after",
          "2026-09-01",
          "--include-legacy",
        ]),
      ),
    /Choose one Subject window/,
  );
  assert.throws(
    () =>
      assertSubjectWindowResult({
        operation,
        result: { data: { pagination: { exhausted: false } } },
      }),
    /did not confirm the bounded Subject window/,
  );
});

test("delegated identity and daily-run parsing keeps comment permission run-local", () => {
  const start = parseArgs([
    "admin",
    "daily-run",
    "start",
    "--identity",
    "auto",
    "--comment-mode",
    "post",
    "--run-key",
    "daily:2026-08-06:test",
  ]);
  assert.deepEqual(parseAdminOperation(start), {
    name: "daily-run.start",
    method: "POST",
    path: "/cli/admin/daily-runs/start",
    body: {
      identity: "auto",
      commentMode: "post",
      scope: "full",
      runKey: "daily:2026-08-06:test",
    },
    mutates: true,
  });

  const nextRun = parseArgs(["admin", "daily-run", "start"]);
  assert.equal(parseAdminOperation(nextRun).body.commentMode, "off");
  assert.equal(parseAdminOperation(nextRun).body.identity, undefined);
  assert.equal(parseAdminOperation(nextRun).body.scope, "full");

  const featuredRun = parseAdminOperation(
    parseArgs(["admin", "daily-run", "start", "--scope", "featured"]),
  );
  assert.equal(featuredRun.body.scope, "featured");
  assert.equal(featuredRun.path, "/cli/admin/daily-runs/start/featured");
  assert.match(featuredRun.body.runKey, /^scoped:featured:\d{4}-\d{2}-\d{2}:/);
  assert.equal(canonicalAdminRunScope({}), "full");
  assert.equal(canonicalAdminRunScope({ runScope: "featured" }), "featured");
  assert.throws(
    () => canonicalAdminRunScope({ runScope: "everything" }),
    /invalid administrator run scope/,
  );
  assert.equal(shouldRecordAdminQueueCoverage("full"), true);
  assert.equal(shouldRecordAdminQueueCoverage("featured"), false);
  assert.equal(shouldRecordAdminQueueCoverage(null), false);
  assert.doesNotThrow(() =>
    assertAdminOperationAllowedForRunScope({
      operation: {
        name: "featured.add",
        path: "/cli/admin/subjects/featured/additions",
      },
      runScope: "featured",
    }),
  );
  assert.throws(
    () =>
      assertAdminOperationAllowedForRunScope({
        operation: { name: "build.review", path: "" },
        runScope: "featured",
      }),
    /does not authorize build\.review/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "daily-run",
          "start",
          "--scope",
          "featured",
          "--comment-mode",
          "draft",
        ]),
      ),
    /requires --comment-mode off/,
  );

  const correctionStart = parseArgs(["admin", "correction", "start", "342752"]);
  assert.deepEqual(parseAdminOperation(correctionStart), {
    name: "correction.start",
    method: "POST",
    path: "/cli/admin/corrections",
    body: { commentId: 342752 },
    mutates: true,
  });
  const correctionRead = parseAdminOperation(
    parseArgs(["admin", "comments", "get", "342752"]),
  );
  assert.equal(correctionRead.correctionEligible, true);
  assert.equal(correctionRead.correctionCommentId, 342752);

  assert.equal(
    parseAdminOperation(parseArgs(["admin", "daily-run", "report"])).path,
    "/cli/admin/daily-runs/report",
  );
  assert.deepEqual(
    parseAdminOperation(
      parseArgs([
        "admin",
        "daily-run",
        "escalation",
        "add",
        "--target",
        "https://www.twin-kle.com/comments/44",
        "--note",
        "Public contact details need owner review.",
        "--severity",
        "urgent",
      ]),
    ),
    {
      name: "daily-run.escalation.add",
      method: "POST",
      path: "/cli/admin/daily-runs/escalations",
      body: {
        targetType: "comment",
        targetId: 44,
        url: "https://www.twin-kle.com/comments/44",
        summary: "Public contact details need owner review.",
        severity: "urgent",
      },
      mutates: true,
    },
  );
  assert.deepEqual(
    parseAdminOperation(
      parseArgs([
        "admin",
        "daily-run",
        "escalation",
        "add",
        "--target",
        "chatMessage:3768159",
        "--note",
        "Concrete safety issue in a bot-authored chat message.",
      ]),
    ).body,
    {
      targetType: "chatMessage",
      targetId: 3768159,
      url: undefined,
      summary: "Concrete safety issue in a bot-authored chat message.",
      severity: "attention",
    },
  );
});

test("a correction session rejects a contradictory requested identity", async (t) => {
  const fixture = await createFixtureServer(t, {
    correctionStatusResponse: {
      ok: true,
      status: "success",
      changed: false,
      data: {
        correction: {
          id: 812,
          status: "active",
          correctionCommentId: 342752,
          identity: { key: "ciel", userId: 11 },
        },
      },
    },
  });
  const result = await runCli([
    "admin",
    "comments",
    "get",
    "342752",
    "--identity",
    "zero",
    ...fixture.cliArgs,
  ]);

  assert.equal(result.code, 1);
  assert.match(
    result.stderr,
    /does not match correction session #812 \(ciel\)/,
  );
  assert.equal(
    fixture.requests.some(
      (request) => request.url === "/cli/admin/comments/342752",
    ),
    false,
  );
});

test("comment session commands parse identity, targets and reason", () => {
  assert.deepEqual(
    parseAdminOperation(
      parseArgs([
        "admin",
        "comment",
        "session",
        "start",
        "--identity",
        "Ciel",
        "--target",
        "subject:12,comment:34",
        "build:56",
        "--reason",
        "Mikey asked for a reply",
      ]),
    ),
    {
      name: "comment-session.start",
      method: "POST",
      path: "/cli/admin/comment-sessions",
      body: {
        identity: "ciel",
        targets: [
          { type: "subject", id: 12 },
          { type: "comment", id: 34 },
          { type: "build", id: 56 },
        ],
        reason: "Mikey asked for a reply",
      },
      mutates: true,
    },
  );
  assert.deepEqual(
    parseAdminOperation(
      parseArgs([
        "admin",
        "comment",
        "session",
        "start",
        "--identity",
        "zero",
        "--target",
        "https://www.twin-kle.com/ai-stories/9,aistory:9",
      ]),
    ).body,
    { identity: "zero", targets: [{ type: "aiStory", id: 9 }] },
  );
  for (const args of [
    ["--target", "subject:1"],
    ["--identity", "auto", "--target", "subject:1"],
    ["--identity", "zero"],
  ]) {
    assert.throws(
      () =>
        parseAdminOperation(
          parseArgs(["admin", "comment", "session", "start", ...args]),
        ),
      /--identity zero\|ciel|--target/,
    );
  }
  assert.deepEqual(
    parseAdminOperation(parseArgs(["admin", "comment", "session", "status"])),
    {
      name: "comment-session.status",
      method: "GET",
      path: "/cli/admin/comment-sessions/status",
      body: undefined,
      mutates: false,
    },
  );
  assert.equal(
    parseAdminOperation(parseArgs(["admin", "comment", "session", "close"]))
      .path,
    "/cli/admin/comment-sessions/close",
  );
  assert.throws(
    () =>
      parseAdminOperation(parseArgs(["admin", "comment", "session", "open"])),
    /Usage: lumine admin comment session start/,
  );
  // Only drafting, replying, posting and target reads go through a session.
  for (const args of [
    ["comment", "draft", "subject:12", "--file", "package.json"],
    ["comment", "reply", "comment:34"],
    ["comment", "post", "--draft-id", "77"],
    ["comment", "edit", "34", "--file", "package.json"],
    ["subject", "get", "12"],
  ]) {
    assert.equal(
      adminOperationUsesCommentSession(
        parseAdminOperation(parseArgs(["admin", ...args])),
      ),
      true,
      args.join(" "),
    );
  }
  for (const args of [
    ["chat", "send", "42", "--identity", "zero", "--file", "package.json"],
    ["featured", "list"],
  ]) {
    let operation;
    try {
      operation = parseAdminOperation(parseArgs(["admin", ...args]));
    } catch {
      continue;
    }
    assert.equal(adminOperationUsesCommentSession(operation), false);
  }
});

const activeCommentSession = {
  ok: true,
  status: "success",
  changed: false,
  data: {
    commentSession: {
      id: 812,
      status: "active",
      sessionKind: "comment-session",
      identity: { key: "ciel", userId: 11 },
      targets: [{ type: "subject", id: 123 }],
    },
  },
};

test("comment post uses an active comment session without a daily run", async (t) => {
  const fixture = await createFixtureServer(t, {
    runStatusResponse: { run: null, lastRun: null },
    commentSessionStatusResponse: activeCommentSession,
  });
  const result = await runCli([
    "admin",
    "comment",
    "post",
    "--draft-id",
    "77",
    ...fixture.cliArgs,
  ]);
  assert.equal(result.code, 0, result.stderr);
  const publish = fixture.requests.find(
    (request) => request.url === "/cli/admin/comment-drafts/77/publish",
  );
  assert.equal(publish.commentSessionId, "812");
  assert.equal(publish.runId, null);
});

const bothActiveRun = {
  run: {
    id: 91,
    status: "active",
    identity: { key: "zero", userId: 10 },
    commentMode: "post",
  },
  lastRun: null,
};

test("with a daily run and a comment session both active, writes need --via and send one authority", async (t) => {
  const fixture = await createFixtureServer(t, {
    runStatusResponse: bothActiveRun,
    commentSessionStatusResponse: activeCommentSession,
  });
  const ambiguous = await runCli([
    "admin",
    "comment",
    "post",
    "--draft-id",
    "77",
    ...fixture.cliArgs,
  ]);
  assert.equal(ambiguous.code, 1);
  assert.match(
    ambiguous.stderr,
    /Both comment session #812 \(ciel\) and daily run #91 \(zero\) are active[\s\S]*--via session or --via run/,
  );
  assert.equal(
    fixture.requests.some((request) => request.url.includes("/publish")),
    false,
  );

  for (const [via, expected] of [
    ["session", { commentSessionId: "812", runId: null }],
    ["run", { commentSessionId: undefined, runId: "91" }],
  ]) {
    const result = await runCli([
      "admin",
      "comment",
      "post",
      "--draft-id",
      "77",
      "--via",
      via,
      ...fixture.cliArgs,
    ]);
    assert.equal(result.code, 0, result.stderr);
    const publish = fixture.requests
      .filter((request) => request.url === "/cli/admin/comment-drafts/77/publish")
      .at(-1);
    assert.equal(publish.commentSessionId, expected.commentSessionId);
    assert.equal(publish.runId, expected.runId);
  }

  // Reads create nothing: without --via they keep using the daily run only.
  const read = await runCli([
    "admin",
    "subject",
    "get",
    "123",
    "--include-comments",
    ...fixture.cliArgs,
  ]);
  assert.equal(read.code, 0, read.stderr);
  const subjectRead = fixture.requests.find((request) =>
    request.url.startsWith("/cli/admin/subjects/123"),
  );
  assert.equal(subjectRead.runId, "91");
  assert.equal(subjectRead.commentSessionId, undefined);
});

test("--via must name an active authority", async (t) => {
  const fixture = await createFixtureServer(t, {
    runStatusResponse: bothActiveRun,
  });
  const noSession = await runCli([
    "admin",
    "comment",
    "post",
    "--draft-id",
    "77",
    "--via",
    "session",
    ...fixture.cliArgs,
  ]);
  assert.equal(noSession.code, 1);
  assert.match(noSession.stderr, /--via session: no comment session is active/);
  const bad = await runCli([
    "admin",
    "comment",
    "post",
    "--draft-id",
    "77",
    "--via",
    "both",
    ...fixture.cliArgs,
  ]);
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /--via must be session or run/);
  const unrelated = await runCli([
    "admin",
    "audit",
    "--via",
    "run",
    ...fixture.cliArgs,
  ]);
  assert.equal(unrelated.code, 1);
  assert.match(unrelated.stderr, /--via applies only to comment/);
});

test("without an active comment session daily-run commands are unchanged", async (t) => {
  const fixture = await createFixtureServer(t, {
    runStatusResponse: {
      run: {
        id: 91,
        status: "active",
        identity: { key: "zero", userId: 10 },
        commentMode: "post",
      },
      lastRun: null,
    },
    commentSessionStatusResponse: {
      ok: true,
      status: "success",
      data: {
        commentSession: {
          id: 811,
          status: "expired",
          identity: { key: "ciel" },
        },
      },
    },
  });
  const result = await runCli([
    "admin",
    "comment",
    "post",
    "--draft-id",
    "77",
    ...fixture.cliArgs,
  ]);
  assert.equal(result.code, 0, result.stderr);
  const publish = fixture.requests.find(
    (request) => request.url === "/cli/admin/comment-drafts/77/publish",
  );
  assert.equal(publish.commentSessionId, undefined);
  assert.equal(publish.runId, "91");
  // Non-comment commands never even look up the comment session.
  const audit = await runCli(["admin", "audit", ...fixture.cliArgs]);
  assert.equal(audit.code, 0, audit.stderr);
  assert.equal(
    fixture.requests.filter(
      (request) => request.url === "/cli/admin/comment-sessions/status",
    ).length,
    1,
  );
});

test("a comment session rejects an identity it and the run do not hold", async (t) => {
  const fixture = await createFixtureServer(t, {
    runStatusResponse: { run: null, lastRun: null },
    commentSessionStatusResponse: activeCommentSession,
  });
  const result = await runCli([
    "admin",
    "subject",
    "get",
    "123",
    "--identity",
    "zero",
    ...fixture.cliArgs,
  ]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /does not match comment session #812 \(ciel\)/);
});

test("private identity inspection requires a reason and makes raw evidence explicit", () => {
  const minimized = parseAdminOperation(
    parseArgs([
      "admin",
      "identity",
      "inspect",
      "Jay1216",
      "--reason",
      "Confirm the account family before updating its quota bucket.",
    ]),
  );
  assert.deepEqual(minimized, {
    name: "identity.inspect",
    method: "POST",
    path: "/cli/admin/identity/inspect",
    body: {
      target: "Jay1216",
      reason: "Confirm the account family before updating its quota bucket.",
      includePrivateEvidence: false,
    },
    // a read: writes keep their full response as a receipt file on disk
    mutates: false,
  });
  const privateEvidence = parseAdminOperation(
    parseArgs([
      "admin",
      "identity",
      "inspect",
      "42",
      "--reason",
      "DOB and email evidence are required for this owner decision.",
      "--include-private-evidence",
    ]),
  );
  assert.equal(privateEvidence.body.includePrivateEvidence, true);
  assert.equal(
    parseAdminOperation(
      parseArgs([
        "admin",
        "identity",
        "inspect",
        "42",
        "--reason",
        "Minimized evidence is sufficient.",
        "--include-private-evidence=false",
      ]),
    ).body.includePrivateEvidence,
    false,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "identity", "inspect", "Jay1216"]),
      ),
    /--reason/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "identity",
          "inspect",
          "Jay1216",
          "--reason",
          "x".repeat(501),
        ]),
      ),
    /at most 500 characters/,
  );
});

test("private economy and rescue investigations are bounded and reason-required", () => {
  assert.deepEqual(
    parseAdminOperation(
      parseArgs([
        "admin",
        "economy",
        "trace",
        "lock",
        "--days",
        "3",
        "--reason",
        "Investigate the anomalous three-day coin gain.",
      ]),
    ),
    {
      name: "economy.trace",
      method: "POST",
      path: "/cli/admin/economy/trace",
      body: {
        target: "lock",
        reason: "Investigate the anomalous three-day coin gain.",
        days: 3,
      },
      mutates: true,
    },
  );
  assert.deepEqual(
    parseAdminOperation(
      parseArgs([
        "admin",
        "rescue",
        "wordle-audit",
        "--reason",
        "Identify lapsed launch offers and their streak lengths.",
      ]),
    ).body,
    {
      reason: "Identify lapsed launch offers and their streak lengths.",
      days: 30,
    },
  );
  assert.throws(
    () => parseAdminOperation(parseArgs(["admin", "economy", "trace", "lock"])),
    /--reason/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "rescue",
          "wordle-audit",
          "--reason",
          "Required audit reason.",
          "--days",
          "31",
        ]),
      ),
    /integer 1-30/,
  );
});

test("escalation lifecycle commands map to run-independent private routes", () => {
  assert.deepEqual(
    parseAdminOperation(parseArgs(["admin", "escalation", "list"])),
    {
      name: "escalation.list",
      method: "GET",
      path: "/cli/admin/escalations?status=open&limit=50",
      body: undefined,
      mutates: false,
    },
  );
  assert.match(
    parseAdminOperation(
      parseArgs([
        "admin",
        "escalation",
        "list",
        "--status",
        "resolved",
        "--limit",
        "50",
      ]),
    ).path,
    /status=resolved&limit=50/,
  );
  assert.deepEqual(
    parseAdminOperation(
      parseArgs([
        "admin",
        "escalation",
        "set",
        "123",
        "--status",
        "resolved",
        "--note",
        "No user fault; this audit concerned the bot response.",
      ]),
    ),
    {
      name: "escalation.set",
      method: "PUT",
      path: "/cli/admin/escalations/123",
      body: {
        status: "resolved",
        note: "No user fault; this audit concerned the bot response.",
      },
      mutates: true,
    },
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "escalation",
          "set",
          "123",
          "--status",
          "closed",
          "--note",
          "Done.",
        ]),
      ),
    /--status must be/,
  );
});

test("personal follow-ups use the assigned run and a specific task revision", () => {
  const list = parseAdminOperation(parseArgs(["admin", "followup", "list", "--cursor", "19"]));
  assert.equal(list.path, "/cli/admin/personal-followups?cursor=19&status=pending");
  const update = parseAdminOperation(parseArgs(["admin", "followup", "update", "4", "--revision", "2", "--status", "blocked", "--note", "The creator unpublished the app; waiting for a playable version."]));
  assert.equal(update.path, "/cli/admin/personal-followups/4");
  assert.equal(update.body.revision, 2);
  assert.equal(update.body.status, "blocked");
  assert.throws(() => parseAdminOperation(parseArgs(["admin", "followup", "update", "4", "--status", "completed", "--note", "Done"])), /revision/);
});

test("direct follow-ups require an explicit owner without changing legacy run commands", () => {
  const list = parseAdminOperation(parseArgs(["admin", "followup", "list", "--direct", "--identity", "ciel", "--cursor", "19"]));
  assert.equal(list.path, "/cli/admin/personal-followups/direct?identity=ciel&cursor=19&status=pending");
  assert.equal(list.requiresRun, false);
  const get = parseAdminOperation(parseArgs(["admin", "followup", "get", "101", "--identity", "zero"]));
  assert.equal(get.path, "/cli/admin/personal-followups/direct/101?identity=zero");
  assert.equal(get.requiresRun, false);
  const update = parseAdminOperation(parseArgs(["admin", "followup", "update", "101", "--direct", "--identity", "zero", "--revision", "2", "--status", "blocked", "--note", "Waiting for the published version."]));
  assert.equal(update.path, "/cli/admin/personal-followups/direct/101");
  assert.equal(update.requiresRun, false);
  assert.deepEqual(update.body, { identity: "zero", revision: 2, status: "blocked", note: "Waiting for the published version." });
  const legacy = parseAdminOperation(parseArgs(["admin", "followup", "update", "101", "--identity", "zero", "--revision", "2", "--status", "blocked", "--note", "Waiting."]));
  assert.equal(legacy.path, "/cli/admin/personal-followups/101");
  assert.equal(legacy.requiresRun, undefined);
  const explicitlyLegacy = parseAdminOperation(parseArgs(["admin", "followup", "update", "101", "--direct=false", "--identity", "zero", "--revision", "2", "--status", "blocked", "--note", "Waiting."]));
  assert.equal(explicitlyLegacy.path, "/cli/admin/personal-followups/101");
  assert.equal(explicitlyLegacy.requiresRun, undefined);
  assert.throws(() => parseAdminOperation(parseArgs(["admin", "followup", "get", "101"])), /--identity zero/);
  assert.throws(() => parseAdminOperation(parseArgs(["admin", "followup", "list", "--direct", "--identity", "auto"])), /--identity zero/);
  assert.throws(() => parseAdminOperation(parseArgs(["admin", "followup", "list", "--direct", "--identity", "zero", "--via", "run"])), /does not use --via/);
});

test("direct follow-up commands make no daily-run request and an old server fails closed", async (t) => {
  const directory = fs.mkdtempSync(path.join(testWorkRoot(), "direct-followups-"));
  const authFile = path.join(directory, "auth.json");
  const requests = [];
  const previousDirectory = process.cwd();
  process.chdir(directory);
  t.after(() => {
    process.chdir(previousDirectory);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  t.mock.method(globalThis, "fetch", async (requestUrl, options) => {
    const url = new URL(requestUrl);
    const body = options.body ? JSON.parse(options.body) : null;
    requests.push({ method: options.method, path: url.pathname, query: url.search, body, headers: options.headers });
    if (url.pathname === "/cli/session") {
      return Response.json({ userId: 7, username: "mikey", scopes: ["build:read", "build:write"] });
    }
    if (url.pathname === "/cli/admin/personal-followups/direct/101") {
      return Response.json({ ok: true, status: "success", changed: options.method === "PUT", data: { personalFollowup: { id: 101, revision: options.method === "PUT" ? 3 : 2 } } });
    }
    return Response.json({ ok: false, status: "not_found", error: { code: "NOT_FOUND", message: "Not found" } }, { status: 404 });
  });
  const apiUrl = "https://fixture.invalid";
  fs.writeFileSync(authFile, JSON.stringify({ token: "test-token", apiUrl }));
  const common = ["--api-url", apiUrl, "--auth-file", authFile, "--no-update-check", "--json"];
  const get = await adminCommand(parseArgs(["admin", "followup", "get", "101", "--identity", "zero", ...common]));
  assert.equal(get.data.personalFollowup.revision, 2);
  const update = await adminCommand(parseArgs(["admin", "followup", "update", "101", "--direct", "--identity", "zero", "--revision", "2", "--status", "blocked", "--note", "Waiting for the published version.", ...common]));
  assert.equal(update.data.personalFollowup.revision, 3);
  const directRequests = requests.filter((item) => item.path.startsWith("/cli/admin/"));
  assert.deepEqual(directRequests.map((item) => [item.method, item.path]), [
    ["GET", "/cli/admin/personal-followups/direct/101"],
    ["PUT", "/cli/admin/personal-followups/direct/101"],
  ]);
  assert.equal(directRequests[0].query, "?identity=zero");
  assert.equal(directRequests[1].body.identity, "zero");
  assert.equal(directRequests[1].headers["x-lumine-admin-run-id"], undefined);
  assert.ok(directRequests[1].headers["x-lumine-idempotency-key"]);
  await assert.rejects(adminCommand(parseArgs(["admin", "followup", "get", "102", "--identity", "zero", ...common])), { status: 404 });
  assert.equal(requests.at(-1).path, "/cli/admin/personal-followups/direct/102");
  assert.equal(requests.some((item) => item.path === "/cli/admin/personal-followups/102"), false);
});

test("todo lifecycle carries experiments between runs without requiring a public bot", () => {
  assert.deepEqual(parseAdminOperation(parseArgs(["admin", "todo", "list"])), {
    name: "todo.list",
    method: "GET",
    path: "/cli/admin/todos?status=pending&limit=50",
    body: undefined,
    mutates: false,
  });
  assert.deepEqual(
    parseAdminOperation(
      parseArgs([
        "admin",
        "todo",
        "add",
        "--kind",
        "experiment",
        "--status",
        "in_progress",
        "--title",
        "Validate Zero/Ciel cost optimization",
        "--note",
        "Replay baseline and optimized replies; complete only after response-quality parity.",
      ]),
    ),
    {
      name: "todo.add",
      method: "POST",
      path: "/cli/admin/todos",
      body: {
        kind: "experiment",
        title: "Validate Zero/Ciel cost optimization",
        details:
          "Replay baseline and optimized replies; complete only after response-quality parity.",
        status: "in_progress",
      },
      mutates: true,
    },
  );
  assert.deepEqual(
    parseAdminOperation(
      parseArgs([
        "admin",
        "todo",
        "update",
        "12",
        "--status",
        "blocked",
        "--note",
        "Waiting for a full completed UTC cost bucket and parity replay.",
      ]),
    ),
    {
      name: "todo.update",
      method: "PUT",
      path: "/cli/admin/todos/12",
      body: {
        status: "blocked",
        note: "Waiting for a full completed UTC cost bucket and parity replay.",
      },
      mutates: true,
    },
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "todo", "add", "--title", "Missing handoff"]),
      ),
    /--note/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "todo",
          "update",
          "12",
          "--status",
          "done",
          "--note",
          "Finished.",
        ]),
      ),
    /--status must be/,
  );

  assert.deepEqual(
    assertAdminTodoHandoffResult({
      data: {
        run: { id: 31 },
        carryoverTodos: {
          items: [{ id: 12, status: "in_progress" }],
          count: 1,
          surfacedForRunId: 31,
          newlySurfacedCount: 1,
        },
      },
    }).items,
    [{ id: 12, status: "in_progress" }],
  );
  assert.throws(
    () => assertAdminTodoHandoffResult({ data: { run: { id: 31 } } }),
    /did not confirm the canonical carry-over todo handoff/,
  );
  assert.deepEqual(
    assertAdminTodoHandoffResult(
      {
        data: {
          run: { id: 32, runScope: "featured" },
          carryoverTodos: {
            included: false,
            items: [],
            count: 0,
            surfacedForRunId: null,
            newlySurfacedCount: 0,
          },
        },
      },
      "featured",
    ).items,
    [],
  );
  assert.throws(
    () =>
      assertAdminTodoHandoffResult(
        {
          data: {
            run: { id: 32 },
            carryoverTodos: {
              items: [],
              count: 0,
              surfacedForRunId: 32,
              newlySurfacedCount: 0,
            },
          },
        },
        "featured",
      ),
    /returned a full run when the CLI requested featured/,
  );
  assert.throws(
    () =>
      assertAdminTodoHandoffResult({
        data: {
          run: { id: 32, runScope: "featured" },
          carryoverTodos: {
            included: false,
            items: [{ id: 12 }],
            count: 1,
            surfacedForRunId: null,
            newlySurfacedCount: 0,
          },
        },
      }),
    /carry-over telemetry was suppressed/,
  );
});

test("AI bucket restriction and rule commands: dry run is a read, real runs confirm", () => {
  const op = (args) => parseAdminOperation(parseArgs(["admin", "ai-bucket", ...args]));
  assert.deepEqual(op(["inspect", "--bucket-id", "4", "--reason", "todo 79 review"]), {
    name: "ai-bucket.inspect",
    method: "POST",
    path: "/cli/admin/ai-buckets/4/inspect",
    body: { reason: "todo 79 review", includePrivateEvidence: false },
    mutates: false,
  });
  assert.equal(
    op(["inspect", "--bucket-id", "4", "--reason", "x", "--include-private-evidence"]).body
      .includePrivateEvidence,
    true,
  );
  assert.throws(() => op(["inspect", "--bucket-id", "4"]), /--reason/);

  assert.deepEqual(op(["restrict", "--bucket-id", "4", "--mode", "signup", "--dry-run"]), {
    name: "ai-bucket.restrict.preview",
    method: "PUT",
    path: "/cli/admin/ai-buckets/4/restriction",
    body: { mode: "signup", dryRun: true },
    mutates: false,
  });
  assert.deepEqual(
    op(["restrict", "--bucket-id", "4", "--mode", "full", "--message", "Shared family", "--confirm"]),
    {
      name: "ai-bucket.restrict",
      method: "PUT",
      path: "/cli/admin/ai-buckets/4/restriction",
      body: { mode: "full", message: "Shared family", confirm: true },
      mutates: true,
    },
  );
  // --confirm may come before other flags too
  assert.equal(
    op(["restrict", "--confirm", "--bucket-id", "4", "--mode", "none"]).body.confirm,
    true,
  );
  assert.throws(() => op(["restrict", "--bucket-id", "4", "--mode", "signup"]), /needs --confirm/);
  assert.throws(
    () => op(["restrict", "--bucket-id", "4", "--mode", "signup", "--confirm", "yes"]),
    /without a value/,
  );
  assert.throws(() => op(["restrict", "--bucket-id", "4", "--mode", "partial", "--confirm"]), /--mode none, signup or full/);

  // every real change needs --confirm, unrestricted bucket or not
  assert.throws(
    () => op(["rule", "add", "--bucket-id", "4", "--type", "user", "--user", "18559"]),
    /Every bucket change needs --confirm/,
  );
  assert.deepEqual(op(["rule", "add", "--bucket-id", "4", "--type", "user", "--user", "18559", "--confirm"]), {
    name: "ai-bucket.rule.add",
    method: "POST",
    path: "/cli/admin/ai-buckets/4/rules",
    body: { type: "user", userId: 18559, confirm: true },
    mutates: true,
  });
  assert.throws(
    () => op(["rule", "disable", "--bucket-id", "4", "--rule-id", "77"]),
    /Every bucket change needs --confirm/,
  );
  assert.deepEqual(
    op(["rule", "add", "--bucket-id", "4", "--type", "user", "--user", "18559", "--confirm", "--note", "Mikey asked"]).body,
    { type: "user", userId: 18559, note: "Mikey asked", confirm: true },
  );
  assert.throws(
    () => op(["rule", "add", "--bucket-id", "4", "--type", "email", "--email", "Family@Example.com"]),
    /--confirm-email-rule/,
  );
  assert.deepEqual(
    op(["rule", "add", "--bucket-id", "4", "--type", "email", "--email", "Family@Example.com", "--dry-run"]),
    {
      name: "ai-bucket.rule.add.preview",
      method: "POST",
      path: "/cli/admin/ai-buckets/4/rules",
      body: { type: "email", email: "family@example.com", dryRun: true },
      mutates: false,
    },
  );
  assert.deepEqual(
    op(["rule", "add", "--bucket-id", "4", "--type", "email", "--email", "family@example.com", "--confirm-email-rule", "--confirm"]).body,
    { type: "email", email: "family@example.com", confirmEmailRule: true, confirm: true },
  );
  assert.deepEqual(
    op(["rule", "add", "--bucket-id", "4", "--type", "ip", "--ip", "58.151.12.59", "--scope", "signup", "--include-prefix", "--confirm"]).body,
    { type: "ip", ip: "58.151.12.59", scope: "signup", includePrefix: true, confirm: true },
  );
  assert.throws(
    () => op(["rule", "add", "--bucket-id", "4", "--type", "ip", "--ip", "58.151.12.59"]),
    /--scope signup or full/,
  );
  assert.deepEqual(
    op(["rule", "add", "--bucket-id", "4", "--type", "device", "--user", "18559", "--device-key", "0123456789abcdef", "--scope", "full", "--dry-run"]),
    {
      name: "ai-bucket.rule.add.preview",
      method: "POST",
      path: "/cli/admin/ai-buckets/4/rules",
      body: { type: "device", sourceUserId: 18559, deviceKey: "0123456789abcdef", scope: "full", dryRun: true },
      mutates: false,
    },
  );
  assert.throws(
    () => op(["rule", "add", "--bucket-id", "4", "--type", "device", "--user", "18559", "--device-key", "0123456789abcdef", "--scope", "full", "--user-ids", "18559"]),
    /--note/,
  );
  assert.deepEqual(
    op(["rule", "add", "--bucket-id", "4", "--type", "device", "--user", "18559", "--device-key", "0123456789abcdef", "--scope", "signup", "--user-ids", "18559,20001", "--note", "reviewed", "--confirm"]).body,
    {
      type: "device",
      sourceUserId: 18559,
      deviceKey: "0123456789abcdef",
      scope: "signup",
      expectedUserIds: [18559, 20001],
      note: "reviewed",
      confirm: true,
    },
  );
  assert.throws(
    () => op(["rule", "add", "--bucket-id", "4", "--type", "device", "--user", "18559", "--device-key", "web:raw-device", "--scope", "signup", "--dry-run"]),
    /--device-key/,
  );
  assert.throws(() => op(["rule", "add", "--bucket-id", "4", "--type", "phone"]), /--type user, email, ip or device/);

  assert.deepEqual(op(["rule", "disable", "--bucket-id", "4", "--rule-id", "77", "--dry-run"]), {
    name: "ai-bucket.rule.disable.preview",
    method: "POST",
    path: "/cli/admin/ai-buckets/4/rules/77/disable",
    body: { dryRun: true },
    mutates: false,
  });
  assert.deepEqual(
    op(["rule", "disable", "--bucket-id", "4", "--rule-id", "77", "--note", "wrong family", "--confirm"]),
    {
      name: "ai-bucket.rule.disable",
      method: "POST",
      path: "/cli/admin/ai-buckets/4/rules/77/disable",
      body: { note: "wrong family", confirm: true },
      mutates: true,
    },
  );
  assert.throws(() => op(["rule", "disable", "--bucket-id", "4"]), /--rule-id/);

  // the shared-network override is explicit, sent only when given
  assert.deepEqual(
    op(["restrict", "--bucket-id", "4", "--mode", "full", "--allow-shared-network", "--dry-run"]).body,
    { mode: "full", allowSharedNetwork: true, dryRun: true },
  );
  assert.deepEqual(
    op(["rule", "add", "--bucket-id", "4", "--type", "ip", "--ip", "58.151.12.59", "--scope", "full", "--allow-shared-network", "--confirm"]).body,
    { type: "ip", ip: "58.151.12.59", scope: "full", allowSharedNetwork: true, confirm: true },
  );
  assert.throws(
    () => op(["rule", "disable", "--bucket-id", "4", "--rule-id", "7", "--allow-shared-network", "--confirm"]),
    /only to restrict and rule add/,
  );
  // a following short flag is never taken as the confirm value
  const parsed = parseArgs(["admin", "ai-bucket", "restrict", "--bucket-id", "4", "--mode", "signup", "--confirm", "-h"]);
  assert.equal(parsed.adminConfirm, "true");
});

test("AI bucket changes are accepted only when the canonical state is verified", () => {
  const operation = { name: "ai-bucket.restrict", body: { mode: "signup", confirm: true } };
  const verified = {
    ok: true,
    status: "success",
    changed: true,
    data: { bucket: { id: 4, restriction: { mode: "signup" } }, verified: true },
  };
  assert.doesNotThrow(() => assertAiBucketChangeResult({ operation, result: verified }));
  assert.throws(
    () =>
      assertAiBucketChangeResult({
        operation,
        result: { ...verified, data: { ...verified.data, bucket: { id: 4, restriction: { mode: "full" } } } },
      }),
    (error) => error.code === "LUMINE_ADMIN_AI_BUCKET_NOT_VERIFIED",
  );
  assert.throws(
    () =>
      assertAiBucketChangeResult({
        operation: { name: "ai-bucket.rule.add", body: {} },
        result: { ...verified, data: { bucket: { id: 4 } } },
      }),
    /did not confirm/,
  );
  // the receipt on disk keeps ids, modes and counts, never matches or names
  const receipt = receiptToKeep(
    { name: "ai-bucket.rule.add" },
    {
      ok: true,
      status: "success",
      changed: true,
      data: {
        bucket: { id: 4, label: "Jayden", restriction: { mode: "signup" } },
        addedRules: [
          { id: 77, kind: "email", match: "family@example.com", scope: "full", effectiveRestriction: "signup" },
        ],
        kickedUserIds: [],
        ruleCount: 3,
        memberCount: 2,
        verified: true,
      },
    },
  );
  assert.deepEqual(receipt.data.addedRules, [
    { id: 77, kind: "email", scope: "full", effectiveRestriction: "signup" },
  ]);
  assert.ok(!JSON.stringify(receipt).includes("family@example.com"));
  assert.ok(!JSON.stringify(receipt).includes("Jayden"));
});

test("AI bucket account batches are explicit, bounded, and run-independent", async (t) => {
  assert.deepEqual(
    parseAdminOperation(
      parseArgs([
        "admin",
        "ai-bucket",
        "create",
        "--label",
        "Lemon",
        "--note",
        "Quota accounting only; not moderation.",
      ]),
    ),
    {
      name: "ai-bucket.create",
      method: "POST",
      path: "/cli/admin/ai-buckets",
      body: {
        label: "Lemon",
        note: "Quota accounting only; not moderation.",
      },
      mutates: true,
    },
  );
  assert.throws(
    () => parseAdminOperation(parseArgs(["admin", "ai-bucket", "create"])),
    /--label/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "ai-bucket", "create", "--label", "Lemon"]),
      ),
    /--note/,
  );

  const operation = parseAdminOperation(
    parseArgs([
      "admin",
      "ai-bucket",
      "accounts",
      "add",
      "--bucket-id",
      "10",
      "--user-ids",
      "3127,13037,15410",
      "--note",
      "operator-confirmed account family",
    ]),
  );
  assert.deepEqual(operation, {
    name: "ai-bucket.accounts.add",
    method: "POST",
    path: "/cli/admin/ai-buckets/10/accounts",
    body: {
      userIds: [3127, 13037, 15410],
      note: "operator-confirmed account family",
    },
    mutates: true,
  });
  assert.equal(
    parseAdminOperation(
      parseArgs(["admin", "ai-bucket", "get", "--bucket-id", "10"]),
    ).path,
    "/cli/admin/ai-buckets/10",
  );
  assert.deepEqual(
    parseAdminOperation(
      parseArgs([
        "admin",
        "ai-bucket",
        "note",
        "set",
        "--bucket-id",
        "10",
        "--note",
        "Quota accounting only; not moderation.",
      ]),
    ),
    {
      name: "ai-bucket.note.set",
      method: "PUT",
      path: "/cli/admin/ai-buckets/10/note",
      body: { note: "Quota accounting only; not moderation." },
      mutates: true,
    },
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "ai-bucket",
          "accounts",
          "add",
          "--bucket-id",
          "10",
          "--user-ids",
          "3127,3127",
        ]),
      ),
    /must be unique/,
  );

  const fixture = await createFixtureServer(t);
  const createResult = await runCli([
    "admin",
    "ai-bucket",
    "create",
    "--label",
    "Lemon",
    "--note",
    "Quota accounting only; not moderation.",
    "--json",
    ...fixture.cliArgs,
  ]);
  assert.equal(createResult.code, 0, createResult.stderr);
  assert.equal(
    fixture.requests.some(
      (request) => request.url === "/cli/admin/daily-runs/status",
    ),
    false,
  );
  const createRequest = fixture.requests.find(
    (entry) => entry.url === "/cli/admin/ai-buckets",
  );
  assert.deepEqual(createRequest?.body, {
    label: "Lemon",
    note: "Quota accounting only; not moderation.",
  });
  assert.equal(createRequest?.runId, null);
  assert.match(createRequest?.requestId, /^cli:[0-9a-f-]{36}$/);

  const result = await runCli([
    "admin",
    "ai-bucket",
    "accounts",
    "add",
    "--bucket-id",
    "10",
    "--user-ids",
    "3127,13037,15410",
    "--json",
    ...fixture.cliArgs,
  ]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(
    fixture.requests.some(
      (request) => request.url === "/cli/admin/daily-runs/status",
    ),
    false,
  );
  const request = fixture.requests.find(
    (entry) => entry.url === "/cli/admin/ai-buckets/10/accounts",
  );
  assert.deepEqual(request?.body, {
    userIds: [3127, 13037, 15410],
  });
  assert.equal(request?.runId, null);
  assert.match(request?.requestId, /^cli:[0-9a-f-]{36}$/);

  const noteResult = await runCli([
    "admin",
    "ai-bucket",
    "note",
    "set",
    "--bucket-id",
    "10",
    "--note",
    "Quota accounting only; not moderation.",
    "--json",
    ...fixture.cliArgs,
  ]);
  assert.equal(noteResult.code, 0, noteResult.stderr);
  const noteRequest = fixture.requests.find(
    (entry) => entry.url === "/cli/admin/ai-buckets/10/note",
  );
  assert.deepEqual(noteRequest?.body, {
    note: "Quota accounting only; not moderation.",
  });
  assert.equal(noteRequest?.runId, null);
  assert.match(noteRequest?.requestId, /^cli:[0-9a-f-]{36}$/);
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "ai-bucket", "note", "set", "--bucket-id", "10"]),
      ),
    /--note/,
  );
});

test("shared verified-email policies are explicit, reversible, and run-independent", async (t) => {
  const getOperation = parseAdminOperation(
    parseArgs([
      "admin",
      "ai-email-policy",
      "get",
      "--email",
      "Teacher+Class@Example.com",
    ]),
  );
  assert.deepEqual(getOperation, {
    name: "ai-email-policy.get",
    method: "POST",
    path: "/cli/admin/ai-email-policies/lookup",
    body: { email: "teacher+class@example.com" },
    mutates: false,
  });

  const setOperation = parseAdminOperation(
    parseArgs([
      "admin",
      "ai-email-policy",
      "set",
      "--email",
      "Teacher+Class@Example.com",
      "--mode",
      "separate_accounts",
      "--note",
      "Teacher-confirmed classroom provisioning address",
    ]),
  );
  assert.deepEqual(setOperation, {
    name: "ai-email-policy.set",
    method: "PUT",
    path: "/cli/admin/ai-email-policies",
    body: {
      email: "teacher+class@example.com",
      mode: "separate_accounts",
      note: "Teacher-confirmed classroom provisioning address",
    },
    mutates: true,
  });
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "ai-email-policy",
          "set",
          "--email",
          "teacher@example.com",
          "--mode",
          "shared",
          "--note",
          "invalid mode",
        ]),
      ),
    /automatic or separate_accounts/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "ai-email-policy",
          "set",
          "--email",
          "teacher@example.com",
          "--mode",
          "automatic",
        ]),
      ),
    /--note/,
  );

  const canonicalPolicyResult = {
    ok: true,
    status: "success",
    changed: true,
    data: {
      policy: {
        normalizedEmail: "teacher+class@example.com",
        mode: "separate_accounts",
        exists: true,
      },
      accountUserIds: [17640, 17727],
      accountCount: 2,
      projection: {
        expectedIdentityType: "separate_verified_email",
        accountCount: 2,
        matchingAccountCount: 2,
        mismatchedAccountUserIds: [],
        converged: true,
      },
    },
  };
  assert.doesNotThrow(() =>
    assertAiEmailPolicySetResult({
      operation: setOperation,
      result: canonicalPolicyResult,
    }),
  );
  assert.throws(
    () =>
      assertAiEmailPolicySetResult({
        operation: setOperation,
        result: {
          ...canonicalPolicyResult,
          data: {
            ...canonicalPolicyResult.data,
            projection: {
              ...canonicalPolicyResult.data.projection,
              matchingAccountCount: 1,
              mismatchedAccountUserIds: [17727],
              converged: false,
            },
          },
        },
      }),
    /did not confirm/,
  );

  const fixture = await createFixtureServer(t);
  const result = await runCli([
    "admin",
    "ai-email-policy",
    "set",
    "--email",
    "Teacher+Class@Example.com",
    "--mode",
    "separate_accounts",
    "--note",
    "Teacher-confirmed classroom provisioning address",
    "--json",
    ...fixture.cliArgs,
  ]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(
    fixture.requests.some(
      (request) => request.url === "/cli/admin/daily-runs/status",
    ),
    false,
  );
  const request = fixture.requests.find(
    (entry) => entry.url === "/cli/admin/ai-email-policies",
  );
  assert.equal(request?.method, "PUT");
  assert.equal(request?.url, "/cli/admin/ai-email-policies");
  assert.deepEqual(request?.body, {
    email: "teacher+class@example.com",
    mode: "separate_accounts",
    note: "Teacher-confirmed classroom provisioning address",
  });
  assert.equal(request?.runId, null);
  assert.match(request?.requestId, /^cli:[0-9a-f-]{36}$/);
});

// 11-09: run from an app's Lumine project workspace, admin receipts were
// written to <workspace>/work/lumine-admin and `lumine save` uploaded them
// (#363 v230 carried 33). Inside a workspace they go to the CLI's own state
// folder (~/.twinkle/lumine-admin); elsewhere work/lumine-admin is unchanged.
test("admin receipts never go inside an app's project workspace", async (t) => {
  const fixture = await createFixtureServer(t);
  const base = fs.mkdtempSync(path.join(testWorkRoot(), "lumine-admin-home-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, "home");
  const workspace = path.join(base, "app-363");
  fs.mkdirSync(path.join(workspace, ".twinkle"), { recursive: true });
  fs.mkdirSync(path.join(workspace, "src"), { recursive: true });
  fs.writeFileSync(path.join(workspace, ".twinkle", "lumine-project.json"), JSON.stringify({ buildId: 363 }));
  const env = { ...process.env, HOME: home };
  const args = [
    "admin", "ai-email-policy", "set", "--email", "Teacher+Class@Example.com",
    "--mode", "separate_accounts", "--note", "Teacher-confirmed classroom provisioning address",
    "--json", ...fixture.cliArgs,
  ];
  // From the workspace root and from a folder inside it.
  for (const cwd of [workspace, path.join(workspace, "src")]) {
    const result = await runCli(args, { cwd, env });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(fs.existsSync(path.join(cwd, "work")), false, `${cwd} has no work/ folder`);
  }
  assert.equal(fs.existsSync(path.join(workspace, "work")), false);
  const stateRequests = path.join(home, ".twinkle", "lumine-admin", "requests");
  assert.equal(listAdminReceipts(undefined, stateRequests).length, 2);
  assert.equal(fs.statSync(path.join(home, ".twinkle", "lumine-admin")).mode & 0o777, 0o700);
  // Outside any workspace (the repository root case) the home is unchanged.
  const repo = path.join(base, "repo");
  fs.mkdirSync(repo);
  const result = await runCli(args, { cwd: repo, env });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(listAdminReceipts(repo).length, 1);
  assert.equal(listAdminReceipts(undefined, stateRequests).length, 2);
});

test("identity inspect keeps no copy on disk unless --output asks for a private one", async (t) => {
  const fixture = await createFixtureServer(t);
  // Its own working directory, so receipts other tests write into the shared
  // package work/ folder at the same time cannot make this comparison flaky.
  const cwd = fs.mkdtempSync(path.join(testWorkRoot(), "lumine-inspect-cwd-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const base = ["admin", "identity", "inspect", "Jay1216", "--reason", "Confirm the account family before updating its quota bucket.", "--json"];
  const plain = await runCli([...base, ...fixture.cliArgs], { cwd });
  assert.equal(plain.code, 0, plain.stderr);
  assert.deepEqual(listAdminReceipts(cwd), []);
  const dir = fs.mkdtempSync(path.join(testWorkRoot(), "lumine-inspect-"));
  try {
    const file = path.join(dir, "case-evidence.json");
    const saved = await runCli([...base, "--output", file, ...fixture.cliArgs], { cwd });
    assert.equal(saved.code, 0, saved.stderr);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).ok, true);
    assert.deepEqual(listAdminReceipts(cwd), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const network = parseAdminOperation(parseArgs(["admin", "identity", "network", "18501", "--reason", "teacher request check"]));
  assert.equal(network.mutates, false);
});

function listAdminReceipts(cwd = path.resolve(__dirname, ".."), dir = path.resolve(cwd, "work", "lumine-admin", "requests")) {
  try {
    return fs.readdirSync(dir).filter((name) => name.endsWith(".receipt.json")).sort();
  } catch {
    return [];
  }
}

test("identity, escalation, notable, and todo bookkeeping do not open a daily run", async (t) => {
  const fixture = await createFixtureServer(t);
  const commands = [
    [
      "admin",
      "identity",
      "inspect",
      "Jay1216",
      "--reason",
      "Confirm the account family before updating its quota bucket.",
      "--include-private-evidence",
      "--json",
    ],
    ["admin", "notable", "status", "Stealth", "--json"],
    [
      "admin",
      "notable",
      "add",
      "Duck61004",
      "--note",
      "Approved after the daily report closed.",
      "--json",
    ],
    ["admin", "escalation", "list", "--status", "all", "--json"],
    [
      "admin",
      "escalation",
      "set",
      "123",
      "--status",
      "resolved",
      "--note",
      "No user fault; this audit concerned the bot response.",
      "--json",
    ],
    ["admin", "todo", "list", "--json"],
    [
      "admin",
      "todo",
      "add",
      "--kind",
      "experiment",
      "--status",
      "in_progress",
      "--title",
      "Validate Zero/Ciel cost optimization",
      "--note",
      "Complete only after response-quality parity is demonstrated.",
      "--json",
    ],
    [
      "admin",
      "todo",
      "update",
      "12",
      "--status",
      "blocked",
      "--note",
      "Waiting for tomorrow's complete cost bucket.",
      "--json",
    ],
  ];
  for (const command of commands) {
    const result = await runCli([...command, ...fixture.cliArgs]);
    assert.equal(result.code, 0, result.stderr);
  }
  assert.equal(
    fixture.requests.some(
      (request) => request.url === "/cli/admin/daily-runs/status",
    ),
    false,
  );
  const inspection = fixture.requests.find(
    (request) => request.url === "/cli/admin/identity/inspect",
  );
  assert.deepEqual(inspection?.body, {
    target: "Jay1216",
    reason: "Confirm the account family before updating its quota bucket.",
    includePrivateEvidence: true,
  });
  assert.equal(inspection?.runId, null);
  // sent as a read: no idempotency key, so no receipt is written; the server
  // gives each call its own audit row
  assert.equal(inspection?.requestId, null);
  const notable = fixture.requests.find(
    (request) => request.url === "/cli/admin/notable-users",
  );
  assert.equal(notable?.runId, null);
  const notableStatus = fixture.requests.find(
    (request) =>
      request.url === "/cli/admin/notable-users/status?username=Stealth",
  );
  assert.equal(notableStatus?.runId, null);
  assert.equal(notableStatus?.requestId, null);
  const escalationList = fixture.requests.find(
    (request) => request.url === "/cli/admin/escalations?status=all&limit=50",
  );
  assert.equal(escalationList?.runId, null);
  assert.equal(escalationList?.requestId, null);
  const disposition = fixture.requests.find(
    (request) => request.url === "/cli/admin/escalations/123",
  );
  assert.deepEqual(disposition?.body, {
    status: "resolved",
    note: "No user fault; this audit concerned the bot response.",
  });
  assert.equal(disposition?.runId, null);
  assert.match(disposition?.requestId, /^cli:[0-9a-f-]{36}$/);
  const todoList = fixture.requests.find(
    (request) => request.url === "/cli/admin/todos?status=pending&limit=50",
  );
  assert.equal(todoList?.runId, null);
  assert.equal(todoList?.requestId, null);
  const todoCreate = fixture.requests.find(
    (request) => request.url === "/cli/admin/todos",
  );
  assert.equal(todoCreate?.runId, null);
  assert.match(todoCreate?.requestId, /^cli:[0-9a-f-]{36}$/);
  const todoUpdate = fixture.requests.find(
    (request) => request.url === "/cli/admin/todos/12",
  );
  assert.equal(todoUpdate?.runId, null);
  assert.match(todoUpdate?.requestId, /^cli:[0-9a-f-]{36}$/);
});

test("skip and audit commands map to stable API contracts", () => {
  const skip = parseAdminOperation(
    parseArgs([
      "admin",
      "post",
      "skip",
      "dailyReflection:99",
      "--reason",
      "one-line answer",
      "--json",
    ]),
  );
  assert.equal(skip.name, "post.skip");
  assert.equal(skip.method, "POST");
  assert.equal(skip.path, "/cli/admin/skips/dailyReflection/99");
  assert.deepEqual(skip.body, { reason: "one-line answer" });
  assert.equal(skip.mutates, true);
  assert.equal(
    parseAdminOperation(parseArgs(["admin", "post", "skip", "comment:456"]))
      .body.reason,
    undefined,
  );
  assert.throws(
    () => parseAdminOperation(parseArgs(["admin", "post", "skip", "123"])),
    /effort assignment/,
  );

  const audit = parseAdminOperation(
    parseArgs([
      "admin",
      "audit",
      "list",
      "--run",
      "current",
      "--target",
      "dailyReflection:99",
      "--actions",
      "recommendation.skip",
      "--limit",
      "50",
      "--full",
      "--json",
    ]),
  );
  assert.equal(audit.name, "audit.list");
  assert.equal(audit.mutates, false);
  assert.match(audit.path, /^\/cli\/admin\/audit\?/);
  assert.match(audit.path, /run=current/);
  assert.match(audit.path, /target=dailyReflection%3A99/);
  assert.match(audit.path, /actions=recommendation\.skip/);
  assert.match(audit.path, /full=true/);
  assert.match(
    parseAdminOperation(parseArgs(["admin", "audit"])).path,
    /^\/cli\/admin\/audit\?limit=\d+$/,
  );
  assert.match(
    parseAdminOperation(parseArgs(["admin", "audit", "list", "--run", "12"]))
      .path,
    /run=12/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "audit", "list", "--run", "yesterday"]),
      ),
    /--run must be an integer/,
  );
});

test("new subject, featured, reward, and comment commands map to stable API contracts", () => {
  assert.equal(
    parseAdminOperation(
      parseArgs(["admin", "subject", "comments", "42", "--cursor", "opaque"]),
    ).path,
    "/cli/admin/subjects/42/comments?cursor=opaque&limit=50",
  );
  assert.deepEqual(
    parseAdminOperation(
      parseArgs(["admin", "featured", "reorder", "--subject-ids", "3,2,1"]),
    ).body,
    { ids: [3, 2, 1] },
  );
  assert.deepEqual(
    parseAdminOperation(
      parseArgs([
        "admin",
        "featured",
        "add",
        "--subject-ids",
        "9,8",
        "--posted-after",
        "2026-08-27T00:00:00+07:00",
      ]),
    ),
    {
      name: "featured.add",
      method: "POST",
      path: "/cli/admin/subjects/featured/additions",
      body: {
        addIds: [9, 8],
        postedAfter: "2026-08-27T00:00:00+07:00",
      },
      mutates: true,
    },
  );
  const history = parseAdminOperation(
    parseArgs([
      "admin",
      "featured",
      "history",
      "--subject-ids",
      "9,8",
      "--cursor",
      "opaque",
    ]),
  );
  assert.equal(history.name, "featured.history");
  assert.equal(
    history.path,
    "/cli/admin/subjects/featured/history?subjectIds=9%2C8&cursor=opaque&limit=50",
  );
  assert.deepEqual(history.pagination, {
    collectionKey: "events",
    summaryKeys: ["coverage", "subjects"],
    filters: { subjectIds: [9, 8] },
  });
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "featured", "add", "--subject-ids", "9,8"]),
      ),
    /--posted-after/,
  );
  assert.deepEqual(
    parseAdminOperation(
      parseArgs([
        "admin",
        "featured",
        "rotate",
        "--remove-subject-ids",
        "3,2",
        "--add-subject-ids",
        "9,8",
      ]),
    ),
    {
      name: "featured.rotate",
      method: "PUT",
      path: "/cli/admin/subjects/featured/rotation",
      body: { removeIds: [3, 2], addIds: [9, 8] },
      mutates: true,
    },
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "featured",
          "rotate",
          "--remove-subject-ids",
          "3,2",
        ]),
      ),
    /--add-subject-ids/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "featured",
          "rotate",
          "--remove-subject-ids",
          "3,2",
          "--add-subject-ids",
          "9",
        ]),
      ),
    /same number of removal and addition IDs/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "featured",
          "rotate",
          "--remove-subject-ids",
          "3,2",
          "--add-subject-ids",
          "9,3",
        ]),
      ),
    /must not overlap/,
  );
  assert.deepEqual(
    parseAdminOperation(
      parseArgs(["admin", "post", "reward", "comment:9", "--twinkles", "3"]),
    ),
    {
      name: "post.reward",
      method: "POST",
      path: "/cli/admin/rewards/comment/9",
      body: { twinkles: 3 },
      mutates: true,
    },
  );
  // A bare numeric draft target still means the subject, exactly as before
  // the target model existed.
  assert.deepEqual(
    parseAdminOperation(
      parseArgs(["admin", "comment", "draft", "42", "--identity", "ciel"]),
    ).body,
    { targetType: "subject", targetId: 42, identity: "ciel" },
  );
  assert.equal(
    parseAdminOperation(
      parseArgs(["admin", "comment", "post", "--draft-id", "77"]),
    ).path,
    "/cli/admin/comment-drafts/77/publish",
  );
});

test("comment edit sends composed replacement content for a bot comment", () => {
  const composedPath = path.join(
    fs.mkdtempSync(path.join(testWorkRoot(), "lumine-edit-")),
    "edited.md",
  );
  fs.writeFileSync(composedPath, "Honest update from Ciel.\n");
  const edit = parseAdminOperation(
    parseArgs(["admin", "comment", "edit", "342752", "--file", composedPath]),
  );
  assert.equal(edit.name, "comment.edit");
  assert.equal(edit.method, "PUT");
  assert.equal(edit.path, "/cli/admin/comments/342752");
  assert.equal(edit.body.content, "Honest update from Ciel.");
  assert.equal(edit.mutates, true);

  assert.equal(
    parseAdminOperation(
      parseArgs([
        "admin",
        "comment",
        "edit",
        "comment:342752",
        "--file",
        composedPath,
      ]),
    ).path,
    "/cli/admin/comments/342752",
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "comment",
          "edit",
          "subject:42",
          "--file",
          composedPath,
        ]),
      ),
    /comment edit targets a comment/,
  );
  assert.throws(
    () =>
      parseAdminOperation(parseArgs(["admin", "comment", "edit", "342752"])),
    /Pass composed text with --file/,
  );
});

test("Build comment edits require complete review evidence and a canonical edit receipt", () => {
  const dir = fs.mkdtempSync(path.join(testWorkRoot(), "lumine-build-edit-"));
  try {
    const commentPath = path.join(dir, "comment.md");
    const contextPath = path.join(dir, "context.json");
    fs.writeFileSync(commentPath, "Updated app feedback.\n");
    fs.writeFileSync(
      contextPath,
      JSON.stringify({
        understanding: "Tried the reply controls on the current app.",
      }),
    );
    const args = ["admin", "comment", "edit", "345861", "--file", commentPath];
    const operation = parseAdminOperation(
      parseArgs([
        ...args,
        "--reviewed-version",
        "9910",
        "--reviewed-via",
        "runtime",
        "--review-context",
        contextPath,
      ]),
    );
    assert.equal(operation.path, "/cli/admin/comments/345861");
    assert.equal(operation.correctionEligible, true);
    assert.deepEqual(operation.body, {
      content: "Updated app feedback.",
      reviewedBuildVersionId: 9910,
      buildReviewMethod: "runtime",
      buildReviewUnderstanding: "Tried the reply controls on the current app.",
    });
    assert.throws(
      () =>
        parseAdminOperation(
          parseArgs([
            ...args,
            "--reviewed-version",
            "9910",
            "--reviewed-via",
            "runtime",
          ]),
        ),
      /requires --review-context/,
    );
    assert.throws(
      () =>
        parseAdminOperation(
          parseArgs([...args, "--review-context", contextPath]),
        ),
      /requires confirmed Build review evidence/,
    );
    const result = {
      ok: true,
      data: {
        comment: { content: operation.body.content },
        edit: {
          buildReviewContextStored: true,
          reviewedBuildVersionId: 9910,
          managementDraftId: 237,
        },
      },
    };
    assert.doesNotThrow(() =>
      assertComposedCommentEditResult({ result, body: operation.body }),
    );
    for (const edit of [
      undefined,
      { ...result.data.edit, buildReviewContextStored: false },
      { ...result.data.edit, reviewedBuildVersionId: 9911 },
    ]) {
      assert.throws(
        () =>
          assertComposedCommentEditResult({
            result: { ...result, data: { ...result.data, edit } },
            body: operation.body,
          }),
        { code: "LUMINE_ADMIN_COMMENT_EDIT_UNCONFIRMED" },
      );
    }
    assert.throws(
      () =>
        assertComposedCommentEditResult({
          result,
          body: { content: "A different edit." },
        }),
      { code: "LUMINE_ADMIN_COMMENT_EDIT_UNCONFIRMED" },
    );
    assert.equal(
      parseAdminOperation(parseArgs(["admin", "builds", "review", "364"]))
        .requiresRun,
      false,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("notable status and add resolve numeric and username targets", () => {
  const statusByUsername = parseAdminOperation(
    parseArgs(["admin", "notable", "status", "Stealth", "--json"]),
  );
  assert.equal(statusByUsername.name, "notable.status");
  assert.equal(statusByUsername.method, "GET");
  assert.equal(
    statusByUsername.path,
    "/cli/admin/notable-users/status?username=Stealth",
  );
  assert.equal(statusByUsername.mutates, false);
  assert.equal(statusByUsername.requiresRun, false);
  assert.equal(
    parseAdminOperation(parseArgs(["admin", "notable", "status", "12445"]))
      .path,
    "/cli/admin/notable-users/status?userId=12445",
  );
  assert.throws(
    () => parseAdminOperation(parseArgs(["admin", "notable", "status"])),
    /notable status <userId\|username>/,
  );

  const byId = parseAdminOperation(
    parseArgs([
      "admin",
      "notable",
      "add",
      "12445",
      "--note",
      "  Eleven subjects and sixty-one helpful comments.  ",
    ]),
  );
  assert.equal(byId.name, "notable.add");
  assert.equal(byId.method, "POST");
  assert.equal(byId.path, "/cli/admin/notable-users");
  assert.deepEqual(byId.body, {
    userId: 12445,
    note: "Eleven subjects and sixty-one helpful comments.",
  });
  assert.equal(byId.mutates, true);
  assert.deepEqual(
    parseAdminOperation(
      parseArgs([
        "admin",
        "notable",
        "add",
        "Minecrarft_guy",
        "--note",
        "Thoughtful peer support.",
      ]),
    ).body,
    { username: "Minecrarft_guy", note: "Thoughtful peer support." },
  );
  assert.throws(
    () => parseAdminOperation(parseArgs(["admin", "notable", "add"])),
    /notable add <userId\|username>/,
  );
  assert.throws(
    () => parseAdminOperation(parseArgs(["admin", "notable", "add", "12445"])),
    /--note <text>/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "notable", "add", "12445", "--note", "   "]),
      ),
    /--note <text>/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "notable",
          "add",
          "12445",
          "--note",
          "x".repeat(2_001),
        ]),
      ),
    /at most 2000 characters/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "notable",
          "add",
          "999999999999999999999",
          "--note",
          "Specific rationale.",
        ]),
      ),
    /user ID must be an integer/,
  );
});

test("insights brief maps to the read-only route with an optional window", () => {
  const brief = parseAdminOperation(parseArgs(["admin", "brief"]));
  assert.equal(brief.name, "insights.brief");
  assert.equal(brief.mutates, false);
  assert.equal(brief.path, "/cli/admin/insights/brief");
  assert.match(
    parseAdminOperation(parseArgs(["admin", "brief", "--days", "3"])).path,
    /days=3/,
  );
  assert.throws(
    () => parseAdminOperation(parseArgs(["admin", "brief", "--days", "0"])),
    /between 1 and 30/,
  );
  assert.throws(
    () => parseAdminOperation(parseArgs(["admin", "brief", "--days", "31"])),
    /between 1 and 30/,
  );
  assert.throws(
    () => parseAdminOperation(parseArgs(["admin", "brief", "--days", "1.5"])),
    /between 1 and 30/,
  );
});

test("monthly AI costs map to the calendar-month read route", () => {
  const monthly = parseAdminOperation(
    parseArgs(["admin", "ai-costs", "monthly"]),
  );
  assert.equal(monthly.name, "ai-costs.monthly");
  assert.equal(monthly.method, "GET");
  assert.equal(monthly.mutates, false);
  assert.equal(monthly.path, "/cli/admin/ai-costs/monthly");
  assert.throws(
    () => parseAdminOperation(parseArgs(["admin", "ai-costs"])),
    /ai-costs monthly/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "ai-costs", "monthly", "unexpected"]),
      ),
    /ai-costs monthly/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "ai-costs", "monthly", "--days", "30"]),
      ),
    /does not accept --days/,
  );
});

test("energy-budget maps to the run-independent report route with bounded --days", () => {
  const report = parseAdminOperation(parseArgs(["admin", "energy-budget"]));
  assert.equal(report.name, "energy-budget.report");
  assert.equal(report.method, "GET");
  assert.equal(report.path, "/cli/admin/energy-budget/report");
  assert.equal(report.mutates, false);
  assert.equal(report.requiresRun, false);
  assert.equal(
    parseAdminOperation(parseArgs(["admin", "energy-budget", "--days", "14"]))
      .path,
    "/cli/admin/energy-budget/report?days=14",
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "energy-budget", "--days", "32"]),
      ),
    /between 1 and 31/,
  );
  assert.throws(
    () => parseAdminOperation(parseArgs(["admin", "energy-budget", "monthly"])),
    /Usage/,
  );
});

test("closed-day AI costs and completed-run reports are run-independent", () => {
  const day = parseAdminOperation(
    parseArgs(["admin", "ai-costs", "day", "2026-09-03"]),
  );
  assert.deepEqual(day, {
    name: "ai-costs.day",
    method: "GET",
    path: "/cli/admin/ai-costs/day/2026-09-03",
    body: undefined,
    mutates: false,
    requiresRun: false,
  });
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "ai-costs", "day", "2026-02-30"]),
      ),
    /real UTC calendar date/,
  );

  const report = parseAdminOperation(
    parseArgs(["admin", "daily-run", "report", "431"]),
  );
  assert.equal(report.path, "/cli/admin/daily-runs/431/report");
  assert.equal(report.requiresRun, false);
  assert.equal(report.historicalRunId, 431);
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "daily-run", "report", "431", "--run", "432"]),
      ),
    /Usage: lumine admin daily-run report/,
  );
});

test("runtime-log commands are run-independent and finishing requires review confirmation", () => {
  const start = parseAdminOperation(
    parseArgs(["admin", "runtime-logs", "start"]),
  );
  assert.equal(start.name, "runtime-logs.start");
  assert.equal(start.requiresRun, false);
  assert.equal(start.mutates, true);
  for (const host of ["primary", "target"]) {
    const hostStart = parseAdminOperation(
      parseArgs(["admin", "runtime-logs", "start", host]),
    );
    assert.equal(hostStart.runtimeLogHost, host);
  }
  assert.throws(() =>
    parseAdminOperation(
      parseArgs(["admin", "runtime-logs", "start", "arbitrary-host"]),
    ),
  );

  const read = parseAdminOperation(
    parseArgs([
      "admin",
      "runtime-logs",
      "read",
      "--review-session",
      "/tmp/review.json",
    ]),
  );
  assert.equal(read.name, "runtime-logs.capture");
  assert.equal(read.runtimeLogAction, "capture");
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "runtime-logs",
          "finish",
          "--review-session",
          "/tmp/review.json",
        ]),
      ),
    /confirm with --reviewed/,
  );
  assert.equal(
    parseAdminOperation(
      parseArgs([
        "admin",
        "runtime-logs",
        "finish",
        "--review-session",
        "/tmp/review.json",
        "--reviewed",
      ]),
    ).runtimeLogAction,
    "complete",
  );
  for (const action of ["resume", "abandon"]) {
    const operation = parseAdminOperation(
      parseArgs(["admin", "runtime-logs", action]),
    );
    assert.equal(operation.name, `runtime-logs.${action}`);
    assert.equal(operation.runtimeLogAction, action);
    assert.equal(operation.requiresRun, false);
    assert.equal(operation.mutates, true);
  }
});

test("runtime-log start persists its request key before sending so a rerun replays idempotently, and abandon releases the session", async (t) => {
  const tmpDir = fs.mkdtempSync(
    path.join(testWorkRoot(), "lumine-runtime-log-start-intent-"),
  );
  const outputBase = path.join(tmpDir, "output");
  const authFile = path.join(tmpDir, "auth.json");
  const leaseToken = "22222222-2222-4222-8222-222222222222";
  const startKeys = [];
  const abandonBodies = [];
  const captureCalls = [];
  const startScript = ["drop", "not_active", "ok", "too_large"];
  let reviewStatus = "active";
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const body = await readRequestBody(req);
    res.setHeader("content-type", "application/json");
    const send = (value, statusCode = 200) => {
      res.statusCode = statusCode;
      res.end(JSON.stringify(value));
    };
    if (req.method === "GET" && url.pathname === "/cli/session") {
      send({ userId: 7, username: "mikey", scopes: ["build:write"] });
      return;
    }
    if (
      req.method === "POST" &&
      url.pathname === "/cli/admin/runtime-logs/reviews"
    ) {
      startKeys.push(req.headers["x-lumine-idempotency-key"]);
      const step = startScript.shift();
      if (step === "drop") {
        // Simulate the response being lost after the server started the review.
        req.socket.destroy();
        return;
      }
      if (step === "not_active") {
        send(
          {
            ok: false,
            status: "error",
            error: {
              code: "CLI_ADMIN_RUNTIME_LOG_REVIEW_NOT_ACTIVE",
              message: "The idempotent start key belongs to a finished review.",
            },
          },
          409,
        );
        return;
      }
      if (step === "too_large") {
        send(
          {
            ok: false,
            status: "error",
            error: {
              code: "CLI_ADMIN_RUNTIME_LOG_SNAPSHOT_TOO_LARGE",
              message: "too large",
            },
          },
          413,
        );
        return;
      }
      send({
        ok: true,
        status: "already_done",
        changed: false,
        data: {
          review: {
            id: 91,
            status: "active",
            leaseToken,
            latestSnapshotAcknowledged: false,
          },
          snapshot: {
            schemaVersion: 1,
            snapshotId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
            sequence: 1,
            phase: "baseline",
            capturedAt: 1_788_000_001,
            segments: [],
            missingFiles: [],
            totalBytes: 0,
          },
        },
      });
      return;
    }
    if (req.method === "POST" && url.pathname.endsWith("/acknowledge")) {
      send({ ok: true, status: "success", changed: true, data: {} });
      return;
    }
    if (
      req.method === "GET" &&
      url.pathname === "/cli/admin/runtime-logs/reviews/91"
    ) {
      send({
        ok: true,
        status: "success",
        data: {
          review: {
            id: 91,
            status: reviewStatus,
            latestSnapshot: null,
            latestSnapshotAcknowledged: true,
          },
        },
      });
      return;
    }
    if (req.method === "POST" && url.pathname.endsWith("/capture")) {
      captureCalls.push(url.pathname);
      send({ error: { message: "must not be reached" } }, 409);
      return;
    }
    if (
      req.method === "POST" &&
      url.pathname === "/cli/admin/runtime-logs/reviews/abandon"
    ) {
      abandonBodies.push(body);
      reviewStatus = "abandoned";
      send({
        ok: true,
        status: "success",
        changed: true,
        data: {
          review: { id: 91, status: "abandoned" },
          releasedFilesystemLease: true,
          releasedStartGuard: false,
        },
      });
      return;
    }
    send({ error: { message: "not found" } }, 404);
  });
  t.after(() => {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const apiUrl = `http://127.0.0.1:${server.address().port}`;
  fs.writeFileSync(authFile, JSON.stringify({ token: "test-token", apiUrl }));
  const common = [
    "--api-url",
    apiUrl,
    "--auth-file",
    authFile,
    "--no-update-check",
    "--json",
  ];
  const startArgs = [
    "admin",
    "runtime-logs",
    "start",
    "--output-dir",
    outputBase,
    ...common,
  ];
  const intentPath = path.join(
    outputBase,
    "runtime-log-review-start-intent.json",
  );

  const lost = await runCli(startArgs);
  assert.notEqual(lost.code, 0);
  assert.equal(startKeys.length, 1);
  assert.ok(fs.existsSync(intentPath), "request key persisted before send");
  assert.equal(fs.statSync(intentPath).mode & 0o777, 0o600);
  assert.equal(
    JSON.parse(fs.readFileSync(intentPath, "utf8")).requestId,
    startKeys[0],
  );

  const targetArgs = [...startArgs];
  targetArgs.splice(targetArgs.indexOf("start") + 1, 0, "target");
  const wrongHost = await runCli(targetArgs);
  assert.notEqual(wrongHost.code, 0);
  assert.match(wrongHost.stdout + wrongHost.stderr, /unresolved outcome/);
  assert.equal(
    startKeys.length,
    1,
    "a different host never receives an ambiguous start replay",
  );
  assert.equal(
    JSON.parse(fs.readFileSync(intentPath, "utf8")).requestId,
    startKeys[0],
  );

  // The rerun replays the persisted key; the server says that key belongs to
  // a finished review, so the CLI clears it and starts over once, fresh.
  const replayed = await runCli(startArgs);
  assert.equal(replayed.code, 0, replayed.stderr);
  assert.deepEqual(startKeys.slice(0, 2), [startKeys[0], startKeys[0]]);
  assert.equal(startKeys.length, 3);
  assert.notEqual(startKeys[2], startKeys[0], "a dead key is replaced once");
  assert.equal(
    fs.existsSync(intentPath),
    false,
    "intent cleared once the session holds the lease",
  );
  const sessionPath = JSON.parse(replayed.stdout).data.artifacts
    .reviewSessionPath;
  assert.equal(JSON.parse(fs.readFileSync(sessionPath, "utf8")).reviewId, 91);

  const abandoned = await runCli([
    "admin",
    "runtime-logs",
    "abandon",
    "--review-session",
    sessionPath,
    ...common,
  ]);
  assert.equal(abandoned.code, 0, abandoned.stderr);
  assert.deepEqual(abandonBodies, [{ reviewId: 91 }]);
  assert.doesNotMatch(abandoned.stdout, new RegExp(leaseToken));
  assert.equal(
    JSON.parse(fs.readFileSync(sessionPath, "utf8")).status,
    "abandoned",
  );

  // A session that did not see the abandon must not start downloading.
  fs.writeFileSync(
    sessionPath,
    JSON.stringify({
      ...JSON.parse(fs.readFileSync(sessionPath, "utf8")),
      status: "active",
    }),
    { mode: 0o600 },
  );
  const read = await runCli([
    "admin",
    "runtime-logs",
    "read",
    "--review-session",
    sessionPath,
    ...common,
  ]);
  assert.equal(read.code, 0, read.stderr);
  const readResult = JSON.parse(read.stdout);
  assert.equal(readResult.status, "already_done");
  assert.equal(readResult.data.completionStatus, "abandoned");
  assert.deepEqual(captureCalls, []);
  assert.equal(
    JSON.parse(fs.readFileSync(sessionPath, "utf8")).status,
    "abandoned",
  );

  // A definitive 4xx on start clears the persisted key instead of replaying it.
  const rejected = await runCli(startArgs);
  assert.notEqual(rejected.code, 0);
  assert.equal(startKeys.length, 4);
  assert.equal(
    fs.existsSync(intentPath),
    false,
    "a 4xx never leaves a dead key behind",
  );
});

test("monthly media costs map to the canonical feature-cost route", () => {
  const monthly = parseAdminOperation(
    parseArgs(["admin", "media-costs", "monthly"]),
  );
  assert.equal(monthly.name, "media-costs.monthly");
  assert.equal(monthly.method, "GET");
  assert.equal(monthly.mutates, false);
  assert.equal(monthly.path, "/cli/admin/media-costs/monthly");
  assert.throws(
    () => parseAdminOperation(parseArgs(["admin", "media-costs"])),
    /media-costs monthly/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "media-costs", "monthly", "unexpected"]),
      ),
    /media-costs monthly/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "media-costs", "monthly", "--days", "30"]),
      ),
    /does not accept --days/,
  );
});

test("comment draft --file sends operator-composed persona content", () => {
  const composedPath = path.join(
    fs.mkdtempSync(path.join(testWorkRoot(), "lumine-comment-")),
    "comment.md",
  );
  fs.writeFileSync(composedPath, "Hello from Ciel! \u{1F49B}\n");
  const composed = parseAdminOperation(
    parseArgs(["admin", "comment", "draft", "42", "--file", composedPath]),
  );
  assert.equal(composed.name, "comment.draft");
  assert.equal(composed.path, "/cli/admin/comment-drafts");
  assert.equal(composed.body.targetType, "subject");
  assert.equal(composed.body.targetId, 42);
  assert.equal(composed.body.content, "Hello from Ciel! \u{1F49B}");

  const composedReply = parseAdminOperation(
    parseArgs([
      "admin",
      "comment",
      "reply",
      "comment:456",
      "--file",
      composedPath,
    ]),
  );
  assert.equal(composedReply.body.targetType, "comment");
  assert.equal(composedReply.body.content, "Hello from Ciel! \u{1F49B}");

  // Without --file the body carries no content key: the server generates.
  assert.equal(
    "content" in
      parseAdminOperation(parseArgs(["admin", "comment", "draft", "42"])).body,
    false,
  );

  const emptyPath = path.join(path.dirname(composedPath), "empty.md");
  fs.writeFileSync(emptyPath, "   \n");
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "comment", "draft", "42", "--file", emptyPath]),
      ),
    /empty/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "comment",
          "draft",
          "42",
          "--file",
          path.join(path.dirname(composedPath), "missing.md"),
        ]),
      ),
    /Could not read/,
  );

  const tooLongPath = path.join(path.dirname(composedPath), "too-long.md");
  fs.writeFileSync(tooLongPath, "x".repeat(10_001));
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "comment", "draft", "42", "--file", tooLongPath]),
      ),
    /at most 10000/,
  );

  assert.doesNotThrow(() =>
    assertComposedCommentDraftResult({
      expectedContent: "Hello from Ciel! \u{1F49B}",
      result: {
        data: {
          draft: {
            decision: "draft",
            reason: "operator-composed",
            content: "Hello from Ciel! \u{1F49B}",
            status: "ready",
          },
        },
      },
    }),
  );
  assert.doesNotThrow(() =>
    assertComposedCommentDraftResult({
      expectedContent: "Reviewed Build feedback",
      requiresBuildReviewContext: true,
      result: {
        data: {
          draft: {
            decision: "draft",
            reason: "operator-composed",
            content: "Reviewed Build feedback",
            status: "ready",
            buildReviewContextStored: true,
          },
        },
      },
    }),
  );
  assert.throws(
    () =>
      assertComposedCommentDraftResult({
        expectedContent: "Reviewed Build feedback",
        requiresBuildReviewContext: true,
        result: {
          data: {
            draft: {
              decision: "draft",
              reason: "operator-composed",
              content: "Reviewed Build feedback",
              status: "ready",
            },
          },
        },
      }),
    (error) =>
      error.code === "LUMINE_ADMIN_BUILD_REVIEW_CONTEXT_UNSUPPORTED" &&
      /Stop without publishing/.test(error.message),
  );
  assert.throws(
    () =>
      assertComposedCommentDraftResult({
        expectedContent: "Hello from Ciel! \u{1F49B}",
        result: {
          data: {
            draft: {
              decision: "draft",
              reason: "model-generated",
              content: "Different text",
              status: "ready",
            },
          },
        },
      }),
    (error) =>
      error.code === "LUMINE_ADMIN_COMPOSED_COMMENT_UNSUPPORTED" &&
      /Stop without publishing/.test(error.message),
  );
});

test("management Build comments require an actual version-bound review", () => {
  const reviewDir = fs.mkdtempSync(
    path.join(testWorkRoot(), "lumine-build-review-"),
  );
  const composedPath = path.join(reviewDir, "comment.md");
  const contextPath = path.join(reviewDir, "context.json");
  fs.writeFileSync(
    composedPath,
    "I played the published version and liked the pacing.",
  );
  fs.writeFileSync(
    contextPath,
    JSON.stringify({
      understanding:
        "The published start screen explains the railgun mechanic after the player taps to begin.",
    }),
  );

  const candidateOperation = parseAdminOperation(
    parseArgs([
      "admin",
      "builds",
      "candidates",
      "--cursor",
      "opaque",
      "--limit",
      "25",
    ]),
  );
  assert.equal(candidateOperation.name, "builds.candidates");
  assert.equal(candidateOperation.mutates, false);
  assert.match(candidateOperation.path, /^\/cli\/admin\/builds\/candidates\?/);
  assert.match(candidateOperation.path, /sinceRun=true/);
  assert.match(candidateOperation.path, /cursor=opaque/);
  assert.deepEqual(
    normalizeAdminBuildCandidatesResult({
      siteUrl: "https://www.twin-kle.com",
      result: {
        ok: true,
        status: "success",
        data: {
          builds: [
            {
              id: 884,
              title: "Chess Lab",
              collaborationMode: "open_source",
              publishedArtifactVersionId: 4512,
            },
          ],
          pagination: {
            nextCursor: "next-page",
            hasMore: true,
            exhausted: false,
          },
        },
      },
    }),
    {
      ok: true,
      status: "success",
      data: {
        builds: [
          {
            id: 884,
            title: "Chess Lab",
            collaborationMode: "open_source",
            publishedArtifactVersionId: 4512,
            url: "https://www.twin-kle.com/app/884",
            review: {
              publishedArtifactVersionId: 4512,
              codePullAvailable: true,
              requiredBeforeComment: true,
            },
          },
        ],
        pagination: {
          nextCursor: "next-page",
          hasMore: true,
          exhausted: false,
        },
      },
    },
  );

  const draft = parseAdminOperation(
    parseArgs([
      "admin",
      "comment",
      "draft",
      "build:884",
      "--file",
      composedPath,
      "--reviewed-version",
      "4512",
      "--reviewed-via",
      "runtime",
      "--review-context",
      contextPath,
    ]),
  );
  assert.deepEqual(draft.body, {
    targetType: "build",
    targetId: 884,
    identity: undefined,
    content: "I played the published version and liked the pacing.",
    reviewedBuildVersionId: 4512,
    buildReviewMethod: "runtime",
    buildReviewUnderstanding:
      "The published start screen explains the railgun mechanic after the player taps to begin.",
  });

  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "comment", "draft", "build:884"]),
      ),
    /composed only/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "comment",
          "draft",
          "build:884",
          "--file",
          composedPath,
        ]),
      ),
    /review evidence and --review-context/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "comment",
          "draft",
          "build:884",
          "--file",
          composedPath,
          "--reviewed-version",
          "4512",
          "--reviewed-via",
          "api",
        ]),
      ),
    /runtime or code/,
  );

  const buildReply = parseAdminOperation(
    parseArgs([
      "admin",
      "comment",
      "reply",
      "comment:456",
      "--file",
      composedPath,
      "--reviewed-version",
      "4512",
      "--reviewed-via",
      "code",
      "--review-context",
      contextPath,
    ]),
  );
  assert.equal(buildReply.body.targetType, "comment");
  assert.equal(buildReply.body.reviewedBuildVersionId, 4512);
  assert.equal(buildReply.body.buildReviewMethod, "code");
  assert.equal(
    buildReply.body.buildReviewUnderstanding,
    "The published start screen explains the railgun mechanic after the player taps to begin.",
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "comment",
          "reply",
          "comment:456",
          "--file",
          composedPath,
          "--reviewed-version",
          "4512",
          "--reviewed-via",
          "code",
        ]),
      ),
    /review evidence requires --review-context/,
  );

  const invalidContextPath = path.join(reviewDir, "invalid-context.json");
  fs.writeFileSync(
    invalidContextPath,
    JSON.stringify({
      understanding: "Useful context",
      reviewedBuildVersionId: 4512,
    }),
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "comment",
          "draft",
          "build:884",
          "--file",
          composedPath,
          "--reviewed-version",
          "4512",
          "--reviewed-via",
          "runtime",
          "--review-context",
          invalidContextPath,
        ]),
      ),
    /only the understanding field/,
  );
  fs.rmSync(reviewDir, { recursive: true, force: true });
});

test("comment drafts target replies and standalone posts through one operation", () => {
  const reply = parseAdminOperation(
    parseArgs(["admin", "comment", "reply", "comment:456"]),
  );
  assert.equal(reply.name, "comment.draft");
  assert.equal(reply.path, "/cli/admin/comment-drafts");
  assert.deepEqual(reply.body, {
    targetType: "comment",
    targetId: 456,
    identity: undefined,
  });
  assert.deepEqual(
    parseAdminOperation(
      parseArgs(["admin", "comment", "draft", "dailyReflection:99"]),
    ).body.targetType,
    "dailyReflection",
  );
  assert.deepEqual(
    parseAdminOperation(
      parseArgs([
        "admin",
        "comment",
        "draft",
        "https://www.twin-kle.com/comments/456",
      ]),
    ).body,
    { targetType: "comment", targetId: 456, identity: undefined },
  );
  assert.throws(
    () => parseAdminOperation(parseArgs(["admin", "comment", "reply", "123"])),
    /targets a comment/,
  );
});

test("recommend targets infer subject URLs and require explicit comment identity for IDs", () => {
  assert.deepEqual(
    parseRecommendationTarget({
      target: "https://www.twin-kle.com/subjects/123",
    }),
    { type: "subject", id: 123 },
  );
  assert.deepEqual(parseRecommendationTarget({ target: "comment:456" }), {
    type: "comment",
    id: 456,
  });
  assert.deepEqual(
    parseRecommendationTarget({ target: "456", explicitType: "comment" }),
    { type: "comment", id: 456 },
  );
  assert.deepEqual(
    parseRecommendationTarget({
      target: "https://www.twin-kle.com/ai-stories/88",
    }),
    { type: "aiStory", id: 88 },
  );
  assert.deepEqual(
    parseRecommendationTarget({ target: "dailyReflection:99" }),
    { type: "dailyReflection", id: 99 },
  );
  assert.equal(
    parseAdminOperation(
      parseArgs([
        "admin",
        "post",
        "comments",
        "dailyReflection:99",
        "--cursor",
        "opaque",
      ]),
    ).path,
    "/cli/admin/posts/dailyReflection/99/comments?cursor=opaque&limit=50",
  );
});

test("normal and max recommendations send deterministic server-owned requests", async (t) => {
  const fixture = await createFixtureServer(t);
  const normal = await runCli([
    "admin",
    "recommend",
    "https://www.twin-kle.com/subjects/123",
    "--json",
    ...fixture.cliArgs,
  ]);
  assert.equal(normal.code, 0, normal.stderr);
  assert.equal(normal.stderr, "");
  assert.equal(JSON.parse(normal.stdout).status, "success");

  const maximum = await runCli([
    "admin",
    "recommend",
    "comment:456",
    "--anyone-can-reward",
    "--reward-twinkles",
    "3",
    "--json",
    ...fixture.cliArgs,
  ]);
  assert.equal(maximum.code, 0, maximum.stderr);
  const requests = fixture.requests.filter((request) =>
    request.url.startsWith("/cli/admin/recommendations/"),
  );
  assert.match(requests[0].requestId, /^cli:[0-9a-f-]{36}$/);
  assert.match(requests[1].requestId, /^cli:[0-9a-f-]{36}$/);
  assert.notEqual(requests[0].requestId, requests[1].requestId);
  assert.deepEqual(requests[0], {
    method: "POST",
    url: "/cli/admin/recommendations/subject/123",
    body: { anyoneCanReward: false, rewardTwinkles: 0 },
    runId: "91",
    requestId: requests[0].requestId,
  });
  assert.deepEqual(requests[1], {
    method: "POST",
    url: "/cli/admin/recommendations/comment/456",
    body: { anyoneCanReward: true, rewardTwinkles: 3 },
    runId: "91",
    requestId: requests[1].requestId,
  });
});

test("admin subject inspection and reorder preserve canonical API JSON", async (t) => {
  const fixture = await createFixtureServer(t);
  const getResult = await runCli([
    "admin",
    "subjects",
    "get",
    "123",
    "--include-comments",
    "--json",
    ...fixture.cliArgs,
  ]);
  assert.equal(getResult.code, 0, getResult.stderr);
  assert.equal(getResult.stderr, "");
  assert.deepEqual(JSON.parse(getResult.stdout), fixture.subjectResponse);
  assert.equal(
    fixture.requests.some(
      (request) =>
        request.method === "GET" &&
        request.url === "/cli/admin/subjects/123?includeComments=true",
    ),
    true,
  );

  const reorder = await runCli([
    "admin",
    "subjects",
    "reorder",
    "--ids",
    "3,2,1",
    "--json",
    ...fixture.cliArgs,
  ]);
  assert.equal(reorder.code, 0, reorder.stderr);
  const reorderRequest = fixture.requests.find(
    (request) => request.url === "/cli/admin/subjects/featured/order",
  );
  assert.deepEqual(reorderRequest?.body, { ids: [3, 2, 1] });

  const rotate = await runCli([
    "admin",
    "featured",
    "rotate",
    "--remove-subject-ids",
    "3,2",
    "--add-subject-ids",
    "9,8",
    "--json",
    ...fixture.cliArgs,
  ]);
  assert.equal(rotate.code, 0, rotate.stderr);
  const rotateRequest = fixture.requests.find(
    (request) => request.url === "/cli/admin/subjects/featured/rotation",
  );
  assert.deepEqual(rotateRequest?.body, {
    removeIds: [3, 2],
    addIds: [9, 8],
  });
  assert.equal(rotateRequest?.runId, "91");
  assert.match(rotateRequest?.requestId, /^cli:[0-9a-f-]{36}$/);
});

test("forbidden and partial failures are one JSON value with nonzero exit", async (t) => {
  const forbiddenFixture = await createFixtureServer(t, {
    adminError: {
      httpStatus: 403,
      response: {
        ok: false,
        status: "forbidden",
        error: {
          code: "CLI_ADMIN_FORBIDDEN",
          message: "Approved administrator access is required.",
          details: null,
        },
      },
    },
  });
  const forbidden = await runCli([
    "admin",
    "subjects",
    "featured",
    "--json",
    ...forbiddenFixture.cliArgs,
  ]);
  assert.equal(forbidden.code, 1);
  assert.equal(forbidden.stderr, "");
  assert.equal(forbidden.stdout.trim().split("\n").length, 1);
  assert.equal(JSON.parse(forbidden.stdout).status, "forbidden");

  const partialFixture = await createFixtureServer(t, {
    adminError: {
      httpStatus: 409,
      response: {
        ok: false,
        status: "partial_failure",
        error: {
          code: "CLI_ADMIN_REWARD_PARTIAL_FAILURE",
          message: "The recommendation succeeded, but the reward failed.",
          details: { retrySafe: true, recommendationId: 9 },
        },
      },
    },
  });
  const partial = await runCli([
    "admin",
    "recommend",
    "comment:456",
    "--anyone-can-reward",
    "--reward-twinkles",
    "3",
    "--json",
    ...partialFixture.cliArgs,
  ]);
  assert.equal(partial.code, 1);
  const partialError = JSON.parse(partial.stdout);
  assert.equal(partialError.error.details.retrySafe, true);
  assert.match(
    partialError.error.details.retryIdempotencyKey,
    /^cli:[0-9a-f-]{36}$/,
  );
});

test("local validation fails noninteractively with stable JSON", async () => {
  const result = await runCli([
    "admin",
    "recommend",
    "comment:456",
    "--reward-twinkles",
    "3",
    "--json",
    "--no-update-check",
  ]);
  assert.equal(result.code, 1);
  assert.equal(result.stderr, "");
  assert.deepEqual(
    JSON.parse(result.stdout),
    formatAdminJsonError({
      code: "CLI_ADMIN_CLI_VALIDATION",
      message: "--reward-twinkles 3 requires --anyone-can-reward.",
    }),
  );
});

test("completed run retries use canonical lastRun while content commands require active", async (t) => {
  const fixture = await createFixtureServer(t, {
    runStatusResponse: {
      run: null,
      lastRun: {
        id: 92,
        status: "completed",
        identity: { key: "ciel", userId: 11 },
        commentMode: "off",
      },
    },
  });
  // No run named, or another run named: nothing is closed.
  for (const [flags, message] of [
    [[], /Say which run to finish/],
    [["--run", "91"], /Run #91 is not the one that would be closed/],
  ]) {
    const refused = await runCli(["admin", "daily-run", "complete", ...flags, "--json", ...fixture.cliArgs]);
    assert.equal(refused.code, 1);
    assert.match(JSON.parse(refused.stdout).error.message, message);
  }
  for (const [flags, message] of [
    [[], /Say which run to stop/],
    [["--run", "91"], /Run #91 is not the one that would be closed/],
    [["--run", "#92"], /--run/],
    [["--run", "91", "--run", "92"], /Pass --run once/],
  ]) {
    const refused = await runCli(["admin", "daily-run", "fail", "--reason", "stopped", ...flags, "--json", ...fixture.cliArgs]);
    assert.equal(refused.code, 1);
    assert.match(refused.stdout + refused.stderr, message);
  }
  assert.equal(fixture.requests.some((request) => /daily-runs\/(complete|fail)$/.test(request.url)), false);
  const complete = await runCli([
    "admin",
    "daily-run",
    "complete",
    "--run",
    "92",
    "--json",
    ...fixture.cliArgs,
  ]);
  assert.equal(complete.code, 0, complete.stderr);
  assert.equal(
    fixture.requests.find(
      (request) => request.url === "/cli/admin/daily-runs/complete",
    )?.runId,
    "92",
  );

  const list = await runCli([
    "admin",
    "subjects",
    "list",
    "--json",
    ...fixture.cliArgs,
  ]);
  assert.equal(list.code, 1);
  assert.equal(JSON.parse(list.stdout).error.code, "CLI_ADMIN_NO_ACTIVE_RUN");
});

test("closed-day costs and historical reports do not probe or borrow an active run", async (t) => {
  const fixture = await createFixtureServer(t, {
    runStatusResponse: { run: null, lastRun: null },
  });
  const day = await runCli([
    "admin",
    "ai-costs",
    "day",
    "2026-09-03",
    "--json",
    ...fixture.cliArgs,
  ]);
  assert.equal(day.code, 0, day.stderr);
  const report = await runCli([
    "admin",
    "daily-run",
    "report",
    "431",
    "--json",
    ...fixture.cliArgs,
  ]);
  assert.equal(report.code, 0, report.stderr);
  assert.equal(
    fixture.requests.some(
      (request) => request.url === "/cli/admin/daily-runs/status",
    ),
    false,
  );
  assert.equal(
    fixture.requests.some(
      (request) => request.url === "/cli/admin/ai-costs/day/2026-09-03",
    ),
    true,
  );
  assert.equal(
    fixture.requests.some(
      (request) => request.url === "/cli/admin/daily-runs/431/report",
    ),
    true,
  );
});

test("a chat message goes out only from the bot it names", async (t) => {
  const fixture = await createFixtureServer(t);
  const dir = fs.mkdtempSync(path.join(testWorkRoot(), "lumine-chat-send-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "note.md");
  fs.writeFileSync(file, "Your page is ready!");
  const send = (...flags) => runCli(["admin", "chat", "send", "42", "--file", file, ...flags, "--json", ...fixture.cliArgs]);
  const sent = () => fixture.requests.filter((request) => request.url === "/cli/admin/chat-messages").length;
  for (const [flags, message] of [
    [[], /Say who this message is from/],
    [["--identity", "zero", "--identity", "ciel"], /Pass --identity once/],
    [["--identity", "auto"], /Say who this message is from/],
    [["--identity", "ciel"], /does not match active run #91 \(zero\)/],
  ]) {
    const refused = await send(...flags);
    assert.equal(refused.code, 1);
    assert.match(refused.stdout + refused.stderr, message);
  }
  assert.equal(sent(), 0);
  await send("--identity", "zero");
  assert.equal(sent(), 1);
});

test("per-command identity assertions cannot override the canonical run actor", async (t) => {
  const fixture = await createFixtureServer(t);
  const mismatch = await runCli([
    "admin",
    "subjects",
    "list",
    "--identity",
    "ciel",
    "--json",
    ...fixture.cliArgs,
  ]);
  assert.equal(mismatch.code, 1);
  assert.equal(mismatch.stderr, "");
  const error = JSON.parse(mismatch.stdout);
  assert.equal(error.status, "validation_error");
  assert.match(error.error.message, /does not match active run #91 \(zero\)/);
  assert.equal(
    fixture.requests.some((request) =>
      request.url.startsWith("/cli/admin/subjects"),
    ),
    false,
  );
});

test("monthly AI costs preserve JSON and label both human projections", async (t) => {
  const monthlyAiCostsResponse = {
    ok: true,
    status: "success",
    data: {
      monthlyAiCosts: {
        schemaVersion: 1,
        generatedAt: Date.UTC(2026, 7, 27, 3) / 1000,
        timezone: "UTC",
        currency: "USD",
        source: {
          basis: "canonical_deduplicated_ai_cost_report",
          reportDays: 58,
          reportStartDayIndex: 1642,
          reportEndDayIndex: 1699,
          mtdIncludesInProgressDay: false,
          projectionsIncludeInProgressDayActual: false,
        },
        previousMonth: {
          status: "closed",
          monthKey: "2026-07",
          startDayKey: "2026-07-01",
          endDayKeyExclusive: "2026-08-01",
          calendarDayCount: 31,
          estimatedCostUsd: 1317.21664434,
        },
        currentMonth: {
          status: "in_progress",
          monthKey: "2026-08",
          startDayKey: "2026-08-01",
          endDayKeyExclusive: "2026-09-01",
          calendarDayCount: 31,
          completed: {
            dayCount: 26,
            throughDayKey: "2026-08-26",
            estimatedCostUsd: 907.00778625,
            dailyAverageUsd: 34.88491486,
          },
          inProgressDay: {
            dayIndex: 1699,
            dayKey: "2026-08-27",
            estimatedCostUsd: 0.1177081,
            eventCount: 8,
            requestCount: 8,
          },
          daysToEstimate: 5,
          projections: {
            allCompletedDaysPace: {
              basis: "all_completed_days",
              basisStartDayKey: "2026-08-01",
              basisEndDayKey: "2026-08-26",
              basisDayCount: 26,
              dailyAverageUsd: 34.88491486,
              remainingDayCount: 5,
              estimatedMonthTotalUsd: 1081.43236053,
              comparisonToPreviousMonth: {
                estimatedCostDeltaUsd: -235.78428381,
                percentChange: -17.90019013,
              },
            },
            recentSevenCompletedDaysPace: {
              basis: "recent_7_completed_days",
              basisStartDayKey: "2026-08-20",
              basisEndDayKey: "2026-08-26",
              basisDayCount: 7,
              dailyAverageUsd: 23.72784732,
              remainingDayCount: 5,
              estimatedMonthTotalUsd: 1025.64702286,
              comparisonToPreviousMonth: {
                estimatedCostDeltaUsd: -291.56962148,
                percentChange: -22.13528221,
              },
            },
          },
        },
      },
    },
  };
  const fixture = await createFixtureServer(t, { monthlyAiCostsResponse });

  const jsonResult = await runCli([
    "admin",
    "ai-costs",
    "monthly",
    "--json",
    ...fixture.cliArgs,
  ]);
  assert.equal(jsonResult.code, 0, jsonResult.stderr);
  assert.deepEqual(JSON.parse(jsonResult.stdout), monthlyAiCostsResponse);
  assert.equal(
    fixture.requests.find(
      (request) => request.url === "/cli/admin/ai-costs/monthly",
    )?.runId,
    null,
  );

  const humanResult = await runCli([
    "admin",
    "ai-costs",
    "monthly",
    ...fixture.cliArgs,
  ]);
  assert.equal(humanResult.code, 0, humanResult.stderr);
  assert.match(
    humanResult.stdout,
    /2026-07 closed month: \$1,317\.22 estimated cost/,
  );
  assert.match(
    humanResult.stdout,
    /completed-day MTD through 2026-08-26: \$907\.01 across 26/,
  );
  assert.match(
    humanResult.stdout,
    /2026-08-27 in progress: \$0\.12 so far \(excluded from completed-day MTD and both projections\)/,
  );
  assert.match(
    humanResult.stdout,
    /All-completed-days pace full-month projection: \$1,081\.43.*17\.90% below 2026-07/,
  );
  assert.match(
    humanResult.stdout,
    /Recent-seven-completed-day pace full-month projection: \$1,025\.65.*2026-08-20 through 2026-08-26.*22\.14% below 2026-07/,
  );
});

test("monthly media costs preserve JSON and surface headroom plus operational alerts", async (t) => {
  const kind = ({
    actionCount,
    committedCount,
    activeReservedCount,
    cancelledCount,
    estimatedSpentUsd,
    activeReservedUsd,
  }) => ({
    actionCount,
    committedCount,
    activeReservedCount,
    cancelledCount,
    estimatedSpentUsd,
    activeReservedUsd,
    originalReservedCapacityUsd: estimatedSpentUsd + activeReservedUsd,
  });
  const monthlyMediaCostsResponse = {
    ok: true,
    status: "success",
    data: {
      monthlyMediaCosts: {
        schemaVersion: 3,
        generatedAt: Date.UTC(2026, 7, 27, 6) / 1000,
        timezone: "UTC",
        currency: "USD",
        status: "attention",
        source: {
          basis: "canonical_build_media_energy_ledger",
          costNature: "conservative_provider_cost_estimate_not_aws_invoice",
          photoStorageAttribution:
            "shared_build_runtime_image_storage_not_capture_only",
          streamAttemptBasis: "current_utc_day_created_at_cohort",
          replayStorageCostAttribution: "embedded_in_live_input_reservations",
          awsInvoiceReconciliationRequired: true,
        },
        previousMonth: {
          monthKey: "2026-07",
          limitUsd: 40,
          estimatedSpentUsd: 0,
          activeReservedUsd: 0,
          carryoverUsd: 0,
          guardedTotalUsd: 0,
          remainingUsd: 40,
          percentUsed: 0,
        },
        currentMonth: {
          monthKey: "2026-08",
          limitUsd: 40,
          estimatedSpentUsd: 0.023667,
          activeReservedUsd: 0.003,
          carryoverUsd: 0,
          guardedTotalUsd: 0.026667,
          remainingUsd: 39.973333,
          percentUsed: 0.0667,
          reservationTotals: {
            actionCount: 6,
            distinctUserCount: 3,
            distinctBuildCount: 2,
          },
          byKind: {
            clip: kind({
              actionCount: 3,
              committedCount: 2,
              activeReservedCount: 1,
              cancelledCount: 0,
              estimatedSpentUsd: 0.006,
              activeReservedUsd: 0.003,
            }),
            liveInput: kind({
              actionCount: 1,
              committedCount: 1,
              activeReservedCount: 0,
              cancelledCount: 0,
              estimatedSpentUsd: 0.016667,
              activeReservedUsd: 0,
            }),
            liveViewer: kind({
              actionCount: 2,
              committedCount: 2,
              activeReservedCount: 0,
              cancelledCount: 0,
              estimatedSpentUsd: 0.001,
              activeReservedUsd: 0,
            }),
            replayViewer: kind({
              actionCount: 0,
              committedCount: 0,
              activeReservedCount: 0,
              cancelledCount: 0,
              estimatedSpentUsd: 0,
              activeReservedUsd: 0,
            }),
          },
          reconciliation: {
            consistent: true,
            usageSpentUsd: 0.023667,
            committedReservationUsd: 0.023667,
            spentDeltaUsd: 0,
            usageReservedUsd: 0.003,
            activeReservationUsd: 0.003,
            reservedDeltaUsd: 0,
          },
        },
        currentUtcDay: {
          dayKey: "2026-08-27",
          reservationsCreated: 6,
          commitmentsSettled: 5,
          cancellationsSettled: 0,
          estimatedCostSettledUsd: 0.023667,
          streamAttempts: {
            attemptedCount: 3,
            reachedLiveCount: 2,
            endedCount: 1,
            failedCount: 1,
            cancelledCount: 0,
            inProgressCount: 1,
            failureCodeCounts: [{ code: "ivs_create_unresolved", count: 1 }],
          },
        },
        overdueReservations: { count: 1, reservedUsd: 0.003 },
        operations: {
          clips: {
            completingCount: 0,
            processingCount: 1,
            staleCount: 0,
            staleAfterSeconds: 900,
          },
          live: {
            provisioningCount: 0,
            readyCount: 0,
            liveCount: 1,
            endingCount: 0,
            cleanupFailedCount: 0,
            costBearingChannelCount: 1,
            cleanupOverdueCount: 0,
            stillActiveOrCleanupPendingCount: 1,
            possibleOrphanedCount: 0,
          },
          viewers: { activeGrantCount: 1, expiredActiveGrantCount: 0 },
          replays: {
            pendingCount: 0,
            processingCount: 0,
            readyCount: 1,
            failedCount: 0,
            deletePendingCount: 0,
            deleteFailedCount: 0,
            expiredReadyCount: 0,
            finalizationOverdueCount: 0,
            deletionOverdueCount: 0,
            storedBytes: 262144,
            storedObjectCount: 15,
          },
          replayViewers: {
            activeGrantCount: 1,
            expiredActiveGrantCount: 0,
          },
          runtimeStorage: {
            readyImages: { assetCount: 4, totalBytes: 122880 },
            readyClips: { assetCount: 2, totalBytes: 262144 },
          },
        },
        alerts: [
          {
            severity: "warning",
            code: "media_reservations_overdue",
            message:
              "1 Media Energy reservation(s) are past expiry and still unsettled.",
          },
        ],
      },
    },
  };
  const fixture = await createFixtureServer(t, {
    monthlyMediaCostsResponse,
  });

  const jsonResult = await runCli([
    "admin",
    "media-costs",
    "monthly",
    "--json",
    ...fixture.cliArgs,
  ]);
  assert.equal(jsonResult.code, 0, jsonResult.stderr);
  assert.deepEqual(JSON.parse(jsonResult.stdout), monthlyMediaCostsResponse);
  assert.equal(
    fixture.requests.find(
      (request) => request.url === "/cli/admin/media-costs/monthly",
    )?.runId,
    "91",
  );

  const humanResult = await runCli([
    "admin",
    "media-costs",
    "monthly",
    ...fixture.cliArgs,
  ]);
  assert.equal(humanResult.code, 0, humanResult.stderr);
  assert.match(
    humanResult.stdout,
    /2026-08: \$0\.023667 settled estimate \+ \$0\.003 active reservations.*\$39\.973333 remaining/,
  );
  assert.match(
    humanResult.stdout,
    /2026-08-27 so far: 6 action\(s\) reserved, 5 committed.*\$0\.023667 settled estimate/,
  );
  assert.match(
    humanResult.stdout,
    /Stream attempts created 2026-08-27 UTC: 3 attempted \/ 2 reached live \/ 1 ended after live \/ 1 failed \/ 0 cancelled before live \/ 1 still in progress/,
  );
  assert.match(
    humanResult.stdout,
    /Stream failure codes: ivs_create_unresolved=1/,
  );
  assert.match(
    humanResult.stdout,
    /1 active-or-cleanup-pending.*0 possible orphan\(s\)/,
  );
  assert.match(humanResult.stdout, /Ledger reconciliation: consistent/);
  assert.match(humanResult.stdout, /Replay viewers: 0 action\(s\)/);
  assert.match(
    humanResult.stdout,
    /Replays: 0 pending \/ 0 processing \/ 1 ready[\s\S]*256 KB across 15 canonical object\(s\)/,
  );
  assert.match(
    humanResult.stdout,
    /Media-cost alert \[WARNING\] media_reservations_overdue/,
  );
  assert.match(
    humanResult.stdout,
    /conservative provider-cost ledger estimates, not an AWS invoice/,
  );
});

test("existing public command parsing is unaffected", () => {
  const workspace = parseArgs(["884"]);
  assert.equal(workspace.command, "workspace");
  assert.equal(workspace.target, "884");
  const save = parseArgs(["save", "--publish"]);
  assert.equal(save.command, "save");
  assert.equal(save.publish, true);
});

test("management cost guidance prevents mid-month forecast double counting", () => {
  const guide = fs.readFileSync(
    fileURLToPath(new URL("../sdk/LUMINE_ADMIN.md", import.meta.url)),
    "utf8",
  );
  const forecastStart = guide.indexOf("aws ce get-cost-forecast");
  const forecastEnd = guide.indexOf("```", forecastStart);
  const forecastCommand = guide.slice(forecastStart, forecastEnd);
  assert.match(forecastCommand, /--granularity DAILY/);
  assert.doesNotMatch(forecastCommand, /--granularity MONTHLY/);
  assert.match(guide, /returned daily periods cover[\s\S]*?requested `Start`/);
  assert.match(guide, /would double-count/);
  assert.match(guide, /failureCodeCounts[\s\S]*?never usernames/);
});

test("management reply guidance keeps root and comment authors distinct", () => {
  const guide = fs.readFileSync(
    fileURLToPath(new URL("../sdk/LUMINE_ADMIN.md", import.meta.url)),
    "utf8",
  );
  assert.match(
    guide,
    /`subject\.author`[\s\S]*?selected comment's\s+`author`\s+owns\s+only\s+that\s+comment/,
  );
  assert.match(
    guide,
    /never call the root topic,[\s\S]*?project “yours”\s+unless\s+that\s+participant\s+is\s+also\s+its\s+canonical\s+author/,
  );
});

test("runtime-log workflow downloads verified private snapshots and closes only after post-clear review", async (t) => {
  const tmpDir = fs.mkdtempSync(
    path.join(testWorkRoot(), "lumine-runtime-log-workflow-"),
  );
  const outputBase = path.join(tmpDir, "operator-selected-output");
  const authFile = path.join(tmpDir, "auth.json");
  const reviewId = 77;
  const leaseToken = "11111111-1111-4111-8111-111111111111";
  const baselineBytes = Buffer.from("baseline error\n", "utf8");
  const postClearBytes = Buffer.alloc(0);
  const makeSnapshot = ({
    snapshotId,
    segmentId,
    sequence,
    phase,
    bytes,
    startOffset,
  }) => ({
    schemaVersion: 1,
    snapshotId,
    sequence,
    phase,
    capturedAt: 1_788_000_000 + sequence,
    segments: [
      {
        segmentId,
        fileName: "twinkle-api.err.log",
        stream: "error",
        startOffset,
        endOffsetExclusive: startOffset + bytes.length,
        byteLength: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        boundaryLost: false,
        boundaryLossReason: null,
        baselineTailOnly: false,
        previousBoundary: null,
        currentBoundary: {
          device: "1",
          inode: "2",
          size: startOffset + bytes.length,
        },
      },
    ],
    missingFiles: [],
    totalBytes: bytes.length,
  });
  const baseline = makeSnapshot({
    snapshotId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    segmentId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    sequence: 1,
    phase: "baseline",
    bytes: baselineBytes,
    startOffset: 0,
  });
  const postClear = makeSnapshot({
    snapshotId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    segmentId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    sequence: 2,
    phase: "post_clear",
    bytes: postClearBytes,
    startOffset: baselineBytes.length,
  });
  const bytesBySegment = new Map([
    [baseline.segments[0].segmentId, baselineBytes],
    [postClear.segments[0].segmentId, postClearBytes],
  ]);
  let latestSnapshot = baseline;
  let latestAcknowledged = false;
  let reviewStatus = "active";
  let clearCount = 0;
  let completeCalls = 0;
  const requests = [];
  const review = (includeToken = false) => ({
    id: reviewId,
    ownerHostId: "i-00000000000000002",
    ownerHostRole: "target",
    status: reviewStatus,
    startedAt: 1_788_000_000,
    expiresAt: 1_788_100_000,
    completedAt: reviewStatus === "completed" ? 1_788_000_100 : null,
    snapshotSequence: latestSnapshot.sequence,
    clearCount,
    lastClearedAt: clearCount ? 1_788_000_050 : null,
    latestSnapshot,
    latestSnapshotAcknowledged: latestAcknowledged,
    ...(includeToken ? { leaseToken } : {}),
  });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const body = await readRequestBody(req);
    requests.push({ method: req.method, path: url.pathname, body });
    res.setHeader("content-type", "application/json");
    const send = (value, statusCode = 200) => {
      res.statusCode = statusCode;
      res.end(JSON.stringify(value));
    };
    if (req.method === "GET" && url.pathname === "/cli/session") {
      send({
        userId: 7,
        username: "mikey",
        scopes: ["build:read", "build:write"],
      });
      return;
    }
    assert.equal(
      req.headers["x-lumine-admin-runtime-log-token"] || null,
      url.pathname === "/cli/admin/runtime-logs/hosts/target/reviews"
        ? null
        : leaseToken,
    );
    if (
      req.method === "POST" &&
      url.pathname === "/cli/admin/runtime-logs/hosts/target/reviews"
    ) {
      send({
        ok: true,
        status: "success",
        changed: true,
        data: { review: review(true), snapshot: baseline },
      });
      return;
    }
    if (
      req.method === "GET" &&
      url.pathname === `/cli/admin/runtime-logs/reviews/${reviewId}`
    ) {
      send({
        ok: true,
        status: "success",
        changed: false,
        data: { review: review() },
      });
      return;
    }
    const chunkMatch = url.pathname.match(
      /^\/cli\/admin\/runtime-logs\/reviews\/77\/snapshots\/([^/]+)\/segments\/([^/]+)$/,
    );
    if (req.method === "GET" && chunkMatch) {
      const bytes = bytesBySegment.get(chunkMatch[2]);
      assert.ok(bytes);
      const offset = Number(url.searchParams.get("offset") || 0);
      const limit = Number(url.searchParams.get("limit") || bytes.length);
      const chunk = bytes.subarray(offset, offset + limit);
      send({
        ok: true,
        status: "success",
        data: {
          chunk: {
            reviewId,
            snapshotId: chunkMatch[1],
            segmentId: chunkMatch[2],
            fileName: "twinkle-api.err.log",
            offset,
            byteLength: chunk.length,
            nextOffset: offset + chunk.length,
            exhausted: offset + chunk.length === bytes.length,
            contentBase64: chunk.toString("base64"),
            segmentByteLength: bytes.length,
            segmentSha256: createHash("sha256").update(bytes).digest("hex"),
          },
        },
      });
      return;
    }
    if (req.method === "POST" && url.pathname.endsWith("/acknowledge")) {
      assert.equal(body.receipts.length, 1);
      latestAcknowledged = true;
      send({
        ok: true,
        status: "success",
        changed: true,
        data: {
          review: review(),
          acknowledgedSnapshotId: latestSnapshot.snapshotId,
        },
      });
      return;
    }
    if (
      req.method === "POST" &&
      url.pathname === `/cli/admin/runtime-logs/reviews/${reviewId}/complete`
    ) {
      completeCalls += 1;
      assert.equal(body.reviewedSnapshotId, latestSnapshot.snapshotId);
      if (completeCalls === 1) {
        latestSnapshot = postClear;
        latestAcknowledged = false;
        clearCount = 1;
        send({
          ok: true,
          status: "success",
          changed: true,
          data: {
            completionStatus: "post_clear_review_required",
            reviewedSnapshotId: baseline.snapshotId,
            review: review(),
            snapshot: postClear,
            clear: {
              fileName: "twinkle-api.err.log",
              clearedBytes: baselineBytes.length,
            },
          },
        });
        return;
      }
      reviewStatus = "completed";
      send({
        ok: true,
        status: "success",
        changed: true,
        data: {
          completionStatus: "completed",
          reviewedSnapshotId: postClear.snapshotId,
          review: review(),
          snapshot: null,
          clear: null,
        },
      });
      return;
    }
    send({ error: { message: "not found" } }, 404);
  });
  t.after(() => {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const apiUrl = `http://127.0.0.1:${server.address().port}`;
  fs.writeFileSync(authFile, JSON.stringify({ token: "test-token", apiUrl }));
  const common = [
    "--api-url",
    apiUrl,
    "--auth-file",
    authFile,
    "--no-update-check",
    "--json",
  ];

  const started = await runCli([
    "admin",
    "runtime-logs",
    "start",
    "target",
    "--output-dir",
    outputBase,
    ...common,
  ]);
  assert.equal(started.code, 0, started.stderr);
  assert.doesNotMatch(started.stdout, new RegExp(leaseToken));
  const startResult = JSON.parse(started.stdout);
  const sessionPath = startResult.data.artifacts.reviewSessionPath;
  assert.equal(
    JSON.parse(fs.readFileSync(sessionPath, "utf8")).ownerHostId,
    "i-00000000000000002",
  );
  const sessionDirectory = path.dirname(sessionPath);
  assert.equal(path.dirname(sessionDirectory), path.resolve(outputBase));
  assert.equal(fs.statSync(sessionPath).mode & 0o777, 0o600);
  const baselineArtifact = startResult.data.artifacts.latestSnapshot;
  assert.equal(
    fs.readFileSync(baselineArtifact.artifacts[0].path, "utf8"),
    baselineBytes.toString("utf8"),
  );
  assert.equal(
    fs.statSync(baselineArtifact.artifacts[0].path).mode & 0o777,
    0o600,
  );

  const firstFinish = await runCli([
    "admin",
    "runtime-logs",
    "finish",
    "--review-session",
    sessionPath,
    "--reviewed",
    ...common,
  ]);
  assert.equal(firstFinish.code, 0, firstFinish.stderr);
  const firstFinishResult = JSON.parse(firstFinish.stdout);
  assert.equal(
    firstFinishResult.data.completionStatus,
    "post_clear_review_required",
  );
  // A non-terminal finish is not a success: the top-level status says so
  // even though this fake API still answers the older `success` envelope.
  assert.equal(firstFinishResult.status, "needs_review");
  assert.equal(firstFinishResult.ok, true);
  const secondFinish = await runCli([
    "admin",
    "runtime-logs",
    "finish",
    "--review-session",
    sessionPath,
    "--reviewed",
    ...common,
  ]);
  assert.equal(secondFinish.code, 0, secondFinish.stderr);
  const secondFinishResult = JSON.parse(secondFinish.stdout);
  assert.equal(secondFinishResult.data.completionStatus, "completed");
  assert.equal(secondFinishResult.status, "success");

  const replay = await runCli([
    "admin",
    "runtime-logs",
    "finish",
    "--review-session",
    sessionPath,
    "--reviewed",
    ...common,
  ]);
  assert.equal(replay.code, 0, replay.stderr);
  assert.equal(JSON.parse(replay.stdout).status, "already_done");
  assert.equal(completeCalls, 2);
  assert.equal(
    requests.some((request) => request.path === "/cli/admin/daily-runs/status"),
    false,
  );
});

async function createFixtureServer(
  t,
  {
    adminError = null,
    runStatusResponse = null,
    monthlyAiCostsResponse = null,
    monthlyMediaCostsResponse = null,
    correctionStatusResponse = null,
    commentSessionStatusResponse = null,
    botContextResponse = null,
  } = {},
) {
  const tmpDir = fs.mkdtempSync(path.join(testWorkRoot(), "lumine-admin-"));
  const authFile = path.join(tmpDir, "auth.json");
  const requests = [];
  const subjectResponse = {
    ok: true,
    status: "success",
    data: {
      subject: {
        id: 123,
        url: "https://www.twin-kle.com/subjects/123",
        author: { id: 4, username: "author" },
        effortLevel: 2,
        featured: { member: false, order: null },
        createdByAuthor: true,
        commentsIncluded: true,
        comments: [],
      },
    },
  };
  const server = http.createServer(async (req, res) => {
    const body = await readRequestBody(req);
    requests.push({
      method: req.method,
      url: req.url,
      body,
      runId: req.headers["x-lumine-admin-run-id"] || null,
      ...(req.headers["x-lumine-admin-comment-session-id"]
        ? {
            commentSessionId: req.headers["x-lumine-admin-comment-session-id"],
          }
        : {}),
      requestId: req.headers["x-lumine-idempotency-key"] || null,
    });
    res.setHeader("Content-Type", "application/json");
    if (req.method === "GET" && req.url === "/cli/session") {
      res.end(
        JSON.stringify({
          userId: 7,
          username: "mikey",
          scopes: ["build:read", "build:write"],
        }),
      );
      return;
    }
    if (
      adminError &&
      req.url.startsWith("/cli/admin/") &&
      req.url !== "/cli/admin/daily-runs/status"
    ) {
      res.statusCode = adminError.httpStatus;
      res.end(JSON.stringify(adminError.response));
      return;
    }
    if (req.method === "GET" && req.url === "/cli/admin/daily-runs/status") {
      res.end(
        JSON.stringify({
          ok: true,
          status: "success",
          data: {
            ...(runStatusResponse || {
              run: {
                id: 91,
                status: "active",
                identity: { key: "zero", userId: 10 },
                commentMode: "off",
              },
              lastRun: null,
            }),
          },
        }),
      );
      return;
    }
    if (
      req.method === "POST" &&
      req.url === "/cli/admin/bot-output/3797910/context" &&
      botContextResponse
    ) {
      res.end(JSON.stringify(botContextResponse));
      return;
    }
    if (
      req.method === "GET" &&
      req.url === "/cli/admin/comment-sessions/status" &&
      commentSessionStatusResponse
    ) {
      res.end(JSON.stringify(commentSessionStatusResponse));
      return;
    }
    if (
      req.method === "GET" &&
      req.url === "/cli/admin/corrections/status" &&
      correctionStatusResponse
    ) {
      res.end(JSON.stringify(correctionStatusResponse));
      return;
    }
    if (
      req.method === "GET" &&
      req.url === "/cli/admin/subjects/123?includeComments=true"
    ) {
      res.end(JSON.stringify(subjectResponse));
      return;
    }
    if (req.method === "PUT" && req.url === "/cli/admin/ai-email-policies") {
      const accountUserIds = [17640, 17727];
      res.end(
        JSON.stringify({
          ok: true,
          status: "success",
          changed: true,
          data: {
            policy: {
              normalizedEmail: body.email,
              mode: body.mode,
              exists: true,
            },
            accountUserIds,
            accountCount: accountUserIds.length,
            projection: {
              expectedIdentityType:
                body.mode === "separate_accounts"
                  ? "separate_verified_email"
                  : "verified_email",
              accountCount: accountUserIds.length,
              matchingAccountCount: accountUserIds.length,
              mismatchedAccountUserIds: [],
              converged: true,
            },
          },
        }),
      );
      return;
    }
    if (
      req.method === "GET" &&
      req.url === "/cli/admin/ai-costs/monthly" &&
      monthlyAiCostsResponse
    ) {
      res.end(JSON.stringify(monthlyAiCostsResponse));
      return;
    }
    if (
      req.method === "GET" &&
      req.url === "/cli/admin/media-costs/monthly" &&
      monthlyMediaCostsResponse
    ) {
      res.end(JSON.stringify(monthlyMediaCostsResponse));
      return;
    }
    if (req.url.startsWith("/cli/admin/")) {
      res.end(
        JSON.stringify({
          ok: true,
          status: "success",
          changed: true,
          data: {},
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
    subjectResponse,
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

async function runCli(args, { cwd = path.resolve(__dirname, ".."), env = process.env } = {}) {
  const child = spawn(process.execPath, [cliPath, ...args], {
    cwd,
    env,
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

test("newspaper verbs map to the delegated news routes", () => {
  const status = parseAdminOperation(parseArgs(["admin", "news"]));
  assert.equal(status.name, "news.status");
  assert.equal(status.method, "GET");
  assert.equal(status.path, "/cli/admin/news");
  assert.equal(status.mutates, false);

  const explicitStatus = parseAdminOperation(
    parseArgs(["admin", "news", "status"]),
  );
  assert.equal(explicitStatus.name, "news.status");
  assert.equal(explicitStatus.path, "/cli/admin/news");

  const print = parseAdminOperation(parseArgs(["admin", "news", "print"]));
  assert.equal(print.name, "news.print");
  assert.equal(print.method, "POST");
  assert.equal(print.path, "/cli/admin/news/print");
  assert.equal(print.mutates, true);

  assert.throws(
    () => parseAdminOperation(parseArgs(["admin", "news", "refresh"])),
    /lumine admin news \[status\] \| news print \| news claim/,
  );
});

test("newspaper edition read maps to the read-only edition route", () => {
  const today = parseAdminOperation(parseArgs(["admin", "news", "edition"]));
  assert.equal(today.name, "news.edition");
  assert.equal(today.method, "GET");
  assert.equal(today.path, "/cli/admin/news/edition");
  assert.equal(today.mutates, false);

  const dated = parseAdminOperation(
    parseArgs(["admin", "news", "edition", "--date", "2026-11-13"]),
  );
  assert.equal(dated.path, "/cli/admin/news/edition?date=2026-11-13");

  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "news", "edition", "--date", "yesterday"]),
      ),
    /--date must be YYYY-MM-DD/,
  );
  assert.doesNotThrow(() =>
    assertAdminOperationAllowedForRunScope({
      operation: today,
      runScope: "newspaper",
    }),
  );
});

test("Build discovery defaults to publication-window coverage and rejects legacy API responses", () => {
  const op = parseAdminOperation(parseArgs(["admin", "builds", "candidates"]));
  assert.equal(op.pagination.coverageMode, "since-run");
  assert.match(op.path, /sinceRun=true/);
  assert.throws(
    () =>
      assertBuildWindowResult({
        operation: op,
        result: { builds: [], cursor: null },
      }),
    { code: "LUMINE_ADMIN_BUILD_WINDOW_UNSUPPORTED" },
  );
  const result = {
    ok: true,
    data: {
      builds: [],
      pagination: {
        mode: "since-run",
        after: 100,
        snapshotTimeStamp: 200,
        snapshotMaxId: 20,
        nextCursor: null,
        hasMore: false,
        exhausted: true,
      },
    },
  };
  assert.doesNotThrow(() => assertBuildWindowResult({ operation: op, result }));
  assert.throws(() =>
    assertBuildWindowResult({
      operation: op,
      result: {
        ...result,
        data: {
          ...result.data,
          pagination: { ...result.data.pagination, after: null },
        },
      },
    }),
  );
  const legacy = parseAdminOperation(
    parseArgs(["admin", "builds", "candidates", "--include-legacy"]),
  );
  assert.equal(legacy.pagination.coverageMode, "legacy");
  const explicit = parseAdminOperation(
    parseArgs(["admin", "builds", "candidates", "--after", "2026-09-05"]),
  );
  assert.equal(explicit.pagination.coverageMode, "after");
  assert.throws(() =>
    parseAdminOperation(
      parseArgs([
        "admin",
        "builds",
        "candidates",
        "--after",
        "2026-09-05",
        "--include-legacy",
      ]),
    ),
  );
});

test("bot context requires a reason and an exact message, and cannot become a full review", () => {
  assert.equal(
    parseAdminOperation(
      parseArgs([
        "admin",
        "bot-output",
        "context",
        "3797910",
        "--reason",
        "Verify grading",
      ]),
    ).body.limit,
    20,
  );
  const op = parseAdminOperation(
    parseArgs([
      "admin",
      "bot-output",
      "context",
      "3797910",
      "--reason",
      "Verify grading",
      "--limit",
      "10",
    ]),
  );
  assert.equal(op.name, "bot.context");
  assert.equal(op.path, "/cli/admin/bot-output/3797910/context");
  assert.deepEqual(op.body, {
    reason: "Verify grading",
    cursor: undefined,
    limit: 10,
  });
  assert.throws(() =>
    parseAdminOperation(
      parseArgs(["admin", "bot-output", "context", "3797910"]),
    ),
  );
  for (const flag of ["--all", "--days"]) {
    assert.throws(() =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "bot-output",
          "context",
          "3797910",
          "--reason",
          "Verify",
          flag,
          "2",
        ]),
      ),
    );
  }
  assert.throws(() =>
    parseAdminOperation(
      parseArgs([
        "admin",
        "bot-output",
        "context",
        "3797910",
        "--reason",
        "Verify",
        "--limit",
        "41",
      ]),
    ),
  );
});

test("bot context reaches the audited endpoint without looking up or starting a daily run", async (t) => {
  const botContextResponse = {
    ok: true,
    status: "success",
    data: {
      anchor: { messageId: 3797910, content: "The reply under review" },
      messages: [{ messageId: 3797909, content: "1. 2" }],
      pagination: { nextCursor: null, exhausted: true },
    },
  };
  const fixture = await createFixtureServer(t, { botContextResponse });
  const result = await runCli([
    "admin",
    "bot-output",
    "context",
    "3797910",
    "--reason",
    "Check the option-index grading",
    "--json",
    ...fixture.cliArgs,
  ]);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).data, botContextResponse.data);
  assert.equal(
    fixture.requests.some((request) => request.url.includes("daily-runs")),
    false,
  );
  const request = fixture.requests.find((request) => request.method === "POST");
  assert.equal(request.url, "/cli/admin/bot-output/3797910/context");
  assert.deepEqual(request.body, {
    reason: "Check the option-index grading",
    limit: 20,
  });
  assert.equal(request.runId, null);
  assert.match(request.requestId, /^cli:/);
});

test("bot-output and composed bot chat map to the review and existing-DM routes", () => {
  assert.equal(
    parseAdminOperation(parseArgs(["admin", "bot-output"])).path,
    "/cli/admin/bot-output",
  );
  // Regression: the bare form once tripped "--days must be an integer"
  // because the empty default was validated as 0. It must send no days
  // parameter at all so the API applies its since-last-full-run window.
  const bare = parseAdminOperation(
    parseArgs(["admin", "bot-output", "--json"]),
  );
  assert.equal(bare.path, "/cli/admin/bot-output");
  assert.doesNotMatch(bare.path, /[?&]days=/);
  assert.equal(parseArgs(["admin", "bot-output", "--json"]).adminDays, "");
  const review = parseAdminOperation(
    parseArgs(["admin", "bot-output", "--days", "3"]),
  );
  assert.equal(review.name, "bot.output");
  assert.equal(review.method, "GET");
  assert.equal(review.path, "/cli/admin/bot-output?days=3");
  assert.equal(review.mutates, false);
  const continuedReview = parseAdminOperation(
    parseArgs(["admin", "bot-output", "--cursor", "next-page"]),
  );
  assert.equal(continuedReview.path, "/cli/admin/bot-output?cursor=next-page");
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "bot-output",
          "--days",
          "3",
          "--cursor",
          "next-page",
        ]),
      ),
    /without changing its --days window/,
  );
  assert.throws(
    () => parseAdminOperation(parseArgs(["admin", "bot-output", "extra"])),
    /Usage: lumine admin/,
  );
  assert.throws(
    () =>
      parseAdminOperation(parseArgs(["admin", "bot-output", "--days", "31"])),
    /--days must be an integer between 1 and 30/,
  );

  const messagePath = path.join(
    fs.mkdtempSync(path.join(testWorkRoot(), "lumine-admin-chat-")),
    "message.md",
  );
  fs.writeFileSync(messagePath, "I got that wrong. I'm sorry.");
  const announcementPath = path.join(
    fs.mkdtempSync(path.join(testWorkRoot(), "lumine-admin-announcement-")),
    "announcement.md",
  );
  fs.writeFileSync(announcementPath, "Lumine can now use Grok 4.6.");
  const announce = parseAdminOperation(
    parseArgs(["admin", "announcement", "post", "--file", announcementPath]),
  );
  assert.equal(announce.name, "announcement.post");
  assert.equal(announce.method, "POST");
  assert.equal(announce.path, "/cli/admin/announcements");
  assert.equal(announce.body.content, "Lumine can now use Grok 4.6.");
  assert.equal(announce.mutates, true);
  assert.throws(
    () => parseAdminOperation(parseArgs(["admin", "announcement", "post"])),
    /Pass composed text with --file/,
  );

  const send = parseAdminOperation(
    parseArgs(["admin", "chat", "send", "Hajun", "--identity", "ciel", "--file", messagePath]),
  );
  assert.equal(send.name, "chat.send");
  assert.equal(send.method, "POST");
  assert.equal(send.path, "/cli/admin/chat-messages");
  assert.equal(send.body.target, "Hajun");
  assert.equal(send.body.content, "I got that wrong. I'm sorry.");
  assert.equal(send.mutates, true);
});

test("newspaper claim and submit map to the editorial routes", () => {
  const claim = parseAdminOperation(parseArgs(["admin", "news", "claim"]));
  assert.equal(claim.name, "news.claim");
  assert.equal(claim.method, "POST");
  assert.equal(claim.path, "/cli/admin/news/claim");
  assert.equal(claim.mutates, true);

  const editorialPath = path.join(
    fs.mkdtempSync(path.join(testWorkRoot(), "lumine-news-")),
    "editorial.json",
  );
  fs.writeFileSync(
    editorialPath,
    JSON.stringify({
      mastheadHeadline: "Test Edition",
      lead: null,
      stories: [],
      editorsNote: "",
    }),
  );
  const submit = parseAdminOperation(
    parseArgs([
      "admin",
      "news",
      "submit",
      "--edition-id",
      "42",
      "--lease-token",
      "lease-abc",
      "--file",
      editorialPath,
      "--model",
      "Claude",
    ]),
  );
  assert.equal(submit.name, "news.submit");
  assert.equal(submit.path, "/cli/admin/news/submit");
  assert.equal(submit.body.editionId, 42);
  assert.equal(submit.body.leaseToken, "lease-abc");
  assert.equal(submit.body.model, "Claude");
  assert.equal(submit.body.editorial.mastheadHeadline, "Test Edition");

  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "news", "submit", "--edition-id", "42"]),
      ),
    /--lease-token/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "news",
          "submit",
          "--edition-id",
          "42",
          "--lease-token",
          "lease-abc",
        ]),
      ),
    /--file/,
  );
});

test("newspaper repair claims carry the target date", () => {
  const repair = parseAdminOperation(
    parseArgs(["admin", "news", "claim", "--date", "2026-08-05"]),
  );
  assert.equal(repair.name, "news.claim");
  assert.deepEqual(repair.body, { date: "2026-08-05" });

  const todayClaim = parseAdminOperation(parseArgs(["admin", "news", "claim"]));
  assert.deepEqual(todayClaim.body, {});

  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "news", "claim", "--date", "yesterday"]),
      ),
    /--date must be YYYY-MM-DD/,
  );
});

test("newspaper claim scaffolds preserve exact quote evidence before submit", () => {
  const claim = {
    editionId: 42,
    leaseToken: "lease-abc",
    maxSourceQuoteLength: 360,
    events: [
      {
        eventKey: "subject:1",
        section: "front",
        summary: "An exact passage from the author.",
      },
      {
        eventKey: "build:2",
        section: "notices",
        summary: "A new app was published.",
      },
    ],
  };
  const scaffold = createNewsEditorialScaffold(claim);
  assert.equal(scaffold.lead.eventKey, "subject:1");
  assert.equal(scaffold.lead.sourceQuote, "An exact passage from the author.");
  assert.equal(scaffold.stories[0].sourceQuote, "");
  scaffold.mastheadHeadline = "A Day of Making";
  scaffold.mastheadDeck = "Twinklers share an idea and a new app.";
  scaffold.editorsNote = "Good work becomes stronger when it is shared.";
  scaffold.lead.headline = "An Author Makes the Case";
  scaffold.lead.summary = "A member shared a clear argument.";
  scaffold.stories[0].headline = "A New App Opens";
  scaffold.stories[0].summary = "A builder published a new app.";
  assert.deepEqual(validateNewsEditorial({ claim, editorial: scaffold }), {
    valid: true,
    editionId: 42,
    citedEventCount: 2,
    coveredEventCount: 0,
    availableEventCount: 2,
  });
  scaffold.lead.sourceQuote = "a paraphrase";
  assert.throws(
    () => validateNewsEditorial({ claim, editorial: scaffold }),
    /exact contiguous claim-summary passage/,
  );

  const emptySummaryClaim = {
    ...claim,
    events: [{ ...claim.events[0], summary: "" }],
  };
  const emptySummaryEditorial = {
    ...scaffold,
    lead: { ...scaffold.lead, sourceQuote: "" },
    stories: [],
  };
  assert.equal(
    validateNewsEditorial({
      claim: emptySummaryClaim,
      editorial: emptySummaryEditorial,
    }).valid,
    true,
  );
});

test("newspaper validation and claim-based submission parse locally", () => {
  const dir = fs.mkdtempSync(path.join(testWorkRoot(), "lumine-news-claim-"));
  const claimPath = path.join(dir, "claim.json");
  const editorialPath = path.join(dir, "editorial.json");
  const claim = {
    editionId: 77,
    leaseToken: "lease-77",
    maxSourceQuoteLength: 360,
    events: [
      {
        eventKey: "subject:7",
        section: "front",
        summary: "Exact source text",
      },
    ],
  };
  const editorial = {
    mastheadHeadline: "The Test Daily",
    mastheadDeck: "One exact source.",
    lead: {
      eventKey: "subject:7",
      headline: "The Source Speaks",
      summary: "The subject anchors the edition.",
      sourceQuote: "Exact source text",
      coveredEventKeys: [],
    },
    stories: [],
    editorsNote: "Evidence comes first.",
  };
  fs.writeFileSync(claimPath, JSON.stringify({ schemaVersion: 1, claim }));
  fs.writeFileSync(editorialPath, JSON.stringify(editorial));

  const validate = parseAdminOperation(
    parseArgs([
      "admin",
      "news",
      "validate",
      "--claim",
      claimPath,
      "--file",
      editorialPath,
    ]),
  );
  assert.equal(validate.name, "news.validate");
  assert.equal(validate.local, true);

  const submit = parseAdminOperation(
    parseArgs([
      "admin",
      "news",
      "submit",
      "--claim",
      claimPath,
      "--file",
      editorialPath,
    ]),
  );
  assert.equal(submit.body.editionId, 77);
  assert.equal(submit.body.leaseToken, "lease-77");
});

test("batch skip files are canonicalized and deduplicated", () => {
  const dir = fs.mkdtempSync(path.join(testWorkRoot(), "lumine-skip-batch-"));
  const targetPath = path.join(dir, "targets.json");
  fs.writeFileSync(
    targetPath,
    JSON.stringify([
      "comment:12",
      { target: "dailyReflection:9", reason: "already covered" },
      "comment:12",
    ]),
  );
  assert.deepEqual(
    readBatchSkipTargets({
      filePath: targetPath,
      parseTarget: parseRecommendationTarget,
      defaultReason: "legacy queue cleanup",
    }),
    [
      {
        key: "comment:12",
        type: "comment",
        id: 12,
        reason: "legacy queue cleanup",
      },
      {
        key: "dailyReflection:9",
        type: "dailyReflection",
        id: 9,
        reason: "already covered",
      },
    ],
  );
});

test("automatic pagination checkpoints each canonical page and records coverage", async () => {
  const dir = fs.mkdtempSync(path.join(testWorkRoot(), "lumine-pagination-"));
  const checkpoint = path.join(dir, "checkpoint.json");
  const output = path.join(dir, "result.json");
  const calls = [];
  let recordedCoverage = null;
  const result = await runAutomaticPagination({
    options: {
      adminCheckpoint: checkpoint,
      adminResume: false,
      adminOutput: output,
    },
    operation: {
      name: "recommendations.list",
      path: "/cli/admin/recommendations?sinceRun=true",
      pagination: {
        collectionKey: "items",
        coverageQueue: "recommendations",
        coverageMode: "since-run",
        after: null,
        filters: {
          contentTypes: "comment",
          operatorView: "unviewed",
        },
      },
    },
    runId: 26,
    fetchPage: async (requestPath) => {
      calls.push(requestPath);
      return calls.length === 1
        ? {
            ok: true,
            status: "success",
            data: {
              items: [{ contentType: "comment", contentId: 1 }],
              clientFilter: {
                contentTypes: ["comment"],
                excludedItems: 3,
              },
              operatorViewFilter: {
                mode: "unviewed",
                excludedItems: 2,
                unknownStateItems: 1,
              },
              pagination: {
                nextCursor: "second",
                exhausted: false,
                scannedCount: 500,
                snapshotMaxId: 900,
                snapshotTimeStamp: 150,
                after: 100,
              },
            },
          }
        : {
            ok: true,
            status: "success",
            data: {
              items: [{ contentType: "comment", contentId: 2 }],
              clientFilter: {
                contentTypes: ["comment"],
                excludedItems: 4,
              },
              operatorViewFilter: {
                mode: "unviewed",
                excludedItems: 3,
                unknownStateItems: 4,
              },
              pagination: {
                nextCursor: null,
                exhausted: true,
                scannedCount: 25,
                snapshotMaxId: 900,
                snapshotTimeStamp: 150,
                after: 100,
              },
            },
          };
    },
    transformPage: (page) => page,
    recordCoverage: async (coverage) => {
      recordedCoverage = coverage;
    },
  });
  const materialized = await materializePaginatedResult(result);
  assert.deepEqual(
    materialized.data.items.map((item) => item.contentId),
    [1, 2],
  );
  assert.equal(result.data.scan.pages, 2);
  assert.equal(result.data.scan.scannedCount, 525);
  assert.equal(result.data.pagination.pageScannedCount, 25);
  assert.equal(Object.hasOwn(result.data.pagination, "scannedCount"), false);
  assert.equal(result.data.scan.outputPath, output);
  assert.equal(result.data.scan.filterSummariesComplete, true);
  assert.deepEqual(materialized.data.clientFilter, {
    contentTypes: ["comment"],
    excludedItems: 7,
  });
  assert.deepEqual(materialized.data.operatorViewFilter, {
    mode: "unviewed",
    excludedItems: 5,
    unknownStateItems: 5,
  });
  assert.equal(fs.statSync(output).mode & 0o777, 0o600);
  const savedCheckpoint = JSON.parse(fs.readFileSync(checkpoint, "utf8"));
  assert.equal(savedCheckpoint.exhausted, true);
  assert.equal(savedCheckpoint.candidateCount, 2);
  assert.equal(Object.hasOwn(savedCheckpoint, "items"), false);
  assert.ok(fs.statSync(savedCheckpoint.spoolPath).isFile());
  assert.equal(
    JSON.parse(fs.readFileSync(output, "utf8")).data.items.length,
    2,
  );
  assert.deepEqual(recordedCoverage, {
    queue: "recommendations",
    mode: "since-run",
    after: 100,
    pages: 2,
    scannedCount: 525,
    candidateCount: 2,
    snapshotMaxId: 900,
    snapshotTimeStamp: 150,
    exhausted: true,
    filters: {
      contentTypes: "comment",
      operatorView: "unviewed",
    },
  });
});

test("automatic pagination aborts in-flight work and resumes from its last confirmed page", async () => {
  const dir = fs.mkdtempSync(
    path.join(testWorkRoot(), "lumine-pagination-interrupt-"),
  );
  const checkpoint = path.join(dir, "checkpoint.json");
  const signalSource = new EventEmitter();
  const operation = {
    name: "subjects.candidates",
    path: "/cli/admin/subjects?sinceRun=true",
    pagination: {
      collectionKey: "subjects",
      coverageQueue: "subjects",
      coverageMode: "since-run",
      after: null,
      filters: {},
    },
  };
  let calls = 0;
  let coverageCalled = false;
  try {
    await assert.rejects(
      () =>
        runAutomaticPagination({
          options: {
            adminCheckpoint: checkpoint,
            adminResume: false,
            adminOutput: "",
          },
          operation,
          runId: 88,
          signalSource,
          fetchPage: async (_requestPath, signal) => {
            calls += 1;
            if (calls === 1) {
              return {
                ok: true,
                status: "success",
                data: {
                  subjects: [{ id: 1 }],
                  pagination: {
                    nextCursor: "page-two",
                    exhausted: false,
                    scannedCount: 1,
                    snapshotMaxId: 20,
                    snapshotTimeStamp: 200,
                    after: 100,
                  },
                },
              };
            }
            return new Promise((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason), {
                once: true,
              });
              setImmediate(() => signalSource.emit("SIGINT"));
            });
          },
          transformPage: (page) => page,
          recordCoverage: async () => {
            coverageCalled = true;
          },
        }),
      (error) => {
        assert.equal(error.code, "LUMINE_ADMIN_SCAN_CANCELLED");
        assert.equal(error.data.error.details.signal, "SIGINT");
        assert.equal(error.data.error.details.checkpointPath, checkpoint);
        return true;
      },
    );
    assert.equal(coverageCalled, false);
    assert.equal(fs.existsSync(`${checkpoint}.lock`), false);
    const saved = JSON.parse(fs.readFileSync(checkpoint, "utf8"));
    assert.equal(saved.pages, 1);
    assert.equal(saved.nextCursor, "page-two");
    assert.equal(saved.candidateCount, 1);

    const resumed = await runAutomaticPagination({
      options: {
        adminCheckpoint: checkpoint,
        adminResume: true,
        adminOutput: "",
      },
      operation,
      runId: 88,
      signalSource: new EventEmitter(),
      fetchPage: async (requestPath) => {
        assert.match(requestPath, /cursor=page-two/);
        return {
          ok: true,
          status: "success",
          data: {
            subjects: [{ id: 2 }],
            pagination: {
              nextCursor: null,
              exhausted: true,
              scannedCount: 1,
              snapshotMaxId: 20,
              snapshotTimeStamp: 200,
              after: 100,
            },
          },
        };
      },
      transformPage: (page) => page,
      recordCoverage: async () => undefined,
    });
    const materialized = await materializePaginatedResult(resumed);
    assert.deepEqual(
      materialized.data.subjects.map((subject) => subject.id),
      [1, 2],
    );
    assert.equal(resumed.data.scan.resumed, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("automatic pagination keeps checkpoint and result paths distinct", async () => {
  const output = path.join(
    testWorkRoot(),
    `lumine-pagination-collision-${process.pid}-${Date.now()}.json`,
  );
  await assert.rejects(
    () =>
      runAutomaticPagination({
        options: {
          adminCheckpoint: output,
          adminResume: false,
          adminOutput: output,
        },
        operation: {
          name: "subjects.candidates",
          path: "/cli/admin/subjects",
          pagination: {
            collectionKey: "subjects",
            coverageQueue: "subjects",
            coverageMode: "all",
            after: null,
            filters: {},
          },
        },
        runId: 27,
        fetchPage: async () => {
          throw new Error("path collisions must fail before fetching");
        },
        transformPage: (page) => page,
      }),
    /checkpoint and result output must use different files/,
  );
  assert.equal(fs.existsSync(output), false);
});

test("automatic pagination keys default checkpoints to the exact request", async () => {
  const runId = Date.now();
  const makeOperation = (subjectId) => ({
    name: "subject.comments",
    path: `/cli/admin/subjects/${subjectId}/comments?limit=50`,
    pagination: {
      collectionKey: "comments",
      filters: { subjectId },
    },
  });
  const scan = async (subjectId) =>
    runAutomaticPagination({
      options: {
        adminCheckpoint: "",
        adminResume: false,
        adminOutput: "",
      },
      operation: makeOperation(subjectId),
      runId,
      fetchPage: async () => ({
        ok: true,
        status: "success",
        data: {
          comments: [],
          pagination: {
            nextCursor: null,
            exhausted: true,
            scannedCount: 0,
            snapshotMaxId: 1,
            snapshotTimeStamp: null,
            after: null,
          },
        },
      }),
      transformPage: (page) => page,
    });
  const first = await scan(101);
  const second = await scan(202);
  const paths = [first, second].map(
    (result) => result.data.scan.checkpointPath,
  );
  try {
    assert.notEqual(paths[0], paths[1]);
    assert.match(
      path.basename(paths[0]),
      /subject\.comments-[a-f0-9]{64}\.json$/,
    );
    assert.match(
      path.basename(paths[1]),
      /subject\.comments-[a-f0-9]{64}\.json$/,
    );
  } finally {
    for (const result of [first, second]) {
      fs.rmSync(result.data.scan.checkpointPath, { force: true });
      fs.rmSync(result.data.scan.candidateStorage.path, { force: true });
      fs.rmSync(`${result.data.scan.checkpointPath}.lock`, { force: true });
    }
  }
});

test("automatic Build checkpoints include the result Site URL", async () => {
  const runId = Date.now() + 1;
  const operation = {
    name: "builds.candidates",
    path: "/cli/admin/builds/candidates?limit=50",
    pagination: {
      collectionKey: "builds",
      filters: {},
    },
  };
  const scan = async (siteUrl) =>
    runAutomaticPagination({
      options: {
        adminCheckpoint: "",
        adminResume: false,
        adminOutput: "",
        siteUrl,
      },
      operation,
      runId,
      fetchPage: async () => ({
        ok: true,
        status: "success",
        data: {
          builds: [],
          pagination: {
            nextCursor: null,
            exhausted: true,
            scannedCount: 0,
            snapshotMaxId: 1,
            snapshotTimeStamp: null,
            after: null,
          },
        },
      }),
      transformPage: (page) => page,
    });
  const first = await scan("https://www.twin-kle.com");
  const second = await scan("https://staging.twin-kle.com");
  try {
    assert.notEqual(
      first.data.scan.checkpointPath,
      second.data.scan.checkpointPath,
    );
  } finally {
    for (const result of [first, second]) {
      fs.rmSync(result.data.scan.checkpointPath, { force: true });
      fs.rmSync(result.data.scan.candidateStorage.path, { force: true });
    }
  }
});

test("automatic pagination resumes a legacy default checkpoint path", async () => {
  const runId = Date.now() + 1;
  const operation = {
    name: "subjects.candidates",
    path: "/cli/admin/subjects?limit=50",
    pagination: {
      collectionKey: "subjects",
      filters: {},
    },
  };
  const legacyCheckpoint = path.join(
    adminWorkDirectory(),
    `lumine-admin-run-${runId}-subjects.candidates.json`,
  );
  const initial = await runAutomaticPagination({
    options: {
      adminCheckpoint: legacyCheckpoint,
      adminResume: false,
      adminOutput: "",
    },
    operation,
    runId,
    fetchPage: async () => ({
      ok: true,
      status: "success",
      data: {
        subjects: [{ id: 1 }],
        pagination: {
          nextCursor: null,
          exhausted: true,
          scannedCount: 1,
          snapshotMaxId: 1,
          snapshotTimeStamp: null,
          after: null,
        },
      },
    }),
    transformPage: (page) => page,
  });
  try {
    const resumed = await runAutomaticPagination({
      options: {
        adminCheckpoint: "",
        adminResume: true,
        adminOutput: "",
      },
      operation,
      runId,
      fetchPage: async () => assert.fail("an exhausted scan must not refetch"),
      transformPage: (page) => page,
    });
    assert.equal(resumed.data.scan.checkpointPath, legacyCheckpoint);
    assert.equal(resumed.data.scan.resumed, true);
  } finally {
    fs.rmSync(legacyCheckpoint, { force: true });
    fs.rmSync(initial.data.scan.candidateStorage.path, { force: true });
    fs.rmSync(`${legacyCheckpoint}.lock`, { force: true });
  }
});

test("automatic pagination exclusively locks a shared checkpoint", async () => {
  const dir = fs.mkdtempSync(
    path.join(testWorkRoot(), "lumine-pagination-lock-"),
  );
  const checkpoint = path.join(dir, "checkpoint.json");
  let enterFetch;
  let releaseFetch;
  const fetching = new Promise((resolve) => {
    enterFetch = resolve;
  });
  const blocked = new Promise((resolve) => {
    releaseFetch = resolve;
  });
  const operation = {
    name: "subjects.candidates",
    path: "/cli/admin/subjects?limit=50",
    pagination: {
      collectionKey: "subjects",
      filters: {},
    },
  };
  const args = {
    options: {
      adminCheckpoint: checkpoint,
      adminResume: false,
      adminOutput: "",
    },
    operation,
    runId: 91,
    transformPage: (page) => page,
  };
  const first = runAutomaticPagination({
    ...args,
    fetchPage: async () => {
      enterFetch();
      await blocked;
      return {
        ok: true,
        status: "success",
        data: {
          subjects: [],
          pagination: {
            nextCursor: null,
            exhausted: true,
            scannedCount: 0,
            snapshotMaxId: 1,
            snapshotTimeStamp: null,
            after: null,
          },
        },
      };
    },
  });
  let result;
  try {
    await fetching;
    await assert.rejects(
      () =>
        runAutomaticPagination({
          ...args,
          fetchPage: async () => assert.fail("the locked scan must not fetch"),
        }),
      /owns checkpoint/,
    );
    releaseFetch();
    result = await first;
    assert.equal(fs.existsSync(`${checkpoint}.lock`), false);
  } finally {
    releaseFetch();
    await first.catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(result.data.pagination.exhausted, true);
});

test("automatic pagination recovers a lock owned by a dead process", async () => {
  const dir = fs.mkdtempSync(
    path.join(testWorkRoot(), "lumine-pagination-dead-lock-"),
  );
  const checkpoint = path.join(dir, "checkpoint.json");
  fs.writeFileSync(
    `${checkpoint}.lock`,
    `${JSON.stringify({
      kind: "admin-pagination-lock",
      pid: 2_147_483_647,
      token: "00000000-0000-4000-8000-000000000000",
      operationFingerprint: "0".repeat(64),
      createdAt: new Date(0).toISOString(),
    })}\n`,
    { mode: 0o600 },
  );
  try {
    const result = await runAutomaticPagination({
      options: {
        adminCheckpoint: checkpoint,
        adminResume: false,
        adminOutput: "",
      },
      operation: {
        name: "subjects.candidates",
        path: "/cli/admin/subjects?limit=50",
        pagination: {
          collectionKey: "subjects",
          filters: {},
        },
      },
      runId: 92,
      fetchPage: async () => ({
        ok: true,
        status: "success",
        data: {
          subjects: [],
          pagination: {
            nextCursor: null,
            exhausted: true,
            scannedCount: 0,
            snapshotMaxId: 1,
            snapshotTimeStamp: null,
            after: null,
          },
        },
      }),
      transformPage: (page) => page,
    });
    assert.equal(result.data.pagination.exhausted, true);
    assert.equal(fs.existsSync(`${checkpoint}.lock`), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("automatic pagination leaves malformed checkpoint locks untouched", async () => {
  const dir = fs.mkdtempSync(
    path.join(testWorkRoot(), "lumine-pagination-bad-lock-"),
  );
  const checkpoint = path.join(dir, "checkpoint.json");
  const lockPath = `${checkpoint}.lock`;
  fs.writeFileSync(lockPath, "not a Lumine lock\n", { mode: 0o600 });
  try {
    await assert.rejects(
      () =>
        runAutomaticPagination({
          options: {
            adminCheckpoint: checkpoint,
            adminResume: false,
            adminOutput: "",
          },
          operation: {
            name: "subjects.candidates",
            path: "/cli/admin/subjects?limit=50",
            pagination: {
              collectionKey: "subjects",
              filters: {},
            },
          },
          runId: 93,
          fetchPage: async () => assert.fail("a locked scan must not fetch"),
          transformPage: (page) => page,
        }),
      /owns checkpoint/,
    );
    assert.equal(fs.readFileSync(lockPath, "utf8"), "not a Lumine lock\n");
    assert.equal(fs.existsSync(`${lockPath}.reclaim`), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("automatic pagination never overwrites its resumed candidate spool", async () => {
  const dir = fs.mkdtempSync(
    path.join(testWorkRoot(), "lumine-pagination-spool-collision-"),
  );
  try {
    const checkpoint = path.join(dir, "checkpoint.json");
    const operation = {
      name: "subjects.candidates",
      path: "/cli/admin/subjects",
      pagination: {
        collectionKey: "subjects",
        coverageQueue: "subjects",
        coverageMode: "all",
        after: null,
        filters: {},
      },
    };
    await runAutomaticPagination({
      options: {
        adminCheckpoint: checkpoint,
        adminResume: false,
        adminOutput: "",
      },
      operation,
      runId: 27,
      fetchPage: async () => ({
        ok: true,
        status: "success",
        data: {
          subjects: [{ id: 1 }],
          pagination: {
            nextCursor: null,
            exhausted: true,
            scannedCount: 1,
            snapshotMaxId: 1,
            snapshotTimeStamp: 150,
            after: null,
          },
        },
      }),
      transformPage: (page) => page,
    });
    const saved = JSON.parse(fs.readFileSync(checkpoint, "utf8"));
    const confirmedSpool = fs.readFileSync(saved.spoolPath, "utf8");

    await assert.rejects(
      () =>
        runAutomaticPagination({
          options: {
            adminCheckpoint: checkpoint,
            adminResume: true,
            adminOutput: saved.spoolPath,
          },
          operation,
          runId: 27,
          fetchPage: async () => {
            throw new Error("an exhausted resume must not fetch another page");
          },
          transformPage: (page) => page,
        }),
      /candidate spool and result output must use different files/,
    );
    assert.equal(fs.readFileSync(saved.spoolPath, "utf8"), confirmedSpool);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a fresh scan replaces only its checkpoint-owned candidate spool", async () => {
  const dir = fs.mkdtempSync(
    path.join(testWorkRoot(), "lumine-pagination-replace-"),
  );
  const checkpoint = path.join(dir, "checkpoint.json");
  const operation = {
    name: "subjects.candidates",
    path: "/cli/admin/subjects",
    pagination: {
      collectionKey: "subjects",
      coverageQueue: "subjects",
      coverageMode: "all",
      after: null,
      filters: {},
    },
  };
  const scan = (id) =>
    runAutomaticPagination({
      options: {
        adminCheckpoint: checkpoint,
        adminResume: false,
        adminOutput: "",
      },
      operation,
      runId: 28,
      fetchPage: async () => ({
        ok: true,
        status: "success",
        data: {
          subjects: [{ id }],
          pagination: {
            nextCursor: null,
            exhausted: true,
            scannedCount: 1,
            snapshotMaxId: id,
            snapshotTimeStamp: 150,
            after: null,
          },
        },
      }),
      transformPage: (page) => page,
    });

  await scan(1);
  const firstSpool = JSON.parse(fs.readFileSync(checkpoint, "utf8")).spoolPath;
  assert.ok(fs.existsSync(firstSpool));
  const second = await scan(2);
  const secondSpool = getPaginatedResultStorage(second).spoolPath;
  assert.notEqual(secondSpool, firstSpool);
  assert.equal(fs.existsSync(firstSpool), false);
  assert.equal(fs.existsSync(secondSpool), true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("JSON automatic scans report bounded progress without touching result output", async () => {
  const dir = fs.mkdtempSync(
    path.join(testWorkRoot(), "lumine-pagination-progress-"),
  );
  const checkpoint = path.join(dir, "checkpoint.json");
  const progress = [];
  let pageNumber = 0;
  const result = await runAutomaticPagination({
    options: {
      adminCheckpoint: checkpoint,
      adminResume: false,
      adminOutput: "",
      json: true,
    },
    operation: {
      name: "subjects.candidates",
      path: "/cli/admin/subjects",
      pagination: {
        collectionKey: "subjects",
        coverageQueue: "subjects",
        coverageMode: "all",
        after: null,
        filters: {},
      },
    },
    runId: 27,
    fetchPage: async () => {
      pageNumber += 1;
      const exhausted = pageNumber === 12;
      return {
        ok: true,
        status: "success",
        data: {
          subjects: [{ id: pageNumber }],
          pagination: {
            nextCursor: exhausted ? null : `page-${pageNumber + 1}`,
            exhausted,
            scannedCount: 25,
            snapshotMaxId: 900,
            snapshotTimeStamp: 150,
            after: null,
          },
        },
      };
    },
    transformPage: (page) => page,
    reportProgress: (message) => progress.push(message),
  });
  const materialized = await materializePaginatedResult(result);
  assert.equal(materialized.data.subjects.length, 12);
  assert.equal(progress.length, 4);
  assert.match(progress[0], /starting canonical scan/);
  assert.match(progress[1], /1 page\(s\).*continuing/);
  assert.match(progress[2], /10 page\(s\).*250 row\(s\) scanned/);
  assert.match(progress[3], /12 page\(s\).*canonical snapshot exhausted/);
  assert.equal(
    progress.some((line) => line.includes('"ok"')),
    false,
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

test("automatic pagination resumes only after the last confirmed page", async () => {
  const dir = fs.mkdtempSync(
    path.join(testWorkRoot(), "lumine-pagination-resume-"),
  );
  const checkpoint = path.join(dir, "checkpoint.json");
  const operation = {
    name: "recommendations.list",
    path: "/cli/admin/recommendations?sinceRun=true",
    pagination: {
      collectionKey: "items",
      coverageQueue: "recommendations",
      coverageMode: "since-run",
      after: null,
      filters: {},
    },
  };
  let initialCalls = 0;
  await assert.rejects(
    () =>
      runAutomaticPagination({
        options: {
          adminCheckpoint: checkpoint,
          adminResume: false,
          adminOutput: "",
        },
        operation,
        runId: 31,
        fetchPage: async () => {
          initialCalls += 1;
          if (initialCalls > 1) throw new Error("temporary transport failure");
          return {
            ok: true,
            status: "success",
            data: {
              items: [{ contentType: "comment", contentId: 1 }],
              pagination: {
                nextCursor: "confirmed-second-page",
                exhausted: false,
                scannedCount: 500,
                snapshotMaxId: 700,
                snapshotTimeStamp: 250,
                after: 200,
              },
            },
          };
        },
        transformPage: (page) => page,
      }),
    /temporary transport failure/,
  );
  assert.equal(initialCalls, 2);

  await assert.rejects(
    () =>
      runAutomaticPagination({
        options: {
          adminCheckpoint: checkpoint,
          adminResume: true,
          adminOutput: "",
        },
        operation: {
          ...operation,
          pagination: {
            ...operation.pagination,
            filters: { operatorView: "viewed" },
          },
        },
        runId: 31,
        fetchPage: async () => {
          throw new Error("a mismatched checkpoint must fail before fetching");
        },
        transformPage: (page) => page,
      }),
    /does not belong to this run and exact listing request/,
  );

  // A process may die after fsyncing a page but before atomically advancing
  // the checkpoint. Resume must discard that unconfirmed tail before fetching
  // from the last confirmed cursor.
  const confirmedCheckpoint = JSON.parse(fs.readFileSync(checkpoint, "utf8"));
  fs.appendFileSync(
    confirmedCheckpoint.spoolPath,
    `${JSON.stringify({ contentType: "comment", contentId: 999 })}\n`,
  );

  const resumedPaths = [];
  const resumed = await runAutomaticPagination({
    options: {
      adminCheckpoint: checkpoint,
      adminResume: true,
      adminOutput: "",
    },
    operation,
    runId: 31,
    fetchPage: async (requestPath) => {
      resumedPaths.push(requestPath);
      return {
        ok: true,
        status: "success",
        data: {
          items: [{ contentType: "comment", contentId: 2 }],
          pagination: {
            nextCursor: null,
            exhausted: true,
            scannedCount: 20,
            snapshotMaxId: 700,
            snapshotTimeStamp: 250,
            after: 200,
          },
        },
      };
    },
    transformPage: (page) => page,
  });
  assert.match(resumedPaths[0], /cursor=confirmed-second-page/);
  const materialized = await materializePaginatedResult(resumed);
  assert.deepEqual(
    materialized.data.items.map((item) => item.contentId),
    [1, 2],
  );
  assert.equal(resumed.data.scan.resumed, true);
});

test("automatic pagination migrates confirmed v2 item checkpoints without rescanning", async () => {
  const dir = fs.mkdtempSync(
    path.join(testWorkRoot(), "lumine-pagination-v2-resume-"),
  );
  const checkpoint = path.join(dir, "checkpoint.json");
  const operation = {
    name: "recommendations.list",
    // Old since-run checkpoints intentionally fail closed after the reporting
    // cap fix. Exercise migration of an unchanged, explicitly bounded request.
    path: "/cli/admin/recommendations?after=200",
    pagination: {
      collectionKey: "items",
      coverageQueue: "recommendations",
      coverageMode: "after",
      after: 200,
      filters: {},
    },
  };
  fs.writeFileSync(
    checkpoint,
    JSON.stringify({
      schemaVersion: 2,
      kind: "admin-pagination",
      operationFingerprint: legacyPaginationFingerprint({
        runId: 32,
        operation,
      }),
      runId: 32,
      operationName: operation.name,
      nextCursor: "legacy-confirmed-page-2",
      exhausted: false,
      pages: 1,
      scannedCount: 500,
      snapshotMaxId: 700,
      snapshotTimeStamp: 250,
      after: 200,
      boundariesConfirmed: true,
      items: [{ contentType: "comment", contentId: 1 }],
    }),
    { mode: 0o600 },
  );

  const fetchedPaths = [];
  const resumed = await runAutomaticPagination({
    options: {
      adminCheckpoint: checkpoint,
      adminResume: true,
      adminOutput: "",
    },
    operation,
    runId: 32,
    fetchPage: async (requestPath) => {
      fetchedPaths.push(requestPath);
      return {
        ok: true,
        status: "success",
        data: {
          items: [{ contentType: "comment", contentId: 2 }],
          pagination: {
            nextCursor: null,
            exhausted: true,
            scannedCount: 20,
            snapshotMaxId: 700,
            snapshotTimeStamp: 250,
            after: 200,
          },
        },
      };
    },
    transformPage: (page) => page,
  });

  assert.match(fetchedPaths[0], /cursor=legacy-confirmed-page-2/);
  const materialized = await materializePaginatedResult(resumed);
  assert.deepEqual(
    materialized.data.items.map((item) => item.contentId),
    [1, 2],
  );
  assert.equal(resumed.data.scan.filterSummariesComplete, false);
  assert.equal(Object.hasOwn(materialized.data, "clientFilter"), false);
  assert.equal(Object.hasOwn(materialized.data, "operatorViewFilter"), false);
  const migrated = JSON.parse(fs.readFileSync(checkpoint, "utf8"));
  assert.equal(migrated.schemaVersion, 3);
  assert.equal(migrated.candidateCount, 2);
  assert.equal(Object.hasOwn(migrated, "items"), false);
  assert.ok(fs.statSync(migrated.spoolPath).isFile());
  fs.rmSync(dir, { recursive: true, force: true });
});

test("automatic pagination requires explicit exhaustion and stable snapshot boundaries", async () => {
  const dir = fs.mkdtempSync(
    path.join(testWorkRoot(), "lumine-pagination-proof-"),
  );
  const baseOperation = {
    name: "recommendations.list",
    path: "/cli/admin/recommendations?sinceRun=true",
    pagination: {
      collectionKey: "items",
      coverageQueue: "recommendations",
      coverageMode: "since-run",
      after: null,
      filters: {},
    },
  };

  await assert.rejects(
    () =>
      runAutomaticPagination({
        options: {
          adminCheckpoint: path.join(dir, "missing-exhaustion.json"),
          adminResume: false,
          adminOutput: "",
        },
        operation: baseOperation,
        runId: 41,
        fetchPage: async () => ({
          ok: true,
          data: { items: [], pagination: { nextCursor: null } },
        }),
        transformPage: (page) => page,
      }),
    /explicitly confirm whether the canonical snapshot is exhausted/,
  );

  let pageNumber = 0;
  await assert.rejects(
    () =>
      runAutomaticPagination({
        options: {
          adminCheckpoint: path.join(dir, "snapshot-drift.json"),
          adminResume: false,
          adminOutput: "",
        },
        operation: baseOperation,
        runId: 42,
        fetchPage: async () => {
          pageNumber += 1;
          return {
            ok: true,
            data: {
              items: [],
              pagination: {
                nextCursor: pageNumber === 1 ? "page-2" : null,
                exhausted: pageNumber > 1,
                scannedCount: 0,
                snapshotMaxId: pageNumber === 1 ? 90 : 91,
                snapshotTimeStamp: 200,
                after: 100,
              },
            },
          };
        },
        transformPage: (page) => page,
      }),
    /changed snapshotMaxId while paging one canonical snapshot/,
  );
});

test("automatic pagination keeps its checkpoint bounded beyond the former 64 MB ceiling", async () => {
  const dir = fs.mkdtempSync(
    path.join(testWorkRoot(), "lumine-pagination-bounded-"),
  );
  try {
    const checkpoint = path.join(dir, "checkpoint.json");
    const totalCandidates = 22_851;
    const pageSize = 500;
    const largeField = "x".repeat(3_000);
    let emitted = 0;
    let pageNumber = 0;
    const result = await runAutomaticPagination({
      options: {
        adminCheckpoint: checkpoint,
        adminResume: false,
        adminOutput: "",
      },
      operation: {
        name: "subjects.candidates",
        path: "/cli/admin/subjects?effort=unassigned",
        pagination: {
          collectionKey: "subjects",
          coverageQueue: "subjects",
          coverageMode: "all",
          after: null,
          filters: { effort: "unassigned" },
        },
      },
      runId: 43,
      fetchPage: async () => {
        pageNumber += 1;
        const count = Math.min(pageSize, totalCandidates - emitted);
        const subjects = Array.from({ length: count }, (_value, index) => ({
          id: emitted + index + 1,
          title: largeField,
        }));
        emitted += count;
        const exhausted = emitted === totalCandidates;
        return {
          ok: true,
          status: "success",
          data: {
            subjects,
            pagination: {
              nextCursor: exhausted ? null : `page-${pageNumber + 1}`,
              exhausted,
              scannedCount: count,
              snapshotMaxId: totalCandidates,
              snapshotTimeStamp: 500,
              after: null,
            },
          },
        };
      },
      transformPage: (page) => page,
    });

    const storage = getPaginatedResultStorage(result);
    assert.ok(storage);
    assert.equal(storage.candidateCount, totalCandidates);
    assert.ok(storage.spoolBytes > 64 * 1024 * 1024);
    assert.equal(result.data.scan.candidateCount, totalCandidates);
    assert.equal(Object.hasOwn(result.data, "subjects"), false);
    const saved = JSON.parse(fs.readFileSync(checkpoint, "utf8"));
    assert.equal(saved.candidateCount, totalCandidates);
    assert.equal(Object.hasOwn(saved, "items"), false);
    assert.ok(fs.statSync(checkpoint).size < 16 * 1024);
    assert.equal(fs.statSync(saved.spoolPath).size, saved.spoolBytes);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("admin JSON readers support purpose-specific bounded file caps", () => {
  const dir = fs.mkdtempSync(
    path.join(testWorkRoot(), "lumine-large-checkpoint-"),
  );
  const checkpoint = path.join(dir, "checkpoint.json");
  const payload = "x".repeat(2 * 1024 * 1024 + 1);
  fs.writeFileSync(checkpoint, JSON.stringify({ payload }));

  assert.throws(
    () => readAdminJsonFile(checkpoint, "the ordinary JSON input"),
    /under 2 MB/,
  );
  assert.equal(
    readAdminJsonFile(checkpoint, "the pagination checkpoint", {
      maxBytes: 4 * 1024 * 1024,
    }).payload.length,
    payload.length,
  );
});

test("admin JSON writes clean exclusive randomized staging files on failure", () => {
  const dir = fs.mkdtempSync(path.join(testWorkRoot(), "lumine-json-write-"));
  const output = path.join(dir, "occupied");
  fs.mkdirSync(output);

  assert.throws(() => writeAdminJsonFile(output, { secret: true }));
  assert.deepEqual(
    fs.readdirSync(dir).filter((name) => name.startsWith("occupied.tmp-")),
    [],
  );

  const source = fs.readFileSync(
    path.resolve(__dirname, "../lib/admin-news.js"),
    "utf8",
  );
  assert.match(source, /randomUUID\(\)/);
  assert.match(source, /flag: "wx"/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("managed Build review receipts bind comments to one confirmed artifact", () => {
  const dir = fs.mkdtempSync(path.join(testWorkRoot(), "lumine-build-review-"));
  const receiptPath = path.join(dir, "review.json");
  const screenshotPath = path.join(dir, "runtime.png");
  fs.writeFileSync(screenshotPath, "confirmed screenshot evidence");
  fs.writeFileSync(
    receiptPath,
    JSON.stringify({
      schemaVersion: 2,
      status: "confirmed",
      reviewMethod: "runtime",
      buildId: 884,
      publishedArtifactVersionId: 4512,
      versionAfterReview: 4512,
      versionStable: true,
      browser: { runtimeReadiness: { ready: true } },
      screenshot: {
        path: screenshotPath,
        bytes: fs.statSync(screenshotPath).size,
      },
    }),
  );
  assert.equal(parseBuildReviewReceipt(receiptPath).buildId, 884);
  const commentPath = path.join(dir, "comment.md");
  const contextPath = path.join(dir, "context.json");
  fs.writeFileSync(commentPath, "The navigation felt clear and deliberate.");
  fs.writeFileSync(
    contextPath,
    JSON.stringify({
      understanding:
        "The published runtime opens on a navigation screen with three clearly labeled destinations.",
    }),
  );
  const operation = parseAdminOperation(
    parseArgs([
      "admin",
      "comment",
      "draft",
      "build:884",
      "--file",
      commentPath,
      "--review-receipt",
      receiptPath,
      "--review-context",
      contextPath,
    ]),
  );
  assert.equal(operation.body.reviewedBuildVersionId, 4512);
  assert.equal(operation.body.buildReviewMethod, "runtime");
  assert.equal(
    operation.body.buildReviewUnderstanding,
    "The published runtime opens on a navigation screen with three clearly labeled destinations.",
  );
  const edit = parseAdminOperation(
    parseArgs([
      "admin",
      "comment",
      "edit",
      "345861",
      "--file",
      commentPath,
      "--review-receipt",
      receiptPath,
      "--review-context",
      contextPath,
    ]),
  );
  assert.equal(edit.body.reviewedBuildVersionId, 4512);
  assert.equal(edit.body.buildReviewMethod, "runtime");
  assert.equal(
    parseAdminOperation(parseArgs(["admin", "builds", "review", "884"]))
      .buildId,
    884,
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

test("operator view filter narrows lists without hiding unknown state", () => {
  const result = {
    ok: true,
    status: "success",
    data: {
      items: [
        { contentId: 1, operatorViewed: { viewed: true } },
        { contentId: 2, operatorViewed: { viewed: false } },
        // Older deployed API: no field at all. Must be kept, never silently
        // dropped, so the filter can only ever be too inclusive.
        { contentId: 3 },
      ],
    },
  };

  const unviewed = filterListResultByOperatorView({
    result,
    viewFilter: "unviewed",
  });
  assert.deepEqual(
    unviewed.data.items.map((item) => item.contentId),
    [2, 3],
  );
  assert.equal(unviewed.data.operatorViewFilter.excludedItems, 1);
  assert.equal(unviewed.data.operatorViewFilter.unknownStateItems, 1);

  const viewed = filterListResultByOperatorView({
    result,
    viewFilter: "viewed",
  });
  assert.deepEqual(
    viewed.data.items.map((item) => item.contentId),
    [1, 3],
  );

  // No flag leaves the payload untouched.
  assert.equal(
    filterListResultByOperatorView({ result, viewFilter: null }),
    result,
  );
});

test("operator view filter narrows comment lists too", () => {
  const result = {
    ok: true,
    status: "success",
    data: {
      comments: [
        { id: 1, operatorViewed: { viewed: true } },
        { id: 2, operatorViewed: { viewed: false } },
      ],
    },
  };
  const filtered = filterListResultByOperatorView({
    result,
    viewFilter: "unviewed",
  });
  assert.deepEqual(
    filtered.data.comments.map((comment) => comment.id),
    [2],
  );
});

test("operator view filter flags are mutually exclusive", () => {
  assert.equal(
    parseOperatorViewFilter({ unviewed: true, viewed: false }),
    "unviewed",
  );
  assert.equal(
    parseOperatorViewFilter({ unviewed: false, viewed: true }),
    "viewed",
  );
  assert.equal(
    parseOperatorViewFilter({ unviewed: false, viewed: false }),
    null,
  );
  assert.throws(
    () => parseOperatorViewFilter({ unviewed: true, viewed: true }),
    /either --unviewed or --viewed/,
  );
});

test("operator view filters reject unsupported commands before authentication or requests", () => {
  const supported = parseAdminOperation(
    parseArgs(["admin", "subjects", "candidates", "--unviewed"]),
  );
  assert.equal(
    resolveOperatorViewFilter({
      operation: supported,
      unviewed: true,
      viewed: false,
    }),
    "unviewed",
  );
  assert.equal(supported.pagination.filters.operatorView, "unviewed");
  const comments = parseAdminOperation(
    parseArgs(["admin", "subject", "comments", "55", "--viewed"]),
  );
  assert.equal(comments.pagination.filters.operatorView, "viewed");
  const unfilteredComments = parseAdminOperation(
    parseArgs(["admin", "subject", "comments", "55"]),
  );
  assert.deepEqual(unfilteredComments.pagination.filters, {});
  const mutation = parseAdminOperation(
    parseArgs(["admin", "post", "reward", "comment:8", "--twinkles", "3"]),
  );
  assert.throws(
    () =>
      resolveOperatorViewFilter({
        operation: mutation,
        unviewed: true,
        viewed: false,
      }),
    /only by admin content-list commands/,
  );
});

test("unsupported operator view filters fail before admin authentication", async () => {
  await assert.rejects(
    () =>
      adminCommand(
        parseArgs([
          "admin",
          "post",
          "reward",
          "comment:8",
          "--twinkles",
          "3",
          "--unviewed",
        ]),
      ),
    /only by admin content-list commands/,
  );
});

test("--unviewed and --viewed parse as boolean flags", () => {
  const parsed = parseArgs([
    "admin",
    "subjects",
    "candidates",
    "--unviewed",
    "--json",
  ]);
  assert.equal(parsed.adminUnviewed, true);
  assert.equal(parsed.adminViewed, false);
  assert.equal(parsed.json, true);
});

test("sponsor administration commands preserve their audited targets and decisions", () => {
  assert.deepEqual(
    parseAdminOperation(
      parseArgs([
        "admin",
        "sponsor",
        "applications",
        "review",
        "12",
        "--decision",
        "approve",
        "--note",
        "Probationary approval",
      ]),
    ),
    {
      name: "sponsor.application.review",
      method: "POST",
      path: "/cli/admin/sponsors/applications/12/review",
      body: { decision: "approve", note: "Probationary approval" },
      mutates: true,
    },
  );

  const integrityReview = parseAdminOperation(
    parseArgs([
      "admin",
      "sponsor",
      "integrity",
      "review",
      "34",
      "--decision",
      "disqualify",
      "--note",
      "Artifact mismatch",
    ]),
  );
  assert.equal(
    integrityReview.path,
    "/cli/admin/daily-runs/sponsor-integrity/cases/34/review",
  );
  assert.deepEqual(integrityReview.body, {
    decision: "disqualify",
    note: "Artifact mismatch",
  });
});

test("reward-review commands are run-independent and carry the reviewer's rules on approve only", async (t) => {
  const {
    printRewardReviewResult,
    readRewardConfigFile,
    writeRewardReviewSnapshot,
  } = await import("../lib/admin.js");
  // reward-review is an alias of `lumine admin review` fixed to rewards.
  assert.deepEqual(
    parseAdminOperation(parseArgs(["admin", "reward-review", "list"])),
    {
      name: "review.list",
      method: "GET",
      path: "/cli/admin/reviews?status=pending&type=rewards",
      body: undefined,
      mutates: false,
      requiresRun: false,
      reviewType: "rewards",
    },
  );
  assert.equal(
    parseAdminOperation(
      parseArgs([
        "admin",
        "reward-review",
        "list",
        "--status",
        "all",
        "--cursor",
        "40",
      ]),
    ).path,
    "/cli/admin/reviews?status=all&type=rewards&cursor=40",
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "reward-review", "list", "--status", "rejected"]),
      ),
    /--status must be/,
  );
  // Without --dir the source is listed by size; with --dir the snapshot is fetched.
  assert.equal(
    parseAdminOperation(parseArgs(["admin", "reward-review", "show", "2"]))
      .path,
    "/cli/admin/reviews/rewards/2?files=0",
  );
  assert.equal(
    parseAdminOperation(
      parseArgs(["admin", "reward-review", "show", "2", "--dir", "/tmp/r2"]),
    ).path,
    "/cli/admin/reviews/rewards/2?files=1",
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "reward-review", "show", "2", "--dir", "  "]),
      ),
    /--dir/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "reward-review", "list", "--cursor", "abc"]),
      ),
    /--cursor/,
  );
  assert.throws(
    () =>
      parseAdminOperation(parseArgs(["admin", "reward-review", "reject", "2"])),
    /--reason/,
  );
  // Approving without --config accepts the app's own proposal as frozen in the request.
  assert.deepEqual(
    parseAdminOperation(parseArgs(["admin", "reward-review", "approve", "2"]))
      .body,
    { decision: "approve", reason: "" },
  );
  assert.deepEqual(
    parseAdminOperation(
      parseArgs([
        "admin",
        "reward-review",
        "revoke",
        "2",
        "--reason",
        "Farmable in two minutes.",
      ]),
    ),
    {
      name: "review.decide",
      method: "POST",
      path: "/cli/admin/reviews/rewards/2",
      body: { decision: "revoke", reason: "Farmable in two minutes." },
      mutates: true,
      requiresRun: false,
      reviewType: "rewards",
      reviewId: 2,
      decision: "revoke",
    },
  );
  const dir = fs.mkdtempSync(
    path.join(testWorkRoot(), "lumine-reward-review-"),
  );
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const rulesPath = path.join(dir, "rules.json");
  const rules = {
    dailyXP: 50,
    dailyCoins: 5,
    userDailyXP: 50,
    userDailyCoins: 5,
    lifetimeXP: 2000,
    lifetimeCoins: 200,
    rules: [
      {
        id: "weekly-network",
        title: "Clear a week",
        xp: 20,
        coins: 2,
        verifier: "numeric-quiz",
        questions: [{ prompt: "4 + 3?", answer: 7 }],
      },
    ],
  };
  fs.writeFileSync(rulesPath, JSON.stringify(rules));
  const approve = parseAdminOperation(
    parseArgs([
      "admin",
      "reward-review",
      "approve",
      "2",
      "--config",
      rulesPath,
    ]),
  );
  assert.deepEqual(approve.body, {
    decision: "approve",
    reason: "",
    config: rules,
  });
  assert.equal(approve.requiresRun, false);
  // A proposal sends the edited snapshot directory plus the rules that the
  // creator's acceptance will publish; dotfiles and tool folders stay home.
  const editedDir = path.join(dir, "edited");
  fs.mkdirSync(path.join(editedDir, "src"), { recursive: true });
  fs.mkdirSync(path.join(editedDir, ".git"), { recursive: true });
  fs.writeFileSync(path.join(editedDir, "index.html"), "<h1>Hi</h1>");
  fs.writeFileSync(path.join(editedDir, "src", "app.js"), "run();");
  fs.writeFileSync(path.join(editedDir, ".git", "HEAD"), "ref");
  fs.writeFileSync(path.join(editedDir, ".DS_Store"), "junk");
  const propose = parseAdminOperation(
    parseArgs([
      "admin",
      "reward-review",
      "propose",
      "2",
      "--dir",
      editedDir,
      "--config",
      rulesPath,
      "--reason",
      "Moved the claim after the stage clears.",
    ]),
  );
  assert.equal(propose.name, "reward-review.propose");
  assert.equal(propose.method, "POST");
  assert.equal(propose.path, "/cli/admin/reward-reviews/2/propose");
  assert.equal(propose.mutates, true);
  assert.equal(propose.requiresRun, false);
  assert.equal(propose.fileCount, 2);
  assert.deepEqual(propose.body.files, [
    { path: "/index.html", content: "<h1>Hi</h1>" },
    { path: "/src/app.js", content: "run();" },
  ]);
  assert.deepEqual(propose.body.config, rules);
  assert.equal(propose.body.reason, "Moved the claim after the stage clears.");
  // No name or thumbnail unless asked, and nothing to upload first.
  assert.equal("title" in propose.body, false);
  assert.equal("thumbnailFrom" in propose.body, false);
  assert.equal(propose.prepare, undefined);
  const coverPath = path.join(dir, "cover.png");
  fs.writeFileSync(coverPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  // A new name and a local thumbnail: the image is put on the workspace copy
  // before the offer, which then names the copy as its thumbnail source.
  const renamed = parseAdminOperation(
    parseArgs([
      "admin",
      "review",
      "propose",
      "rewards:2",
      "--dir",
      editedDir,
      "--config",
      rulesPath,
      "--title",
      "Word Forge",
      "--thumbnail",
      coverPath,
    ]),
  );
  assert.equal(renamed.body.title, "Word Forge");
  assert.equal(renamed.body.thumbnailFrom, "workspace");
  assert.match(renamed.body.thumbnailSha256, /^[0-9a-f]{64}$/);
  assert.equal(typeof renamed.prepare, "function");
  // A missing or unsupported picture fails before anything is sent.
  for (const bad of [path.join(dir, "missing.png"), rulesPath]) {
    assert.throws(
      () =>
        parseAdminOperation(
          parseArgs([
            "admin",
            "reward-review",
            "propose",
            "2",
            "--dir",
            editedDir,
            "--config",
            rulesPath,
            "--thumbnail",
            bad,
          ]),
        ),
      /Thumbnail file does not exist|--thumbnail must be/,
    );
  }
  // --thumbnail workspace offers the copy's current picture: no upload.
  const fromCopy = parseAdminOperation(
    parseArgs([
      "admin",
      "reward-review",
      "propose",
      "2",
      "--dir",
      editedDir,
      "--config",
      rulesPath,
      "--thumbnail",
      "workspace",
    ]),
  );
  assert.equal(fromCopy.body.thumbnailFrom, "workspace");
  assert.equal(fromCopy.prepare, undefined);
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "reward-review",
          "propose",
          "2",
          "--dir",
          editedDir,
          "--config",
          rulesPath,
          "--title",
          "x".repeat(101),
        ]),
      ),
    /--title/,
  );
  const withoutRewardsPropose = parseAdminOperation(
    parseArgs([
      "admin",
      "reward-review",
      "propose",
      "2",
      "--dir",
      editedDir,
      "--without-rewards",
      "--reason",
      "Removed copied rewards so this fork can publish right away.",
    ]),
  );
  assert.equal(propose.withoutRewards, false);
  assert.equal(withoutRewardsPropose.name, "reward-review.propose");
  assert.equal(withoutRewardsPropose.withoutRewards, true);
  assert.deepEqual(withoutRewardsPropose.body.config, {
    userDailyXP: 0,
    userDailyCoins: 0,
    rules: [],
  });
  const reviewWithoutRewardsPropose = parseAdminOperation(
    parseArgs([
      "admin",
      "review",
      "propose",
      "rewards:2",
      "--dir",
      editedDir,
      "--without-rewards=true",
    ]),
  );
  assert.equal(reviewWithoutRewardsPropose.name, "reward-review.propose");
  assert.equal(reviewWithoutRewardsPropose.withoutRewards, true);
  assert.deepEqual(reviewWithoutRewardsPropose.body.config, {
    userDailyXP: 0,
    userDailyCoins: 0,
    rules: [],
  });
  // Explicit falsey inline values turn --without-rewards off rather than on.
  for (const offValue of ["false", "0", "no", "off"]) {
    const parsedOff = parseArgs([
      "admin",
      "reward-review",
      "propose",
      "2",
      "--dir",
      editedDir,
      `--without-rewards=${offValue}`,
    ]);
    assert.equal(parsedOff.adminWithoutRewards, false);
    assert.throws(() => parseAdminOperation(parsedOff), /--config/);
    const withConfigAndOff = parseAdminOperation(
      parseArgs([
        "admin",
        "reward-review",
        "propose",
        "2",
        "--dir",
        editedDir,
        "--config",
        rulesPath,
        `--without-rewards=${offValue}`,
      ]),
    );
    assert.equal(withConfigAndOff.withoutRewards, false);
    assert.deepEqual(withConfigAndOff.body.config, rules);
  }
  // --without-rewards is refused on every non-propose review subcommand.
  for (const args of [
    ["admin", "reward-review", "list", "--without-rewards"],
    ["admin", "reward-review", "show", "2", "--without-rewards"],
    ["admin", "reward-review", "get", "2", "--without-rewards"],
    ["admin", "reward-review", "approve", "2", "--without-rewards"],
    ["admin", "reward-review", "reject", "2", "--without-rewards"],
    ["admin", "reward-review", "revoke", "2", "--without-rewards"],
    ["admin", "review", "list", "--without-rewards"],
    ["admin", "review", "show", "rewards:2", "--without-rewards"],
    ["admin", "review", "approve", "rewards:2", "--without-rewards"],
  ]) {
    assert.throws(
      () => parseAdminOperation(parseArgs(args)),
      /--without-rewards is only used with propose/,
    );
  }
  // --without-rewards refuses a directory that still contains /rewards.json
  // before any remote preparation (e.g. thumbnail upload) runs.
  const editedWithRewardsDir = path.join(dir, "edited-with-rewards");
  fs.mkdirSync(editedWithRewardsDir, { recursive: true });
  fs.writeFileSync(path.join(editedWithRewardsDir, "index.html"), "<h1>Hi</h1>");
  fs.writeFileSync(
    path.join(editedWithRewardsDir, "rewards.json"),
    JSON.stringify({ rules: [] }),
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "reward-review",
          "propose",
          "2",
          "--dir",
          editedWithRewardsDir,
          "--without-rewards",
          "--thumbnail",
          coverPath,
        ]),
      ),
    /\/rewards\.json/,
  );
  // Inline usage errors mention --without-rewards for both review namespaces.
  assert.throws(
    () => parseAdminOperation(parseArgs(["admin", "review", "help"])),
    /--without-rewards/,
  );
  assert.throws(
    () => parseAdminOperation(parseArgs(["admin", "reward-review", "help"])),
    /--without-rewards/,
  );
  // Human-readable proposal confirmation distinguishes rewards-removed offers.
  const captureRewardReviewPrint = (operation) => {
    const lines = [];
    const originalLog = console.log;
    console.log = (...args) => lines.push(args.join(" "));
    try {
      printRewardReviewResult({
        operation,
        data: {
          review: {
            id: 2,
            status: "changes_offered",
            buildId: 10,
            sourceVersionId: 1,
            title: "Test App",
          },
        },
      });
    } finally {
      console.log = originalLog;
    }
    return lines.join("\n");
  };
  assert.match(
    captureRewardReviewPrint(withoutRewardsPropose),
    /without XP & Coin rewards/,
  );
  assert.doesNotMatch(
    captureRewardReviewPrint(withoutRewardsPropose),
    /with these rules/,
  );
  assert.match(captureRewardReviewPrint(propose), /with these rules/);
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "reward-review",
          "propose",
          "2",
          "--dir",
          editedDir,
          "--config",
          rulesPath,
          "--without-rewards",
        ]),
      ),
    /not both/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "reward-review", "propose", "2", "--dir", editedDir]),
      ),
    /--config/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "reward-review", "propose", "2", "--config", rulesPath]),
      ),
    /--dir/,
  );
  fs.writeFileSync(rulesPath, JSON.stringify({ ...rules, rules: [] }));
  assert.throws(
    () => readRewardConfigFile(rulesPath),
    /at least one earning rule/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs([
          "admin",
          "reward-review",
          "reject",
          "2",
          "--reason",
          "x",
          "--config",
          rulesPath,
        ]),
      ),
    /--config is only used with approve/,
  );
  // Snapshot files land inside --dir only; traversal is refused.
  const snapshotDir = path.join(dir, "snapshot");
  const written = writeRewardReviewSnapshot({
    directory: snapshotDir,
    files: [
      { path: "/index.html", content: "<h1>Metro</h1>" },
      {
        path: "/src/rewards.js",
        content: "api.start({ ruleId: 'weekly-network' })",
      },
    ],
  });
  assert.equal(written.files.length, 2);
  assert.equal(
    fs.readFileSync(path.join(snapshotDir, "src", "rewards.js"), "utf8"),
    "api.start({ ruleId: 'weekly-network' })",
  );
  assert.equal(
    fs.statSync(path.join(snapshotDir, "index.html")).mode & 0o777,
    0o600,
  );
  // A populated directory is refused (no stale files from another review, no
  // clobbering a real workspace), as are symlinked roots and traversal.
  assert.throws(
    () =>
      writeRewardReviewSnapshot({
        directory: snapshotDir,
        files: [{ path: "/a.js", content: "x" }],
      }),
    /new or empty directory/,
  );
  const fresh = path.join(dir, "fresh");
  assert.throws(
    () =>
      writeRewardReviewSnapshot({
        directory: fresh,
        files: [{ path: "/../escape.js", content: "x" }],
      }),
    /outside/,
  );
  const linkRoot = path.join(dir, "link-root");
  fs.symlinkSync(snapshotDir, linkRoot);
  assert.throws(
    () =>
      writeRewardReviewSnapshot({
        directory: linkRoot,
        files: [{ path: "/a.js", content: "x" }],
      }),
    /new or empty directory/,
  );
  assert.throws(
    () => writeRewardReviewSnapshot({ directory: "   ", files: [] }),
    /--dir/,
  );
  // A symlinked subdirectory planted inside an "empty" root cannot redirect a
  // write: the root must be empty, so the link would have to be created after
  // the check; writes use 'wx' and re-verify the real parent path.
  const outside = path.join(dir, "outside");
  fs.mkdirSync(outside);
  const trap = path.join(dir, "trap");
  fs.mkdirSync(trap);
  fs.symlinkSync(outside, path.join(trap, "src"));
  assert.throws(
    () =>
      writeRewardReviewSnapshot({
        directory: trap,
        files: [{ path: "/src/x.js", content: "x" }],
      }),
    /new or empty directory/,
  );
  assert.equal(fs.existsSync(path.join(outside, "x.js")), false);
});

test("notable removal is an audited run-independent mutation with a required rationale", () => {
  const operation = parseAdminOperation(
    parseArgs([
      "admin",
      "notable",
      "remove",
      "mikey",
      "--note",
      "Mikey asked to stay off the roster.",
    ]),
  );
  assert.equal(operation.name, "notable.remove");
  assert.equal(operation.method, "DELETE");
  assert.deepEqual(operation.body, {
    username: "mikey",
    note: "Mikey asked to stay off the roster.",
  });
  assert.throws(
    () =>
      parseAdminOperation(parseArgs(["admin", "notable", "remove", "mikey"])),
    /Explain/,
  );
});
test("reward telemetry can select an exact UTC day without including today", () => {
  const operation = parseAdminOperation(
    parseArgs(["admin", "reward-activity", "--date", "2026-09-13"]),
  );
  const url = new URL(operation.path, "https://example.test");
  assert.equal(url.searchParams.get("date"), "2026-09-13");
  assert.equal(url.searchParams.get("days"), "1");
  assert.equal(operation.requiresRun, false);
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "reward-activity", "--date", "2026-02-30"]),
      ),
    /real UTC/,
  );
});

test("lumine admin review is one queue across request types", () => {
  assert.deepEqual(
    parseAdminOperation(parseArgs(["admin", "review", "list"])),
    {
      name: "review.list",
      method: "GET",
      path: "/cli/admin/reviews?status=pending",
      body: undefined,
      mutates: false,
      requiresRun: false,
      reviewType: null,
    },
  );
  assert.equal(
    parseAdminOperation(
      parseArgs([
        "admin",
        "review",
        "list",
        "--type",
        "storage,project",
        "--status",
        "queue",
        "--cursor",
        "1790530832.3.15",
      ]),
    ).path,
    "/cli/admin/reviews?status=queue&type=storage-limit%2Cproject-limit&cursor=1790530832.3.15",
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "review", "list", "--type", "coins-please"]),
      ),
    /Unknown request type/,
  );
  // <type>:<id>, or a bare id with --type.
  assert.equal(
    parseAdminOperation(parseArgs(["admin", "review", "show", "storage:12"]))
      .path,
    "/cli/admin/reviews/storage-limit/12?files=0",
  );
  assert.equal(
    parseAdminOperation(
      parseArgs(["admin", "review", "show", "4", "--type", "project"]),
    ).path,
    "/cli/admin/reviews/project-limit/4?files=0",
  );
  assert.throws(
    () => parseAdminOperation(parseArgs(["admin", "review", "show", "4"])),
    /<type>:<id>/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "review", "show", "storage:4", "--dir", "/tmp/x"]),
      ),
    /--dir writes a reward request/,
  );
  // Type-specific payloads stay with their type.
  const storage = parseAdminOperation(
    parseArgs(["admin", "review", "approve", "storage:12", "--size", "1GB"]),
  );
  assert.equal(storage.path, "/cli/admin/reviews/storage-limit/12");
  assert.deepEqual(storage.body, {
    decision: "approve",
    reason: "",
    sizeBytes: 1024 * 1024 * 1024,
  });
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "review", "approve", "project:3", "--size", "1GB"]),
      ),
    /--size is only used with Lumine file storage/,
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "review", "revoke", "storage:12", "--reason", "x"]),
      ),
    /not revoked/,
  );
  assert.throws(
    () =>
      parseAdminOperation(parseArgs(["admin", "review", "reject", "cardcraft:3"])),
    /--reason/,
  );
  // Quota requests can be declined without a note.
  assert.deepEqual(
    parseAdminOperation(parseArgs(["admin", "review", "reject", "project:3"]))
      .body,
    { decision: "reject", reason: "" },
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "review", "propose", "storage:3", "--dir", "/tmp"]),
      ),
    /Only XP & Coin reward requests/,
  );
  // The per-type commands are thin aliases of the same routes.
  assert.equal(
    parseAdminOperation(
      parseArgs(["admin", "cardcraft-review", "approve", "3"]),
    ).path,
    "/cli/admin/reviews/cardcraft/3",
  );
  assert.throws(
    () =>
      parseAdminOperation(
        parseArgs(["admin", "cardcraft-review", "approve", "storage:3"]),
      ),
    /AI Card crafting requests only/,
  );
});

test("reward-bank seed works inside a daily run and on demand without one", async (t) => {
  const inRun = await createFixtureServer(t);
  const runResult = await runCli([
    "admin",
    "reward-bank",
    "seed",
    "2655",
    "--json",
    ...inRun.cliArgs,
  ]);
  assert.equal(runResult.code, 0, runResult.stderr);
  const runSeed = inRun.requests.find(
    (entry) => entry.url === "/cli/admin/reward-bank/seed",
  );
  assert.equal(runSeed?.runId, "91");
  assert.deepEqual(runSeed?.body, { buildId: 2655, maxStep: 3 });

  // No active run: the owner can still seed; the server picks the identity.
  const onDemand = await createFixtureServer(t, {
    runStatusResponse: { run: null, lastRun: null },
  });
  const result = await runCli([
    "admin",
    "reward-bank",
    "seed",
    "2655",
    "--identity",
    "ciel",
    "--json",
    ...onDemand.cliArgs,
  ]);
  assert.equal(result.code, 0, result.stderr);
  const seed = onDemand.requests.find(
    (entry) => entry.url === "/cli/admin/reward-bank/seed",
  );
  assert.equal(seed?.runId, null);
  assert.deepEqual(seed?.body, { buildId: 2655, maxStep: 3, identity: "ciel" });

  const bad = await runCli([
    "admin",
    "reward-bank",
    "seed",
    "2655",
    "--identity",
    "mikey",
    "--json",
    ...onDemand.cliArgs,
  ]);
  assert.notEqual(bad.code, 0);
});

test("lumine admin english build-candidates and build-import (Grammar Quest Build it)", () => {
  const list = parseAdminOperation(parseArgs(["admin", "english", "build-candidates", "--after", "120", "--limit", "300"]));
  assert.deepEqual([list.method || "GET", list.path], ["GET", "/cli/admin/english/build-chunks/candidates?after=120&limit=300"]);
  // no --after: from the start
  const first = parseAdminOperation(parseArgs(["admin", "english", "build-candidates"]));
  assert.equal(first.path, "/cli/admin/english/build-chunks/candidates?after=0&limit=200");
  const dir = fs.mkdtempSync(path.join(process.cwd(), "test", ".build-chunks-"));
  try {
    const file = path.join(dir, "verdicts.json");
    fs.writeFileSync(file, JSON.stringify([{ questionId: 7, version: 1, verdict: "ok", chunks: ["She", "goes to", "school."] }]));
    const imp = parseAdminOperation(parseArgs(["admin", "english", "build-import", file]));
    assert.deepEqual([imp.method, imp.path, imp.body.items.length], ["POST", "/cli/admin/english/build-chunks/import", 1]);
    assert.throws(() => parseAdminOperation(parseArgs(["admin", "english", "build-import"])), /build-import/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("lumine admin english check-candidates, check-import and check-broken (Grammar Quest item checks)", async () => {
  const list = parseAdminOperation(parseArgs(["admin", "english", "check-candidates", "--after", "120", "--limit", "300"]));
  assert.deepEqual([list.method || "GET", list.path], ["GET", "/cli/admin/english/item-checks/candidates?after=120&limit=300"]);
  const first = parseAdminOperation(parseArgs(["admin", "english", "check-candidates"]));
  assert.equal(first.path, "/cli/admin/english/item-checks/candidates?after=0&limit=200");
  const broken = parseAdminOperation(parseArgs(["admin", "english", "check-broken"]));
  assert.equal(broken.path, "/cli/admin/english/item-checks/broken?after=0&limit=100");
  const dir = fs.mkdtempSync(path.join(process.cwd(), "test", ".item-checks-"));
  try {
    const file = path.join(dir, "verdicts.json");
    fs.writeFileSync(file, JSON.stringify([{ questionId: 7, version: 1, verdict: "sound", crack: { b: [2, 3] } }]));
    const imp = parseAdminOperation(parseArgs(["admin", "english", "check-import", file]));
    assert.deepEqual([imp.method, imp.path, imp.body.items.length], ["POST", "/cli/admin/english/item-checks/import", 1]);
    assert.throws(() => parseAdminOperation(parseArgs(["admin", "english", "check-import"])), /check-import/);
    const explain = parseAdminOperation(parseArgs(["admin", "english", "explain-import", file]));
    assert.deepEqual([explain.method, explain.path, explain.body.items.length, explain.body.preview, explain.mutates], ["POST", "/cli/admin/english/explanations/import", 1, true, false]);
    assert.equal(parseAdminOperation(parseArgs(["admin", "english", "explain-import", file, "--confirm"])).body.preview, false);
    assert.throws(() => parseAdminOperation(parseArgs(["admin", "english", "explain-import"])), /explain-import/);
    const { printEnglishResult } = await import("../lib/admin.js");
    const printed = [];
    const originalLog = console.log;
    console.log = (...args) => printed.push(args.join(" "));
    try {
      const rejected = [{ questionId: 7, why: "the question changed" }];
      printEnglishResult({ operation: explain, data: { received: 3, preview: true, updated: 2, unchanged: 0, rejected } });
      printEnglishResult({ operation: explain, data: { received: 3, preview: false, updated: 2, unchanged: 0, rejected } });
    } finally {
      console.log = originalLog;
    }
    assert.match(printed.join("\n"), /nothing written: 2 would change of 3.*1 rejected.*--confirm to save\n  #7: the question changed\nSaved: 2 changed of 3/);
    const apply = parseAdminOperation(parseArgs(["admin", "english", "check-apply", file]));
    assert.deepEqual([apply.method, apply.path, apply.body.items.length], ["POST", "/cli/admin/english/item-checks/apply", 1]);
    const verify = parseAdminOperation(parseArgs(["admin", "english", "check-verify", file]));
    assert.deepEqual([verify.method, verify.path], ["POST", "/cli/admin/english/item-checks/verify"]);
    const faulty = parseAdminOperation(parseArgs(["admin", "english", "check-follow-faulty", "--after", "12:3"]));
    assert.deepEqual([faulty.method, faulty.path, faulty.body.after, faulty.body.limit], ["POST", "/cli/admin/english/item-checks/follow-faulty", "12:3", 100]);
    assert.equal(parseAdminOperation(parseArgs(["admin", "english", "check-follow-faulty", "--after", "c:12:3"])).body.after, "c:12:3");
    assert.equal(parseAdminOperation(parseArgs(["admin", "english", "retire", "12", "--fault"])).body.fault, true);
    const lc = parseAdminOperation(parseArgs(["admin", "english", "lesson-candidates", "--after", "grammar.a.b"]));
    assert.equal(lc.path, "/cli/admin/english/lessons/candidates?after=grammar.a.b&limit=20");
    const li = parseAdminOperation(parseArgs(["admin", "english", "lesson-import", file]));
    assert.deepEqual([li.method, li.path], ["POST", "/cli/admin/english/lessons/import"]);
    const la = parseAdminOperation(parseArgs(["admin", "english", "lesson-approve", file]));
    assert.equal(la.path, "/cli/admin/english/lessons/approve");
    assert.equal(parseAdminOperation(parseArgs(["admin", "english", "lessons", "--status", "draft"])).path, "/cli/admin/english/lessons?status=draft");
    assert.equal(parseAdminOperation(parseArgs(["admin", "english", "retire", "12", "--reason", "duplicate"])).body.fault, undefined);
    assert.throws(() => parseAdminOperation(parseArgs(["admin", "english", "check-follow-faulty", "--after", "12"])), /next/);
    const backlog = parseAdminOperation(parseArgs(["admin", "english", "audit-backlog", "--after", "40", "--limit", "500"]));
    assert.deepEqual([backlog.method || "GET", backlog.path], ["GET", "/cli/admin/english/item-audits/backlog?after=40&limit=500"]);
    const marks = path.join(dir, "marks.json");
    fs.writeFileSync(marks, JSON.stringify({ audit: "crack-ambiguity-20261017", items: [{ questionId: 7, version: 1, contentHash: "ab", outcome: "clean" }] }));
    const mark = parseAdminOperation(parseArgs(["admin", "english", "audit-mark", marks]));
    assert.deepEqual([mark.method, mark.path, mark.body.audit, mark.body.items.length], ["POST", "/cli/admin/english/item-audits/mark", "crack-ambiguity-20261017", 1]);
    assert.throws(() => parseAdminOperation(parseArgs(["admin", "english", "audit-mark", file])), /audit/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("lumine admin english builds import and review requests", () => {
  const dir = fs.mkdtempSync(path.join(process.cwd(), "test", ".english-"));
  try {
    const file = path.join(dir, "pass-a.json");
    fs.writeFileSync(file, JSON.stringify([{ ref: "11", primarySkill: "grammar.articles.zero" }]));
    const imp = parseAdminOperation(parseArgs(["admin", "english", "import", file, "--pass", "a"]));
    assert.deepEqual([imp.method, imp.path, imp.body.pass, imp.body.items.length], ["POST", "/cli/admin/english/import", "a", 1]);
    assert.throws(() => parseAdminOperation(parseArgs(["admin", "english", "import", file])), /--pass/);
    fs.writeFileSync(file, "[]");
    assert.throws(() => parseAdminOperation(parseArgs(["admin", "english", "import", file, "--pass", "b"])), /1 to 500/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  {
    const dir2 = fs.mkdtempSync(path.join(process.cwd(), "test", ".english-"));
    try {
      const file = path.join(dir2, "q.json");
      fs.writeFileSync(file, JSON.stringify({ questions: [{ question: "q" }] }));
      const add = parseAdminOperation(parseArgs(["admin", "english", "add-questions", file]));
      assert.deepEqual([add.path, add.body.questions.length], ["/cli/admin/english/questions/import", 1]);
      fs.writeFileSync(file, JSON.stringify([{ ref: "1", verdict: "keep" }]));
      assert.equal(parseAdminOperation(parseArgs(["admin", "english", "adjudicate", file])).path, "/cli/admin/english/adjudicate");
      assert.equal(parseAdminOperation(parseArgs(["admin", "english", "relevel", file])).body.items.length, 1);
    } finally {
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  }
  const mastery = parseAdminOperation(parseArgs(["admin", "english", "mastery", "77", "--reason", "parent asked about articles"]));
  assert.deepEqual([mastery.method, mastery.path, mastery.body], ["POST", "/cli/admin/english/mastery", { userId: 77, reason: "parent asked about articles" }]);
  // a read: writes keep their full response as a receipt file on disk
  assert.equal(mastery.mutates, false);
  assert.throws(() => parseAdminOperation(parseArgs(["admin", "english", "mastery", "77"])), /mastery/);
  assert.throws(() => parseAdminOperation(parseArgs(["admin", "english", "mastery", "77", "--reason", "x".repeat(501)])), /mastery/);
  assert.equal(parseAdminOperation(parseArgs(["admin", "english", "backfill-distractors"])).path, "/cli/admin/english/backfill-distractors");
  const retag = parseAdminOperation(parseArgs(["admin", "english", "retag", "42", "--skill", "grammar.articles.zero", "--reason", "it tests zero article"]));
  assert.deepEqual([retag.path, retag.body.action, retag.body.skillCode, retag.body.reason], ["/cli/admin/english/review/42", "retag", "grammar.articles.zero", "it tests zero article"]);
  assert.equal(parseAdminOperation(parseArgs(["admin", "english", "review"])).path, "/cli/admin/english/review?limit=20");
});

test("lumine admin approvals and teachers build Mikey-only requests", () => {
  assert.deepEqual(parseAdminOperation(parseArgs(["admin", "approvals", "list", "--type", "mentor"])), {
    name: "approvals.list",
    method: "GET",
    path: "/cli/admin/approvals?status=pending&type=mentor",
    body: undefined,
    mutates: false,
    requiresRun: false,
  });
  assert.equal(parseAdminOperation(parseArgs(["admin", "approvals", "show", "approval:12"])).path, "/cli/admin/approvals/12");
  const reject = parseAdminOperation(parseArgs(["admin", "approvals", "reject", "12", "--reason", "student alt"]));
  assert.deepEqual([reject.method, reject.path, reject.body], ["POST", "/cli/admin/approvals/12", { decision: "reject", reason: "student alt" }]);
  const supermod = parseAdminOperation(parseArgs(["admin", "approvals", "supermod", "526", "--reason", "academy staff"]));
  assert.deepEqual([supermod.method, supermod.path, supermod.body], ["POST", "/cli/admin/approvals/526", { decision: "supermod", reason: "academy staff" }]);
  assert.equal(parseAdminOperation(parseArgs(["admin", "teachers", "audit", "--limit", "20"])).path, "/cli/admin/teachers/audit?limit=20");
  const revoke = parseAdminOperation(parseArgs(["admin", "teachers", "revoke", "77", "--reason", "student alt"]));
  assert.deepEqual([revoke.method, revoke.path, revoke.body, revoke.mutates], ["POST", "/cli/admin/teachers/77/revoke", { reason: "student alt" }, true]);
  assert.throws(() => parseAdminOperation(parseArgs(["admin", "teachers", "revoke", "77"])), /needs --reason/);
  assert.throws(() => parseAdminOperation(parseArgs(["admin", "approvals", "approve", "abc"])), /lumine admin approvals/);
});

test("lumine admin approvals lists Arena items and sends a blurred paper page", () => {
  assert.equal(
    parseAdminOperation(parseArgs(["admin", "approvals", "list", "--type", "arenaPaper"])).path,
    "/cli/admin/approvals?status=pending&type=arenaPaper",
  );
  const file = fileURLToPath(new URL("../package.json", import.meta.url));
  const redact = parseAdminOperation(parseArgs(["admin", "approvals", "redact", "approval:31", "--page", "2", "--file", file]));
  assert.deepEqual([redact.name, redact.method, redact.path, redact.mutates, redact.body.page], [
    "approvals.redact",
    "POST",
    "/cli/admin/approvals/31/redact",
    true,
    2,
  ]);
  assert.equal(Buffer.from(redact.body.data, "base64").toString("utf8"), fs.readFileSync(file, "utf8"));
  assert.throws(() => parseAdminOperation(parseArgs(["admin", "approvals", "redact", "31", "--file", file])), /--page/);
  assert.throws(() => parseAdminOperation(parseArgs(["admin", "approvals", "redact", "31", "--page", "1"])), /lumine admin approvals/);
});

test("lumine admin teachers review records the owner's decision, one or all flagged", () => {
  const FP = "a".repeat(64);
  const legit = parseAdminOperation(parseArgs(["admin", "teachers", "review", "77", "--decision", "legit", "--note", "real academy teacher"]));
  assert.deepEqual([legit.name, legit.method, legit.path, legit.body, legit.mutates, legit.requiresRun, legit.teacherWorkflow, legit.userId], [
    "teachers.review",
    "POST",
    "/cli/admin/teachers/77/review",
    { decision: "legit", note: "real academy teacher" },
    true,
    false,
    "review-one",
    77,
  ]);
  // a fingerprint from the printed audit is sent as is, with no second read
  const pinned = parseAdminOperation(parseArgs(["admin", "teachers", "review", "77", "--decision", "revoke", "--note", "student alt", "--fingerprint", FP]));
  assert.deepEqual([pinned.body, pinned.teacherWorkflow], [{ decision: "revoke", note: "student alt", fingerprint: FP }, undefined]);
  const bulk = parseAdminOperation(parseArgs(["admin", "teachers", "review", "--all-flagged", "--expect", "4,3:ABCDEF12", "--note", "weekly look"]));
  assert.deepEqual([bulk.name, bulk.path, bulk.body, bulk.mutates, bulk.teacherWorkflow, bulk.expect], ["teachers.review_flagged", "/cli/admin/teachers/review-flagged", { note: "weekly look" }, true, "review-flagged", { 4: "", 3: "abcdef12" }]);
  assert.throws(() => parseAdminOperation(parseArgs(["admin", "teachers", "review", "--all-flagged", "--note", "x"])), /needs --expect/);
  assert.throws(() => parseTeacherExpect("4,abc"), /not <id>/);
  assert.throws(() => parseTeacherExpect("4:abc"), /not <id>/);
  assert.throws(() => parseAdminOperation(parseArgs(["admin", "teachers", "review", "77", "--decision", "revoke", "--note", "alt"])), /revoke needs --fingerprint/);
  const all = parseAdminOperation(parseArgs(["admin", "teachers", "audit", "--all"]));
  assert.deepEqual([all.path, all.teacherWorkflow], ["/cli/admin/teachers/audit?limit=50", "audit-all"]);
  assert.equal(parseAdminOperation(parseArgs(["admin", "teachers", "audit", "--cursor", "1791331200:812"])).path, "/cli/admin/teachers/audit?limit=50&cursor=1791331200%3A812");
  assert.throws(() => parseAdminOperation(parseArgs(["admin", "teachers", "review", "77", "--decision", "legit"])), /needs --note/);
  assert.throws(() => parseAdminOperation(parseArgs(["admin", "teachers", "review", "77", "--decision", "maybe", "--note", "x"])), /--decision must be legit, revoke/);
  assert.throws(() => parseAdminOperation(parseArgs(["admin", "teachers", "review", "77", "--decision", "legit", "--note", "x", "--fingerprint", "abc"])), /64-character/);
  assert.throws(() => parseAdminOperation(parseArgs(["admin", "teachers", "review", "77", "--all-flagged", "--note", "x"])), /leave out <userId>/);
  assert.throws(() => parseAdminOperation(parseArgs(["admin", "teachers", "review", "--note", "x"])), /lumine admin teachers audit/);
});

const teacherEntry = (userId, reviewStatus, approvedAt = userId, extra = {}) => ({
  account: { userId, username: `t${userId}` },
  approvedAt,
  flags: reviewStatus === "clean" ? [] : ["shares_email_with_member_account"],
  reviewStatus,
  fingerprint: String(userId % 10).repeat(64),
  ...extra,
});

test("lumine admin teachers audit pages merge in owner order; --all-flagged sends only new or changed", () => {
  const merged = mergeTeacherAuditPages([
    { teachers: [teacherEntry(1, "clean"), teacherEntry(2, "reviewed")], audited: 2, flagged: 1, reviewedUnchanged: 1, nextCursor: "2:2" },
    { teachers: [teacherEntry(3, "changed"), teacherEntry(4, "unreviewed")], audited: 2, flagged: 2, newlyFlagged: 1, changedSinceReview: 1, failedUserIds: [9] },
  ]);
  assert.deepEqual(merged.teachers.map((t) => t.account.userId), [4, 3, 2, 1]);
  assert.deepEqual([merged.audited, merged.flagged, merged.newlyFlagged, merged.changedSinceReview, merged.reviewedUnchanged, merged.failedUserIds], [4, 3, 1, 1, 1, [9]]);
  assert.deepEqual(teachersToReview(merged.teachers), [
    { userId: 4, fingerprint: "4".repeat(64) },
    { userId: 3, fingerprint: "3".repeat(64) },
  ]);
});

test("lumine admin teachers review workflows send the fingerprints that were shown, in bounded batches", async () => {
  const calls = [];
  const pages = [
    { teachers: Array.from({ length: 30 }, (_, i) => teacherEntry(100 + i, "unreviewed")), audited: 30, flagged: 30, newlyFlagged: 30, nextCursor: "1:130" },
    { teachers: [teacherEntry(7, "reviewed"), teacherEntry(8, "changed")], audited: 2, flagged: 2, nextCursor: null },
  ];
  const request = async ({ method, url, body, headers }) => {
    calls.push({ method, url, body, headers });
    if (method === "GET" && url.includes("/teachers/audit")) return { ok: true, status: "success", data: url.includes("cursor=") ? pages[1] : pages[0] };
    if (method === "GET") return { ok: true, status: "success", data: { teacher: teacherEntry(77, "unreviewed") } };
    if (url.endsWith("/review-flagged")) {
      return { ok: true, status: "success", data: { reviewed: body.teachers.slice(1).map((t) => ({ teacherUserId: t.userId })), skipped: [{ userId: body.teachers[0].userId, reason: "changed since you looked" }], changedSinceYouLooked: [body.teachers[0].userId] } };
    }
    return { ok: true, status: "success", data: { teacherUserId: 77, decision: "legit", fingerprint: body.fingerprint } };
  };
  const options = { apiUrl: "http://api.test", json: true };
  const expected = [...Array.from({ length: 30 }, (_, i) => 100 + i), 8, 7].join(",");
  const bulk = await runTeacherWorkflow({
    options,
    operation: parseAdminOperation(parseArgs(["admin", "teachers", "review", "--all-flagged", "--expect", expected, "--note", "weekly"])),
    authToken: "t",
    requestId: "cli:abc12345",
    request,
  });
  const posts = calls.filter((c) => c.method === "POST");
  assert.deepEqual(posts.map((c) => c.body.teachers.length), [25, 6]);
  assert.ok(posts.every((c) => c.body.note === "weekly"));
  assert.deepEqual(posts.map((c) => c.headers["x-lumine-idempotency-key"]), ["cli:abc12345:0", "cli:abc12345:1"]);
  assert.ok(!posts.flatMap((c) => c.body.teachers).some((t) => t.userId === 7), "reviewed-unchanged teachers are never sent");
  assert.equal(posts[1].body.teachers.at(-1).fingerprint, "8".repeat(64));
  assert.deepEqual([bulk.data.sent, bulk.data.reviewedCount, bulk.data.changedSinceYouLooked.length], [31, 29, 2]);
  assert.deepEqual(bulk.data.skipped[0], { userId: 7, reason: "in --expect, but not new or changed in this audit" });
  calls.length = 0;
  const one = await runTeacherWorkflow({
    options,
    operation: parseAdminOperation(parseArgs(["admin", "teachers", "review", "77", "--decision", "legit", "--note", "ok"])),
    authToken: "t",
    requestId: "cli:def12345",
    request,
  });
  assert.deepEqual(calls.map((c) => [c.method, c.url]), [["GET", "http://api.test/cli/admin/teachers/77/audit"], ["POST", "http://api.test/cli/admin/teachers/77/review"]]);
  assert.deepEqual(calls[1].body, { decision: "legit", note: "ok", fingerprint: "7".repeat(64) });
  assert.equal(one.data.shown, undefined, "the shown entry is printed, never returned");
  await assert.rejects(
    runTeacherWorkflow({
      options,
      operation: parseAdminOperation(parseArgs(["admin", "teachers", "review", "77", "--decision", "legit", "--note", "ok"])),
      authToken: "t",
      requestId: "cli:x1234567",
      request: async () => ({ ok: true, status: "success", data: { teacher: teacherEntry(77, "unreviewed", 1, { evidenceGap: "linked-account evidence was truncated (identity inspection cap)" }) } }),
    }),
    /Not reviewed: linked-account evidence was truncated/,
  );
});

test("lumine admin teachers --expect sends only the expected teachers, pinned to the facts read", () => {
  const shown = [
    { userId: 4, fingerprint: "4".repeat(64) },
    { userId: 3, fingerprint: "3".repeat(64) },
    { userId: 24, fingerprint: "2".repeat(64) },
  ];
  const { send, notSent } = planExpectedReview(shown, parseTeacherExpect("4,3:deadbeef,9"));
  assert.deepEqual(send.map((t) => t.userId), [4]);
  assert.deepEqual(notSent, [
    { userId: 3, reason: "changed since the fingerprint in --expect" },
    { userId: 24, reason: "new or changed now, but not in --expect: not reviewed" },
    { userId: 9, reason: "in --expect, but not new or changed in this audit" },
  ]);
});

test("admin receipts keep only the decision for teacher reviews and chat report updates", () => {
  const review = receiptToKeep({ name: "teachers.review" }, {
    ok: true,
    status: "success",
    data: { teacherUserId: 77, decision: "legit", fingerprint: "f".repeat(64), reviewedAt: 5, note: "ok", reviewId: 3, flags: ["x"], shown: { account: { realName: "Kim", verifiedEmail: "k@x" } } },
  });
  assert.deepEqual(review.data, { userId: 77, decision: "legit", fingerprint: "f".repeat(64), reviewedAt: 5, note: "ok", reviewId: 3, revoked: false });
  const report = receiptToKeep({ name: "chat-reports.set" }, {
    ok: true,
    status: "success",
    data: { report: { id: 9, status: "resolved", reviewedAt: 6, reviewedByUserId: 1, reviewNote: "handled", message: { content: "private" }, context: { before: [{ content: "private" }] } } },
  });
  assert.deepEqual(report.data, { reportId: 9, status: "resolved", reviewedAt: 6, reviewedByUserId: 1, note: "handled" });
  assert.doesNotMatch(JSON.stringify([review, report]), /Kim|k@x|private/);
  const other = { ok: true, status: "success", data: { a: 1 } };
  assert.equal(receiptToKeep({ name: "teachers.revoke" }, other), other);
});

test("lumine admin teachers audit prints review status and changes compactly", () => {
  assert.equal(
    formatTeacherAuditSummary({ audited: 120, flagged: 23, newlyFlagged: 2, changedSinceReview: 1, reviewedUnchanged: 20, failedUserIds: [] }),
    "Audited 120 approved teachers · 23 flagged: 2 new, 1 changed since review, 20 reviewed and unchanged",
  );
  assert.equal(
    formatTeacherReviewLine({ account: { username: "msKim", userId: 812 }, flags: ["shares_device_with_minor_account"], reviewStatus: "changed", review: { decision: "legit", reviewedAt: 1791331200, reviewedBy: "mikey", note: "own kids", changes: ["new linked account #900 (exact_device, under 14)"] } }),
    '[CHANGED since review] msKim (#812) · flags shares_device_with_minor_account · last review legit 2026-10-07 by mikey: "own kids"',
  );
  assert.equal(formatTeacherReviewLine({ account: { username: "mrLee", userId: 9 }, flags: ["shares_email_with_member_account"], reviewStatus: "unreviewed", review: null }), "[NEW: flagged, not reviewed] mrLee (#9) · flags shares_email_with_member_account");
  assert.equal(formatTeacherReviewLine({ account: { username: "msPark", userId: 10 }, flags: [], reviewStatus: "clean", review: null }), "[no flags] msPark (#10)");
});

test("lumine admin identity network builds a reasoned, receipt-first request", () => {
  const op = parseAdminOperation(
    parseArgs(["admin", "identity", "network", "bt0429", "--reason", "teacher request check"]),
  );
  assert.deepEqual([op.name, op.method, op.path, op.body, op.requiresRun], [
    "identity.network",
    "POST",
    "/cli/admin/identity/network",
    { target: "bt0429", reason: "teacher request check", includePrivateEvidence: false },
    false,
  ]);
  const raw = parseAdminOperation(
    parseArgs(["admin", "identity", "network", "18501", "--reason", "x", "--include-private-evidence"]),
  );
  assert.equal(raw.body.includePrivateEvidence, true);
  assert.throws(
    () => parseAdminOperation(parseArgs(["admin", "identity", "network", "18501"])),
    /lumine admin identity network/,
  );
});

test("lumine admin notable suggestions/review/profile/refresh/dismiss/note build Mikey-only requests", () => {
  const sug = parseAdminOperation(parseArgs(["admin", "notable", "suggestions", "--archetype", "thinker", "--limit", "15"]));
  assert.deepEqual([sug.name, sug.method, sug.path, sug.requiresRun], ["notable.suggestions", "GET", "/cli/admin/notable/suggestions?archetype=thinker&limit=15", false]);
  assert.throws(() => parseAdminOperation(parseArgs(["admin", "notable", "suggestions", "--archetype", "wizard"])), /--archetype is one of/);
  assert.equal(parseAdminOperation(parseArgs(["admin", "notable", "review"])).path, "/cli/admin/notable/review");
  assert.equal(parseAdminOperation(parseArgs(["admin", "notable", "profile", "Chu"])).path, "/cli/admin/notable/profile/Chu");
  const refresh = parseAdminOperation(parseArgs(["admin", "notable", "refresh"]));
  assert.deepEqual([refresh.method, refresh.path, refresh.mutates, refresh.timeoutMs], ["POST", "/cli/admin/notable/refresh", true, 120000]);
  const dismiss = parseAdminOperation(parseArgs(["admin", "notable", "dismiss", "Chu", "--note", "not yet"]));
  assert.deepEqual(dismiss.body, { target: "Chu", note: "not yet" });
  assert.throws(() => parseAdminOperation(parseArgs(["admin", "notable", "dismiss", "Chu"])), /--note/);
  const note = parseAdminOperation(parseArgs(["admin", "notable", "note", "Chu", "--polarity", "positive", "--trait", "helps others", "--note", "explained a puzzle", "--evidence", "https://www.twin-kle.com/comments/1"]));
  assert.deepEqual(note.body, { target: "Chu", polarity: "positive", trait: "helps others", note: "explained a puzzle", evidenceUrl: "https://www.twin-kle.com/comments/1" });
  assert.throws(() => parseAdminOperation(parseArgs(["admin", "notable", "note", "Chu", "--polarity", "great", "--trait", "x", "--note", "y"])), /--polarity/);
  // the existing add/remove/status verbs are unchanged
  assert.equal(parseAdminOperation(parseArgs(["admin", "notable", "add", "Chu", "--note", "x"])).path, "/cli/admin/notable-users");
});
