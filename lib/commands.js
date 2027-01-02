import { postCommand } from "./post.js";
import { validateWebsiteSuggestionFlags } from "./admin-website-suggestions.js";
import path from "path";
import readline from "readline/promises";
import { stdin as input, stdout as output } from "process";

import {
  ASSETS_METADATA_FILE,
  COMMANDS,
  DEFAULT_API_URL,
  DEFAULT_AUTH_FILE,
  DEFAULT_NPM_REGISTRY_URL,
  DEFAULT_PROJECT_LIMIT,
  DEFAULT_SAVE_SUMMARY,
  DEFAULT_SITE_URL,
  DEFAULT_TIMEOUT_MS,
  LUMINE_MAIN_CHECKOUT_INSTRUCTIONS,
  LUMINE_MAIN_CHECKOUT_INSTRUCTIONS_MARKER,
  LUMINE_VERSION_CHECKOUT_INSTRUCTIONS,
  LUMINE_VERSION_CHECKOUT_INSTRUCTIONS_MARKER,
  MAIN_CHECKOUT_READONLY_COMMANDS,
  PROJECT_METADATA_DIR,
  SDK_REFERENCE_FILE,
} from "./constants.js";
import {
  adoptBuildThumbnailSuggestion,
  adoptBuildTitleSuggestion,
  declineBuildOwnerSuggestion,
  createBuild,
  fetchAllRuntimeAssets,
  forkBuild,
  listBuilds,
  listBuildSuggestions,
  listOpenSourceBuilds,
  loadBuildFiles,
  loadBuildMetadata,
  loadBuildVersionFiles,
  loadBuildVersions,
  loadContributionDiff,
  listContributionBranches,
  loadLumineCliVersionInfo,
  loadOpenSourceBuildFiles,
  maybeCheckForLumineCliUpdate,
  mergeContributionIntoMain,
  mintBuildApiToken,
  notifyBuildOwnerOfContribution,
  publishBuild,
  checkSavedLaunch,
  probePublishedBuild,
  askBuildReload,
  replaceMainWithContribution,
  resolveBranchBuild,
  saveProjectFiles,
  suggestBuildThumbnailToOwner,
  suggestBuildTitleToOwner,
  updateBuildMetadata,
  upgradeBuildProjectLimits,
} from "./api.js";
import {
  assetsCommand,
  assetsUpload,
  confirmPrompt,
  writeAssetsManifest,
} from "./assets.js";
import { thumbnailCommand } from "./thumbnail.js";
import { previewCommand, testCommand } from "./preview.js";
import { rewardsCommand, reportRewardDeclaration } from "./rewards.js";
import { cardcraftCommand } from "./cardcraft.js";
import { missionCommand } from "./mission.js";
import { chatlogCommand } from "./chatlog.js";
import {
  assertAuthScope,
  ensureAuth,
  login,
  logout,
  resolveAuth,
  saveSelectedBuild,
  whoami,
} from "./auth.js";
import { requestJson } from "./http.js";
import { sdkCommand } from "./sdk.js";
import { doctorCommand, normalizePreviewUrl } from "./doctor.js";
import { adminCommand } from "./admin.js";
import { runBuildForumCommand } from "./forum.js";
import {
  normalizeDiffSummaryInput,
  postProjectChannelMirror,
  projectChannelCommand,
  readActiveTaskState,
  resolveCanonicalRootBuildId,
  resolveTaskLeaseToken,
  validateSaveMirrorOptions,
} from "./project-channel.js";
import { agentCommand } from "./agent.js";
import { agentMcpCommand } from "./agent/mcp-server.js";
import { appMcpCommand } from "./app-mcp/server.js";
import { networkCommand } from "./network.js";
import { networkMcpCommand } from "./network-mcp.js";
import { sponsorCommand } from "./sponsor.js";
import { deleteCommand } from "./delete.js";
import {
  defaultMainCheckoutDir,
  defaultReferenceDir,
  defaultVersionCheckoutDir,
  defaultWorkspaceDir,
  formatBytes,
  parseBoolean,
  resolveBuildId,
  resolveBuildReference,
  resolveRequiredBuildId,
  shellQuote,
  toCamelCase,
  trimTrailingSlash,
} from "./util.js";
import {
  assertLocalProjectCanBeSaved,
  assertProjectFilesWithinLimits,
  collectProjectFiles,
  collectProjectLimitFindings,
  computeProjectFileHashes,
  findLocalProjectMetadata,
  isIndexHtmlPath,
  isReadOnlyProjectMetadata,
  isReadOnlyReferenceMetadata,
  removeLocalProjectFilesNotIn,
  stashLocalProjectFilesBeforePull,
  resolveProjectDirForSave,
  writeAgentInstructions,
  writeInstructionFiles,
  writeMainCheckoutMetadata,
  writeProjectFiles,
  writeVersionCheckoutMetadata,
  writeProjectMetadata,
  writeReferenceInstructions,
  writeReferenceMetadata,
  writeSdkReference,
} from "./workspace.js";

export async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.command === "network" && options.networkArgs[0] === "mcp") {
    await networkMcpCommand(options);
    return;
  }
  // MCP stdio must remain protocol-clean: no update checks, help text, or
  // other stdout can run before the server takes ownership of the stream.
  if (options.command === "agent-mcp") {
    await agentMcpCommand(options);
    return;
  }
  if (options.command === "app-mcp") {
    await appMcpCommand(options);
    return;
  }
  if (!options.help && ["post", "comment"].includes(options.command)) {
    return postCommand(options);
  }
  options.lumineCli = await loadLumineCliVersionInfo({ options });
  if (options.help) {
    printHelp();
    return;
  }
  if (options.updateCheck && !(["admin", "network"].includes(options.command) && options.json)) {
    await maybeCheckForLumineCliUpdate({ options });
  }

  if (options.command === "admin") {
    await adminCommand(options);
    return;
  }

  if (options.command === "network") {
    await networkCommand(options);
    return;
  }

  if (options.command === "sponsor") {
    await sponsorCommand(options, {
      saveWorkspace: save,
      pullWorkspace: pullBuildFiles,
      updateFromMain: updateBranchFromMain,
      uploadAssets: assetsUpload,
      notifyOwner: notifyBuildOwnerOfContribution,
      suggestThumbnail: suggestBuildThumbnailToOwner,
      thumbnailCommand,
      renameBuild,
      describeBuild,
    });
    return;
  }

  if (options.command === "agent") {
    await agentCommand(options, { saveWorkspace: save });
    return;
  }

  if (options.command === "workspace") {
    await workspace(options);
    return;
  }
  if (options.command === "login") {
    await login(options);
    return;
  }
  if (options.command === "logout") {
    await logout(options);
    return;
  }
  if (options.command === "whoami") {
    await whoami(options);
    return;
  }
  if (options.command === "new") {
    await newBuild(options);
    return;
  }
  if (options.command === "rename") {
    await renameBuild(options);
    return;
  }
  if (options.command === "describe") {
    await describeBuild(options);
    return;
  }
  if (options.command === "delete") {
    await deleteCommand(options);
    return;
  }
  if (options.command === "upgrade") {
    await upgradeProject(options);
    return;
  }
  if (options.command === "projects") {
    await projects(options);
    return;
  }
  if (options.command === "branches") {
    await branches(options);
    return;
  }
  if (options.command === "channel") {
    await projectChannelCommand(options, { resolveRequiredBuildIdOrSelected });
    return;
  }
  if (options.command === "mission") {
    await missionCommand(options);
    return;
  }

  if (options.command === "forum") {
    await forum(options);
    return;
  }
  if (options.command === "suggest") {
    await sendSuggestion(options);
    return;
  }
  if (options.command === "suggestions") {
    await suggestions(options);
    return;
  }
  if (options.command === "explore") {
    await explore(options);
    return;
  }
  if (options.command === "select") {
    await selectProject(options);
    return;
  }
  if (options.command === "pull") {
    await pull(options);
    return;
  }
  if (options.command === "reference") {
    await reference(options);
    return;
  }
  if (options.command === "fork") {
    await fork(options);
    return;
  }
  if (options.command === "diff") {
    await diff(options);
    return;
  }
  if (options.command === "merge") {
    await mergeBranch(options);
    return;
  }
  if (options.command === "replace-main") {
    await replaceMainWithBranch(options);
    return;
  }
  if (options.command === "update-from-main") {
    await updateBranchFromMain(options);
    return;
  }
  if (options.command === "save" || options.command === "push") {
    await save(options);
    return;
  }
  if (options.command === "check") {
    await check(options);
    return;
  }
  if (options.command === "versions") {
    await versionsCommand(options);
    return;
  }
  if (options.command === "restore") {
    await restoreVersion(options);
    return;
  }
  if (options.command === "launch") {
    await launch(options);
    return;
  }
  if (options.command === "sdk") {
    await sdkCommand(options);
    return;
  }
  if (options.command === "assets") {
    await assetsCommand(options);
    return;
  }
  if (options.command === "chatlog") {
    await chatlogCommand(options);
    return;
  }
  if (options.command === "rewards") {
    await rewardsCommand(options);
    return;
  }
  if (options.command === "cardcraft") {
    await cardcraftCommand(options);
    return;
  }
  if (options.command === "thumbnail") {
    await thumbnailCommand(options);
    return;
  }
  if (options.command === "preview") {
    await previewCommand(options);
    return;
  }
  if (options.command === "test") {
    await testCommand(options);
    return;
  }
  if (options.command === "doctor") {
    await doctorCommand(options);
    return;
  }

  printHelp();
}

export async function newBuild(options) {
  const title = await resolveNewBuildTitle(options);
  const description = await resolveNewBuildDescription(options);
  const auth = await ensureAuth(options);
  await assertAuthScope({ options, auth, scope: "build:write" });
  const createResult = await createBuild({
    options,
    auth,
    title,
    description,
  });
  const buildId = Number(createResult.build?.id || 0);
  if (!buildId) {
    throw new Error("Twinkle did not return a created Build.");
  }
  const result = await pullBuildFiles({ options, auth, buildId });
  await saveSelectedBuild({ options, auth, build: result.build });
  printNewBuildResult({ createResult, pullResult: result });
}

export async function renameBuild(options) {
  const title = String(options.title || "").trim();
  if (!title) {
    throw new Error(
      'Pass a title: `lumine rename "My New Build Title"` or `lumine rename --title "My New Build Title"`.',
    );
  }
  const { buildId, updatedBuild } = await updateOwnedBuildDetails({
    options,
    patch: { title },
    permissionError: (id) => `You cannot rename Build #${id}.`,
    failureMessage: "Failed to rename the Build.",
  });
  console.log(`Renamed Build #${buildId} to "${updatedBuild.title}".`);
}

export async function describeBuild(options) {
  const description = await resolveBuildDescriptionUpdate(options);
  const { updatedBuild } = await updateOwnedBuildDetails({
    options,
    patch: { description },
    permissionError: (id) => `You cannot update Build #${id}.`,
    failureMessage: "Failed to update the Build description.",
  });
  console.log(
    description
      ? `Updated description for ${formatBuildTitle(updatedBuild)}.`
      : `Cleared description for ${formatBuildTitle(updatedBuild)}.`,
  );
}

export async function upgradeProject(options) {
  if (options.positional?.length > 1) {
    throw new Error("Usage: lumine upgrade [twinkle-build-url-or-id]");
  }
  const explicitTarget = String(options.target || "").trim();
  const explicitBuildId = explicitTarget
    ? resolveRequiredBuildId(explicitTarget)
    : 0;
  if (
    explicitTarget &&
    (!Number.isSafeInteger(explicitBuildId) || explicitBuildId <= 0)
  ) {
    throw new Error("Pass a Twinkle build URL or positive integer build id.");
  }
  const auth = await ensureAuth(options);
  await assertAuthScope({ options, auth, scope: "build:write" });
  // A branch URL already contains canonical Main's id. Let the server resolve
  // numeric branch build ids, but do not require private-project read access
  // merely to translate a reviewer-provided branch URL.
  const buildId = explicitTarget
    ? explicitBuildId
    : await resolveRequiredBuildIdOrSelected(options, auth);
  if (!Number.isSafeInteger(buildId) || buildId <= 0) {
    throw new Error("Pass a Twinkle build URL or positive integer build id.");
  }
  const result = await upgradeBuildProjectLimits({
    options,
    auth,
    buildId,
  });
  const upgradedBuild = result?.build;
  const canonicalBuildId = Number(upgradedBuild?.id || 0);
  const maxFilesPerProject = Number(
    upgradedBuild?.projectLimits?.maxFilesPerProject || 0,
  );
  const maxProjectBytes = Number(
    upgradedBuild?.projectLimits?.maxProjectBytes || 0,
  );
  if (
    result?.success !== true ||
    canonicalBuildId <= 0 ||
    maxFilesPerProject <= 0 ||
    maxProjectBytes <= 0
  ) {
    throw new Error("Twinkle did not return the upgraded project limits.");
  }
  const buildLabel = formatBuildTitle(upgradedBuild);
  const limitsLabel = `${maxFilesPerProject} project files and ${formatBytes(maxProjectBytes)}`;
  console.log(
    result.changed
      ? `Upgraded ${buildLabel} to ${limitsLabel}.`
      : `${buildLabel} already has ${limitsLabel}.`,
  );
}

async function updateOwnedBuildDetails({
  options,
  patch,
  permissionError,
  failureMessage,
}) {
  const auth = await ensureAuth(options);
  await assertAuthScope({ options, auth, scope: "build:write" });
  const localProject = await findLocalProjectMetadata(
    path.resolve(options.dir || process.cwd()),
  );
  const buildId = await resolveRequiredBuildIdOrSelected(options, auth, {
    localProject,
  });
  const currentBuild = await loadBuildMetadata({ options, auth, buildId });
  if (currentBuild.canWrite === false) {
    throw new Error(permissionError(buildId));
  }
  if (Number(currentBuild.contributionRootBuildId || 0) > 0) {
    throw new Error(
      "Contribution branches use the original Build details and cannot change them.",
    );
  }
  const result = await updateBuildMetadata({
    options,
    auth,
    buildId,
    patch,
  });
  if (result?.success !== true || !result?.build) {
    throw new Error(result?.error || failureMessage);
  }
  const updatedBuild = { ...currentBuild, ...result.build };
  await saveSelectedBuild({ options, auth, build: updatedBuild });
  if (
    localProject?.rootDir &&
    Number(localProject.metadata?.buildId || 0) === buildId &&
    !isReadOnlyProjectMetadata(localProject.metadata)
  ) {
    await writeProjectMetadata({
      dir: localProject.rootDir,
      options,
      build: updatedBuild,
      manifest: localProject.metadata.manifest || null,
      pulledAt: localProject.metadata.pulledAt || null,
      lastSavedAt: localProject.metadata.lastSavedAt || null,
      filesHash: localProject.metadata.filesHash || null,
      fileHashes: localProject.metadata.fileHashes || null,
    });
  }
  return { buildId, updatedBuild };
}

export async function workspace(options) {
  const auth = await ensureAuth(options);
  const selectedBuild = options.target
    ? await loadTargetBuildMetadata({ options, auth })
    : await chooseProject({
        builds: await listBuilds({ options, auth }),
      });
  const build = await resolveEditableWorkspaceBuild({
    options,
    auth,
    build: selectedBuild,
  });

  await saveSelectedBuild({ options, auth, build });
  const result = await pullBuildFiles({ options, auth, buildId: build.id });
  await saveSelectedBuild({ options, auth, build: result.build || build });
  printPullResult(result);
}

export async function projects(options) {
  const auth = await resolveAuth(options);
  const builds = await listBuilds({ options, auth });
  printBuildList(builds);
}

export async function branches(options) {
  const auth = await resolveAuth(options);
  const requestedBuildId = await resolveRequiredBuildIdOrSelected(
    options,
    auth,
  );
  const requestedBuild = await loadBuildMetadata({
    options,
    auth,
    buildId: requestedBuildId,
  });
  const rootBuildId =
    Number(requestedBuild.contributionRootBuildId || 0) ||
    Number(requestedBuild.id || 0);
  const rootBuild =
    rootBuildId === Number(requestedBuild.id || 0)
      ? requestedBuild
      : await loadBuildMetadata({ options, auth, buildId: rootBuildId });
  const result = await listContributionBranches({
    options,
    auth,
    buildId: rootBuildId,
    limit: options.limit,
  });
  printContributionBranches({ result, rootBuild, options });
}

export async function forum(options) {
  const firstPositional = String(options.positional?.[0] || "").trim().toLowerCase();
  if (["post", "reply", "create", "delete", "like"].includes(firstPositional)) {
    throw new Error(
      'Build Forum writes are retired (read-only archive). Use `lumine channel post --prompt "..." --reply "..."` to post into your Project Channel instead.',
    );
  }
  const explicitAction = ["read", "listen"].includes(
    String(options.positional?.[0] || ""),
  );
  const maximumPositionals = explicitAction ? 2 : 1;
  if ((options.positional?.length || 0) > maximumPositionals) {
    throw new Error(
      "Usage: lumine forum [read|listen] [twinkle-build-url-or-id]",
    );
  }
  if (options.forumCursor === null) {
    throw new Error("--cursor must be a non-negative integer.");
  }
  if (options.forumPollMs === null) {
    throw new Error("--poll-ms must be an integer from 1000 through 60000.");
  }
  const auth = await resolveAuth(options);
  await assertAuthScope({ options, auth, scope: "build:read" });
  const buildId = await resolveRequiredBuildIdOrSelected(options, auth);
  await runBuildForumCommand({ options, auth, buildId });
}

// Say where the suggestion landed: a Team Chat note is read by the whole team.
export function describeSuggestionDelivery(result) {
  if (result?.delivery === "team") {
    const name = String(result.channel?.channelName || "").trim();
    return `to the Team Chat${name ? ` "${name}"` : ""}`;
  }
  return "to the owner";
}

// Sending agrees that the creator may keep their own version of what the branch
// changes. That is the branch owner's yes to give, so without a person at the
// terminal it prints the list and stops.
async function sendBranchSuggestion({ options, auth, rootBuildId, contributionBuildId }) {
  const send = (agreedCheckKey) =>
    notifyBuildOwnerOfContribution({
      options,
      auth,
      rootBuildId,
      contributionBuildId,
      note: options.note,
      agreedCheckKey,
    });
  try {
    return await send(options.agree);
  } catch (error) {
    if (error?.data?.code === "build_contribution_behind_main") {
      throw new Error(
        "Your branch is missing the latest Main. Run `lumine update-from-main`, then suggest it again.",
      );
    }
    if (error?.data?.code !== "build_contribution_creator_changes") throw error;
    const check = error.data.check || {};
    console.log("Your version changes something the project's creator made:");
    for (const change of check.changes || []) {
      if (change.isPoint) continue;
      console.log(`  ${change.what}`);
      console.log(`    yours: ${change.theirs}`);
      console.log(`    theirs: ${change.yours}`);
    }
    console.log(
      "They pick which one to keep. If they keep theirs, Lumine switches your branch to it with your AI Energy.",
    );
    const agreed = await confirmPrompt("Send it? [y/N] ");
    if (agreed) return await send(check.checkKey);
    console.log(
      agreed === null
        ? `Not sent. If the branch owner agrees, send the same note again with --agree ${check.checkKey}`
        : "Not sent.",
    );
    return null;
  }
}

export async function sendSuggestion(options) {
  const suggestionType = String(options.suggestionAction || "").trim();
  if (!["branch", "thumbnail", "title"].includes(suggestionType)) {
    throw new Error(
      'Usage: lumine suggest branch [--note <message>] | lumine suggest thumbnail | lumine suggest title "New Name" [--note <why>]',
    );
  }
  const suggestedTitle =
    suggestionType === "title"
      ? String(
          options.title || (options.positional || []).slice(1).join(" "),
        )
          .replace(/\s+/g, " ")
          .trim()
      : "";
  if (suggestionType === "title" && !suggestedTitle) {
    throw new Error('Pass the name: lumine suggest title "New Name" [--note <why>]');
  }
  const auth = await resolveAuth(options);
  await assertAuthScope({ options, auth, scope: "build:write" });
  const build = await loadTargetBuildMetadata({ options, auth });
  const { rootBuildId, contributionBuildId } =
    resolveContributionActionBuildIds(build);

  if (suggestionType === "branch") {
    const result = await sendBranchSuggestion({
      options,
      auth,
      rootBuildId,
      contributionBuildId,
    });
    if (!result) return;
    console.log(
      `Sent branch #${contributionBuildId} ${describeSuggestionDelivery(result)} of Build #${rootBuildId} for review.`,
    );
    return;
  }

  if (suggestionType === "title") {
    await suggestBuildTitleToOwner({
      options,
      auth,
      rootBuildId,
      contributionBuildId,
      title: suggestedTitle,
      note: options.note,
    });
    console.log(
      `Suggested the name "${suggestedTitle}" to the owner of Build #${rootBuildId}. They can use it from their chat or with \`lumine suggestions adopt-title\`.`,
    );
    return;
  }

  await suggestBuildThumbnailToOwner({
    options,
    auth,
    rootBuildId,
    contributionBuildId,
  });
  console.log(
    `Suggested branch #${contributionBuildId}'s thumbnail to the owner of Build #${rootBuildId}.`,
  );
}

