import test from "node:test";
import assert from "node:assert/strict";
import { publishRequestedDraft } from "../lib/project-channel-publish.js";

const input = {
  options: { apiUrl: "https://api.invalid", siteUrl: "https://app.invalid", timeoutMs: 2000 },
  auth: { token: "fixture" },
  task: { buildId: 2, id: 8, requestedByUserId: 5, targetOwnerUserId: 5, isTeammateRequest: false, createdAt: 100 },
  leaseToken: "task-lease",
  filesHash: "approved-hash",
  build: { id: 2, role: "owner", ownerUserId: 5, updatedAt: 90, canPublish: true },
};

test("rejects teammate, missing lease, another project, and edits since the request before launching", async t => {
  const fetch = t.mock.method(global, "fetch");
  for (const patch of [
    { task: { ...input.task, isTeammateRequest: true } },
    { leaseToken: "" },
    { build: { ...input.build, id: 3 } },
    { build: { ...input.build, updatedAt: 101 } },
  ]) await assert.rejects(publishRequestedDraft({ ...input, ...patch }));
  assert.equal(fetch.mock.callCount(), 0);
});

test("launch gates and draft conflict prevent success, only verified live version yields link", async t => {
  let stage = "blocked";
  const calls = [];
  t.mock.method(global, "fetch", async (url, init) => {
    const { pathname } = new URL(url);
    calls.push(pathname);
    if (pathname.endsWith("/launch-check") || pathname.endsWith("/publish")) {
      assert.equal(init.headers["X-Lumine-Task-Lease"], input.leaseToken);
    }
    if (pathname.endsWith("/launch-check")) return Response.json({ ok: true, launchOk: stage !== "blocked" });
    if (pathname.endsWith("/publish")) {
      assert.equal(JSON.parse(init.body).expectedFilesHash, input.filesHash);
      if (stage === "changed") return Response.json({ code: "build_publish_snapshot_changed" }, { status: 409 });
      return Response.json({ build: { publishedArtifactVersionId: 33 } });
    }
    if (pathname === "/app/2") return new Response("shell");
    assert.equal(pathname, "/build/preview/build/2/version/33");
    return new Response(stage === "empty" ? "" : "app");
  });
  await assert.rejects(publishRequestedDraft(input), /Studio/);
  assert.deepEqual(calls, ["/cli/build/2/launch-check"]);
  stage = "changed";
  await assert.rejects(publishRequestedDraft(input), /draft changed/);
  stage = "empty";
  await assert.rejects(publishRequestedDraft(input), /verify/);
  stage = "live";
  assert.match(await publishRequestedDraft(input), /https:\/\/app.invalid\/app\/2/);
});
