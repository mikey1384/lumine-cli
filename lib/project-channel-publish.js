import { checkSavedLaunch, probePublishedBuild, publishBuild } from "./api.js";
import { assertAuthScope } from "./auth.js";

// Only these locally authored messages may be sent to the project chat.
export class PublicLaunchError extends Error {}

// Who directs Main here: the app's owner, or its CEO when the CEO is the one
// signed in. The server decides who holds either role and checks it again under
// the publication lock.
export async function loadMainLead({ options, auth, build }) {
  if (build?.role !== "ceo") {
    return { userId: build?.ownerUserId, username: build?.ownerUsername };
  }
  const { userId, username } = await assertAuthScope({ options, auth, scope: "build:write" });
  return { userId, username };
}

// Only that person's own request, never one passed on for somebody else.
export function runsMainApp(build, task, lead) {
  return Number.isSafeInteger(lead?.userId) && lead.userId > 0 &&
    task?.requestedByUserId === lead.userId &&
    task.targetOwnerUserId === lead.userId &&
    (build?.role === "owner"
      ? build.ownerUserId === lead.userId
      : build?.role === "ceo" && build.ownerUserId !== lead.userId);
}

// Only called after the owner has directly requested publication of the saved
// draft. Never publish edits made during this run or trust a helper's URL.
export async function publishRequestedDraft({
  options, auth, task, leaseToken, filesHash, build, report = {},
  lead = { userId: build?.ownerUserId },
}) {
  const buildId = task.buildId;
  const isDraftOnlyTask =
    Number(task?.subchannelId || 0) > 0 ||
    task?.canPublish === false ||
    (task?.permittedOutput && task.permittedOutput !== "main_publish");
  if (
    isDraftOnlyTask ||
    !Number.isSafeInteger(buildId) || buildId <= 0 || build?.id !== buildId ||
    !Number.isSafeInteger(task.id) || task.id <= 0 || !leaseToken?.trim() ||
    task.isTeammateRequest !== false || !runsMainApp(build, task, lead) ||
    !build.canPublish || !(build.ownerUserId > 0)
  ) {
    throw new PublicLaunchError("Only the app’s owner or CEO can ask me to publish this draft.");
  }
  if (!filesHash?.trim() || !(build.updatedAt > 0 && build.updatedAt <= task.createdAt)) {
    throw new PublicLaunchError("Please review the current draft and ask me to publish it again.");
  }
  const scope = { options, auth, buildId, cliTaskId: task.id, cliTaskLeaseToken: leaseToken };
  const check = await checkSavedLaunch(scope);
  if (check.ok !== true || (check.launchOk ?? check.ok) !== true) {
    throw new PublicLaunchError("Open Publish in Studio to see what the draft still needs.");
  }
  // The server compares this hash under the publication lock.
  let result;
  try {
    result = await publishBuild({ ...scope, expectedFilesHash: filesHash });
  } catch (error) {
    if (error.data?.code === "build_publish_snapshot_changed") {
      throw new PublicLaunchError("The draft changed. Please review it before asking me to publish again.");
    }
    throw error;
  }
  const { appUrl, versionId, appProbe, previewProbe } = await probePublishedBuild({
    options, auth, buildId, build: result.build || {},
  });
  if (!versionId || !appProbe.ok || !previewProbe?.ok) {
    throw new PublicLaunchError("I couldn’t verify the live app. Check Studio before retrying.");
  }
  report.outcome = result.skipped ? "live" : "published";
  report.versionId = versionId;
  return result.skipped ? `Already live. ${appUrl}` : `Published and checked the live app. ${appUrl}`;
}