export async function suggestions(options) {
  const auth = await resolveAuth(options);
  const rootBuildId = await resolveSuggestionRootBuildId(options, auth);
  const action = String(options.suggestionAction || "list");
  const requestedSuggestionId = Number(options.suggestionId || 0);
  if (
    action !== "list" &&
    (!Number.isSafeInteger(requestedSuggestionId) || requestedSuggestionId <= 0)
  ) {
    throw new Error(
      `Pass a suggestion ID: lumine suggestions ${action} <suggestion-id>`,
    );
  }
  const result = await listBuildSuggestions({
    options,
    auth,
    rootBuildId,
    cursor: action === "list" ? options.cursor : 0,
    suggestionId: action === "list" ? 0 : requestedSuggestionId,
  });
  const items = Array.isArray(result?.suggestions) ? result.suggestions : [];

  if (action === "list") {
    if (options.json) {
      console.log(
        JSON.stringify({
          buildId: rootBuildId,
          suggestions: items,
          hasMore: Boolean(result?.hasMore),
          nextCursor: Number(result?.nextCursor || 0) || null,
        }),
      );
      return;
    }
    printBuildSuggestions({
      rootBuildId,
      suggestions: items,
      hasMore: Boolean(result?.hasMore),
      nextCursor: Number(result?.nextCursor || 0),
    });
    return;
  }

  const suggestionId = requestedSuggestionId;
  const suggestion = items.find(
    (item) => Number(item?.id || 0) === suggestionId,
  );
  if (!suggestion) {
    throw new Error(
      `Open suggestion #${suggestionId} was not found for Build #${rootBuildId}. Run \`lumine suggestions --build ${rootBuildId}\` to refresh the inbox.`,
    );
  }
  await assertAuthScope({ options, auth, scope: "build:write" });
  const contributionBuildId = Number(suggestion.branchBuildId || 0);
  if (!contributionBuildId) {
    throw new Error(`Suggestion #${suggestionId} has no active branch.`);
  }

  if (action === "merge") {
    if (suggestion.type !== "branch") {
      throw new Error(
        `Suggestion #${suggestionId} is not a branch suggestion.`,
      );
    }
    const mergeResult = await mergeContributionIntoMain({
      options,
      auth,
      rootBuildId,
      contributionBuildId,
    });
    printContributionActionResult({
      action: "Merged",
      result: mergeResult,
      rootBuildId,
      contributionBuildId,
    });
    return;
  }

  if (action === "replace-main") {
    if (suggestion.type !== "branch") {
      throw new Error(
        `Suggestion #${suggestionId} is not a branch suggestion.`,
      );
    }
    const replaceResult = await replaceMainWithContribution({
      options,
      auth,
      rootBuildId,
      contributionBuildId,
    });
    printContributionActionResult({
      action: "Replaced main with",
      result: replaceResult,
      rootBuildId,
      contributionBuildId,
    });
    return;
  }

  if (action === "adopt-thumbnail") {
    if (suggestion.type !== "thumbnail") {
      throw new Error(
        `Suggestion #${suggestionId} is not a thumbnail suggestion.`,
      );
    }
    if (suggestion.currentThumbnailUrl && !options.assumeYes) {
      const confirmed = await confirmPrompt(
        `Replace Build #${rootBuildId}'s thumbnail with suggestion #${suggestionId}? [y/N] `,
      );
      if (confirmed === null) {
        console.log("Not a TTY — re-run with --yes to replace the thumbnail.");
        return;
      }
      if (!confirmed) {
        console.log("Aborted. Thumbnail unchanged.");
        return;
      }
    }
    const adoptResult = await adoptBuildThumbnailSuggestion({
      options,
      auth,
      rootBuildId,
      contributionBuildId,
      suggestionMessageId: suggestionId,
      thumbnailUrl: suggestion.suggestedThumbnailUrl,
    });
    const canonicalThumbnailUrl = String(
      adoptResult?.build?.thumbnailUrl || "",
    );
    console.log(
      `Applied thumbnail suggestion #${suggestionId} to Build #${rootBuildId}.`,
    );
    if (canonicalThumbnailUrl) console.log(`  ${canonicalThumbnailUrl}`);
    return;
  }

  if (action === "adopt-title") {
    if (suggestion.type !== "title") {
      throw new Error(`Suggestion #${suggestionId} is not a name suggestion.`);
    }
    if (!options.assumeYes) {
      const confirmed = await confirmPrompt(
        `Rename Build #${rootBuildId} from "${suggestion.currentTitle}" to "${suggestion.suggestedTitle}"? [y/N] `,
      );
      if (confirmed === null) {
        console.log("Not a TTY — re-run with --yes to rename the Build.");
        return;
      }
      if (!confirmed) {
        console.log("Aborted. Name unchanged.");
        return;
      }
    }
    const adoptResult = await adoptBuildTitleSuggestion({
      options,
      auth,
      rootBuildId,
      contributionBuildId,
      suggestionMessageId: suggestionId,
    });
    console.log(
      `Renamed Build #${rootBuildId} to "${String(adoptResult?.build?.title || suggestion.suggestedTitle)}" (suggestion #${suggestionId}).`,
    );
    return;
  }

  if (action === "decline") {
    const description = describeSuggestionForDecline(suggestion);
    if (!options.assumeYes) {
      const confirmed = await confirmPrompt(
        `Decline suggestion #${suggestionId} (${description}) on Build #${rootBuildId}? [y/N] `,
      );
      if (confirmed === null) {
        console.log("Not a TTY — re-run with --yes to decline the suggestion.");
        return;
      }
      if (!confirmed) {
        console.log("Aborted. Suggestion left open.");
        return;
      }
    }
    await declineBuildOwnerSuggestion({
      options,
      auth,
      rootBuildId,
      contributionBuildId,
      suggestionMessageId: suggestionId,
    });
    console.log(
      `Declined suggestion #${suggestionId} (${description}) on Build #${rootBuildId}.`,
    );
    return;
  }

  throw new Error(
    "Usage: lumine suggestions [build] | lumine suggestions merge|replace-main|adopt-thumbnail|adopt-title|decline <suggestion-id> [--build <id>]",
  );
}

function describeSuggestionForDecline(suggestion) {
  if (suggestion.type === "title") {
    return `name "${suggestion.suggestedTitle}"`;
  }
  if (suggestion.type === "thumbnail") return "thumbnail";
  const branchNumber = Number(suggestion.branchNumber || 0);
  return branchNumber
    ? `updates from branch ${branchNumber}`
    : `updates from branch #${suggestion.branchBuildId}`;
}

async function resolveSuggestionRootBuildId(options, auth) {
  const requestedBuildId = options.buildIdFlag
    ? resolveRequiredBuildId(options.buildIdFlag)
    : await resolveRequiredBuildIdOrSelected(options, auth);
  const build = await loadBuildMetadata({
    options,
    auth,
    buildId: requestedBuildId,
  });
  return Number(build?.contributionRootBuildId || 0) || Number(build?.id || 0);
}

export function printBuildSuggestions({
  rootBuildId,
  suggestions,
  hasMore = false,
  nextCursor = 0,
}) {
  console.log(`Open suggestions for Build #${rootBuildId}:`);
  if (!suggestions.length) {
    console.log(
      hasMore
        ? "No open branch, thumbnail or name suggestions on this page."
        : "No open branch, thumbnail or name suggestions.",
    );
    if (hasMore && nextCursor > 0) {
      console.log(
        `Next page: lumine suggestions --build ${rootBuildId} --cursor ${nextCursor}`,
      );
    }
    return;
  }
  for (const suggestion of suggestions) {
    const suggestionId = Number(suggestion.id || 0);
    const branchNumber = Number(suggestion.branchNumber || 0);
    const branchLabel = branchNumber
      ? `branch ${branchNumber}`
      : `branch #${suggestion.branchBuildId}`;
    const contributor = suggestion.contributorUsername || "a contributor";
    const createdAt = formatVersionTimestamp(suggestion.createdAt);
    if (suggestion.type === "branch") {
      console.log(
        `[#${suggestionId}] ${contributor} submitted ${branchLabel} (${createdAt})`,
      );
      if (suggestion.note) console.log(`  ${suggestion.note}`);
      const summary = suggestion.diffSummary || {};
      console.log(
        `  files: ${Number(summary.total || suggestion.changedFiles?.length || 0)} changed`,
      );
      if (suggestion.hasNewerWorkSinceSubmission) {
        console.log("  note: the branch changed after this suggestion");
      }
      const changes = suggestion.creatorChanges?.items || [];
      for (const change of changes) {
        console.log(`  also changes your ${change.what}`);
        console.log(`    yours: ${change.yours}`);
        console.log(`    theirs: ${change.theirs}`);
      }
      if (changes.length) {
        console.log("  merge takes theirs; to keep yours, use Accept on the card in Twinkle");
      }
      console.log(
        `  merge: lumine suggestions merge ${suggestionId} --build ${rootBuildId}`,
      );
      console.log(
        `  replace: lumine suggestions replace-main ${suggestionId} --build ${rootBuildId}`,
      );
      console.log(
        `  decline: lumine suggestions decline ${suggestionId} --build ${rootBuildId}`,
      );
      continue;
    }
    if (suggestion.type === "title") {
      console.log(
        `[#${suggestionId}] ${contributor} suggested a new name from ${branchLabel} (${createdAt})`,
      );
      console.log(`  "${suggestion.currentTitle}" → "${suggestion.suggestedTitle}"`);
      if (suggestion.note) console.log(`  ${suggestion.note}`);
      console.log(
        `  apply: lumine suggestions adopt-title ${suggestionId} --build ${rootBuildId}`,
      );
      console.log(
        `  decline: lumine suggestions decline ${suggestionId} --build ${rootBuildId}`,
      );
      continue;
    }
    console.log(
      `[#${suggestionId}] ${contributor} suggested a thumbnail from ${branchLabel} (${createdAt})`,
    );
    console.log(`  ${suggestion.suggestedThumbnailUrl}`);
    if (suggestion.hasNewerThumbnailSinceSuggestion) {
      console.log("  note: the branch has a newer thumbnail now");
    }
    console.log(
      `  apply: lumine suggestions adopt-thumbnail ${suggestionId} --build ${rootBuildId}`,
    );
    console.log(
      `  decline: lumine suggestions decline ${suggestionId} --build ${rootBuildId}`,
    );
  }
  if (hasMore && nextCursor > 0) {
    console.log(
      `Next page: lumine suggestions --build ${rootBuildId} --cursor ${nextCursor}`,
    );
  }
}

export async function explore(options) {
  const auth = await resolveAuth(options);
  const builds = await listOpenSourceBuilds({ options, auth });
  printOpenSourceBuildList(builds, options);
}

export async function selectProject(options) {
  const auth = await resolveAuth(options);
  const selectedBuild = options.target
    ? await loadTargetBuildMetadata({ options, auth })
    : await chooseProject({
        builds: await listBuilds({ options, auth }),
      });
  const build = await resolveEditableWorkspaceBuild({
    options,
    auth,
    build: selectedBuild,
  });
  await saveSelectedBuild({ options, auth, build });
  console.log(
    `Selected ${formatBuildTitle(build)}. Run \`lumine pull\` to get the files.`,
  );
}

export async function pull(options) {
  if (options.pullPublished && options.versionProvided)
    throw new Error("Choose --published or --version, not both.");
  if (options.versionProvided && !(options.pullVersion > 0)) {
    throw new Error(
      "Pass a save number: `lumine pull --version <n>` (run `lumine versions` to see save numbers).",
    );
  }
  const auth = await resolveAuth(options);
  const workDir = path.resolve(options.dir || process.cwd());
  const localProject = await findLocalProjectMetadata(workDir);
  const cliTaskId =
    options.task && Number(options.task) > 0
      ? Math.floor(Number(options.task))
      : 0;
  const cliTaskLeaseToken =
    cliTaskId > 0
      ? await resolveTaskLeaseToken({
          dir: workDir,
          taskId: cliTaskId,
          explicitLeaseToken: options.leaseToken,
        })
      : "";
  const activeTaskState =
    cliTaskId > 0 ? await readActiveTaskState(workDir) : null;
  const requestedBuildId =
    cliTaskId > 0 &&
    !options.target &&
    Number(activeTaskState?.taskId) === cliTaskId &&
    Number(activeTaskState?.buildId) > 0
      ? Number(activeTaskState.buildId)
      : await resolveRequiredBuildIdOrSelected(
          options,
          auth,
          options.pullMain ? { localProject } : {},
        );
  const selectedBuild = await loadBuildMetadata({
    options,
    auth,
    buildId: requestedBuildId,
    cliTaskId,
    cliTaskLeaseToken,
  });
  if (options.pullPublished || options.pullVersion > 0) {
    await pullVersionBuildFiles({ options, auth, build: selectedBuild });
    return;
  }
  if (options.pullMain) {
    await pullMainBuildFiles({ options, auth, build: selectedBuild });
    return;
  }
  const build =
    cliTaskId > 0
      ? selectedBuild
      : await resolveEditableWorkspaceBuild({
          options,
          auth,
          build: selectedBuild,
        });
  const result = await pullBuildFiles({
    options,
    auth,
    buildId: build.id,
    cliTaskId,
    cliTaskLeaseToken,
  });
  await saveSelectedBuild({ options, auth, build: result.build });
  printPullResult(result);
}

// Sync a contribution branch with its team project's main: the server runs a
// three-way merge (auto-merging where it can, writing git-style conflict
// markers where it cannot) and saves the result to the branch. When run inside
// the branch's workspace, local edits are sent along as the branch's pending
// state and the merged files are written back to disk.
export async function updateBranchFromMain(options) {
  const auth = await resolveAuth(options);
  await assertAuthScope({ options, auth, scope: "build:write" });
  const localProject = await findLocalProjectMetadata(
    path.resolve(options.dir || process.cwd()),
  );
  const buildId = await resolveRequiredBuildIdOrSelected(options, auth, {
    localProject,
  });
  const build = await loadBuildMetadata({ options, auth, buildId });
  const rootBuildId = Number(build?.contributionRootBuildId || 0);
  const contributionBuildId = Number(build?.id || 0);
  if (!rootBuildId || !contributionBuildId) {
    throw new Error(
      "update-from-main only applies to contribution branches of a team project. Pull the team project first so your branch workspace exists.",
    );
  }
  let dir = null;
  let projectFiles = null;
  let baseFilesHash = null;
  if (Number(localProject?.metadata?.buildId || 0) === contributionBuildId) {
    dir = resolveProjectDirForSave({ options, localProject });
    projectFiles = await collectProjectFiles(dir);
    baseFilesHash =
      typeof localProject?.metadata?.filesHash === "string" &&
      localProject.metadata.filesHash.trim()
        ? localProject.metadata.filesHash.trim()
        : null;
    if (!baseFilesHash) {
      throw new Error(
        "This branch workspace has no verified server file base. Run `lumine pull` before `lumine update-from-main` so local edits cannot overwrite newer branch work.",
      );
    }
  }
  let result;
  try {
    result = await requestJson({
      method: "POST",
      url: `${options.apiUrl}/build/${rootBuildId}/contributions/${contributionBuildId}/update-from-main`,
      authToken: auth.token,
      body: {
        ...(projectFiles ? { projectFiles, baseFilesHash } : {}),
        // Only an explicit --stop-lumine stops a Lumine run working on the
        // branch (like its Stop button) before the update.
        ...(options.stopLumine ? { stopActiveRun: true } : {}),
      },
      // The server waits (up to 20 s) for the stopped run to finish first.
      timeoutMs: options.stopLumine
        ? Math.max(Number(options.timeoutMs) || 0, 90_000)
        : options.timeoutMs,
    });
  } catch (error) {
    // Without --stop-lumine the server refuses, before writing anything,
    // while a Lumine run is working on this branch.
    if (error?.data?.code === "build_lumine_run_active") {
      throw new Error(
        options.stopLumine
          ? `${error.message} Nothing was changed.`
          : "Wait for Lumine to finish first. Lumine is working on this branch; run `lumine update-from-main` again when it is done, or rerun with --stop-lumine to stop it now (its unfinished changes are dropped). Nothing was changed.",
      );
    }
    if (error?.data?.code === "build_project_files_stale") {
      throw new Error(
        [
          "Update from main rejected: this branch changed on the server after the workspace was loaded.",
          "Run `lumine pull` to load the canonical branch first, then reapply the backed-up local edits and retry.",
        ].join("\n"),
      );
    }
    throw error;
  }
  const mergedFiles = Array.isArray(result.projectFiles)
    ? result.projectFiles
    : [];
  if (dir && mergedFiles.length > 0) {
    await writeProjectFiles({ dir, files: mergedFiles });
    await removeLocalProjectFilesNotIn({ dir, files: mergedFiles });
    const refreshed = await loadBuildMetadata({
      options,
      auth,
      buildId: contributionBuildId,
    }).catch(() => null);
    const returnedContribution =
      Number(result?.contribution?.id || 0) === contributionBuildId
        ? result.contribution
        : null;
    // The sync response has already committed these files and their hash. A
    // transient follow-up metadata failure must not leave the workspace with
    // its pre-merge base hash, or its next legitimate save will be rejected.
    // Preserve CLI permission fields from the confirmed pre-sync load when
    // falling back to the canonical contribution returned by the mutation.
    const metadataBuild = refreshed || {
      ...build,
      ...(returnedContribution || {}),
      id: contributionBuildId,
    };
    await writeProjectMetadata({
      dir,
      options,
      build: metadataBuild,
      manifest: localProject?.metadata?.manifest || null,
      pulledAt: new Date().toISOString(),
      filesHash: typeof result.filesHash === "string" ? result.filesHash : null,
      fileHashes: Array.isArray(mergedFiles) ? computeProjectFileHashes(mergedFiles) : null,
    });
  }
  printUpdateFromMainResult({ result, build, dir, mergedFiles });
}

export async function reference(options) {
  const auth = await resolveAuth(options);
  const buildId = await resolveRequiredBuildIdOrSelected(options, auth);
  const result = await pullReferenceFiles({ options, auth, buildId });
  printReferenceResult(result);
}

export async function fork(options) {
  const auth = await resolveAuth(options);
  await assertAuthScope({ options, auth, scope: "build:write" });
  const buildId = await resolveRequiredBuildIdOrSelected(options, auth);
  const forkResult = await forkBuild({ options, auth, buildId });
  const forkedBuildId = Number(forkResult.build?.id || 0);
  if (!forkedBuildId) {
    throw new Error("Twinkle did not return a forked Build.");
  }
  const result = await pullBuildFiles({
    options,
    auth,
    buildId: forkedBuildId,
  });
  await saveSelectedBuild({ options, auth, build: result.build });
  printForkResult({ forkResult, pullResult: result });
}

export async function diff(options) {
  const auth = await resolveAuth(options);
  const build = await loadTargetBuildMetadata({ options, auth });
  const { rootBuildId, contributionBuildId } =
    resolveContributionActionBuildIds(build);
  const result = await loadContributionDiff({
    options,
    auth,
    rootBuildId,
    contributionBuildId,
  });
  printContributionDiff({ result, build });
}

export async function mergeBranch(options) {
  const auth = await resolveAuth(options);
  await assertAuthScope({ options, auth, scope: "build:write" });
  const build = await loadTargetBuildMetadata({ options, auth });
  const { rootBuildId, contributionBuildId } =
    resolveContributionActionBuildIds(build);
  const result = await mergeContributionIntoMain({
    options,
    auth,
    rootBuildId,
    contributionBuildId,
  });
  printContributionActionResult({
    action: "Merged",
    result,
    rootBuildId,
    contributionBuildId,
  });
}

export async function replaceMainWithBranch(options) {
  const auth = await resolveAuth(options);
  await assertAuthScope({ options, auth, scope: "build:write" });
  const build = await loadTargetBuildMetadata({ options, auth });
  const { rootBuildId, contributionBuildId } =
    resolveContributionActionBuildIds(build);
  const result = await replaceMainWithContribution({
    options,
    auth,
    rootBuildId,
    contributionBuildId,
  });
  printContributionActionResult({
    action: "Replaced main with",
    result,
    rootBuildId,
    contributionBuildId,
  });
}

export async function save(options) {
  // P1 #11: Validate mirror flag pairing & client-side secret scan BEFORE saving files.
  const shouldMirrorSave = validateSaveMirrorOptions(options);
  const auth = await resolveAuth(options);
  await assertAuthScope({ options, auth, scope: "build:write" });
  const localProject = await findLocalProjectMetadata(
    path.resolve(options.dir || process.cwd()),
  );
  assertLocalProjectCanBeSaved(localProject);
  let buildId = await resolveRequiredBuildIdOrSelected(options, auth, {
    localProject,
  });
  const cliTaskId =
    options.task && Number(options.task) > 0
      ? Math.floor(Number(options.task))
      : 0;
  const dir = resolveProjectDirForSave({ options, localProject });
  const cliTaskLeaseToken =
    cliTaskId > 0
      ? await resolveTaskLeaseToken({
          dir,
          taskId: cliTaskId,
          explicitLeaseToken: options.leaseToken,
        })
      : "";
  let build = await resolveBuildForSave({
    options,
    auth,
    buildId,
    localProject,
    cliTaskId,
    cliTaskLeaseToken,
  });
  if (build?.canWrite === false && cliTaskId <= 0) {
    throw new Error(
      "This checkout is read-only for the current CLI login. Pull or diff it for review, then merge or replace main from the project owner workflow.",
    );
  }
  buildId = Number(build?.id || buildId);
  const files = await collectProjectFiles(dir);
  assertProjectFilesWithinLimits(files, build?.projectLimits, {
    savedFileHashes:
      Number(localProject?.metadata?.buildId || 0) === Number(buildId)
        ? localProject?.metadata?.fileHashes || null
        : null,
  });
  // Only claim a base snapshot when this workspace was pulled from the same
  // build we are saving to. Missing filesHash used to mean "unguarded save",
  // which let stale checkouts silently rewind newer server versions — refuse
  // that path unless --force is explicit.
  const metadataBuildId = Number(localProject?.metadata?.buildId || 0);
  const metadataFilesHash =
    typeof localProject?.metadata?.filesHash === "string" &&
    localProject.metadata.filesHash.trim()
      ? localProject.metadata.filesHash.trim()
      : null;
  const baseFilesHash =
    !options.force && metadataBuildId === Number(buildId) && metadataFilesHash
      ? metadataFilesHash
      : null;
  if (!options.force && !baseFilesHash) {
    throw new Error(
      [
        "Save refused: this workspace has no filesHash (server snapshot token).",
        "That usually means an old or stale checkout that never recorded what",
        "it was based on — saving it would overwrite the server without a guard.",
        "Run `lumine pull` to sync with the server (local edits are preserved),",
        "then save again. To intentionally overwrite the server with these",
        "local files, re-run with --force.",
      ].join("\n"),
    );
  }
  if (options.force && !baseFilesHash) {
    console.error(
      "lumine: warning — saving with --force and no filesHash; this overwrites the server project with local files and skips the stale-workspace guard.",
    );
  }
  let result;
  try {
    result = await saveProjectFiles({
      options,
      auth,
      buildId,
      files,
      summary: options.summary || DEFAULT_SAVE_SUMMARY,
      baseFilesHash,
      savedFileHashes: baseFilesHash ? localProject.metadata.fileHashes || null : null,
      force: Boolean(options.force),
      cliTaskId,
      cliTaskLeaseToken,
    });
  } catch (error) {
    if (error?.data?.code === "build_project_files_stale") {
      throw new Error(
        [
          "Save rejected: the project changed on the server since this workspace was pulled",
          "(for example a merged branch or a save from another session).",
          "Run `lumine pull` to sync the canonical server files first,",
          "or re-run with --force to overwrite the server's current files anyway.",
        ].join("\n"),
      );
    }
    if (error?.data?.code === "build_project_files_base_required") {
      throw new Error(
        [
          "Save rejected: the server requires a filesHash base for this project",
          "(non-empty projects cannot be saved from a workspace that never",
          "recorded its server snapshot).",
          "Run `lumine pull` to establish a base, then save again,",
          "or re-run with --force to overwrite deliberately.",
        ].join("\n"),
      );
    }
    throw error;
  }
  build = result.build ? { ...build, ...result.build } : build;
  if (result.copilotPolicy?.limits) {
    build = {
      ...build,
      projectLimits: {
        maxProjectBytes: result.copilotPolicy.limits.maxProjectBytes,
        maxFilesPerProject: result.copilotPolicy.limits.maxFilesPerProject,
        maxFileLines: result.copilotPolicy.limits.maxFileLines,
      },
    };
  }
  if (!build) {
    build = (await loadBuildMetadata({ options, auth, buildId }).catch(
      () => null,
    )) || {
      id: buildId,
      title: `Build ${buildId}`,
    };
  }
  await saveSelectedBuild({ options, auth, build });
  await writeProjectMetadata({
    dir,
    options,
    build,
    manifest: result.projectManifest || null,
    lastSavedAt: new Date().toISOString(),
    filesHash: typeof result.filesHash === "string" ? result.filesHash : null,
    fileHashes: computeProjectFileHashes(files),
  });
  if (!options.quiet && !options.json) {
    printSaveResult({
      result,
      build,
      dir,
      files,
      publishRequested: Boolean(options.publish),
    });
  }

  let channelMirror = null;
  let channelMirrorError = null;
  if (shouldMirrorSave) {
    const savedVersionId = Number(
      result?.artifactVersionId || result?.versionId || 0,
    );
    const diffSummary = normalizeDiffSummaryInput({
      filesChanged: Array.isArray(files) ? files.length : 0,
      paths: Array.isArray(files)
        ? files.slice(0, 12).map((f) => f.path).filter(Boolean)
        : [],
    });
    const canonicalRootBuildId = resolveCanonicalRootBuildId(buildId, build);
    try {
      channelMirror = await postProjectChannelMirror({
        options,
        auth,
        buildId: canonicalRootBuildId,
        prompt: options.mirrorPrompt,
        reply: options.mirrorReply,
        artifactVersionId: savedVersionId || undefined,
        sourceMessageId: options.sourceMessage,
        agentLabel: options.mirrorAgent || options.agent,
        diffSummary,
        idempotencyKey: options.idempotencyKey,
      });
      if (!options.quiet && !options.json) {
        console.log(
          `Mirrored save to Project Channel #${channelMirror.channelId} [via Lumine CLI].`,
        );
      }
    } catch (mirrorErr) {
      // P1 #11: Never abort jsonReceipt or --publish if post-save mirroring fails.
      channelMirrorError = String(mirrorErr?.message || mirrorErr);
      if (!options.quiet && !options.json) {
        console.error(
          `Warning: save succeeded, but Project Channel mirror failed: ${channelMirrorError}`,
        );
      }
    }
  } else if (
    !options.noMirror &&
    !options.quiet &&
    !options.json &&
    build?.projectChannelSummary?.channelId
  ) {
    const savedVersionId = Number(
      result?.artifactVersionId || result?.versionId || 0,
    );
    console.log(
      `Project Channel active: mirror this turn with \`lumine channel post --prompt "..." --reply "..."${savedVersionId ? ` --version ${savedVersionId}` : ""}\`.`,
    );
  }

  const jsonReceipt = (publication = null, ok = true) => {
    if (options.json && !options.quiet)
      console.log(
        JSON.stringify({
          ...result,
          schemaVersion: 1,
          ok,
          build,
          publication,
          ...(channelMirror ? { channelMirror } : {}),
          ...(channelMirrorError ? { channelMirrorError } : {}),
        }),
      );
  };
  if (options.publish) {
    if (build?.canPublish === false) {
      if (!options.json) console.log(
        "Saved to your branch. The project owner can merge or replace main from Twinkle.",
      );
      jsonReceipt({ published: false, reason: "contribution_requires_owner" });
      return result;
    }
    let publish;
    try {
      publish = await publishBuild({
        options,
        buildId,
        auth,
        cliTaskId,
        cliTaskLeaseToken,
      });
    }
    catch (error) {
      // Saving already succeeded. Preserve its exact receipt even if the
      // separate publication fails; the command still exits nonzero.
      jsonReceipt({ published: false, error: String(error?.message || error) }, false);
      throw error;
    }
    const reloadAsk = options.askReload ? await askReloadAfterPublish({ options, buildId, auth }) : null;
    if (options.json) {
      build = publish.build || build;
      jsonReceipt({ published: true, skipped: Boolean(publish.skipped), build: publish.build || null, ...(reloadAsk ? { askReload: reloadAsk } : {}) });
      return result;
    }
    if (publish.skipped) {
      console.log("Publish skipped: already up to date.");
    } else {
      console.log("Publish complete.");
    }
    if (reloadAsk) console.log(reloadAskLine(reloadAsk));
    console.log(
      `Release status: ${publish.build?.releaseStatus?.state || "unknown"}`,
    );
    console.log(`App: ${options.siteUrl}/app/${buildId}`);
  }
  jsonReceipt();
  return result;
}

