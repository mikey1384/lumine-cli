import { checkSavedLaunch, probePublishedBuild, publishBuild } from "./api.js";

// Only these locally authored messages may be sent to the project chat.
export class PublicLaunchError extends Error {}

// Only called after the owner has directly requested publication of the saved
// draft. Never publish edits made during this run or trust a helper's URL.
export async function publishRequestedDraft({
  options, auth, task, leaseToken, filesHash, build, report = {},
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
    task.isTeammateRequest !== false || build.role !== "owner" ||
    !build.canPublish || !(build.ownerUserId > 0) ||
    task.requestedByUserId !== build.ownerUserId ||
    task.targetOwnerUserId !== build.ownerUserId
  ) {
    throw new PublicLaunchError("Only the project owner can ask me to publish this draft.");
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