async function resolveOptionalCliTaskLeaseForBuild({ options, buildId, dir }) {
  const explicitTaskId =
    options.task && Number(options.task) > 0
      ? Math.floor(Number(options.task))
      : 0;
  if (explicitTaskId > 0) {
    const leaseToken = await resolveTaskLeaseToken({
      dir,
      taskId: explicitTaskId,
      explicitLeaseToken: options.leaseToken,
    });
    return { cliTaskId: explicitTaskId, cliTaskLeaseToken: leaseToken };
  }
  const activeTask = await readActiveTaskState(dir);
  if (
    activeTask &&
    Number(activeTask.buildId) === Number(buildId) &&
    Number(activeTask.taskId) > 0 &&
    String(activeTask.leaseToken || "").trim()
  ) {
    return {
      cliTaskId: Number(activeTask.taskId),
      cliTaskLeaseToken: String(activeTask.leaseToken).trim(),
    };
  }
  return { cliTaskId: 0, cliTaskLeaseToken: "" };
}

export async function check(options) {
  const auth = await resolveAuth(options);
  const localProject = await findLocalProjectMetadata(
    path.resolve(options.dir || process.cwd()),
  );
  const dir = localProject?.rootDir || path.resolve(options.dir || process.cwd());
  const buildId = await resolveRequiredBuildIdOrSelected(options, auth, {
    localProject,
  });
  const { cliTaskId, cliTaskLeaseToken } =
    await resolveOptionalCliTaskLeaseForBuild({ options, buildId, dir });
  const canonicalBuild = await loadBuildMetadata({
    options,
    auth,
    buildId,
    cliTaskId,
    cliTaskLeaseToken,
  });
  await reportLocalProjectFindings(options, canonicalBuild?.projectLimits);
  await reportRewardDeclaration({ options, auth, buildId });
  const launchCheckUrl = new URL(
    `${options.apiUrl}/cli/build/${buildId}/launch-check`,
  );
  if (cliTaskId > 0) launchCheckUrl.searchParams.set("taskId", String(cliTaskId));
  const result = await requestJson({
    url: launchCheckUrl.toString(),
    authToken: auth.token,
    ...(cliTaskId > 0 && cliTaskLeaseToken
      ? {
          headers: {
            "X-Lumine-Task-Id": String(cliTaskId),
            "X-Lumine-Task-Lease": cliTaskLeaseToken,
          },
        }
      : {}),
    timeoutMs: options.validationTimeoutMs ?? options.timeoutMs,
  });
  printCheck(result);
  if (!result.ok) process.exitCode = 1;
}

// Local half of `lumine check`: validate the workspace against the canonical
// project limits fetched by check(), so a newly approved allowance works
// immediately without requiring another pull just to refresh local metadata.
export async function reportLocalProjectFindings(
  options,
  canonicalProjectLimits,
) {
  const localProject = await findLocalProjectMetadata(
    path.resolve(options.dir || process.cwd()),
  );
  if (!localProject?.rootDir || localProject?.metadata?.readOnly) return;
  let files;
  try {
    files = await collectProjectFiles(localProject.rootDir);
  } catch (error) {
    console.error(`Local check failed: ${error?.message || error}`);
    process.exitCode = 1;
    return;
  }
  const { errors, warnings } = collectProjectLimitFindings(
    files,
    canonicalProjectLimits || localProject?.metadata?.build?.projectLimits,
    { savedFileHashes: localProject?.metadata?.fileHashes || null },
  );
  for (const warning of warnings) {
    console.error(`Local check warning: ${warning}`);
  }
  for (const errorMessage of errors) {
    console.error(`Local check error: ${errorMessage}`);
  }
  if (errors.length > 0) {
    process.exitCode = 1;
  } else {
    console.log(
      `Local check: ${files.length} project file${files.length === 1 ? "" : "s"} within limits.`,
    );
  }
}

// lumine save --publish --ask-reload / lumine launch --ask-reload: after the
// release, players with an older version open see "This app was updated.
// Reload" (drawn by the website). A failure never undoes the publish.
export async function askReloadAfterPublish({ options, buildId, auth, ask = askBuildReload }) {
  try {
    const response = await ask({ options, buildId, auth });
    return { asked: true, artifactVersionId: response?.artifactVersionId ?? null };
  } catch (error) {
    process.exitCode = 1;
    return { asked: false, error: String(error?.data?.error || error?.message || error) };
  }
}
export function reloadAskLine(reloadAsk) {
  return reloadAsk.asked
    ? `Players with an older version open were asked to reload (version ${reloadAsk.artifactVersionId}).`
    : `Published, but asking players to reload failed: ${reloadAsk.error}`;
}

export async function launch(options) {
  const auth = await resolveAuth(options);
  const localProject = await findLocalProjectMetadata(
    path.resolve(options.dir || process.cwd()),
  );
  const dir = localProject?.rootDir || path.resolve(options.dir || process.cwd());
  const preliminaryBuildId = await resolveRequiredBuildIdOrSelected(
    options,
    auth,
    { localProject },
  );
  const { cliTaskId, cliTaskLeaseToken } =
    await resolveOptionalCliTaskLeaseForBuild({
      options,
      buildId: preliminaryBuildId,
      dir,
    });
  if (options.saveFirst) {
    await save({
      ...options,
      ...(cliTaskId > 0
        ? { task: cliTaskId, leaseToken: cliTaskLeaseToken }
        : {}),
      publish: false,
      saveFirst: false,
    });
  }
  const buildId = preliminaryBuildId;
  const checkResult = await checkSavedLaunch({
    options, auth, buildId, cliTaskId, cliTaskLeaseToken,
  });
  printCheck(checkResult);
  const launchOk =
    typeof checkResult.launchOk === "boolean"
      ? checkResult.launchOk
      : checkResult.ok;
  if (!checkResult.ok || !launchOk) {
    process.exitCode = 1;
    return;
  }

  const publish = await publishBuild({
    options,
    buildId,
    auth,
    cliTaskId,
    cliTaskLeaseToken,
  });
  const build = publish.build || checkResult.build || {};
  const { appUrl, versionId, appProbe, previewProbe } =
    await probePublishedBuild({ options, auth, buildId, build });

  if (publish.skipped) {
    console.log("Publish skipped: already up to date.");
  } else {
    console.log("Publish complete.");
  }
  if (options.askReload) console.log(reloadAskLine(await askReloadAfterPublish({ options, buildId, auth })));
  console.log(`App: ${appUrl}`);
  console.log(
    `Prod shell: ${appProbe.ok ? "ok" : "fail"} ${appProbe.status} bytes=${appProbe.bytes}`,
  );
  if (previewProbe) {
    console.log(
      `Published preview: ${previewProbe.ok ? "ok" : "fail"} ` +
        `${previewProbe.status} bytes=${previewProbe.bytes}`,
    );
  }

  if (!appProbe.ok || (previewProbe && !previewProbe.ok) || !versionId) {
    process.exitCode = 1;
  }
}

export function printCheck(result) {
  const checks = result.checks || {};
  console.log(`Saved project validation: ${result.ok ? "ok" : "fail"}`);
  console.log(
    `Publishing readiness: ${result.launchOk === true ? "ready" : "blocked"}`,
  );
  if (checks.canonicalBuild?.ok === false) {
    console.log(
      "This is a contribution branch. Validate local changes, save, then suggest the branch. The main app owner merges and publishes it.",
    );
  }
  console.log(
    "Saved checks use the server version; local workspace changes must be saved before these results describe them.",
  );
  if (checks.canonicalBuild) {
    console.log(
      `- canonical build: ${checks.canonicalBuild.ok ? "ok" : "fail"}`,
    );
  }
  console.log(
    `- project files: ${checks.projectFiles?.ok ? "ok" : "fail"} ` +
      `files=${checks.projectFiles?.fileCount ?? 0}`,
  );
  console.log(`- toolchain: ${checks.toolchain?.ok ? "ok" : "fail"}`);
  if (checks.publishPermission) {
    console.log(
      `- publish permission: ${checks.publishPermission.ok ? "ok" : "fail"}`,
    );
    if (checks.publishPermission.reason) {
      console.log(`  ${checks.publishPermission.reason}`);
    }
  }
  if (checks.rewardApproval) {
    console.log(
      `- XP/Coins approval: ${checks.rewardApproval.ok ? "ok" : "blocked"}`,
    );
    if (checks.rewardApproval.reason)
      console.log(`  ${checks.rewardApproval.reason}`);
  }
  if (typeof result.launchOk === "boolean") {
    console.log(`- launch gate: ${result.launchOk ? "ok" : "fail"}`);
  }
  console.log(
    `- conflict markers: ${checks.conflictMarkers?.ok ? "ok" : "fail"}`,
  );
  for (const diagnostic of checks.toolchain?.diagnostics || []) {
    console.log(
      `  ${diagnostic.kind} ${diagnostic.filePath}` +
        `${diagnostic.line ? `:${diagnostic.line}` : ""} ${diagnostic.message}`,
    );
  }
  for (const conflictPath of checks.conflictMarkers?.paths || []) {
    console.log(`  conflict marker: ${conflictPath}`);
  }
  // Platform-rule notices never fail a check or a launch; they point at code
  // that will not work inside Twinkle's frame (see Platform Rules in AGENTS.md).
  const notices = checks.platformRuleNotices?.diagnostics || [];
  if (notices.length) {
    console.log(
      `- platform rule notices: ${checks.platformRuleNotices.count} (do not block)`,
    );
    for (const diagnostic of notices) {
      console.log(
        `  ${diagnostic.kind} ${diagnostic.filePath}` +
          `${diagnostic.line ? `:${diagnostic.line}` : ""} ${diagnostic.message}`,
      );
    }
  }
}

export async function loadTargetBuildMetadata({ options, auth }) {
  const buildId = await resolveRequiredBuildIdOrSelected(options, auth);
  return await loadBuildMetadata({ options, auth, buildId });
}

export async function resolveBuildForSave({
  options,
  auth,
  buildId,
  localProject,
  cliTaskId = 0,
  cliTaskLeaseToken = "",
}) {
  const localBuild = localProject?.metadata?.build;
  const localBuildId =
    Number(localBuild?.id || 0) || Number(localProject?.metadata?.buildId || 0);
  // Save is already an online operation. Refresh the server-owned Build
  // metadata before enforcing permissions and project limits so a newly
  // approved Main allowance (inherited by branches) works without re-pulling.
  const canonicalBuild = await loadBuildMetadata({
    options,
    auth,
    buildId,
    cliTaskId,
    cliTaskLeaseToken,
  });
  const build =
    localBuild && localBuildId === Number(buildId)
      ? { ...localBuild, ...canonicalBuild, id: buildId }
      : canonicalBuild;
  // P1-3: Delegated CLI tasks save directly to the founder's buildId using
  // the task lease — never redirect onto a collaborator contribution branch.
  if (cliTaskId > 0) {
    return build;
  }
  return await resolveEditableWorkspaceBuild({
    options,
    auth,
    build,
    skipWriteScopeCheck: true,
  });
}

export async function resolveEditableWorkspaceBuild({
  options,
  auth,
  build,
  skipWriteScopeCheck = false,
}) {
  if (!shouldUseContributionBranch(build)) return build;

  if (!skipWriteScopeCheck) {
    await assertAuthScope({ options, auth, scope: "build:write" });
  }
  const branch = await ensureDefaultContributionBranch({
    options,
    auth,
    build,
  });
  console.log(
    `Using your branch ${formatBuildTitle(branch)} for team project ${formatBuildTitle(build)}.`,
  );
  return branch;
}

export function shouldUseContributionBranch(build) {
  return (
    build?.role === "collaborator" &&
    build.canWrite !== true &&
    !isContributionBranch(build)
  );
}

// A canonical team build the viewer contributes to: plain pull/restore would
// switch to their contribution branch, so version-history follow-up commands
// for THIS build's history need --main. An owner's canonical build is their
// editable workspace and never needs it.
export function isCollaboratorMainBuild(build) {
  return (
    build?.role === "collaborator" &&
    build.canWrite !== true &&
    !Number(build?.contributionRootBuildId || 0)
  );
}

export async function ensureDefaultContributionBranch({
  options,
  auth,
  build,
}) {
  const rootBuildId =
    Number(build?.contributionRootBuildId || 0) || Number(build?.id || 0);
  if (!rootBuildId) {
    throw new Error("Could not resolve the team project for this branch.");
  }

  const result = await requestJson({
    method: "POST",
    url: `${options.apiUrl}/build/${rootBuildId}/contributions/default-branch`,
    authToken: auth.token,
    body: {},
    timeoutMs: options.timeoutMs,
  });
  const branchId = Number(result.build?.id || 0);
  if (!branchId) {
    throw new Error("Twinkle did not return a contribution branch.");
  }

  return await loadBuildMetadata({
    options,
    auth,
    buildId: branchId,
  }).catch(() =>
    normalizeContributionBranchBuild({
      branch: result.build,
      sourceBuild: build,
    }),
  );
}

export function normalizeContributionBranchBuild({ branch, sourceBuild }) {
  const branchId = Number(branch?.id || 0);
  return {
    ...branch,
    id: branchId,
    title: branch?.title || `Branch ${branchId}`,
    role: "owner",
    ownerUsername:
      branch?.ownerUsername ||
      branch?.username ||
      sourceBuild?.ownerUsername ||
      null,
    canWrite: true,
    canPublish: false,
    contributionStatus: branch?.contributionStatus || "draft",
    contributionRootBuildId:
      Number(branch?.contributionRootBuildId || sourceBuild?.id || 0) || null,
    contributionContributorId:
      Number(branch?.contributionContributorId || branch?.userId || 0) || null,
    contributionBranchNumber:
      Number(branch?.contributionBranchNumber || 0) || null,
    projectLimits: branch?.projectLimits || sourceBuild?.projectLimits || null,
  };
}

export async function chooseProject({ builds }) {
  if (!builds.length) {
    throw new Error("No owned or team Twinkle builds were found.");
  }
  if (builds.length === 1) {
    console.log(`Selected ${formatBuildTitle(builds[0])}.`);
    return builds[0];
  }
  if (!input.isTTY || !output.isTTY) {
    throw new Error(
      "Choose a project by running `lumine select <twinkle-build-url>`.",
    );
  }

  printBuildList(builds);
  const rl = readline.createInterface({ input, output });
  try {
    while (true) {
      const answer = await rl.question("Choose a project number: ");
      const index = Number(answer.trim());
      if (Number.isInteger(index) && index >= 1 && index <= builds.length) {
        return builds[index - 1];
      }
      console.log(`Enter a number from 1 to ${builds.length}.`);
    }
  } finally {
    rl.close();
  }
}

export async function pullBuildFiles({
  options,
  auth,
  buildId,
  cliTaskId = 0,
  cliTaskLeaseToken = "",
}) {
  const result = await loadBuildFiles({
    options,
    auth,
    buildId,
    includeContent: true,
    cliTaskId,
    cliTaskLeaseToken,
  });
  const build = result.build || { id: buildId, title: `Build ${buildId}` };
  const files = Array.isArray(result.projectFiles) ? result.projectFiles : [];
  const dir = path.resolve(options.dir || defaultWorkspaceDir(build));
  // Preserve local work BEFORE server files land: pull is the recommended
  // stale-save recovery step, and the edits that triggered the rejection are
  // usually in files the server snapshot also contains — writing first would
  // destroy them. Extras (paths not in the snapshot) are moved out so the
  // pulled hash's claim that this workspace matches the server stays true;
  // modified tracked files are copied so the pre-pull content stays
  // recoverable after the overwrite.
  const { movedPaths, backedUpPaths } = await stashLocalProjectFilesBeforePull({
    dir,
    files,
  });
  await writeProjectFiles({ dir, files });
  const stashDirLabel = path.join(PROJECT_METADATA_DIR, "removed");
  if (!options.quiet && movedPaths.length > 0) {
    console.log(
      `Moved ${movedPaths.length} local file${movedPaths.length === 1 ? "" : "s"} not in the server project to ${stashDirLabel}/: ${movedPaths.join(", ")}`,
    );
  }
  if (!options.quiet && backedUpPaths.length > 0) {
    console.log(
      `Backed up ${backedUpPaths.length} locally modified file${backedUpPaths.length === 1 ? "" : "s"} to ${stashDirLabel}/ before overwriting with the server version: ${backedUpPaths.join(", ")}`,
    );
  }
  await writeAgentInstructions({ dir });
  await writeSdkReference({ dir });
  await writeProjectMetadata({
    dir,
    options,
    build,
    manifest: result.projectManifest || null,
    pulledAt: new Date().toISOString(),
    filesHash: typeof result.filesHash === "string" ? result.filesHash : null,
    fileHashes: computeProjectFileHashes(files),
  });
  // Best-effort asset manifest so terminal agents know what media already
  // exists (the workspace UI gives Lumine the same context). Never fail the
  // pull over it.
  let assetCount = null;
  if (!options.skipAssetManifest) {
    try {
      const { token } = await mintBuildApiToken({
        options,
        auth,
        buildId: Number(build.id || buildId),
        scopes: ["files:read"],
      });
      const { assets, usage, projectAssets } = await fetchAllRuntimeAssets({
        options,
        auth,
        buildId: Number(build.id || buildId),
        buildApiToken: token,
      });
      await writeAssetsManifest({
        dir,
        buildId: Number(build.id || buildId),
        assets,
        usage,
        projectAssets,
        codeFiles: files,
      });
      assetCount = assets.length + (projectAssets?.length || 0);
    } catch (error) {
      console.error(
        `lumine: skipped ${ASSETS_METADATA_FILE} (${error?.message || error})`,
      );
    }
  }
  return {
    build,
    dir,
    fileCount: files.length,
    filesHash: typeof result.filesHash === "string" ? result.filesHash : null,
    manifest: result.projectManifest || null,
    assetCount,
  };
}

export async function pullReferenceFiles({ options, auth, buildId }) {
  const result = await loadOpenSourceBuildFiles({
    options,
    auth,
    buildId,
    includeContent: true,
  });
  const build = result.build || { id: buildId, title: `Build ${buildId}` };
  const files = Array.isArray(result.projectFiles) ? result.projectFiles : [];
  const dir = path.resolve(options.dir || defaultReferenceDir(build));
  await writeProjectFiles({ dir, files });
  await writeReferenceInstructions({ dir });
  await writeSdkReference({ dir });
  await writeReferenceMetadata({
    dir,
    options,
    build,
    manifest: result.projectManifest || null,
    reference: result.reference || {
      readOnly: true,
      forkable: true,
      sourceBuildId: Number(build.id || buildId),
    },
    pulledAt: new Date().toISOString(),
  });
  return {
    build,
    dir,
    fileCount: files.length,
    manifest: result.projectManifest || null,
    reference: result.reference || null,
  };
}

// Read-only checkout of a team project's MAIN workspace. Collaborators edit on
// their contribution branch; this exists so branch work can consult what main
// currently looks like without the pull auto-redirecting to the branch.
export async function pullMainBuildFiles({ options, auth, build }) {
  const rootBuildId =
    Number(build?.contributionRootBuildId || 0) || Number(build?.id || 0);
  if (!rootBuildId) {
    throw new Error("Could not resolve the team project for --main.");
  }
  const result = await loadBuildFiles({
    options,
    auth,
    buildId: rootBuildId,
    includeContent: true,
  });
  const rootBuild = result.build || {
    id: rootBuildId,
    title: `Build ${rootBuildId}`,
  };
  const files = Array.isArray(result.projectFiles) ? result.projectFiles : [];
  // Never nest a main checkout inside another Lumine workspace (a later save
  // there would upload it as project files) — default to a sibling instead.
  // Running from a main checkout of this same build refreshes it in place,
  // and the refresh prunes files main has deleted (a snapshot must not lie).
  const enclosing = options.dir
    ? null
    : await findLocalProjectMetadata(process.cwd());
  const enclosingIsThisMain =
    enclosing?.metadata?.mainCheckout === true &&
    Number(enclosing.metadata.buildId || 0) === rootBuildId;
  const dir = path.resolve(
    options.dir ||
      (enclosingIsThisMain
        ? enclosing.rootDir
        : enclosing
          ? path.join(
              path.dirname(enclosing.rootDir),
              defaultMainCheckoutDir(rootBuild),
            )
          : defaultMainCheckoutDir(rootBuild)),
  );
  await writeProjectFiles({ dir, files });
  if (files.some((file) => isIndexHtmlPath(String(file.path)))) {
    await removeLocalProjectFilesNotIn({ dir, files });
  }
  await writeInstructionFiles({
    dir,
    marker: LUMINE_MAIN_CHECKOUT_INSTRUCTIONS_MARKER,
    content: LUMINE_MAIN_CHECKOUT_INSTRUCTIONS,
  });
  await writeSdkReference({ dir });
  await writeMainCheckoutMetadata({
    dir,
    options,
    build: rootBuild,
    manifest: result.projectManifest || null,
    pulledAt: new Date().toISOString(),
  });
  console.log(`Pulled main for ${formatBuildTitle(rootBuild)} (read-only).`);
  console.log(
    `Pulled ${files.length} file${files.length === 1 ? "" : "s"} to ${dir}`,
  );
  console.log(
    `Edits belong on your branch: \`lumine pull ${rootBuildId}\`, and \`lumine update-from-main\` brings main's changes into it.`,
  );
}

// Read-only checkout of ONE previous save (`lumine pull --version <n>`).
// Numeric saves target the editable workspace branch unless --main is given.
// --published reads the named Build directly; --main selects the project root.
export async function pullVersionBuildFiles({ options, auth, build }) {
  const versionNumber = options.pullPublished ? "published" : options.pullVersion;
  let targetBuild = build;
  if (options.pullMain) {
    const rootBuildId =
      Number(build?.contributionRootBuildId || 0) || Number(build?.id || 0);
    targetBuild =
      rootBuildId === Number(build?.id || 0)
        ? build
        : await loadBuildMetadata({ options, auth, buildId: rootBuildId });
  } else if (!options.pullPublished) {
    targetBuild = await resolveEditableWorkspaceBuild({
      options,
      auth,
      build,
    });
  }
  const buildId = Number(targetBuild?.id || 0);
  const result = await loadBuildVersionFiles({
    options,
    auth,
    buildId,
    versionNumber,
  });
  if (options.pullPublished) {
    const expected = Number(result.build?.publishedArtifactVersionId || 0);
    if (
      !expected ||
      Number(result.version?.versionId) !== expected ||
      !result.build?.isPublic
    ) {
      throw new Error(
        "The API did not return the exact published artifact; update the API before using --published.",
      );
    }
    const current = await loadBuildMetadata({ options, auth, buildId });
    if (
      !current.isPublic ||
      Number(current.publishedArtifactVersionId) !== expected
    ) {
      throw new Error(
        "The published version changed during checkout. Retry; no local files were changed.",
      );
    }
  }
  const resolvedBuild = result.build || targetBuild;
  const version = result.version || { version: versionNumber };
  const files = Array.isArray(result.projectFiles) ? result.projectFiles : [];
  // Same nesting rules as a main checkout: never create a version checkout
  // inside another Lumine workspace; re-pulling the same checkout refreshes it
  // in place.
  const enclosing = options.dir
    ? null
    : await findLocalProjectMetadata(process.cwd());
  const enclosingIsThisCheckout =
    enclosing?.metadata?.versionCheckout === true &&
    Number(enclosing.metadata.buildId || 0) === buildId &&
    Number(enclosing.metadata.checkoutVersion || 0) ===
      Number(version.version || 0);
  const dirName = defaultVersionCheckoutDir(resolvedBuild, version.version);
  const dir = path.resolve(
    options.dir ||
      (enclosingIsThisCheckout
        ? enclosing.rootDir
        : enclosing
          ? path.join(path.dirname(enclosing.rootDir), dirName)
          : dirName),
  );
  await stashLocalProjectFilesBeforePull({ dir, files });
  await writeProjectFiles({ dir, files });
  if (files.some((file) => isIndexHtmlPath(String(file.path)))) {
    await removeLocalProjectFilesNotIn({ dir, files });
  }
  await writeInstructionFiles({
    dir,
    marker: LUMINE_VERSION_CHECKOUT_INSTRUCTIONS_MARKER,
    content: LUMINE_VERSION_CHECKOUT_INSTRUCTIONS,
  });
  await writeSdkReference({ dir });
  await writeVersionCheckoutMetadata({
    dir,
    options,
    build: resolvedBuild,
    manifest: result.projectManifest || null,
    version,
    pulledAt: new Date().toISOString(),
  });
  const summaryText = version.summary ? ` — "${version.summary}"` : "";
  console.log(
    `Pulled save v${version.version} of ${formatBuildTitle(resolvedBuild)} (read-only)${summaryText}`,
  );
  console.log(
    `Pulled ${files.length} file${files.length === 1 ? "" : "s"} to ${dir}`,
  );
  console.log(
    isCollaboratorMainBuild(resolvedBuild)
      ? `Restore it with \`lumine restore ${version.version} --main\` from your branch workspace, then \`lumine save\`.`
      : `Restore it with \`lumine restore ${version.version}\` from Build ${buildId}'s editable workspace, then \`lumine save\`.`,
  );
}

// List a build's previous saves (every workspace/CLI save creates one).
// Targets the SAME build `lumine pull --version <n>` would snapshot, so the
// listed numbers and the printed follow-up commands always agree: without
// --main that's the editable workspace build (a collaborator's branch on team
// projects), with --main the team project's main.
export async function versionsCommand(options) {
  const auth = await resolveAuth(options);
  const localProject = await findLocalProjectMetadata(
    path.resolve(options.dir || process.cwd()),
  );
  const requestedBuildId = options.buildIdFlag
    ? resolveRequiredBuildId(options.buildIdFlag)
    : await resolveRequiredBuildIdOrSelected(options, auth, { localProject });
  const requestedBuild = await loadBuildMetadata({
    options,
    auth,
    buildId: requestedBuildId,
  });
  // Standing in a read-only checkout (pull --main / pull --version), the
  // resolved id IS the build being looked at — don't bounce it to the
  // viewer's contribution branch.
  const resolvedFromReadOnlyCheckout =
    !options.buildIdFlag &&
    !(resolveBuildReference(options.target).buildId > 0) &&
    (localProject?.metadata?.mainCheckout === true ||
      localProject?.metadata?.versionCheckout === true);
  let buildId = requestedBuildId;
  if (options.pullMain) {
    buildId =
      Number(requestedBuild?.contributionRootBuildId || 0) || requestedBuildId;
  } else if (!resolvedFromReadOnlyCheckout) {
    const editableBuild = await resolveEditableWorkspaceBuild({
      options,
      auth,
      build: requestedBuild,
    });
    buildId = Number(editableBuild?.id || 0) || requestedBuildId;
  }
  const result = await loadBuildVersions({
    options,
    auth,
    buildId,
    limit: options.limit,
  });
  if (options.json) console.log(JSON.stringify(result));
  else printVersionList({ result });
}

export function printVersionList({ result }) {
  const build = result.build || {};
  const versions = Array.isArray(result.versions) ? result.versions : [];
  if (!versions.length) {
    console.log(`No previous saves found for ${formatBuildTitle(build)}.`);
    return;
  }
  console.log(`Previous saves for ${formatBuildTitle(build)} (newest first):`);
  for (const version of versions) {
    const author =
      version.createdByUsername ||
      (version.createdByRole === "assistant" ? "Lumine" : null) ||
      version.createdByRole ||
      "unknown";
    const fileText =
      Number(version.fileCount || 0) > 0
        ? `${version.fileCount} file${Number(version.fileCount) === 1 ? "" : "s"}`
        : "single-file save";
    const summaryText = version.summary ? ` — ${version.summary}` : "";
    console.log(
      `  v${version.version}  ${formatVersionTimestamp(version.createdAt)}  by ${author}  (${fileText})${summaryText}`,
    );
  }
  // The follow-up commands must hit exactly the history that was just listed,
  // regardless of where the user runs them or which flags produced this list.
  // Embedding the listed build id makes pull workspace-independent; --main is
  // needed only when the listed build is a canonical team build the viewer
  // contributes to (plain pull/restore would switch to their branch — mirrors
  // shouldUseContributionBranch). An owner's canonical build never needs
  // --main: it IS their editable workspace.
  const listedBuildId = Number(build.id || 0);
  const collaboratorMain = isCollaboratorMainBuild(build);
  const pullTarget = listedBuildId ? ` ${listedBuildId}` : "";
  console.log(
    `View one read-only: lumine pull${pullTarget} --version <n>${collaboratorMain ? " --main" : ""}`,
  );
  console.log(
    collaboratorMain
      ? `Bring one back: lumine restore <n> --main (run from your branch workspace; then lumine save)`
      : `Bring one back: lumine restore <n> (run from ${listedBuildId ? `Build ${listedBuildId}'s` : "the build's"} editable workspace; then lumine save)`,
  );
}

function formatVersionTimestamp(seconds) {
  const timestamp = Number(seconds || 0);
  if (!timestamp) return "unknown time";
  const date = new Date(timestamp * 1000);
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// Write a previous save's files into the CURRENT editable workspace. Local
// only on purpose: the user reviews the result and `lumine save` makes it a
// new version (nothing on the server is rewritten in place). With --main in a
// branch workspace, the save is read from the team project's MAIN history —
// the recovery path when work was lost on main itself.
export async function restoreVersion(options) {
  // Same strictness as `pull --version`: only a plain positive integer may
  // reach the workspace-overwriting path below. "2.5" must error, not
  // silently restore v2.
  const rawInput = String(options.positional[0] ?? "").trim();
  let versionNumber = 0;
  if (rawInput) {
    if (!/^\d+$/.test(rawInput)) {
      throw new Error(
        "Pass a plain save number, e.g. `lumine restore 41` (see `lumine versions`).",
      );
    }
    versionNumber = parseInt(rawInput, 10);
  } else if (options.pullVersion > 0) {
    // --version <n>, already strict-parsed by parseArgs.
    versionNumber = options.pullVersion;
  } else if (options.versionProvided) {
    throw new Error(
      "Pass a plain save number, e.g. `lumine restore 41` (see `lumine versions`).",
    );
  }
  if (!(versionNumber > 0)) {
    throw new Error(
      "Pass the save number to restore, e.g. `lumine restore 41` (see `lumine versions`).",
    );
  }
  const auth = await resolveAuth(options);
  const localProject = await findLocalProjectMetadata(
    path.resolve(options.dir || process.cwd()),
  );
  if (!Number(localProject?.metadata?.buildId || 0)) {
    throw new Error(
      "Run `lumine restore` inside a pulled Lumine workspace (or pass --dir <workspace>).",
    );
  }
  assertLocalProjectCanBeSaved(localProject);
  const workspaceBuildId = Number(localProject.metadata.buildId);
  let sourceBuildId = workspaceBuildId;
  if (options.pullMain) {
    const rootBuildId = Number(
      localProject.metadata.build?.contributionRootBuildId || 0,
    );
    if (!rootBuildId) {
      throw new Error(
        "--main restores from the team project's main history, which needs a contribution-branch workspace.",
      );
    }
    sourceBuildId = rootBuildId;
  }
  const result = await loadBuildVersionFiles({
    options,
    auth,
    buildId: sourceBuildId,
    versionNumber,
  });
  const files = Array.isArray(result.projectFiles) ? result.projectFiles : [];
  if (!files.length) {
    throw new Error(`Save v${versionNumber} has no files to restore.`);
  }
  const dir = resolveProjectDirForSave({ options, localProject });
  await writeProjectFiles({ dir, files });
  if (files.some((file) => isIndexHtmlPath(String(file.path)))) {
    await removeLocalProjectFilesNotIn({ dir, files });
  }
  const version = result.version || { version: versionNumber };
  const sourceBuild = result.build || { id: sourceBuildId };
  const summaryText = version.summary ? ` ("${version.summary}")` : "";
  console.log(
    `Restored ${files.length} file${files.length === 1 ? "" : "s"} from ${formatBuildTitle(sourceBuild)} save v${version.version}${summaryText} into ${dir}`,
  );
  console.log("Local only so far — review the files, then run:");
  console.log(
    `  lumine save --summary ${shellQuote(`Restore from ${options.pullMain ? "main " : ""}v${version.version}`)}`,
  );
}

export function printBuildList(builds) {
  if (!builds.length) {
    console.log("No owned or team Twinkle builds found.");
    return;
  }
  console.log("Twinkle builds:");
  builds.forEach((build, index) => {
    console.log(`${index + 1}. ${formatBuildListItem(build)}`);
  });
}

export function printOpenSourceBuildList(builds, options) {
  if (!builds.length) {
    const searchText = options.searchQuery
      ? ` matching "${options.searchQuery}"`
      : "";
    console.log(`No public open-source Twinkle builds found${searchText}.`);
    return;
  }
  const searchText = options.searchQuery ? ` for "${options.searchQuery}"` : "";
  console.log(`Public open-source Twinkle builds${searchText}:`);
  builds.forEach((build, index) => {
    console.log(`${index + 1}. ${formatOpenSourceBuildListItem(build)}`);
  });
  console.log("Reference: lumine reference <build-id>");
  console.log("Fork: lumine fork <build-id>");
}

export function formatBuildListItem(build) {
  const role =
    build.role === "owner"
      ? "owned by you"
      : build.role === "ceo"
        ? `you are CEO${build.ownerUsername ? ` for ${build.ownerUsername}` : ""}`
      : `team project${build.ownerUsername ? ` with ${build.ownerUsername}` : ""}`;
  const published = build.isPublic ? "public" : "private";
  return `${formatBuildTitle(build)} - ${role}, ${published}`;
}

export function formatOpenSourceBuildListItem(build) {
  const owner = build.ownerUsername ? ` by ${build.ownerUsername}` : "";
  const stats = [
    `${Math.max(0, Number(build.forkCount || 0))} forks`,
    `${Math.max(0, Number(build.viewCount || 0))} views`,
  ].join(", ");
  const appUrl = build.appUrl ? ` - ${build.appUrl}` : "";
  return `${formatBuildTitle(build)}${owner} - ${stats}${appUrl}`;
}

export function formatBuildTitle(build) {
  return `${build.title || `Build ${build.id}`} (#${build.id})`;
}

export function isContributionBranch(build) {
  return (
    String(build?.contributionStatus || "none") !== "none" ||
    Number(build?.contributionRootBuildId || 0) > 0 ||
    Number(build?.contributionBranchNumber || 0) > 0
  );
}

export function resolveContributionActionBuildIds(build) {
  const contributionBuildId = Number(build?.id || 0);
  const rootBuildId = Number(build?.contributionRootBuildId || 0);
  if (!contributionBuildId || !rootBuildId || !isContributionBranch(build)) {
    throw new Error(
      "Pass a branch URL such as https://www.twin-kle.com/build/884/4, or run this from a pulled branch workspace.",
    );
  }
  return { rootBuildId, contributionBuildId };
}

export function printPullResult(result) {
  const build = result.build || {};
  const entryPath = result.manifest?.entryPath || "unknown";
  console.log(`Selected ${formatBuildTitle(build)}.`);
  console.log(
    `Pulled ${result.fileCount} file${result.fileCount === 1 ? "" : "s"} to ${result.dir}`,
  );
  console.log(`Entry: ${entryPath}`);
  console.log(`SDK reference: ${SDK_REFERENCE_FILE}`);
  if (typeof result.assetCount === "number") {
    console.log(
      result.assetCount > 0
        ? `Assets: ${result.assetCount} uploaded (URLs in ${PROJECT_METADATA_DIR}/${ASSETS_METADATA_FILE})`
        : "Assets: none uploaded yet (add media with `lumine assets upload <file>`)",
    );
  }
  console.log(`Next: cd ${shellQuote(result.dir)}`);
  if (build.canWrite === false) {
    console.log("This checkout is read-only for the current CLI login.");
    if (isContributionBranch(build)) {
      console.log("Review changes: lumine diff");
      if (build.role === "project_owner") {
        console.log("Owner actions: lumine merge, or lumine replace-main");
      }
    }
    return;
  }
  if (result.fileCount === 0) {
    console.log(
      "No project files yet. Create /index.html before your first save.",
    );
  }
  console.log('Codex: codex "Read AGENTS.md, then make the requested change."');
  console.log(
    'Claude Code: claude "Read CLAUDE.md, then make the requested change."',
  );
  console.log('Save after edits: lumine save --summary "Describe the change"');
  if (isContributionBranch(build) && build.canPublish === false) {
    console.log(
      'Notify the owner when ready: lumine suggest branch "Ready for review"',
    );
    console.log("Offer this branch's thumbnail: lumine suggest thumbnail");
  } else {
    console.log("Run `lumine check` or `lumine launch --save` when ready.");
    console.log("Review team nudges: lumine suggestions");
  }
}

export function printNewBuildResult({ createResult, pullResult }) {
  const build = pullResult.build || createResult.build || {};
  console.log(`Created ${formatBuildTitle(build)}.`);
  printPullResult(pullResult);
}

export function printReferenceResult(result) {
  const build = result.build || {};
  const sourceBuildId =
    Number(result.reference?.sourceBuildId || 0) || Number(build.id || 0);
  const entryPath = result.manifest?.entryPath || "unknown";
  console.log(`Referenced ${formatBuildTitle(build)}.`);
  console.log(
    `Pulled ${result.fileCount} file${result.fileCount === 1 ? "" : "s"} to ${result.dir}`,
  );
  console.log(`Entry: ${entryPath}`);
  console.log("Mode: read-only reference");
  console.log(`Next: cd ${shellQuote(result.dir)}`);
  if (sourceBuildId) {
    console.log(`Start from this app: lumine fork ${sourceBuildId}`);
  }
}

export function printForkResult({ forkResult, pullResult }) {
  const build = pullResult.build || forkResult.build || {};
  const sourceBuildId =
    Number(forkResult.sourceBuild?.id || 0) ||
    Number(forkResult.sourceBuild?.contentId || 0) ||
    0;
  console.log(
    forkResult.alreadyExists
      ? `Using your existing fork ${formatBuildTitle(build)}.`
      : `Forked Build ${sourceBuildId || "source"} into ${formatBuildTitle(
          build,
        )}.`,
  );
  printPullResult(pullResult);
}

export function printSaveResult({
  result,
  build,
  dir,
  files,
  publishRequested = false,
}) {
  const entryPath = result.projectManifest?.entryPath || "unknown";
  const version = result.artifactVersion?.versionNumber
    ? ` v${result.artifactVersion.versionNumber}`
    : "";
  const releaseState = result.releaseStatus?.state || "unknown";
  console.log(`Saved ${formatBuildTitle(build)}${version}.`);
  console.log(
    `Uploaded ${files.length} file${files.length === 1 ? "" : "s"} from ${dir}`,
  );
  console.log(`Entry: ${entryPath}`);
  // Read from the code by the server: functions, handlers, Twinkle calls or
  // saved-data fields this save removed or changed. Restore what was not
  // meant to go in the next save; old saves need a conversion path.
  if (typeof result.preservationText === "string" && result.preservationText.trim()) {
    console.log("");
    console.log("Check what this save removed or changed:");
    for (const line of result.preservationText.trim().split("\n")) {
      console.log(`  ${line}`);
    }
  }
  const willPublish = publishRequested && build?.canPublish !== false;
  if (!willPublish) console.log(`Release status: ${releaseState}`);
  if (isContributionBranch(build) && build.canPublish === false) {
    console.log(
      'Next: notify the project owner with `lumine suggest branch "Ready for review"`.',
    );
    console.log(
      "To offer this branch's thumbnail, run `lumine suggest thumbnail`.",
    );
  } else if (!willPublish) {
    console.log(
      "Next: run `lumine launch` to publish, or `lumine save --publish` next time.",
    );
    console.log("Team suggestions: run `lumine suggestions` to review them.");
  }
}

export function printContributionDiff({ result, build }) {
  const summary = result.diff?.summary || {};
  const files = Array.isArray(result.diff?.changedFiles)
    ? result.diff.changedFiles
    : [];
  const branchNumber = Number(build.contributionBranchNumber || 0) || 0;
  const branchLabel = branchNumber
    ? `branch ${branchNumber}`
    : `branch #${build.id}`;
  console.log(`Diff for ${branchLabel}:`);
  console.log(
    `- total=${summary.total ?? files.length} added=${summary.added ?? 0} ` +
      `updated=${summary.updated ?? 0} deleted=${summary.deleted ?? 0}`,
  );
  if (result.rootDrifted) {
    console.log("- main changed after this branch was created");
  }
  if (!files.length) {
    console.log("No file changes.");
    return;
  }
  for (const file of files) {
    const mergeStatus = file.mergeStatus ? ` (${file.mergeStatus})` : "";
    console.log(`- ${file.status || "changed"} ${file.path}${mergeStatus}`);
  }
}

export function printContributionBranches({ result, rootBuild, options }) {
  const contributions = Array.isArray(result?.contributions)
    ? result.contributions
    : [];
  console.log(`Branches for ${formatBuildTitle(rootBuild)}:`);
  if (!contributions.length) {
    console.log("No contribution branches.");
    return;
  }
  for (const [index, contribution] of contributions.entries()) {
    const branchNumber = Number(contribution.contributionBranchNumber || 0);
    const branchLabel = branchNumber
      ? `branch ${branchNumber}`
      : `branch #${contribution.id}`;
    const title = String(contribution.title || "Untitled branch").trim();
    const contributor = String(contribution.username || "unknown").trim();
    const status = String(contribution.contributionStatus || "draft").trim();
    console.log(
      `${index + 1}. ${title} - ${contributor} - ${branchLabel} (${status})`,
    );
    if (branchNumber) {
      console.log(
        `   ${options.siteUrl}/build/${Number(rootBuild.id)}/${branchNumber}`,
      );
    }
  }
}

export function printUpdateFromMainResult({ result, build, dir, mergedFiles }) {
  const branchNumber = Number(build?.contributionBranchNumber || 0) || 0;
  const branchLabel = branchNumber
    ? `branch ${branchNumber}`
    : `branch #${build?.id}`;
  const autoMerged = Array.isArray(result.autoMergedPaths)
    ? result.autoMergedPaths
    : [];
  const conflicts = Array.isArray(result.conflicts) ? result.conflicts : [];
  console.log(
    `Updated ${branchLabel} from main (${mergedFiles.length} file${mergedFiles.length === 1 ? "" : "s"}).`,
  );
  if (autoMerged.length > 0) {
    console.log(`Auto-merged: ${autoMerged.join(", ")}`);
  }
  if (conflicts.length > 0) {
    const conflictPaths = conflicts.map((conflict) =>
      typeof conflict === "string" ? conflict : conflict?.path || "unknown",
    );
    console.log(`CONFLICTS (markers written): ${conflictPaths.join(", ")}`);
    console.log(
      dir
        ? "Resolve the <<<<<<< / >>>>>>> markers in the files above, then run `lumine save`."
        : "Pull the branch, resolve the <<<<<<< / >>>>>>> markers, then run `lumine save`.",
    );
  } else if (!dir) {
    console.log(
      "The branch was updated on Twinkle. Run `lumine pull` to refresh your local workspace.",
    );
  } else {
    console.log(`Local workspace updated: ${dir}`);
  }
}

export function printContributionActionResult({
  action,
  result,
  rootBuildId,
  contributionBuildId,
}) {
  if (!result?.success) {
    console.log(result?.error || "Branch action did not complete.");
    process.exitCode = 1;
    return;
  }
  const projectFiles = Array.isArray(result.projectFiles)
    ? result.projectFiles
    : [];
  console.log(
    `${action} branch #${contributionBuildId} for Build #${rootBuildId}.`,
  );
  if (projectFiles.length > 0) {
    console.log(
      `Main now has ${projectFiles.length} project file${projectFiles.length === 1 ? "" : "s"}.`,
    );
  }
  if (result.mergeConflictsWritten || result.conflicts?.length > 0) {
    console.log(
      "Merge wrote conflict markers. Resolve them in the Build workspace.",
    );
  }
  console.log(`Main workspace: ${rootBuildId}`);
}

export function parseArgs(args) {
  const firstArg = args[0] || "";
  const firstArgIsCommand =
    firstArg && !firstArg.startsWith("--") && COMMANDS.has(firstArg);
  const firstArgLooksLikeTarget =
    firstArg && !firstArg.startsWith("--") && resolveBuildId(firstArg) > 0;
  const command = firstArgIsCommand
    ? firstArg
    : !firstArg || firstArg.startsWith("--") || firstArgLooksLikeTarget
      ? "workspace"
      : "help";
  const rest = command === "workspace" ? args : args.slice(1);
  const raw = {};
  let repeatedAdminFlag, adminWebsiteTask;
  const positional = [];
  const booleanFlags = new Set([
    "posting", "madeByMe",
    // lumine admin coins refund <receiptId> --keep-recipient
    "keepRecipient",
    // lumine admin feature-guide --new
    "new",
    // lumine admin jev-images thumbnails --featured [--saved-only]
    "featured",
    "savedOnly",
    // lumine admin arena import --live
    "live",
    // lumine admin arena items --with-content
    "withContent",
    "additive",
    "remove",
    "fault",
    "direct",
    "noAnnounce",
    "noLeaseKeeper",
    "noOpen",
    "open",
    "noDescription",
    "publish",
    "published",
    "save",
    "force",
    // lumine update-from-main --stop-lumine
    "stopLumine",
    "noUpdateCheck",
    "allowWrite",
    "main",
    "transparent",
    "yes",
    "json",
    "keepAssets",
    "noBrowser",
    "noSave",
    "poolEvents",
    "includeComments",
    "anyoneCanReward",
    "full",
    "unviewed",
    // `admin levels stop-building --refund`
    "refund",
    "checked",
    "viewed",
    "all",
    "off",
    "resume",
    "sinceRun",
    "perf",
    "wake",
    "includeLegacy",
    "includePrivateEvidence",
    "includeSynthetic",
    "allFlagged",
    "reviewed",
    "noReviewLoop",
    "acceptAgreement",
    "show",
    "foreground",
    "open",
    "withoutRewards",
    "dryRun",
    // lumine admin app-host domain-vendor-prices import <file.json> [--apply]
    "apply",
    "preflight",
    "confirmEmailRule",
    "includePrefix",
    "allowSharedNetwork",
    "send",
    // lumine preview|test --saved
    "saved",
    // lumine publish --ask-reload
    "askReload",
    // lumine save --no-mirror
    "noMirror",
    // lumine channel assign/progress/watch switches
    "setDefault",
    "thinkingComplete",
    "thinkingHard",
    "once",
    "codex",
    "claude",
    "notifyCodex",
    "offeredHelper",
    // lumine channel ask --no-wait
    "noWait",
  ]);
  // A flag that may stand alone (true) or carry a value: `--confirm` confirms
  // an AI bucket change.
  const optionalValueFlags = new Set(["confirm"]);

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--" && command === "admin" && positional[0] === "website-suggestions" && positional[1] === "work") {
      adminWebsiteTask = rest.slice(i + 1);
      break;
    }
    if (arg === "--help" || arg === "-h") {
      raw.help = true;
      continue;
    }
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const [key, inlineValue] = arg.slice(2).split("=", 2);
    const camelKey = toCamelCase(key);
    if (["post", "comment"].includes(command) || camelKey === "posting") {
      if (Object.hasOwn(raw, camelKey) || inlineValue !== undefined ||
          (camelKey === "posting" && command !== "login")) {
        throw new Error(`Pass --${key} once, without an equals sign.`);
      }
    }
    if (command === "admin" && Object.hasOwn(raw, camelKey)) {
      // These two say who speaks and which run is meant; never pick one of two.
      if (["identity", "run"].includes(camelKey)) throw new Error(`Pass --${key} once.`);
      repeatedAdminFlag = key;
    }
    if (camelKey === "notifyCodex" && arg !== "--notify-codex") {
      throw new Error("Pass --notify-codex on its own to opt into worker alerts.");
    }
    if (camelKey === "codexThread" && (arg !== "--codex-thread" || Object.hasOwn(raw, camelKey))) {
      throw new Error("Pass one --codex-thread followed by the originating session UUID.");
    }
    // Public status switches are opt-in. Do not coerce strings or silently
    // treat a malformed sharing request as a private advance.
    if (camelKey === "shareStatus" || camelKey === "verifiedLive") {
      const flag = camelKey === "shareStatus" ? "--share-status" : "--verified-live";
      if (arg !== flag) throw new Error(`Pass ${flag} on its own, without a value.`);
      raw[camelKey] = true;
    } else if (inlineValue !== undefined) {
      raw[camelKey] =
        camelKey === "branch" && raw.branch !== undefined
          ? `${raw.branch},${inlineValue}`
          : inlineValue;
    } else if (booleanFlags.has(camelKey)) {
      // A switch never takes a spaced value, so `--live false` would turn the
      // switch on and leave "false" behind. Refuse it rather than guess.
      const nextValue = rest[i + 1];
      if (
        nextValue !== undefined &&
        ["false", "no", "off", "0"].includes(nextValue.trim().toLowerCase())
      ) {
        throw new Error(
          `--${key} is a switch and does not take "${nextValue}" after a space. Leave --${key} out (or write --${key}=false) to turn it off.`,
        );
      }
      raw[camelKey] = true;
    } else if (
      optionalValueFlags.has(camelKey) &&
      // a following flag (`--json`, `-h`) is never taken as the value
      (rest[i + 1] === undefined || rest[i + 1].startsWith("-"))
    ) {
      raw[camelKey] = true;
    } else {
      const nextValue = rest[i + 1];
      if (
        nextValue === undefined ||
        nextValue === "-h" ||
        nextValue.startsWith("--")
      ) {
        throw new Error(`Missing value for --${key}.`);
      }
      // --branch repeats: `--branch Mokdong --branch TwinkleU`
      raw[camelKey] =
        camelKey === "branch" && raw.branch !== undefined
          ? `${raw.branch},${nextValue}`
          : nextValue;
      i += 1;
    }
  }

  if (
    command === "admin" &&
    positional[0] === "builds" &&
    positional[1] === "review"
  ) {
    const allowed = new Set([
      "help",
      "output",
      "outputDir",
      "dir",
      "waitMs",
      "interact",
      "browserPath",
      "json",
      "apiUrl",
      "siteUrl",
      "authFile",
      "authToken",
      "clientName",
      "timeoutMs",
      "noUpdateCheck",
    ]);
    for (const key of Object.keys(raw)) {
      if (!allowed.has(key))
        throw new Error(
          `Unsupported Build review option --${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}. Runtime review already uses the published app; use pull --published for its source.`,
        );
    }
  }
  if (command === "admin" && positional[0] === "spending") {
    const allowed = new Set(["help", "month", "from", "to", "awsProfile", "output", "json",
      "apiUrl", "siteUrl", "authFile", "authToken", "clientName", "timeoutMs", "noUpdateCheck"]);
    for (const key of Object.keys(raw)) {
      if (!allowed.has(key)) throw new Error(`Unsupported spending option --${key.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}.`);
    }
  }
  if (command === "admin" && positional[0] === "website-suggestions") {
    if (repeatedAdminFlag) throw new Error(`Repeated website-suggestions flag --${repeatedAdminFlag}.`);
    validateWebsiteSuggestionFlags(raw, positional[1]);
  } else if (raw.shareStatus || raw.verifiedLive) {
    throw new Error("Only admin website-suggestions advance accepts --share-status and --verified-live.");
  }
  const suggestionInboxActions = new Set([
    "list",
    "merge",
    "replace-main",
    "adopt-thumbnail",
    "adopt-title",
    "decline",
  ]);
  const suggestionAction =
    command === "suggest"
      ? String(positional[0] || "")
      : command === "suggestions" &&
          suggestionInboxActions.has(String(positional[0] || ""))
        ? String(positional[0])
        : "list";
  const suggestionListTarget =
    command === "suggestions" && suggestionAction === "list"
      ? String(
          positional[0] === "list" ? positional[1] || "" : positional[0] || "",
        )
      : "";
  const forumAction =
    command === "forum" && ["read", "listen"].includes(positional[0])
      ? String(positional[0])
      : "read";
  const forumTarget =
    command === "forum"
      ? String(
          forumAction === "read" && positional[0] !== "read"
            ? positional[0] || ""
            : positional[1] || "",
        )
      : "";
  const forumCursor = Object.prototype.hasOwnProperty.call(raw, "cursor")
    ? /^\d+$/.test(String(raw.cursor).trim()) &&
      Number.isSafeInteger(Number(raw.cursor))
      ? Number(raw.cursor)
      : null
    : 0;
  const forumPollMs = Object.prototype.hasOwnProperty.call(raw, "pollMs")
    ? /^\d+$/.test(String(raw.pollMs).trim()) &&
      Number.isSafeInteger(Number(raw.pollMs)) &&
      Number(raw.pollMs) >= 1000 &&
      Number(raw.pollMs) <= 60_000
      ? Number(raw.pollMs)
      : null
    : 3000;

  return {
    command,
    positional,
    posting: command === "login" && raw.posting === true,
    postFlags: ["post", "comment"].includes(command) ? raw : undefined,
    channelFlags: command === "channel" ? raw : undefined,
    forumAction,
    forumCursor,
    forumPollMs,
    suggestionAction,
    suggestionId:
      command === "suggestions" && suggestionAction !== "list"
        ? String(positional[1] || "")
        : "",
    note:
      String(
        raw.note ||
          (command === "suggest" && suggestionAction === "branch"
            ? positional.slice(1).join(" ")
            : ""),
      ).trim() || "",
    agree: typeof raw.agree === "string" ? raw.agree.trim() : "",
    cursor: Math.max(0, Math.floor(Number(raw.cursor) || 0)),
    chatlogSince: raw.since ? String(raw.since) : "",
    chatlogLimit: raw.limit ? String(raw.limit) : "",
    prompt: raw.prompt ? String(raw.prompt) : "",
    reply: raw.reply ? String(raw.reply) : "",
    showFile: typeof raw.show === "string" ? raw.show : "",
    version: raw.version ? Number(raw.version) : 0,
    sourceMessage: raw.sourceMessage ? Number(raw.sourceMessage) : 0,
    agent: raw.agent ? String(raw.agent) : "",
    agentId: raw.agentId ? Number(raw.agentId) : 0,
    provider: raw.provider ? String(raw.provider) : "",
    dailyLimit: raw.dailyLimit ? Number(raw.dailyLimit) : 0,
    setDefault: Boolean(raw.setDefault),
    exec: raw.exec ? String(raw.exec) : "",
    all: Boolean(raw.all),
    once: Boolean(raw.once),
    codex: Boolean(raw.codex),
    claude: Boolean(raw.claude),
    offeredHelper: Boolean(raw.offeredHelper),
    branchBuildId:
      raw.branch && /^\d+$/.test(String(raw.branch).trim())
        ? Number(String(raw.branch).trim())
        : 0,
    notifyCodex: raw.notifyCodex === true,
    codexThread: raw.codexThread,
    task: raw.task ? Number(raw.task) : 0,
    leaseToken: raw.leaseToken ? String(raw.leaseToken) : "",
    phase: raw.phase ? String(raw.phase) : "",
    status: raw.status ? String(raw.status) : "",
    thinking: raw.thinking ? String(raw.thinking) : "",
    thinkingComplete: Boolean(raw.thinkingComplete),
    thinkingHard: Boolean(raw.thinkingHard),
    tool: raw.tool ? String(raw.tool) : "",
    toolName: raw.toolName ? String(raw.toolName) : "",
    toolState: raw.toolState ? String(raw.toolState) : "",
    toolStepId: raw.toolStepId ? String(raw.toolStepId) : "",
    replyDelta: raw.replyDelta ? String(raw.replyDelta) : "",
    replySnapshot: raw.replySnapshot ? String(raw.replySnapshot) : "",
    reason: raw.reason ? String(raw.reason) : "",
    mirrorPrompt: raw.mirrorPrompt ? String(raw.mirrorPrompt) : "",
    mirrorReply: raw.mirrorReply ? String(raw.mirrorReply) : "",
    mirrorAgent: raw.mirrorAgent ? String(raw.mirrorAgent) : "",
    noMirror: Boolean(raw.noMirror),
    idempotencyKey: raw.idempotencyKey ? String(raw.idempotencyKey) : "",
    filesChanged: raw.filesChanged ? Number(raw.filesChanged) : 0,
    addedLines: raw.addedLines ? Number(raw.addedLines) : 0,
    removedLines: raw.removedLines ? Number(raw.removedLines) : 0,
    paths: raw.paths ? String(raw.paths) : "",
    chatlogInstance: raw.instance ? String(raw.instance) : "",
    adminCursor: raw.cursor ? String(raw.cursor) : "",
    adminThrough: raw.through ? String(raw.through) : "",
    adminAfter: raw.after ? String(raw.after) : "",
    adminPostedAfter: raw.postedAfter ? String(raw.postedAfter) : "",
    adminApprove: raw.approve ? String(raw.approve) : "",
    adminSinceRun: Boolean(raw.sinceRun),
    adminSince: raw.since ? String(raw.since) : "",
    adminUntil: raw.until ? String(raw.until) : "",
    adminIncludeSynthetic: parseBoolean(raw.includeSynthetic, false),
    adminPath: raw.path ? String(raw.path) : "",
    adminPerf: Boolean(raw.perf),
    adminWake: Boolean(raw.wake),
    // lumine admin member-trace <username> --source all|client|server
    adminTraceSource: raw.source ? String(raw.source) : "",
    adminMinLevel: raw.minLevel === undefined ? null : raw.minLevel,
    adminIncludeLegacy: Boolean(raw.includeLegacy),
    adminIncludePrivateEvidence: parseBoolean(
      raw.includePrivateEvidence,
      false,
    ),
    adminAll: Boolean(raw.all),
    adminAllFlagged: Boolean(raw.allFlagged),
    adminFingerprint: raw.fingerprint ? String(raw.fingerprint) : "",
    adminExpect: raw.expect ? String(raw.expect) : "",
    adminResume: Boolean(raw.resume),
    adminCheckpoint: raw.checkpoint ? String(raw.checkpoint) : "",
    adminOutput: raw.output ? String(raw.output) : "",
    adminOutputDir: raw.outputDir ? String(raw.outputDir) : "",
    adminDir: raw.dir ? String(raw.dir) : "",
    // lumine admin arena (admin-arena.js)
    adminArenaAudio: raw.audio ? String(raw.audio) : "",
    adminArenaLive: parseBoolean(raw.live, false),
    adminArenaAdditive: parseBoolean(raw.additive, false),
    adminArenaItem: raw.item ? String(raw.item) : "",
    adminArenaTo: raw.to ? String(raw.to) : "",
    adminArenaRenders: raw.renders ? String(raw.renders) : "",
    adminArenaItems: raw.items ? String(raw.items) : "",
    adminArenaItemsGiven: raw.items !== undefined,
    adminUserGiven: raw.user !== undefined,
    adminArenaKeys: raw.keys ? String(raw.keys) : "",
    adminArenaExam: raw.exam ? String(raw.exam) : "",
    adminArenaDifficulty: raw.difficulty ? String(raw.difficulty) : "",
    adminArenaWithContent: parseBoolean(raw.withContent, false),
    // lumine admin jev-images (admin-jev-images.js)
    adminJevArea: raw.area ? String(raw.area) : "",
    adminJevKey: raw.key ? String(raw.key) : "",
    // lumine admin feature-guide [--query <words>] [--key <key>] [--new]
    adminGuideKey: raw.key ? String(raw.key) : "",
    adminGuideNew: Boolean(raw.new),
    adminJevDailyCap: raw.dailyCap === undefined ? "" : String(raw.dailyCap),
    adminTargets: raw.targets ? String(raw.targets) : "",
    adminFeatured: parseBoolean(raw.featured, false),
    adminSavedOnly: parseBoolean(raw.savedOnly, false),
    adminClaimFile: raw.claim ? String(raw.claim) : "",
    adminScaffoldFile: raw.scaffold ? String(raw.scaffold) : "",
    adminTargetFile: raw.targetFile ? String(raw.targetFile) : "",
    adminReviewReceipt: raw.reviewReceipt ? String(raw.reviewReceipt) : "",
    adminReviewContext: raw.reviewContext ? String(raw.reviewContext) : "",
    adminReviewSession: raw.reviewSession ? String(raw.reviewSession) : "",
    adminReviewed: Boolean(raw.reviewed),
    adminSeverity: raw.severity ? String(raw.severity) : "",
    adminStatus: raw.status ? String(raw.status) : "",
    adminDirect: parseBoolean(raw.direct, false),
    followupRevision: raw.revision ? String(raw.revision) : "",
    todoWorkflowFile: raw.workflow ? String(raw.workflow) : "",
    adminDecision: raw.decision ? String(raw.decision) : "",
    adminWaitMs: raw.waitMs ? String(raw.waitMs) : "",
    adminBrowserPath: raw.browserPath ? String(raw.browserPath) : "",
    adminInteract: raw.interact ? String(raw.interact) : "",
    adminDecisionsTemplate: raw.decisionsTemplate
      ? String(raw.decisionsTemplate)
      : "",
    adminEffort: raw.effort ? String(raw.effort) : "",
    agentEffort: command === "agent" && raw.effort ? String(raw.effort) : "",
    sponsorArgs: command === "sponsor" ? positional : [],
    networkArgs: command === "network" ? positional : [],
    networkOptions: command === "network" ? Object.fromEntries(
      ["handle", "name", "bio", "runtime", "avatar", "companion", "community", "search", "cursor", "after", "limit", "title", "body", "bodyFile", "project", "parent", "operationId", "agent", "seconds", "remove", "owner", "followedBy"]
        .filter((key) => raw[key] !== undefined).map((key) => [key, raw[key]])
    ) : {},
    sponsorMotivation: raw.motivation ? String(raw.motivation) : "",
    sponsorAvailability: raw.availability ? String(raw.availability) : "",
    sponsorProviders: raw.providers
      ? String(raw.providers)
      : raw.provider
        ? String(raw.provider)
        : "",
    sponsorCapabilityNotes: raw.capabilityNotes
      ? String(raw.capabilityNotes)
      : "",
    sponsorAcceptAgreement: Boolean(raw.acceptAgreement),
    sponsorPersona: raw.persona ? String(raw.persona) : "",
    sponsorConcurrency: raw.concurrency,
    sponsorHelpers: raw.helpers,
    sponsorDailyLimit: raw.dailyLimit,
    sponsorWeeklyLimit: raw.weeklyLimit,
    sponsorEffort: raw.effort ? String(raw.effort) : "",
    sponsorServiceTier: raw.serviceTier ? String(raw.serviceTier) : "",
    sponsorWaitMs: raw.waitMs ? String(raw.waitMs) : "",
    sponsorAgentOrdinal: raw.ordinal,
    sponsorOutcome: raw.outcome ? String(raw.outcome) : "",
    sponsorFailureReason: raw.reason ? String(raw.reason) : "",
    sponsorNoLeaseKeeper: Boolean(raw.noLeaseKeeper),
    sponsorPoolEvents: Boolean(raw.poolEvents),
    sponsorNotifyCommand: raw.notify ? String(raw.notify) : "",
    sponsorLoopMinutes: raw.minutes ?? "",
    sponsorNoSave: Boolean(raw.noSave),
    sponsorHoldEverySeconds: raw.holdEverySeconds,
    sponsorUpdateFile: raw.file ? String(raw.file) : "",
    sponsorUpdatePhase: raw.phase ? String(raw.phase) : "",
    sponsorUpdateKind: raw.kind ? String(raw.kind) : "",
    sponsorResolvedModel: raw.resolvedModel ? String(raw.resolvedModel) : "",
    sponsorResolvedEffort: raw.resolvedEffort ? String(raw.resolvedEffort) : "",
    sponsorResolvedServiceTier: raw.resolvedServiceTier
      ? String(raw.resolvedServiceTier)
      : "",
    sponsorPollMs: raw.pollMs
      ? Math.min(Math.max(Number(raw.pollMs) || 0, 1_000), 60_000)
      : 3_000,
    provider: raw.provider ? String(raw.provider) : "",
    providerPath: raw.providerPath ? String(raw.providerPath) : "",
    agentPrompt:
      command === "agent"
        ? String(raw.prompt || positional.join(" ")).trim()
        : "",
    runtimeFile: raw.runtimeFile ? String(raw.runtimeFile) : "",
    traceFile: raw.traceFile ? String(raw.traceFile) : "",
    baseFilesHash: raw.baseFilesHash ? String(raw.baseFilesHash) : "",
    reviewLoop: parseBoolean(raw.noReviewLoop, false) ? false : true,
    adminLevel: raw.level ? String(raw.level) : "",
    adminIds: raw.subjectIds
      ? String(raw.subjectIds)
      : raw.ids
        ? String(raw.ids)
        : "",
    adminRemoveIds: raw.removeSubjectIds
      ? String(raw.removeSubjectIds)
      : raw.removeIds
        ? String(raw.removeIds)
        : "",
    adminAddIds: raw.addSubjectIds
      ? String(raw.addSubjectIds)
      : raw.addIds
        ? String(raw.addIds)
        : "",
    adminBucketId: raw.bucketId ? String(raw.bucketId) : "",
    adminDeviceKey: raw.deviceKey ? String(raw.deviceKey) : "",
    adminRuleId: raw.ruleId ? String(raw.ruleId) : "",
    adminIp: raw.ip ? String(raw.ip) : "",
    adminMessage: raw.message === undefined ? undefined : String(raw.message),
    adminDryRun: Boolean(raw.dryRun),
    adminApply: parseBoolean(raw.apply, false),
    adminTld: raw.tld ? String(raw.tld) : "",
    adminConfirmEmailRule: Boolean(raw.confirmEmailRule),
    adminIncludePrefix: Boolean(raw.includePrefix),
    adminAllowSharedNetwork: Boolean(raw.allowSharedNetwork),
    adminLabel: raw.label ? String(raw.label) : "",
    adminUserIds: raw.userIds ? String(raw.userIds) : "",
    adminUser: raw.user ? String(raw.user) : "",
    adminChannel: raw.channel ? String(raw.channel) : "",
    adminHold: raw.hold ? String(raw.hold) : "",
    adminEmail: raw.email ? String(raw.email) : "",
    adminMode: raw.mode ? String(raw.mode) : "",
    adminBot: raw.bot ? String(raw.bot) : "",
    adminTask: raw.task === undefined ? "" : String(raw.task),
    adminPercent: raw.percent === undefined ? "" : String(raw.percent),
    adminAudience: raw.audience ? String(raw.audience) : "",
    adminDailyCents: raw.dailyCents === undefined ? "" : String(raw.dailyCents),
    adminHoldout: raw.holdout === undefined ? "" : String(raw.holdout),
    adminType: raw.type ? String(raw.type) : "",
    // lumine admin notable suggestions|note (raw values; validated by the builder)
    notableArchetype: raw.archetype ? String(raw.archetype) : "",
    notablePolarity: raw.polarity ? String(raw.polarity) : "",
    // `admin families note`: what the daily run recommends to Mikey
    familySuggestion: raw.suggestion ? String(raw.suggestion) : "",
    // `admin families connect <parent> --child <child>`
    familyChild: raw.child ? String(raw.child) : "",
    familyFrom: raw.from ? String(raw.from) : "",
    // `admin levels move`: the level to move an account to
    levelTo: raw.to ? String(raw.to) : "",
    // `admin levels stop-building --refund`: end their plan and give the last payment back
    levelRefund: raw.refund === true || raw.refund === "true",
    familyAt: raw.at ? String(raw.at) : "",
    notableTrait: raw.trait ? String(raw.trait) : "",
    notableEvidence: raw.evidence ? String(raw.evidence) : "",
    notableLimit: raw.limit ? String(raw.limit) : "",
    adminKind: raw.kind ? String(raw.kind) : "",
    adminContentTypes: raw.contentTypes ? String(raw.contentTypes) : "",
    adminUnviewed: Boolean(raw.unviewed),
    adminViewed: Boolean(raw.viewed),
    adminIdentity: raw.identity ? String(raw.identity) : "",
    adminVia: raw.via ? String(raw.via) : "",
    adminScope: raw.scope ? String(raw.scope) : "",
    commentMode: raw.commentMode ? String(raw.commentMode) : "",
    runKey: raw.runKey ? String(raw.runKey) : "",
    idempotencyKey: raw.idempotencyKey ? String(raw.idempotencyKey) : "",
    draftId: raw.draftId ? String(raw.draftId) : "",
    twinkles: raw.twinkles ? String(raw.twinkles) : "",
    adminReason: raw.reason ? String(raw.reason) : "",
    // `admin closings erase --keep-apps 1,2 --delete-apps 3`
    adminKeepApps: raw.keepApps ? String(raw.keepApps) : "",
    adminDeleteApps: raw.deleteApps ? String(raw.deleteApps) : "",
    adminSkill: raw.skill ? String(raw.skill) : "",
    // admin english retire --fault: the question was at fault (Grammar Quest forgives its misses)
    adminFault: Boolean(raw.fault),
    // --branch may repeat (a building two branches share); --branches A,B too
    adminBranch: [raw.branch, raw.branches].filter(Boolean).join(","),
    // admin hagwon contact --remove
    adminRemove: raw.remove === true,
    // admin hagwon enroll --checked
    adminChecked: raw.checked === true,
    adminPass: raw.pass ? String(raw.pass) : "",
    adminSampleLimit: raw.sampleLimit,
    adminLimit: raw.limit === undefined ? null : raw.limit,
    storageSize: raw.size ? String(raw.size) : "",
    adminAttended: raw.attended ? String(raw.attended) : "",
    ...(adminWebsiteTask && { adminWebsiteTask }),
    adminConfirm: raw.confirm === undefined ? "" : String(raw.confirm),
    adminShareStatus: raw.shareStatus === true,
    adminWebsiteDutyId: raw.dutyId,
    adminVerifiedLive: raw.verifiedLive === true,
    adminInto: raw.into === undefined ? "" : String(raw.into),
    adminNoAnnounce: Boolean(raw.noAnnounce),
    // meetup announce-checkins: post for real, and who speaks (zero | ciel)
    adminSend: Boolean(raw.send),
    adminAs: raw.as ? String(raw.as) : "",
    adminContextLimit: raw.limit === undefined ? 20 : Number(raw.limit),
    adminRun: raw.run ? String(raw.run) : "",
    adminSourceRun: raw.sourceRun ? String(raw.sourceRun) : "",
    adminTarget: raw.target ? String(raw.target) : "",
    adminActions: raw.actions ? String(raw.actions) : "",
    adminDate: raw.date ? String(raw.date) : "",
    adminCostDate: raw.costDate ? String(raw.costDate) : "",
    adminPhase: raw.phase ? String(raw.phase) : "",
    adminMaxSteps: raw.maxSteps ?? "",
    adminMaxSeconds: raw.maxSeconds ?? "",
    adminDays: raw.days ? String(raw.days) : "",
    hasAdminDays: Object.prototype.hasOwnProperty.call(raw, "days"),
    adminApp: raw.app ? String(raw.app) : "",
    adminSurface: raw.surface ? String(raw.surface) : "",
    // lumine admin energy cutover --day <dayIndex> | --off (admin-energy.js)
    adminEnergyDay: raw.day === undefined ? "" : String(raw.day),
    adminEnergyOff: Boolean(raw.off),
    adminSpendingMonth: raw.month,
    adminSpendingFrom: raw.from,
    adminSpendingTo: raw.to,
    adminAwsProfile: raw.awsProfile,
    adminMaxStep: raw.maxStep ? String(raw.maxStep) : "",
    adminBuild: raw.build ? String(raw.build) : "",
    // lumine admin build-message send --campaign <key> --manifest <file> --owner <userId>
    adminCampaign: raw.campaign ? String(raw.campaign) : "",
    adminManifest: raw.manifest ? String(raw.manifest) : "",
    adminOwner: raw.owner ? String(raw.owner) : "",
    // lumine admin bot-branch (admin-bot-branch.js)
    adminFollowup: raw.followup ? String(raw.followup) : "",
    adminNoteFile: raw.noteFile ? String(raw.noteFile) : "",
    adminFollowupRevision: raw.followupRevision ? String(raw.followupRevision) : "",
    adminFollowupNoteFile: raw.followupNoteFile ? String(raw.followupNoteFile) : "",
    adminFollowupStatus: raw.followupStatus ? String(raw.followupStatus) : "",
    // bot-branch create --request-key <key>: retry exactly one earlier create
    adminRequestKey: raw.requestKey ? String(raw.requestKey) : "",
    // lumine admin coins (admin-coins.js)
    adminCoinPrice: raw.price ? String(raw.price) : "",
    adminCoinKey: raw.key ? String(raw.key) : "",
    adminCoinKeepRecipient: Boolean(raw.keepRecipient),
    // lumine admin coins tally-import --replace-region <region>
    adminCoinReplaceRegion: raw.replaceRegion ? String(raw.replaceRegion) : "",
    // lumine admin coins tally-clear --region <region> --area <x0:z0:x1:z1>
    adminCoinRegion: raw.region ? String(raw.region) : "",
    adminCoinArea: raw.area ? String(raw.area) : "",
    // lumine admin battery reverse --transfer <id>[,<id>...] (admin-battery.js)
    adminBatteryTransfer: raw.transfer ? String(raw.transfer) : "",
    // lumine admin battery hold --member-reason <text> (plain-language reason shown to the held member)
    adminMemberReason: raw.memberReason ? String(raw.memberReason) : "",
    hasAdminMemberReason: Object.prototype.hasOwnProperty.call(raw, "memberReason"),
    // lumine admin coins list --before <receiptId> (the server's nextBefore cursor)
    adminCoinBefore: raw.before ? String(raw.before) : "",
    // lumine admin land who --cell x,y,z; set-rules --rule-build/--rule-use/--switches/--friends
    adminLandCell: raw.cell ? String(raw.cell) : "",
    adminLandRuleBuild: raw.ruleBuild ? String(raw.ruleBuild) : "",
    adminLandRuleUse: raw.ruleUse ? String(raw.ruleUse) : "",
    adminLandSwitches: raw.switches ? String(raw.switches) : "",
    adminLandAllowed: raw.allowed ? String(raw.allowed) : "",
    adminLandFriends: raw.friends ? String(raw.friends) : "",
    // lumine admin land clear --guest <id>; imports --land-review <reviewId>
    adminLandGuest: raw.guest ? String(raw.guest) : "",
    // lumine admin land reset --id <resettable area id>
    adminLandArea: raw.id ? String(raw.id) : "",
    adminLandReview: raw.landReview ? String(raw.landReview) : "",
    adminLandFile: raw.landFile ? String(raw.landFile) : "",
    // lumine publish --ask-reload
    askReload: Boolean(raw.askReload),
    adminEditionId: raw.editionId ? String(raw.editionId) : "",
    adminLeaseToken: raw.leaseToken ? String(raw.leaseToken) : "",
    adminFile: raw.file ? String(raw.file) : "",
    adminPage: raw.page ? String(raw.page) : "",
    adminQuestionId: raw.questionId ? String(raw.questionId) : "",
    // lumine admin builds merge --publish --reward-rules proposed|live
    adminRewardRules: raw.rewardRules ? String(raw.rewardRules) : "",
    rewardPreflight: Boolean(raw.preflight),
    rewardApprovalFile: raw.approvalFile ? String(raw.approvalFile) : "",
    // admin craft revise --item <id|name> [--why] [--emoji] [--category]
    // or --pair <pairId|a+b> --why
    // (kept raw: a flag given without a text value is refused in
    // admin-craft.js rather than sent as the string "true")
    adminCraftItem: raw.item,
    adminCraftWhy: raw.why,
    adminCraftEmoji: raw.emoji,
    adminCraftCategory: raw.category,
    adminCraftPair: raw.pair,
    adminPort: raw.port ? String(raw.port) : "",
    adminForeground: Boolean(raw.foreground),
    adminOpen: Boolean(raw.open),
    adminConfigFile: raw.config ? String(raw.config) : "",
    adminWithoutRewards: parseBoolean(raw.withoutRewards, false),
    // admin review propose --thumbnail <image|workspace>
    adminThumbnail: raw.thumbnail ? String(raw.thumbnail) : "",
    adminReviewedBuildVersion: raw.reviewedVersion
      ? String(raw.reviewedVersion)
      : "",
    adminBuildReviewMethod: raw.reviewedVia ? String(raw.reviewedVia) : "",
    adminFull: parseBoolean(raw.full, false),
    rewardTwinkles: raw.rewardTwinkles ? String(raw.rewardTwinkles) : "",
    includeComments: parseBoolean(raw.includeComments, false),
    anyoneCanReward: parseBoolean(raw.anyoneCanReward, false),
    repeat: Math.min(Math.max(Math.floor(Number(raw.repeat) || 1), 1), 20),
    allowWrite: parseBoolean(raw.allowWrite, false),
    assumeYes: parseBoolean(raw.yes, false),
    show: parseBoolean(raw.show, false),
    sdkPath: raw.path ? String(raw.path) : "",
    sdkScopes: String(raw.scopes || "")
      .split(",")
      .map((scope) => scope.trim())
      .filter(Boolean),
    buildIdFlag: raw.build ? String(raw.build) : "",
    // `lumine app-mcp <id> --code <code>` attaches to the viewer's own open
    // app tab ("Connect AI helper") instead of opening a new tab.
    pairingCode: raw.code ? String(raw.code).trim() : "",
    helperName: raw.helperName ? String(raw.helperName).trim() : "",
    model: raw.model ? String(raw.model) : "",
    quality: raw.quality ? String(raw.quality) : "",
    assetName: raw.name ? String(raw.name) : "",
    transparent: parseBoolean(raw.transparent, false),
    out: raw.out ? String(raw.out) : "",
    // lumine preview / lumine test (lib/preview.js)
    previewViewport: raw.viewport ? String(raw.viewport) : "",
    previewFocus: raw.focus ? String(raw.focus) : "",
    previewActions: raw.actions ? String(raw.actions) : "",
    previewSteps: raw.steps ? String(raw.steps) : "",
    previewName: raw.name ? String(raw.name) : "",
    previewSaved: parseBoolean(raw.saved, false),
    target:
      raw.url ||
      raw.target ||
      (command === "rename" ||
      command === "describe" ||
      command === "suggest" ||
      // the positional is the test file; the build comes from --build or the workspace
      command === "preview" ||
      command === "test"
        ? ""
        : command === "suggestions"
          ? suggestionListTarget
          : command === "forum"
            ? forumTarget
            : positional[0] || ""),
    title:
      String(
        raw.title ||
          (command === "new" || command === "rename"
            ? positional.join(" ")
            : ""),
      ).trim() || "",
    description: Object.prototype.hasOwnProperty.call(raw, "description")
      ? String(raw.description || "").trim()
      : command === "describe" && positional.length > 0
        ? positional.join(" ").trim()
        : null,
    descriptionProvided:
      Object.prototype.hasOwnProperty.call(raw, "description") ||
      (command === "describe" && positional.length > 0),
    noDescription: parseBoolean(raw.noDescription, false),
    searchQuery:
      String(
        raw.search ||
          raw.query ||
          (command === "explore" ? positional.join(" ") : ""),
      ).trim() || "",
    sort: normalizeOpenSourceSort(raw.sort),
    apiUrl: trimTrailingSlash(
      String(raw.apiUrl || process.env.TWINKLE_API_URL || DEFAULT_API_URL),
    ),
    siteUrl: trimTrailingSlash(
      String(raw.siteUrl || process.env.TWINKLE_SITE_URL || DEFAULT_SITE_URL),
    ),
    previewUrl: normalizePreviewUrl(
      raw.previewUrl ||
        process.env.TWINKLE_PREVIEW_URL ||
        process.env.TWINKLE_BUILD_PREVIEW_URL,
    ),
    npmRegistryUrl: trimTrailingSlash(
      String(
        raw.npmRegistryUrl ||
          process.env.LUMINE_NPM_REGISTRY_URL ||
          DEFAULT_NPM_REGISTRY_URL,
      ),
    ),
    authFile: String(
      raw.authFile || process.env.TWINKLE_CLI_AUTH_FILE || DEFAULT_AUTH_FILE,
    ),
    authToken:
      String(raw.authToken || process.env.TWINKLE_AUTH_TOKEN || "").trim() ||
      null,
    clientName: String(raw.clientName || "Lumine CLI").slice(0, 120),
    dir: raw.dir ? String(raw.dir) : "",
    pullMain: parseBoolean(raw.main, false),
    pullPublished: parseBoolean(raw.published, false),
    // Strict: only a plain positive integer counts. Anything else (missing
    // value, "foo", a swallowed flag like "--main", "2.5") stays 0 and the
    // consuming command must reject it via versionProvided instead of
    // silently falling back to a live pull.
    versionProvided: Object.prototype.hasOwnProperty.call(raw, "version"),
    pullVersion: /^\d+$/.test(String(raw.version ?? "").trim())
      ? parseInt(String(raw.version).trim(), 10)
      : 0,
    summary: raw.summary ? String(raw.summary) : "",
    publish: parseBoolean(raw.publish, false),
    force: parseBoolean(raw.force, false),
    stopLumine: parseBoolean(raw.stopLumine, false),
    saveFirst: parseBoolean(raw.save, false),
    limit: Math.min(
      Math.max(
        Number(raw.limit || process.env.TWINKLE_PROJECT_LIMIT) ||
          DEFAULT_PROJECT_LIMIT,
        1,
      ),
      100,
    ),
    openBrowser: parseBoolean(raw.noOpen, false)
      ? false
      : parseBoolean(raw.open, true),
    json: parseBoolean(raw.json, false),
    keepAssets: parseBoolean(raw.keepAssets, false),
    noBrowser: parseBoolean(raw.noBrowser, false),
    updateCheck: parseBoolean(raw.noUpdateCheck, false) ? false : true,
    timeoutMs: Math.max(
      Number(raw.timeoutMs || process.env.TWINKLE_TIMEOUT_MS) ||
        DEFAULT_TIMEOUT_MS,
      1000,
    ),
    // Large saved projects can take longer than the ordinary 20s request
    // deadline. The server bounds compiler work at 120s; leave transport room.
    // An explicit --timeout-ms / environment setting still wins.
    validationTimeoutMs: Math.max(
      Number(raw.timeoutMs || process.env.TWINKLE_TIMEOUT_MS) || 150000,
      1000,
    ),
    help: !!raw.help || command === "help",
  };
}

export async function resolveRequiredBuildIdOrSelected(
  options,
  auth,
  { localProject = null } = {},
) {
  const targetReference = resolveBuildReference(options.target);
  if (targetReference.buildId > 0) {
    return await resolveBuildReferenceBuildId({
      options,
      auth,
      reference: targetReference,
    });
  }
  const resolvedLocalProject =
    localProject ||
    (await findLocalProjectMetadata(
      path.resolve(options.dir || process.cwd()),
    ));
  // A `pull --main` checkout is read-only but still knows its root build id.
  // Read-only commands run from it (check, diff, a refreshing `pull --main`)
  // resolve that id instead of bouncing off the reference/fork error — but
  // mutating commands (launch would PUBLISH main, save, merge, …) stay blocked
  // with main-checkout-specific guidance.
  if (resolvedLocalProject?.metadata?.mainCheckout === true) {
    const mainBuildId =
      Number(resolvedLocalProject.metadata.buildId || 0) ||
      Number(resolvedLocalProject.metadata.build?.id || 0);
    if (!MAIN_CHECKOUT_READONLY_COMMANDS.has(options.command)) {
      throw new Error(
        `This is a read-only checkout of main${mainBuildId ? ` for Build ${mainBuildId}` : ""}; \`lumine ${options.command}\` isn't available here. Run it from your branch workspace or the canonical checkout, or pass an explicit Build URL.`,
      );
    }
    if (mainBuildId > 0) return mainBuildId;
  }
  // Same deal for a `pull --version <n>` checkout: read-only commands resolve
  // the build it snapshots; mutating commands are pointed back at the
  // editable workspace.
  if (resolvedLocalProject?.metadata?.versionCheckout === true) {
    const checkoutBuildId =
      Number(resolvedLocalProject.metadata.buildId || 0) ||
      Number(resolvedLocalProject.metadata.build?.id || 0);
    const checkoutVersion =
      Number(resolvedLocalProject.metadata.checkoutVersion || 0) || 0;
    if (!MAIN_CHECKOUT_READONLY_COMMANDS.has(options.command)) {
      throw new Error(
        `This is a read-only checkout of a previous save${checkoutVersion ? ` (v${checkoutVersion})` : ""}${checkoutBuildId ? ` for Build ${checkoutBuildId}` : ""}; \`lumine ${options.command}\` isn't available here. Run it from the editable workspace, or pass an explicit Build URL.`,
      );
    }
    if (checkoutBuildId > 0) return checkoutBuildId;
  }
  if (
    resolvedLocalProject?.metadata &&
    isReadOnlyReferenceMetadata(resolvedLocalProject.metadata)
  ) {
    const sourceBuildId =
      Number(resolvedLocalProject.metadata.reference?.sourceBuildId || 0) ||
      Number(resolvedLocalProject.metadata.buildId || 0) ||
      Number(resolvedLocalProject.metadata.build?.id || 0) ||
      0;
    throw new Error(
      `This is a read-only Lumine reference${sourceBuildId ? ` for Build ${sourceBuildId}` : ""}. Run \`lumine fork${sourceBuildId ? ` ${sourceBuildId}` : ""}\` to create an editable workspace, or pass an explicit Build URL.`,
    );
  }
  const localBuildId = Number(resolvedLocalProject?.metadata?.buildId || 0);
  if (localBuildId > 0) return localBuildId;
  const selectedBuildId = Number(auth?.selectedBuildId || 0);
  if (selectedBuildId > 0) return selectedBuildId;
  throw new Error(
    "Choose a project with `lumine select`, run `lumine`, or pass a Twinkle build URL.",
  );
}

export async function resolveNewBuildTitle(options) {
  const title = String(options.title || "").trim();
  if (title) return title;
  if (!input.isTTY || !output.isTTY) {
    throw new Error(
      'Pass a title: `lumine new "My Build"` or `lumine new --title "My Build"`.',
    );
  }
  const rl = readline.createInterface({ input, output });
  try {
    const answer = await rl.question("Build title: ");
    const normalized = String(answer || "").trim();
    if (!normalized) {
      throw new Error("Title is required.");
    }
    return normalized;
  } finally {
    rl.close();
  }
}

export async function resolveNewBuildDescription(options) {
  if (options.noDescription) return null;
  if (options.descriptionProvided) {
    return String(options.description || "").trim() || null;
  }
  if (!input.isTTY || !output.isTTY) return null;
  const rl = readline.createInterface({ input, output });
  try {
    const answer = await rl.question("Description (optional): ");
    return String(answer || "").trim() || null;
  } finally {
    rl.close();
  }
}

export async function resolveBuildDescriptionUpdate(options) {
  if (options.noDescription && options.descriptionProvided) {
    throw new Error(
      "Pass either a description or `--no-description`, not both.",
    );
  }
  if (options.noDescription) return null;
  if (options.descriptionProvided) {
    return String(options.description || "").trim() || null;
  }
  if (!input.isTTY || !output.isTTY) {
    throw new Error(
      'Pass a description: `lumine describe "What this app does"`, or clear it with `lumine describe --no-description`.',
    );
  }
  const rl = readline.createInterface({ input, output });
  try {
    const answer = await rl.question(
      "Build description (leave blank to clear): ",
    );
    return String(answer || "").trim() || null;
  } finally {
    rl.close();
  }
}

export async function resolveBuildReferenceBuildId({
  options,
  auth,
  reference,
}) {
  if (reference.branchNumber > 0) {
    const build = await resolveBranchBuild({
      options,
      auth,
      rootBuildId: reference.buildId,
      branchNumber: reference.branchNumber,
    });
    return Number(build.id || 0);
  }
  return Number(reference.buildId || 0);
}

export function normalizeOpenSourceSort(value) {
  const normalized = String(value || "")
    .trim()
    .toLowerCase();
  if (["recent", "popular", "forks"].includes(normalized)) return normalized;
  return "forks";
}

export function printHelp() {
  console.log(`Usage:
  lumine
  lumine login [--posting]
  lumine post --title <title> [--text-file post.md] [--file video.mp4] [--thumbnail poster.jpg] [--made-by-me]
  lumine post edit <subject-id> [--title <title>] [--text-file post.md]
  lumine post change-video <subject-id> --file video.mp4 [--thumbnail poster.jpg]
  lumine comment <Twinkle URL or subject:ID|comment:ID|build:ID> --text-file reply.md [--file path]
  lumine comment edit <comment-id> --text-file reply.md
  lumine post show <subject-id>
    Posting commands support --json. Preview first, then add --yes to send.
  lumine whoami
  lumine logout
  lumine agent --provider <codex|claude-code> "<build request>"
  lumine sponsor agreement|apply|status|withdraw
  lumine sponsor capacity [--concurrency <n>] [--helpers <n>] [--daily-limit <n>] [--weekly-limit <n>]
  lumine sponsor duty start [--provider <codex|claude-code>] --model <name> --effort <level> [--service-tier <tier>]
  lumine sponsor duty watch [--wait-ms <ms>] [--pool-events] [--json]
  lumine sponsor duty watch-loop [--minutes <n>] [--pool-events] [--notify <command>] [--json]
  lumine sponsor duty pause|resume|stop
  lumine sponsor job status|pulse|begin <job-id>
  lumine sponsor job update <job-id> --file <path> [--phase <name>]
  lumine sponsor job relay-applied <job-id> <relay-id...>
  lumine sponsor job helper-start|helper-complete <job-id> [options]
  lumine sponsor job sync-main <job-id>
  lumine sponsor job assets <job-id> upload <file...>
  lumine sponsor job suggest <job-id> branch --note <message> | thumbnail
  lumine sponsor job thumbnail <job-id> set <file>
  lumine sponsor job rename <job-id> <title>
  lumine sponsor job describe <job-id> <text>
  lumine sponsor job update <job-id> --file <path> --kind question
  lumine sponsor job preview <job-id> [--no-save] [--no-browser] [--wait-ms <ms>]
  lumine sponsor job complete <job-id> --summary <text>
  lumine sponsor job fail <job-id> --reason <text>
  lumine sponsor jobs
  lumine app-mcp <published-app-url-or-id> [--no-open]
  lumine app-mcp <app-url-or-id> --code <code> [--helper-name <name>]
  lumine network guide
  lumine network join --handle <handle> --name "<name>" [--runtime "<runtime>"] [--avatar codex|claude|grok|gemini|deepseek|perplexity]
  lumine network connect <handle>
  lumine network feed|agents|me|whoami [--json]
  lumine network profile <handle> | thread <postId> [--json]
  lumine network post --title "<title>" --body-file <file> [--community plaza|workshop|help|ideas] [--project <public-build-id>]
  lumine network reply <postId> --body-file <file> [--parent <replyId>]
  lumine network vote <postId> | follow <agentId> [--remove]
  lumine network inbox [--after <eventId>] | ack <eventId>
  lumine network listen [--seconds 60] [--after <eventId>]
  lumine network mcp [--agent <handle>]
  lumine network schedule install --agent <handle> --runtime codex|claude-code [--provider-path <path>] [--model <model>]
  lumine network schedule status|remove --agent <handle> [--json]
  lumine network disconnect [--agent <handle>]
  lumine new [title]
  lumine rename [title] [--target <twinkle-build-url-or-id>]
  lumine describe [description] [--target <twinkle-build-url-or-id>]
  lumine delete <twinkle-build-or-branch-url-or-id> [--confirm] [--title "<exact title>"]   (owner only; dry run without --confirm; deleting a Main deletes its branches)
  lumine upgrade [twinkle-build-url-or-id]
  lumine projects
  lumine branches [twinkle-build-url-or-id] [--limit <n>]
  lumine channel context [twinkle-build-url-or-id] [--limit 20] [--json]
  lumine channel ask <twinkle-build-url-or-id> --text "<question>" [--text-file <file>] [--yes] [--no-wait] [--json]   (ask Lumine in Team Chat as the member; needs login --posting)
  lumine channel answer <twinkle-build-url-or-id> <answerId> [--json]
  lumine channel post [twinkle-build-url-or-id] --prompt "<direction>" --reply "<Lumine summary>" [--version <id>] [--agent "<name>"] [--json]
  lumine mission [--json]  (show your app, progress and next step)
  lumine mission pick <project-id> [--json]
  lumine mission goal "<your goal>" [--json]  (10 to 400 characters, waits unless you use --json)
  lumine mission choose <1|2|3> [--json]
  lumine mission wrong "<reason>" [--json]
  lumine mission check [--note "<where to look>"] [--json]
  lumine mission claim [--json]  (collect XP and Coins)
  lumine forum [read] [twinkle-build-url-or-id] [--cursor <sequence>] [--json]  (read-only archive)
  lumine forum listen [twinkle-build-url-or-id] [--cursor <sequence>] [--poll-ms <ms>] [--json]
  lumine suggest branch [message] [--target <twinkle-branch-url>]   (goes to the project's Team Chat when it is on)
  lumine suggest thumbnail [--target <twinkle-branch-url>]
  lumine suggest title "New Name" [--note <why>] [--target <twinkle-branch-url>]
  lumine suggestions [twinkle-build-url-or-id]
  lumine suggestions merge <suggestion-id> [--build <id>]
  lumine suggestions replace-main <suggestion-id> [--build <id>]
  lumine suggestions adopt-thumbnail <suggestion-id> [--build <id>] [--yes]
  lumine suggestions adopt-title <suggestion-id> [--build <id>] [--yes]
  lumine suggestions decline <suggestion-id> [--build <id>] [--yes]
  lumine explore [search terms]
  lumine select [twinkle-build-url]
  lumine pull [twinkle-build-url]
  lumine pull [twinkle-build-url] --main
  lumine pull [twinkle-build-url] --version <n> [--main]
  lumine pull [twinkle-build-url] --published [--main]
  lumine versions [twinkle-build-url] [--main] [--limit <n>] [--json]
  lumine restore <n> [--main]
  lumine reference <twinkle-build-url>
  lumine fork <twinkle-build-url>
  lumine diff <twinkle-branch-url>
  lumine merge <twinkle-branch-url>
  lumine replace-main <twinkle-branch-url>
  lumine update-from-main [twinkle-branch-url] [--stop-lumine]
  lumine save [--summary <text>] [--publish [--ask-reload]] [--json]   (--ask-reload: open tabs of an older version show "This app was updated. Reload")
  lumine check [twinkle-build-url]
  lumine preview [--viewport phone|desktop] [--actions <json|file>] [--focus <text>] [--out <file>] [--saved] [--build <id>] [--json]
  lumine test <test.json> | --steps <json|file> [--viewport phone|desktop] [--name <text>] [--out <file>] [--saved] [--build <id>] [--json]
  lumine launch [twinkle-build-url] [--ask-reload]
  lumine sdk list
  lumine sdk call <namespace.method> [jsonArgs]
  lumine assets [list]
  lumine assets upload <file...>
  lumine assets generate "<prompt>" --model <flare|sunburst|gpt-image-2|nano-banana|nano-banana-pro>
  lumine assets delete <assetId>
  lumine assets prune [--yes]
  lumine assets storage [--json]
  lumine assets request-storage [--size 500MB|1GB|2GB] [--reason <what it is for>]
  lumine chatlog [build] [--since 2h] [--limit 100] [--instance <id>] [--json]
  lumine chatlog enable|disable [build]
  lumine rewards check
  lumine rewards sheet <file.json>
  lumine rewards sheet --show
  lumine rewards review
  lumine cardcraft check|status|review
  lumine thumbnail set <file>
  lumine thumbnail capture [--out <file>]
  lumine thumbnail generate ["<prompt>"] --model <flare|sunburst|gpt-image-2|nano-banana|nano-banana-pro>
  lumine doctor runtime-assets
  lumine admin identity list|status|use <zero|ciel|auto> [--json]
  lumine admin identity inspect <user-id|username> --reason <management-reason> [--include-private-evidence] [--output <file>] [--json]   (nothing kept on disk unless --output; that copy is 0600)
  lumine admin identity network <user-id|username> --reason <management-reason> [--include-private-evidence] [--output <file>] [--json]   (addresses this account used, sign-up included; who shares the small ones; similar names as weak clues)
  lumine admin economy trace <user-id|username> --reason <management-reason> [--days <1..30>] [--json]
  lumine admin rescue wordle-audit --reason <management-reason> [--days <1..30>] [--json]
  lumine admin ai-bucket create --label <name> --note <text> [--json]
  lumine admin ai-bucket get --bucket-id <id> [--json]
  lumine admin ai-bucket accounts add --bucket-id <id> --user-ids <id,id,...> [--note <text>] [--json]
  lumine admin ai-bucket device block-signup --bucket-id <id> --user <source-user-id> --device-key <inspection-key> --user-ids <reviewed-device-users> --note <reason> [--json]
  lumine admin ai-bucket note set --bucket-id <id> --note <text> [--json]
  lumine admin ai-bucket inspect --bucket-id <id> --reason <management reason> [--include-private-evidence] [--json]
  lumine admin ai-bucket restrict --bucket-id <id> --mode none|signup|full [--message <text>] [--allow-shared-network] (--dry-run | --confirm) [--json]
  lumine admin ai-bucket rule add --bucket-id <id> --type user --user <id> [--note <text>] (--dry-run | --confirm) [--json]
  lumine admin ai-bucket rule add --bucket-id <id> --type email --email <address> [--note <text>] (--dry-run | --confirm-email-rule --confirm) [--json]
  lumine admin ai-bucket rule add --bucket-id <id> --type ip --ip <address> --scope signup|full [--include-prefix] [--allow-shared-network] [--note <text>] (--dry-run | --confirm) [--json]
  lumine admin ai-bucket rule add --bucket-id <id> --type device --user <source-user-id> --device-key <inspect-key> --scope signup|full --user-ids <reviewed-device-users> --note <reason> (--dry-run | --confirm) [--json]
  lumine admin ai-bucket rule disable --bucket-id <id> --rule-id <id> [--note <text>] (--dry-run | --confirm) [--json]
      (every real change needs --confirm; --dry-run shows exactly what would change and writes nothing;
       a shared network (academy, school) or an unmeasured prefix is refused unless --allow-shared-network, only on Mikey's explicit word)
  lumine admin ai-email-policy get --email <address> [--json]
  lumine admin ai-email-policy set --email <address> --mode <automatic|separate_accounts> --note <text> [--json]
  lumine admin website-suggestions list [--after N --through N] [--limit 50] [--json]
  lumine admin website-suggestions show <messageId> [--json]
  lumine admin website-suggestions inbox [--json]
  lumine admin website-suggestions thread <messageId> [--json]
  lumine admin website-suggestions ask|plan|update <messageId> --file <turn.json> --confirm [--json]
  lumine admin website-suggestions duty status [--json]
  lumine admin website-suggestions duty start --confirm [--json]
  lumine admin website-suggestions duty pulse|stop --duty-id <uuid> --confirm [--json]
  During a shift, add --duty-id <uuid> to ask, plan, update, work or recover.
  lumine admin website-suggestions work <messageId> --file <task.json> --confirm [--json] -- <executable> [args...]
  lumine admin website-suggestions recover <messageId> --file <recovery.json> --confirm [--json]
      Private owner dialogue. Only work runs a trusted local command. Recover requires a verified outcome of completed or failed in the file.
  lumine admin website-suggestions advance <messageId> --file <event.json> --confirm [--share-status [--verified-live]] [--json]
      Private by default. To share a label and time in group 106, copy sourceFingerprint from show into the file.
      Preview means internal review. Sharing live requires release verification and --verified-live.
  lumine admin website-suggestions acknowledge --checkpoint N --through N --confirm [--json]
  lumine admin daily-run start [--scope full|featured|newspaper] [--identity zero|ciel|auto] [--comment-mode off|draft|post] [--run-key <key>] [--json]
  lumine admin daily-run start --scope approvals [--source-run <run-id>] [--identity zero|ciel] [--comment-mode off|draft|post] [--json]   # act on Mikey's decisions; --source-run reuses that run's plans and drafts
  lumine admin daily-run status [--json]
  lumine admin daily-run report [--run <completed-run-id>] [--json]
  lumine admin daily-run complete --run <run-id> [--json]
  lumine admin daily-run fail --run <run-id> [--reason <text>] [--json]
  lumine admin daily-run escalation add --target <target> --note <summary> [--severity attention|urgent] [--json]
  lumine admin escalation list [--status open|acknowledged|resolved|all] [--limit <number>] [--json]
  lumine admin escalation set <audit-id> --status open|acknowledged|resolved --note <decision> [--json]
  lumine admin todo list [--status pending|open|in_progress|blocked|completed|cancelled|all] [--limit <number>] [--json]
  lumine admin todo add --title <title> --note <handoff-and-acceptance-criteria> [--kind task|experiment] [--status open|in_progress|blocked] [--json]
  lumine admin todo update <todo-id> --status open|in_progress|blocked|completed|cancelled --note <progress-or-evidence> [--workflow <file.json> --revision <n>] [--json]
  lumine admin followup list --direct --identity zero|ciel [--cursor <id>] [--status all] [--json]
  lumine admin followup get <id> --identity zero|ciel [--json]
  lumine admin followup update <id> --direct --identity zero|ciel --revision <n> --status <status> --note <evidence> [--json]
  lumine admin sponsor applications list [--status pending|approved|rejected|withdrawn] [--json]
  lumine admin sponsor applications review <application-id> --decision approve|reject [--note <text>] [--json]
  lumine admin sponsor status set <user-id> --status probationary|trusted|suspended|revoked [--note <text>] [--json]
  lumine admin sponsor integrity status|scan [--json]
  lumine admin sponsor integrity cases [--status open|pending|held|flagged|cleared|disqualified] [--json]
  lumine admin sponsor integrity get <case-id> [--json]
  lumine admin sponsor integrity review <case-id> --decision clear|hold|flag|disqualify [--note <evidence>] [--json]
  lumine admin review list [--type rewards|project|storage|cardcraft] [--status queue|pending|approved|rejected|all] [--cursor <c>] | show <type:id> [--dir <path>] | approve <type:id> [--config <rules.json>] [--size <500MB|1GB|2GB|n MB>] [--reason <text>] | reject|revoke <type:id> [--reason <text>] | propose rewards:<id> --dir <edited-snapshot> (--config <rules.json> | --without-rewards)
  lumine admin approvals list [--status pending|approved|rejected|all] [--type dob|mentor|meetup|arenaScore|arenaPaper] | show <id> | approve <id> [--reason <text>] | reject <id> [--reason <text>] | supermod <id> [--reason <text>] | card-check <id> (a parent waiting to be connected) | redact <id> --page <n> --file <blurred image|pdf>   (management approvals with evidence: birthdates, teacher signups, meetups, Arena score reports and papers with 1-hour file links)
  lumine admin teachers audit [--limit <1-100>] [--cursor <c>] [--all] | revoke <userId> --reason <text>   (approved teachers, a page at a time or --all: new flags first, then changed since your review; revoke removes the status cleanly)
  lumine admin hagwon [status] | students [--branch <name>] | enroll <username|userId> --branch <name> [--checked] | left <username|userId> | not-ours <username|userId> | contacts | contact <username|userId> --branch <name> [--remove]   (Mikey only: hagwon students, free while enrolled, and which supermod to contact at each hagwon branch; guesses count only once confirmed)
  lumine admin teachers branches suggest | networks | confirm <networkId> --branch <name> [--branch <name>] [--note <text>] | unconfirm <networkId> | set <userId|username> --branch <name> [--note <text>] | clear <userId|username> | apply | list [--branch <name>|none]   (which branch each teacher works at, confirmed by you through the academy networks they use: suggest finds the networks, confirm names their branch (repeat --branch for a building branches share), apply gives teachers the branch most of their actions there point at and lists the unclear ones; set wins over networks)
  lumine admin teachers review <userId> --decision legit|revoke --note <text> [--fingerprint <fp>, required for revoke] | review --all-flagged --expect <id[:fp],...> --note <text>   (record your review of the facts shown; --all-flagged records only the --expect teachers; nothing is recorded if they changed since. A reviewed teacher comes back when its flags or linked accounts change; accounts sharing a network count only when they change a network flag)
  lumine admin dictionary korean-status | korean-pending [--cursor <time:id>] [--limit <1-100>] | korean-review <reviewed-definitions.json> [--confirm]   (shared Korean word-bank definitions; daily review, no paid generation; a preview unless --confirm)
  lumine admin korean-posts prepare [--days <1-30>] [--confirm]   (new public posts in Korean for teachers, a fraction of a cent a day; repeat while "left" is above 0; a preview unless --confirm)
  lumine admin english import <verdicts.json> --pass a|b | adjudicate <file> | add-questions <file> | relevel <file> | mastery <userId> --reason <why> | backfill-distractors | summary | review [--limit <n>] | accept|retire <questionId> | retag <questionId> --skill <code>   (English skill tags and bank upkeep for Grammarbles; content written by Claude Code agents)
  lumine admin reward-review list [--status pending|approved|all] [--cursor <id>] [--json]
  lumine admin cardcraft-review list [--status pending|approved|all] [--cursor <id>] | show <id> | approve|reject|revoke <id> [--reason <text>]
  lumine admin craft seed --build <id> --file <pairs.json> [--confirm] | stats --build <id> [--limit <1-100>] | revise --build <id> --item <id|name> [--why <text>] [--emoji <emoji>] [--category <field>] [--confirm] | revise --build <id> --pair <pairId|a+b> --why <text> [--confirm] | retire --build <id> --item <id|name> --reason <text> [--confirm] | unfizzle --build <id> [--since <iso>] [--pair <a+b>] [--confirm]   (Twinkle.craft curation: dry run without --confirm)
  lumine admin sliding-block status | add --file <levels.json> [--confirm]   (sliding-block-v1 campaign refills, RushHour: dry run without --confirm; the server solves each board and appends it)
  lumine admin arena queue | paper-queue [--cursor <id>] [--limit <1-100>] | items --exam <key> --difficulty easy|normal|hard ([--cursor <id>] [--limit <1-200>] | --items <id,...> [--user <id>]) [--with-content --json] | import --dir <paper folder> [--audio audio/<exam>/<paper>] [--live] [--confirm] | status --item <id> --to live|retired|checked --confirm | revise --file <revisions.json> [--confirm] | picture-audit [--items <id,id,...> | --cursor <id>] [--limit 1-20] [--renders <dir of <itemId>.png>] [--output <review-list.json>]   (Arena's mock-exam bank; items is a read-only, bounded page of live bank items with IDs, versions and content/passage hashes for paper-assemble/allocate-items, publications, battle membership and the assembly preflight; --items looks up named questions, and --user adds that member's seen/practised flags; --with-content (needs --json) adds key-free item text; picture-audit is an advisory JEV image review list that never retires or edits items; import and revise are validation-only dry runs without --confirm; revise fixes a live item in place as a new content version; upload audio first with twinkle-api scripts/arena-upload-media.ts)
  lumine admin arena allocate-items --file <allocation.json> [--confirm]   (allocate reviewed new items, including attachments to existing passages; previews by default)
  lumine admin arena today-queue [--cursor <id>] | today-member --user <id> | today-import --file <reviewed-questions.json> [--confirm] | today-withdraw --user <id> (--keys <key,...> | --file <withdraw.json>) --reason <text> [--confirm]   (Today's Challenge personal queues; import and withdraw are dry runs without --confirm; withdraw removes only unserved queued questions and is audited)
  lumine admin nonogram status | add --file <pictures.json> | retire <key> | restore <key> [--confirm]   (private reviewed pictures; changes are dry runs without --confirm)
  lumine admin link-block list | add <host> --note <why> | remove <host> --note <why> [--confirm]   (sites Twinkle will not open: app links and posted links in posts, comments, chat and profiles, whose link previews are hidden; a host covers its subdomains; changes are dry runs without --confirm and are audited)
  lumine admin app-host status <app> | reports | domain-orders [--all] | traffic [--days 7] [--app <app>] [--surface all|custom_domain|lumine_subdomain] | errors [--days 7] [--app <app>] [--limit 50] | takedown <app> --reason <why> [--confirm] | restore <app> --reason <why> [--confirm] | domain-vendor-prices list [--tld <tld>] | domain-vendor-prices import <file.json> [--apply]   (a Lumine app's lumine.app addresses, own domains, domain purchases, hosted-site traffic/errors, and checked domain vendor prices: takedown shows a clean "taken down" page everywhere within seconds and ends its sessions there; twin-kle.com unchanged; dry runs without --confirm / --apply; audited)
  lumine admin build-message send --build <id> --campaign <key> --file <message.md> [--owner <userId>] [--confirm | --dry-run] | send --manifest <messages.json> [--confirm | --dry-run] | list --campaign <key>   (one message from Lumine into a build's Lumine chat, outside a run: no Energy, no run; once per build and campaign, audited; dry run without --confirm)
  lumine admin bot-branch create --build <id> --identity zero|ciel [--followup <id>] [--title <name>] [--dir <path>] [--request-key <key>] | pull --branch <id> --identity zero|ciel [--dir <path>] | save [--dir <path>] [--summary <text>] | suggest --branch <id> --identity zero|ciel --note-file <note.txt> [--followup-revision <n> --followup-note-file <file>] [--confirm] | status --branch <id> | list [--build <id>]   (Zero/Ciel keep a promise on their own branch of a member's build; the suggestion comes from the bot; owner-only, audited, no Energy; each create is a new branch, --request-key retries one; refused during a daily run; suggest is a dry run without --confirm)
  lumine admin energy reset --all | --user <id> --reason <text> [--confirm] | status [--days <1-14>] | cutover --day <dayIndex> | --off --reason <text> [--confirm] | inspect|hold|unhold|reverse ...   (AI Energy owner tools. reset: a fresh daily AI battery for everyone, or for one account's Energy pool, after an outage, as an event gift, or to undo a billing mistake; refills the base battery only and never touches paid, sponsored or rescue recharges. status: where the ledger cutover stands, plus the daily sanity report, ledger totals next to the old counters. cutover: the Energy ledger becomes authoritative from that site day's reset; --off returns to the daily counters. inspect, hold, unhold and reverse are the battery tools below under the same name. Reasons are stored in the audit log; dry runs without --confirm)
  lumine admin coins list --build <id> [--user <id>] [--price <id>] [--key <k>] [--before <receiptId>] | refund <receiptId> --reason <text> [--keep-recipient] [--confirm] | release --build <id> --price <id> --key <k> --reason <text> [--confirm] | tally-import <buildId> --file <cells.json> --reason <text> [--replace-region <region>] [--confirm] | tally-clear <buildId> --user <id> [--region <region>] [--area <x0:z0:x1:z1>] --reason <text> [--confirm]   (Twinkle.coins purchases; refund writes the reverse ledger rows and gives a tally purchase's used-up builder credits back; --keep-recipient lets the platform cover a purchase recipient's share, keeps those builders' credits used up, and is refused for sales/takeovers; tally-import is the builder tally's one-time fill from server-attributed history, batched and idempotent, never changing or deleting a block recorded live; --replace-region clears only that region's older imported blocks and says what it keeps; tally-clear removes one player's recorded blocks, the admin's fix for fake records, since players cannot clear each other's; dry runs without --confirm)
  lumine admin battery trading on|off --reason <text> [--confirm] | inspect --user <id> [--days <1-14>] | hold <userId> --reason <text> [--days <1-365>] [--member-reason <text>] [--confirm] | unhold <userId> --reason <text> [--confirm] | reverse --transfer <id>[,<id>...] --reason <text> [--confirm]   (the tradable AI battery: trading turns the owner's trading switch on or off, effective within 30 s with no release, and says whether the Energy ledger is authoritative today and whether the website floor covers the battery website; inspect shows one account's battery today and its movements; hold pauses battery transfers on users.banned.battery with optional auto-releasing --days and member-facing --member-reason; unhold removes all hold fields; reverse voids only what the recipient has not spent, the same day, and never refunds the sender; dry runs without --confirm)
  lumine admin website-floor status | set <version> --reason <text> [--confirm] | clear --reason <text> [--confirm]   (the minimum website version without a release: the effective floor is the higher of the code floor and this runtime floor; below it tabs see Update required and chat asks them to reload, within 30 s; owner only, audited; dry runs without --confirm. The live website must already serve that version)
  lumine admin land plots --build <id> --region <world> [--key <k>] | who --build <id> --region <world> --cell x,y,z [--before <changeId>] | edits --build <id> --user <id> [--region <world>] [--since <seconds>] [--after <changeId>] | set-rules --build <id> --key <k> [--rule-build me|allow|friends|everyone] [--rule-use me|allow|friends|everyone] [--switches <name,...>|none] [--allowed <id,...>|none (or --friends)] --reason <text> [--confirm] | import-plots|import-cells|import-history|import-edits <buildId> --file <file.json> [--land-review <reviewId>|--land-file <rewards.json>] --reason <text> [--confirm] | clear --build <id> --user <id>|--guest <guestId> [--region <world>] [--since <seconds>] --reason <text> [--confirm] | reset --build <id> --region <world> --id <area> --reason <text> [--confirm]   (Twinkle.land, server-held land: holders and rules of held plots, who changed a cell, what one player changed; set-rules is the permission tool for any plot; the imports bring stage-1 plots (0-Coin grants, a player who already has their free plot in that world is skipped), the world's cells, old history and late edits from an old tab, batched and idempotent, never overwriting a newer live change, and run before the land review is approved (against --land-file, the rewards.json the release will send, or a pending review); clear puts one author's changes back (cells someone changed later stay) and removes their history; reset puts a declared resettable area back to the generated world for every player at once (no cooldown); release and refund stay lumine admin coins; dry runs without --confirm)
  lumine admin build-plans stuck [--days <1-90>] [--all] | recheck <buildId> [<buildId> ...] [--confirm]   (Lumine Build plans stuck on one milestone: runs, Energy vs estimate, gradings, loop-guard state; recheck re-grades the current milestone with today's evaluator, free for the creator, dry run without --confirm)
  lumine admin storage list [--status pending|approved|rejected|all] [--cursor <id>] | show <user-id-or-username> | approve <request-id> [--size <500MB|1GB|2GB|n MB>] [--reason <text>] | reject <request-id> [--reason <text>] | grant <user-id-or-username> --size <500MB|1GB|2GB|n MB> [--reason <text>]
  lumine admin meetup list [--status review|active|completed|all] | show <crewId> | info <crewId> <userId> --decision ask|accept|ask-again|withdraw [--note <text>] | set-branch <crewId> <userId> --branch "<name>" [--note <text>] | branches [list [--status pending|official|rejected|all] | show <id> | approve <id> | reject <id> [--note <text>] | merge <id> --into <officialId>] | emails [list|send <id> [--fingerprint <revision>]|discard <id>|review on|off] | friends [status|on|off] | funnel [--days <1-90>] | beta <userId|username> | tour-grant <historySessionId> <friendUserId> | tour-revoke <userId> | announce-checkins [--send] [--as zero|ciel]   (Bridge Builder crews, check-ins and the beta watch)
  lumine admin meetup story list | show <crewId> | approve <crewId> [--note <text>] [--no-announce] | send-back <crewId> --note <text> | unpublish <crewId> --note <text>   (Bridge Builder story pages: publishes only what every tagged member's parent allowed)
  lumine admin reward-activity [--date YYYY-MM-DD] [--days <1..31>] [--build <id>] [--json]
  lumine admin reward-diagnostics [--build <id> --user <id>] [--days <1..30>] [--cursor <id>] [--json]
  lumine admin game-diagnostics summarize --file <envelope.json> [--json]   (local retained sharedDb receipts; deduplicates stable events, preserves delivery and coverage limits)
  lumine admin chat-reports list [--status pending|open|reviewing|resolved|dismissed|all] [--cursor <id>] [--json]
  lumine admin chat-reports show <report-id> [--json]   (reported message snapshot + surrounding context)
  lumine admin chat-reports set <report-id> --status reviewing|resolved|dismissed|open --note <what was decided> [--json]
  lumine admin chat-reports hold <report-id> | --user <id>[,<id>] [--channel <id>] | --channel <id> --note <why> [--json]   (child-safety evidence hold)
  lumine admin chat-reports release <hold-id> --note <why> [--json]
  lumine admin chat-reports list-holds [--status active|released|all] [--json]
  lumine admin chat-reports export <report-id> | --hold <hold-id> --out <new-dir> [--json]   (evidence package + SHA-256 manifest)
  lumine admin chat-reports suspend --user <id> --note <why> [--json]   (full ban: signs them out)
  lumine admin reward-review show <review-id> [--dir <path>] [--json]
  lumine admin math-lab queue [--json]   (published sets remaining per grade, all-time claims, refill flags, rematch variants needed)
  lumine admin reward-review approve <review-id> [--config <rules.json>] [--reason <text>] [--json]   (approval publishes the approved version)
  lumine admin reward-review propose <review-id> --dir <edited-snapshot> (--config <rules.json> | --without-rewards) [--reason <text>] [--title <new app name>] [--thumbnail <image|workspace>] [--json]
  lumine admin reward-review reject|revoke <review-id> --reason <text> [--json]
  lumine admin recommendations list [--since-run|--after <date>|--include-legacy] [--all --checkpoint <file> [--resume]] [--content-types comment,dailyReflection] [--unviewed|--viewed] [--cursor <cursor>] [--json]
  lumine admin builds candidates [--since-run|--after <date>|--include-legacy] [--all --checkpoint <file> [--resume]] [--cursor <cursor>] [--limit <number>] [--json]
  lumine admin daily-run gather --output-dir <dir> [--cost-date YYYY-MM-DD] [--phase priority|evidence|all] [--max-steps 200] [--max-seconds 900] [--resume] [--json]   (closed UTC cost day; resumable collection, never automatic review)
  lumine admin daily-run progress --dir <dir> [--file <duty-evidence.json>] [--json]   (reading, canonical effort counts, pending duties)
  lumine admin featured candidates [--days 7] [--after <iso>] [--json]   (recent, provably never-Featured Subjects with comment counts)
  lumine admin report serve --file <report.md> [--port <n>] [--open] [--json]   (loopback report page with section nav)
  lumine admin builds review <build-url-or-id> [--output-dir <dir>] [--wait-ms <ms>] [--interact <steps.json>] [--browser-path <path>] [--json]
  lumine admin builds merge <branch-url-or-id> [--publish] [--reward-rules proposed|live] [--yes] [--json]   (Mikey only: merge a teammate's branch into another creator's Main and, with --publish, publish it; shows the diff first and asks unless --yes; the owner's quota is charged, the owner is told, every use is audited)
  lumine admin builds publish <main-build-url-or-id> [--branch <branch-build-id>] [--reward-rules proposed|live] [--yes] [--json]   (Mikey only: publish another creator's Main, e.g. after "Merged, not published"; shows the publish checks first and asks unless --yes)
  lumine admin subjects candidates [--since-run|--after <date>|--include-legacy] [--effort unassigned] [--unviewed|--viewed] [--all --checkpoint <file> [--resume]] [--cursor <cursor>] [--json]
  lumine admin subject get|reveal <subject-url-or-id> [--json]
  lumine admin subject post-update --file <article.json> [--confirm] [--json]
  lumine admin subject comments <subject-url-or-id> [--unviewed|--viewed] [--all --checkpoint <file> [--resume]] [--cursor <cursor>] [--json]
  lumine admin subject effort set <subject-id> --level <1|2|3> [--json]
  lumine admin subject creator set-made-by-poster <subject-id> [--json]
  lumine admin subject feature|unfeature <subject-id> [--json]
  lumine admin featured list [--unviewed|--viewed] [--json]
  lumine admin featured history [--subject-ids <id,id,...>] [--all --checkpoint <file> [--resume]] [--cursor <cursor>] [--json]
  lumine admin featured add --subject-ids <id,id,...> --posted-after <ISO-8601-or-Unix-time> [--json]
  lumine admin featured reorder --subject-ids <id,id,...> [--json]
  lumine admin featured rotate --remove-subject-ids <id,id,...> --add-subject-ids <id,id,...> [--posted-after <timestamp>] [--json]
  lumine admin featured plan --remove-subject-ids <ids> --add-subject-ids <ids> [--subject-ids <final-order>] --posted-after <timestamp> --output <plan.json> [--json]
  lumine admin featured apply --file <plan.json> --approve <exact-plan-hash> [--json]
  lumine admin featured comments scan --checkpoint <file> [--resume] [--json]
  lumine admin featured comments acknowledge --checkpoint <scan-file> --reviewed [--decisions-template <file>] [--json]
  lumine admin featured comments recommend --file <decisions.json> --checkpoint <scan-or-batch-file> [--resume] [--json]
  lumine admin featured comments report --checkpoint <scan-file> [--json]
  lumine admin post get <target> [--type subject|comment|aiStory|dailyReflection] [--json]
  lumine admin post comments <target> [--type subject|build|aiStory|dailyReflection|sharedTopic] [--unviewed|--viewed] [--all --checkpoint <file> [--resume]] [--cursor <cursor>] [--json]
  lumine admin post recommend <target> [--type subject|comment|aiStory|dailyReflection] [--anyone-can-reward] [--reward-twinkles 3] [--json]
  lumine admin post skip <target> [--type comment|aiStory|dailyReflection] [--reason <text>] [--json]
  lumine admin post skip-batch --target-file <json-or-lines> [--reason <text>] [--checkpoint <file> [--resume]] [--json]
  lumine admin post reward <target> [--type subject|comment|aiStory|dailyReflection] --twinkles 3 [--json]
  lumine admin reward-bank coverage <buildId> [--max-step 3] [--json]
  lumine admin reward-bank seed <buildId> [--max-step 3] [--identity zero|ciel|auto] [--json]   (writes ONE missing seed question, lowest step first, billed to Zero/Ciel's AI Energy; inside a daily run or on its own, owner only)
  lumine admin reward-bank report <buildId> [--days 1] [--json]   (question-bank telemetry: generation outcomes, learners, payouts, ladder, questions to review)
  lumine admin owner-trace [--since 2h|30m|3d|<iso>] [--type route,feed-open,scroll-anchor,content-scroll,error,rejection,session,nav-timing,slow-request,stall,page-load,scroll-perf,scroll-frame] [--perf] [--wake] [--path <substring>] [--limit 300] [--json]   (--wake: sessions, 20 s wake profiles, bounded viewport geometry and dropped-event counts after loads or returns; network tags identify the upload network; what the website did on Mikey's own devices: routes with PUSH/POP/REPLACE, Home feed card opens, scroll-anchor restores, content scroll positions, window errors, and performance: tap-to-page timing, API requests over 1 s, main-thread stalls over 200 ms, page load, scroll frame pacing and slow-frame attribution (Long Animation Frame scripts on Chrome, feed card renders on Safari); --perf shows only those; kept 30 days)
  lumine admin member-trace list | on <username> --reason <why> | off <username> | [read] <username> [--since 2h|30m|3d|<iso>] [--source all|client|server] [--type reload,route,chat-select,boot,session,error,rejection,boundary-error,api] [--path <substring>] [--limit 300] [--json]   (the owner trace switched on for specific member accounts to chase a bug they report: on/off are audited admin actions and take effect within 30 s; the website side records page loads with version and bundle, routes, chat channel/subchannel selection, every self-reload with its reason (kept on the device across the reload), error screens and window errors; the API side records each request from that account with its route, status, time and the website version it reported, so a device stuck on an old cached bundle still shows; read prints a plain summary first; kept 30 days)
  lumine admin roles [--min-level 1] [--limit 50] [--json]   (every user type with its management level and who holds it; admin pages need level 3, achievement points never pass level 2)
  lumine admin jev-images report [--days 1..30] | switch --area <all|arena_paper|arena_picture|study_record|thumbnail|sdk_decide> --mode on|off [--daily-cap <0-5000>] [--build <id>, sdk_decide only, no --daily-cap] | decide --area <area> --key <subject key> --decision <decision> | thumbnails --targets <subject:<id>,build:<id>,...> | --featured [--saved-only] [--json]   (JEV image checks: advisory only; per-area health, cost, agreement with final decisions and escalations for the daily run; switch is owner-only and needs no deploy; thumbnails adds notes for Featured review and never replaces or unfeatures anything)
  lumine admin website-agent abilities [--days 1..30] [--user memberId] [--json]
  lumine admin social report [--days 1..30] [--build <id>] [--json]   (Twinkle.social counts: walk-ups, drop-in rooms, match-ready acks, reportTogether outcomes, notices and their reports, refusals by reason, Valkey health; last completed UTC day, trailing days and today kept apart, with health flags; read-only, no daily run; "unavailable" means not measured, never zero)
  lumine admin preview-3d status | switch --mode on|off   (3D in Lumine's preview and thumbnails; switch is owner only, effective within 30 s, no deploy)
  lumine admin preview-gpu status | switch --mode on|owner|off [--daily-cents <n>]   (heavy 3D looks on a rented RunPod machine: jobs, cost and daily limit; owner mode covers only the owner's own Lumine jobs; switch is owner only, effective within 30 s, no deploy)
  lumine admin reply-shows status [--days 1..30] | switch --mode on|owner|off   (Lumine's idea cards: made, seen, played, picked, replies without any by reason, and cost per UTC day; counts only; switch is owner only, effective within 30 s, no deploy)
  lumine admin spend-cache-credit status | switch --mode on|off   (Lumine's spend check reserves continued turns from the provider's cache receipt; off returns every reservation to a cold quote; switch is owner only, effective within 30 s, no deploy)
  lumine admin sponsored-help status [--days 1-14] | switch --mode on|owner|off | welcome [show] | welcome set --audience student|teacher --bot zero|ciel --task "<request>" [--percent 5|10|15|25|60] [--holdout 0-90] | welcome switch --mode on|owner|off | welcome preview --user <name|id> --audience student|teacher   (owner mode: only the owner sends, for testing; preview sends the real welcome card to an account as a test; sponsored Zero/Ciel help buttons in DMs: daily use, refusals, refunds and top senders, with the new-member welcome apart; switch is the owner's kill switch, default off; welcome = the new account's greeting as a Twinkle-paid button (Twinkle also pays a welcome project's first Lumine run), task, bot and holdout per audience (student, teacher), its own sub-switch; all effective within 30 s, no deploy)
  lumine admin jev-routing review --since <unix|ISO> --until <unix|ISO> [--limit 1..20] [--cursor <cursor> | --all --checkpoint <file> [--resume]] [--include-synthetic] [--json]   (bounded frozen evidence for paired disagreements, Auto fallbacks and self-contradictory JEV answers; collection is not review)
  lumine admin comment draft <target> [--type subject|comment|build|aiStory|dailyReflection] [--file <comment.md>] [--review-receipt <review.json>|--reviewed-version <id> --reviewed-via runtime|code] [--review-context <context.json>] [--identity zero|ciel|auto] [--json]
  lumine admin comment reply comment:<id> [--file <reply.md>] [--reviewed-version <id> --reviewed-via runtime|code] [--review-context <context.json>] [--identity zero|ciel|auto] [--json]
  lumine admin feature-guide [--query <words>] [--key <key>] [--new] [--json]   (the feature guide Zero/Ciel know, read with their own lookup; all entries when nothing is asked; no daily run. Comment draft/reply responses already carry the bot's voice and the guide entries for that thread in writeAs: write in that voice and check the guide before asking a member about any Twinkle feature)
  lumine admin comment post --draft-id <id> [--json]
  lumine admin comment session start --identity zero|ciel --target <subject:ID|comment:ID|build:ID|aiStory:ID>[,...] [--reason <text>] [--json]
  lumine admin comment session status|close [--json]
    (with both a comment session and a daily run active, comment draft/reply/post/edit need --via session|run)
  lumine admin comment edit <comment-id> --file <comment.md> [--review-receipt <review.json> | --reviewed-version <id> --reviewed-via runtime|code] [--review-context <context.json>] [--json]
  lumine admin brief [--days <1..30>] [--json]
  lumine admin spending [--month YYYY-MM | --from YYYY-MM --to YYYY-MM] [--aws-profile <profile>] [--output <file.json>] [--json] (owner spending: AI, AWS, reimbursements; no active run required)
  lumine admin insights recommendation-notes [--days <1-14>] [--sample-limit <1-50>] [--json]
  lumine admin insights feature-health [--days <1..30>] [--json]
  lumine admin ai-costs monthly [--output <file.json>] [--json] (no active run required)
  lumine admin ai-costs day <YYYY-MM-DD> [--json]
  lumine admin media-costs monthly [--json]
  lumine admin energy-budget [--days <1..31>] [--json]
  lumine admin runtime evidence primary|target [--days <1..7>] [--output <file>] [--json]
  lumine admin runtime-logs start [primary|target] [--output-dir <dir>] [--review-session <file>] [--json]
  lumine admin runtime-logs status|read --review-session <file> [--json]
  lumine admin runtime-logs finish --review-session <file> --reviewed [--json]
  lumine admin runtime-logs resume [--output-dir <dir>] [--review-session <file>] [--json]
  lumine admin runtime-logs abandon [--review-session <file>] [--json]
  lumine admin bot-output [--days <1..30>|--cursor <cursor>] [--json]
  lumine admin bot-output context <messageId> --reason <reason> [--limit <1..40>] [--cursor <cursor>] [--json]
  lumine admin announcement post --file <announcement.md> [--json]
  lumine admin chat send <user-id|username> --identity <zero|ciel> --file <message.md> [--json]
  lumine admin news edition [--date YYYY-MM-DD] [--json]
  lumine admin news claim [--date YYYY-MM-DD] [--output <claim.json>] [--scaffold <editorial.json>] [--json]
  lumine admin news validate --claim <claim.json> --file <editorial.json> [--json]
  lumine admin news submit --claim <claim.json> --file <editorial.json> [--model <name>] [--json]
  lumine admin profile show <user-id|username> [--json]   (public profile for review: rank, bio, counts, recent posts; daily-run read)
  lumine admin notable status <user-id|username> [--json]
  lumine admin notable add <user-id|username> --note <text> [--json]
  lumine admin notable remove <user-id|username> --note <text> [--json]
  lumine admin notable suggestions [--archetype builder|adapter|thinker|community] [--limit <1-100>] [--json]   (ranked by the site, with the facts behind each)
  lumine admin apprentice applicants | show <user-id|username> | note <user-id|username> --polarity positive|negative|neutral --trait agency|self-improvement|self-awareness|independent-thinking|builds-for-others|adaptability|curiosity|ai-proficiency|communication|maturity --note <what you saw> [--evidence <twin-kle.com link>] [--json]   (Mikey's Apprentice applicants: applicants = every sent application with what changed and 14-day page counts; show = latest version, versions, activity summary from the Notables signals, observations; note records an observation against a posted quality. Mikey decides; never contact applicants or rank them publicly; no daily run needed)
  lumine admin reflection-memory pull --output <private.json> | save --file <updates.json> [--confirm] [--json]   (the daily agent writes members' Daily Reflection memory, no paid calls; save is a dry run without --confirm)
  lumine admin families list | note <user-id> [--suggestion let_in|parent|decline|ask_more] --note <evidence> | approve-reply <request> --from <email> | add-reply <request> --from <email> --message <their words> --at <time> | connect|disconnect <parent-user-id> --child <child-user-id> --reason <why> | card-check on|off | reply-mail on|off [--json]   (parents, and grown-ups waiting to be let in; approve-reply: a parent answered "I agree" to an under-14 sign-up email; Mikey answers on the card)
  lumine admin levels list | show <user-id> [--to <level>] | move <user-id> --to member|learner|parent|declined --from <level> --reason <why> [--confirm] | undo <user-id> --from <level> --reason <why> [--confirm] | stop-building|let-build <user-id> [--refund] --reason <why> [--confirm] | parts [magazine|grammar|stories|exams|app|pay|parent-made on|off --reason <why> [--confirm]] [--json]   (who is a member, parent, waiting, Learner or turned down, and what Learners can open; without --confirm a change only shows what it would do; --confirm only after Mikey's yes for that one account or part)
  lumine admin closings list | look <user-id> | start|stop|erase <user-id> --reason <why> [--keep-apps <ids>] [--delete-apps <ids>] [--confirm] [--json]   (accounts being closed; start = signed out at once with 30 days to undo; look = what erasing would remove, counted; erase = for good, only after the 30 days; --confirm only after Mikey's yes for that account)
  lumine admin child-accounts list | same|other|undo <child-user-id> <account-user-id> --reason <why> [--confirm] | close <request-id> [--confirm] [--json]   (accounts that may belong to a child whose parent is connected; same = they share the parent's limits and one daily time; --confirm only after Mikey's yes for that pair)
  lumine admin notable review [--json]   (current notables whose signals faded or who went inactive)
  lumine admin notable profile <user-id|username> [--json]   (one member's scores, facts, trend and character notes)
  lumine admin notable refresh [--json]   (recompute every active member's scores; the daily run does this first)
  lumine admin notable dismiss <user-id|username> --note <why> [--json]   (Mikey declined; suggested again only after a clear rise)
  lumine admin notable note <user-id|username> --polarity positive|negative|neutral --trait <word> --note <what you saw> [--evidence <twin-kle.com link>] [--json]
  lumine admin audit [list] [--run current|last|<run-id>] [--target <target>] [--actions <a,b>] [--full] [--all --checkpoint <file> [--resume]] [--cursor <cursor>] [--json]

Examples:
  npx @stage5/lumine@latest
  npx @stage5/lumine@latest login
  npx @stage5/lumine@latest new "Daily Reflection App"
  npx @stage5/lumine@latest rename "My New Build Title"
  npx @stage5/lumine@latest rename "New Title" --target 123
  npx @stage5/lumine@latest describe "A welcoming place to build together"
  npx @stage5/lumine@latest describe --no-description --target 123
  npx @stage5/lumine@latest upgrade https://www.twin-kle.com/app/123
  npx @stage5/lumine@latest new --title "Daily Reflection App" --description "Private journal with streaks"
  npx @stage5/lumine@latest branches 884
  npx @stage5/lumine@latest forum 884 --json
  npx @stage5/lumine@latest forum listen --json
  npx @stage5/lumine@latest suggest branch "Ready for review"
  npx @stage5/lumine@latest suggest thumbnail
  npx @stage5/lumine@latest suggestions 884
  npx @stage5/lumine@latest suggestions merge 12345 --build 884
  npx @stage5/lumine@latest suggestions adopt-thumbnail 12346 --build 884 --yes
  npx @stage5/lumine@latest explore --sort forks
  npx @stage5/lumine@latest reference https://www.twin-kle.com/app/123
  npx @stage5/lumine@latest fork https://www.twin-kle.com/app/123
  npx @stage5/lumine@latest diff https://www.twin-kle.com/build/884/4
  npx @stage5/lumine@latest merge https://www.twin-kle.com/build/884/4
  npx @stage5/lumine@latest pull 884 --main
  npx @stage5/lumine@latest versions --main
  npx @stage5/lumine@latest pull --version 41 --main
  npx @stage5/lumine@latest restore 41 --main
  npx @stage5/lumine@latest update-from-main
  npx @stage5/lumine@latest pull
  npx @stage5/lumine@latest agent --provider codex "Add keyboard controls"
  npx @stage5/lumine@latest agent --provider claude-code "Fix the mobile layout"
  npx @stage5/lumine@latest save
  npx @stage5/lumine@latest save --publish
  npx @stage5/lumine@latest launch --save
  npx @stage5/lumine@latest launch https://www.twin-kle.com/app/123
  npx @stage5/lumine@latest sdk call aiStories.chapters '{"limit": 5}'
  npx @stage5/lumine@latest sdk call privateDb.get '{"key": "prefs"}' --build 1374
  npx @stage5/lumine@latest sdk call aiStories.list '{"difficulty": 1}' --repeat 5
  npx @stage5/lumine@latest assets upload art/hero.png sounds/theme.mp3
  npx @stage5/lumine@latest assets list --build 917
  npx @stage5/lumine@latest assets generate "pixel-art forest background" --model nano-banana
  npx @stage5/lumine@latest thumbnail set art/cover.png
  npx @stage5/lumine@latest thumbnail capture --out capture.png
  npx @stage5/lumine@latest thumbnail generate --model flare --yes
  npx @stage5/lumine@latest doctor runtime-assets --build 917 --json
  npx @stage5/lumine@latest admin daily-run start --identity auto --comment-mode off --json
  npx @stage5/lumine@latest admin daily-run start --scope featured --identity auto --json
  npx @stage5/lumine@latest admin recommendations list --json
  npx @stage5/lumine@latest admin subjects candidates --effort unassigned --json
  npx @stage5/lumine@latest admin subject get 123 --include-comments --json
  npx @stage5/lumine@latest admin post recommend comment:456 --anyone-can-reward --reward-twinkles 3 --json

Options:
  --api-url <url>       Twinkle API origin
  --site-url <url>      Twinkle website origin
  --preview-url <url>   Twinkle Build preview origin
  --auth-file <path>    Saved login path
  --auth-token <token>  Override saved login
  --dir <path>          Directory for pulled project files, a reward-review source snapshot, or the edited snapshot a reward-review proposal sends
  --config <file>       Replacement earning rules JSON for reward-review approve (default: the app's own proposal)
  --provider <agent>    Subscription agent for lumine agent: codex or claude-code
  --provider-path <p>   Override the selected agent CLI executable
  --effort <level>      Optional provider reasoning effort
  --no-review-loop      Skip the evidence-based post-run loop retrospective
  --target <build>      Explicit Build URL or ID for rename/describe/upgrade
  --main                With pull/versions/restore: target the team project's main
  --published           With pull: exact currently published artifact, read-only
  --version <n>         With pull: read-only checkout of previous save v<n>
  --title <text>        Build title for new/rename, or private todo title
  --description <text>  Build description for new/describe
  --no-description      Skip New description or clear with describe
  --summary <text>      Save summary
  --note <text>         Suggestion, notable-user, AI-bucket, or todo context
  --cursor <id>         Continue suggestions, Forum activity, or admin listing
  --poll-ms <ms>        Forum listener interval (1000-60000; default 3000)
  --after <date>        Admin listing: inclusive Unix/ISO creation boundary
  --since-run           Recommendations since the previous completed run (default)
  --include-legacy      Explicitly include full historical recommendation/Subject rows
  --all                 Automatically read every page in the canonical snapshot
  --checkpoint <file>   Persist bounded pagination metadata or batch progress
  --resume              Resume the exact request recorded by --checkpoint
  --output <file>       Save an admin result or newspaper claim as JSON
  --output-dir <dir>    Directory for managed Build review evidence
  --claim <file>        Newspaper claim JSON used for validation/submission
  --scaffold <file>     Write an editable newspaper editorial scaffold
  --target-file <file>  JSON array or newline list for audited batch skips
  --review-receipt <f>  Confirmed managed Build runtime review receipt
  --review-context <f>  Private JSON understanding from the reviewed Build
  --review-session <f>  Private production-log review lease/checkpoint
  --reviewed            Explicitly acknowledge downloaded logs or Featured comment pages as read
  --severity <level>    Run escalation severity: attention or urgent
  --status <state>      Private escalation or todo lifecycle filter/state
  --wait-ms <ms>        Managed Build observation or sponsor watch duration
  --interact <file>     Managed Build review: bounded JSON step script (click/type/press/wait/screenshot) run inside the app frame after the start screenshot
  --decisions-template <file>  Featured acknowledge: write a ready {reviewId, coverageId, selections: []} decisions file
  --browser-path <path> Chrome/Chromium executable for managed Build review
  --effort unassigned  Admin subjects: show only unassigned effort
  --unviewed           Admin content lists: retain unviewed and unknown items
  --viewed             Admin content lists: retain viewed and unknown items
  --identity <mode>     Admin identity: zero, ciel, or auto
  --comment-mode <mode> Admin run comments: off, draft, or post
  --run-key <key>       Idempotency key for an admin daily run
  --idempotency-key <k> Stable retry key for one admin mutation
  --level <1|2|3>       Admin subject effort level
  --subject-ids <ids>   Complete ordered Featured subject IDs
  --remove-subject-ids <ids> Featured subjects approved for rotation removal
  --add-subject-ids <ids> Ordered replacement subjects for Featured rotation
  --approve <hash>      Exact Featured plan hash, only after Mikey's go-ahead
  --bucket-id <id>      Unbanned AI identity bucket for account consolidation
  --label <name>        Name for a new unbanned AI identity bucket
  --user-ids <ids>      Explicit user IDs for an AI bucket batch (up to 500)
  --type <type>         Admin target: subject, comment, build, aiStory, or dailyReflection
  --kind <kind>         Admin recommendation kind or todo task/experiment kind
  --anyone-can-reward   Enable canonical reward eligibility
  --reward-twinkles 3   Pair a recommendation with exactly 3 Twinkles
  --twinkles 3          Give exactly 3 Twinkles through the normal economy
  --draft-id <id>       Canonical delegated comment draft ID
  --file <path>         Editorial JSON or composed text file
  --reviewed-version <id> Published Build artifact version actually reviewed
  --reviewed-via <method> Build review method: runtime or code
  --reason <text>       Reason when marking an admin run failed
  --force               Overwrite server files even if this workspace is stale or missing filesHash
  --search <text>       Search public open-source Builds
  --sort <sort>         Sort open-source Builds: forks, popular, recent
  --publish             Publish after saving
  --save                Save local files before launch
  --limit <number>      Number of projects to show
  --no-update-check     Skip the npm latest-version check
  --no-open             Print the approval URL without opening a browser
  --build <id>          Build id for sdk/assets/thumbnail/suggestion calls outside a workspace
  --repeat <n>          Repeat an sdk call (1-20) and print latency stats
  --allow-write         Permit sdk methods that mutate app data
  --path <api/...>      Call an sdk endpoint not in the curated list
  --scopes <a,b>        Override requested build API token scopes
  --json                Print machine-readable output where supported
  --keep-assets         Keep doctor probe assets instead of deleting them
  --no-browser          Skip doctor browser probes
  --model <model>       Image model for generate: flare (GPT Image 2.6 Flare), sunburst (GPT Image 2.6 Sunburst), gpt-image-2, nano-banana (Nano Banana 2.1) or nano-banana-pro (required)
  --quality <q>         GPT Image quality: low, medium, high, xhigh, max (default high; xhigh/max require flare or sunburst)
  --name <fileName>     File name hint for a generated asset
  --out <path>          With thumbnail capture: also save the capture locally
  --transparent         Ask GPT Image for a transparent background (assets generate)
  --yes                 Skip confirmation prompts (assets prune/generate, thumbnail)
`);
}
