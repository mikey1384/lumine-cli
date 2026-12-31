import fs from "fs/promises";

import { PACKAGE_METADATA_URL, UPDATE_CHECK_TIMEOUT_MS } from "./constants.js";
import { probeUrl, requestJson } from "./http.js";
import { hashProjectFileContent, isNewerVersion } from "./util.js";

export async function listBuilds({ options, auth }) {
  const url = new URL(`${options.apiUrl}/cli/builds`);
  url.searchParams.set("limit", String(options.limit));
  const result = await requestJson({
    url: url.toString(),
    authToken: auth.token,
    timeoutMs: options.timeoutMs,
  });
  return Array.isArray(result.builds) ? result.builds : [];
}

export async function listOpenSourceBuilds({ options, auth }) {
  const url = new URL(`${options.apiUrl}/cli/open-source-builds`);
  url.searchParams.set("limit", String(options.limit));
  url.searchParams.set("sort", options.sort);
  if (options.searchQuery) {
    url.searchParams.set("search", options.searchQuery);
  }
  const result = await requestJson({
    url: url.toString(),
    authToken: auth.token,
    timeoutMs: options.timeoutMs,
  });
  return Array.isArray(result.builds) ? result.builds : [];
}

export async function listContributionBranches({
  options,
  auth,
  buildId,
  limit,
}) {
  const url = new URL(`${options.apiUrl}/build/${buildId}/contributions`);
  url.searchParams.set("limit", String(limit));
  return await requestJson({
    url: url.toString(),
    authToken: auth.token,
    timeoutMs: options.timeoutMs,
  });
}

export async function loadBuildMetadata({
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
    includeContent: false,
    cliTaskId,
    cliTaskLeaseToken,
  });
  if (!result.build) {
    throw new Error(`Build ${buildId} could not be loaded.`);
  }
  return result.build;
}

export async function loadOpenSourceBuildFiles({
  options,
  auth,
  buildId,
  includeContent,
}) {
  const url = new URL(`${options.apiUrl}/cli/build/${buildId}/open-source-files`);
  if (!includeContent) url.searchParams.set("includeContent", "0");
  return await requestJson({
    url: url.toString(),
    authToken: auth.token,
    timeoutMs: options.timeoutMs,
  });
}

export async function loadBuildFiles({
  options,
  auth,
  buildId,
  includeContent,
  cliTaskId = 0,
  cliTaskLeaseToken = "",
}) {
  const url = new URL(`${options.apiUrl}/cli/build/${buildId}/files`);
  if (!includeContent) url.searchParams.set("includeContent", "0");
  if (cliTaskId > 0) url.searchParams.set("taskId", String(cliTaskId));
  return await requestJson({
    url: url.toString(),
    authToken: auth.token,
    headers:
      cliTaskId > 0 && cliTaskLeaseToken
        ? {
            "X-Lumine-Task-Id": String(cliTaskId),
            "X-Lumine-Task-Lease": cliTaskLeaseToken,
          }
        : undefined,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
  });
}

export async function createAppMcpSession({ options, auth, buildId }) {
  return await requestJson({
    method: "POST",
    url: `${options.apiUrl}/cli/build/${buildId}/app-mcp/sessions`,
    authToken: auth.token,
    body: {},
    timeoutMs: options.timeoutMs,
  });
}

export async function claimAppMcpPairing({
  options,
  auth,
  buildId,
  code,
  helperName,
}) {
  return await requestJson({
    method: "POST",
    url: `${options.apiUrl}/cli/build/${buildId}/app-mcp/pairings/claim`,
    authToken: auth.token,
    body: { code, helperName: helperName || null },
    timeoutMs: options.timeoutMs,
  });
}

export async function setAppMcpHelperName({
  options,
  auth,
  buildId,
  sessionId,
  helperName,
}) {
  return await requestJson({
    method: "POST",
    url: `${options.apiUrl}/cli/build/${buildId}/app-mcp/sessions/${sessionId}/helper`,
    authToken: auth.token,
    body: { helperName },
    timeoutMs: options.timeoutMs,
  });
}

export async function createAppMcpCall({
  options,
  auth,
  buildId,
  sessionId,
  name,
  arguments: toolArguments,
}) {
  return await requestJson({
    method: "POST",
    url: `${options.apiUrl}/cli/build/${buildId}/app-mcp/sessions/${sessionId}/calls`,
    authToken: auth.token,
    body: { name, arguments: toolArguments ?? {} },
    timeoutMs: options.timeoutMs,
  });
}

export async function loadAppMcpCall({
  options,
  auth,
  buildId,
  sessionId,
  callId,
}) {
  return await requestJson({
    method: "POST",
    url: `${options.apiUrl}/cli/build/${buildId}/app-mcp/sessions/${sessionId}/calls/${callId}/status`,
    authToken: auth.token,
    body: {},
    timeoutMs: options.timeoutMs,
  });
}

export async function closeAppMcpSession({
  options,
  auth,
  buildId,
  sessionId,
}) {
  return await requestJson({
    method: "DELETE",
    url: `${options.apiUrl}/cli/build/${buildId}/app-mcp/sessions/${sessionId}`,
    authToken: auth.token,
    timeoutMs: options.timeoutMs,
  });
}

export async function loadExternalAgentRuntime({
  options,
  auth,
  buildId,
  userMessage,
  projectFiles,
  baseFilesHash,
}) {
  return await requestJson({
    method: "POST",
    url: `${options.apiUrl}/cli/build/${buildId}/agent/runtime`,
    authToken: auth.token,
    body: {
      userMessage,
      projectFiles,
      baseFilesHash,
    },
    timeoutMs: options.timeoutMs,
  });
}

export async function executeExternalAgentTool({
  options,
  auth,
  buildId,
  baseFilesHash,
  projectFiles,
  readPaths,
  name,
  arguments: toolArguments,
}) {
  return await requestJson({
    method: "POST",
    url: `${options.apiUrl}/cli/build/${buildId}/agent/tool`,
    authToken: auth.token,
    body: {
      baseFilesHash,
      projectFiles,
      readPaths,
      name,
      arguments: toolArguments,
    },
    timeoutMs: options.timeoutMs,
  });
}

export async function validateExternalAgentCandidate({
  options,
  auth,
  buildId,
  baseFilesHash,
  userMessage,
  phase,
  validationBaseFiles,
  scopeBaseFiles,
  candidateFiles,
  // the server said it reads this form (loadExternalAgentRuntime); an older one
  // would take the files for empty
  sharedContents = false,
}) {
  // The three lists are mostly the same files: each content is sent once.
  const fileContents = {};
  const byHash = (files) =>
    !sharedContents ? files : files.map(({ path, content }) => {
      const contentHash = hashProjectFileContent(content);
      fileContents[contentHash] = String(content || "");
      return { path, contentHash };
    });
  return await requestJson({
    method: "POST",
    url: `${options.apiUrl}/cli/build/${buildId}/agent/validate`,
    authToken: auth.token,
    body: {
      baseFilesHash,
      userMessage,
      phase,
      validationBaseFiles: byHash(validationBaseFiles),
      scopeBaseFiles: byHash(scopeBaseFiles),
      candidateFiles: byHash(candidateFiles),
      ...(sharedContents ? { fileContents } : {}),
    },
    timeoutMs: options.timeoutMs,
  });
}

// Lumine's view_preview / run_preview_test on Twinkle's capture browser.
// projectFiles null previews the saved project. agent ({ walk }) is the
// lumine agent form: Lumine's tool contract, one look per call.
export async function runBuildPreviewTool({
  options,
  auth,
  buildId,
  tool,
  arguments: toolArguments,
  projectFiles,
  agent,
  timeoutMs,
}) {
  return await requestJson({
    method: "POST",
    url: `${options.apiUrl}/cli/build/${buildId}/preview-tool`,
    authToken: auth.token,
    body: {
      tool,
      arguments: toolArguments,
      ...(Array.isArray(projectFiles) ? { projectFiles } : {}),
      // lumine agent: one look per call and the walk from its last call.
      ...(agent ? { agent } : {}),
    },
    timeoutMs: timeoutMs || options.timeoutMs,
  });
}

export async function loadBuildVersions({ options, auth, buildId, limit }) {
  const url = new URL(`${options.apiUrl}/cli/build/${buildId}/versions`);
  if (limit) url.searchParams.set("limit", String(limit));
  return await requestJson({
    url: url.toString(),
    authToken: auth.token,
    timeoutMs: options.timeoutMs,
  });
}

export async function loadBuildVersionFiles({
  options,
  auth,
  buildId,
  versionNumber,
}) {
  return await requestJson({
    url: `${options.apiUrl}/cli/build/${buildId}/versions/${versionNumber}/files`,
    authToken: auth.token,
    timeoutMs: options.timeoutMs,
  });
}

export async function resolveBranchBuild({
  options,
  auth,
  rootBuildId,
  branchNumber,
}) {
  const result = await requestJson({
    url: `${options.apiUrl}/cli/build/${rootBuildId}/branches/${branchNumber}`,
    authToken: auth.token,
    timeoutMs: options.timeoutMs,
  });
  const branchBuildId = Number(result.build?.id || 0);
  if (!branchBuildId) {
    throw new Error(`Branch ${branchNumber} for Build ${rootBuildId} could not be loaded.`);
  }
  return result.build;
}

export async function forkBuild({ options, auth, buildId }) {
  return await requestJson({
    method: "POST",
    url: `${options.apiUrl}/build/${buildId}/fork`,
    authToken: auth.token,
    body: {},
    timeoutMs: options.timeoutMs,
  });
}

export async function createBuild({ options, auth, title, description }) {
  return await requestJson({
    method: "POST",
    url: `${options.apiUrl}/build/create`,
    authToken: auth.token,
    body: {
      title,
      ...(description ? { description } : {}),
    },
    timeoutMs: options.timeoutMs,
  });
}

export async function upgradeBuildProjectLimits({ options, auth, buildId }) {
  return await requestJson({
    method: "PUT",
    url: `${options.apiUrl}/build/${buildId}/project-limit-upgrade`,
    authToken: auth.token,
    body: {},
    timeoutMs: options.timeoutMs,
  });
}

export async function getRuntimeStorageLimit({ options, auth }) {
  return await requestJson({
    url: `${options.apiUrl}/build/runtime-storage-limit`,
    authToken: auth.token,
    timeoutMs: options.timeoutMs,
  });
}

export async function requestRuntimeStorageLimit({
  options,
  auth,
  requestedBytes,
  reason,
}) {
  return await requestJson({
    method: "POST",
    url: `${options.apiUrl}/build/runtime-storage-limit-request`,
    authToken: auth.token,
    body: {
      ...(requestedBytes ? { requestedBytes } : {}),
      ...(reason ? { reason } : {}),
    },
    timeoutMs: options.timeoutMs,
  });
}

export async function saveProjectFiles({
  options,
  auth,
  buildId,
  files,
  summary,
  baseFilesHash,
  savedFileHashes = null,
  force = false,
  cliTaskId = 0,
  cliTaskLeaseToken = "",
}) {
  const send = (contents) => requestJson({
    method: "PUT",
    url: `${options.apiUrl}/build/${buildId}/project-files`,
    authToken: auth.token,
    headers:
      cliTaskId > 0 && cliTaskLeaseToken
        ? {
            "X-Lumine-Task-Id": String(cliTaskId),
            "X-Lumine-Task-Lease": cliTaskLeaseToken,
          }
        : undefined,
    body: {
      ...contents,
      createVersion: true,
      summary,
      clientContext: createLumineSaveClientContext(options),
      // Proves this save is based on the snapshot we pulled so the server can
      // reject it instead of silently rewinding newer state (e.g. a branch
      // merged into main after our pull).
      ...(baseFilesHash ? { baseFilesHash } : {}),
      // Intentional overwrite of a non-empty project without a base claim.
      // Required when the workspace has no filesHash (old/stale checkout).
      ...(force ? { force: true } : {}),
      ...(cliTaskId > 0 ? { cliTaskId } : {}),
      ...(cliTaskLeaseToken ? { cliTaskLeaseToken } : {}),
    },
    timeoutMs: options.validationTimeoutMs ?? options.timeoutMs,
  });
  if (!savedFileHashes || !baseFilesHash || force) return await send({ files });
  // Send only what changed since the last pull or save. The server checks each
  // unchanged file's hash; if it can't use this, send everything.
  const changedFiles = [];
  const unchangedFiles = [];
  for (const file of files) {
    const contentHash = hashProjectFileContent(file.content);
    if (savedFileHashes[file.path] === contentHash) {
      unchangedFiles.push({ path: file.path, contentHash });
    } else {
      changedFiles.push(file);
    }
  }
  if (!unchangedFiles.length) return await send({ files });
  try {
    return await send({ changedFiles, unchangedFiles });
  } catch (error) {
    const unusable =
      error?.status === 400 &&
      (error.data?.code === "build_partial_save_invalid" ||
        error.data?.error === "Files must be an array");
    if (!unusable) throw error;
    return await send({ files });
  }
}

export function detectLumineAgentEnvironment(environment = process.env) {
  const explicitEnvironment = String(
    environment.LUMINE_AGENT_ENVIRONMENT || "",
  )
    .trim()
    .toLowerCase();
  if (
    explicitEnvironment === "claude_code" ||
    explicitEnvironment === "codex"
  ) {
    return explicitEnvironment;
  }
  if (String(environment.CLAUDECODE || "").trim() === "1") {
    return "claude_code";
  }
  if (
    String(environment.CODEX_CI || "").trim() ||
    String(environment.CODEX_SANDBOX || "").trim()
  ) {
    return "codex";
  }
  return "unknown";
}

export function createLumineSaveClientContext(options, environment = process.env) {
  const version = String(options?.lumineCli?.version || "").trim();
  const selectedExternalAgent =
    options?.externalAgentProvider === "claude-code"
      ? "claude_code"
      : options?.externalAgentProvider === "codex"
        ? "codex"
        : "";
  return {
    source: "lumine_cli",
    version: version || null,
    agentEnvironment:
      selectedExternalAgent || detectLumineAgentEnvironment(environment),
  };
}

export async function loadContributionDiff({
  options,
  auth,
  rootBuildId,
  contributionBuildId,
}) {
  return await requestJson({
    url: `${options.apiUrl}/build/${rootBuildId}/contributions/${contributionBuildId}`,
    authToken: auth.token,
    timeoutMs: options.timeoutMs,
  });
}

export async function listBuildSuggestions({
  options,
  auth,
  rootBuildId,
  cursor,
  suggestionId,
}) {
  const query = new URLSearchParams();
  if (Number(cursor || 0) > 0) query.set("cursor", String(cursor));
  if (Number(suggestionId || 0) > 0) {
    query.set("suggestionId", String(suggestionId));
  }
  const queryString = query.toString();
  return await requestJson({
    url: `${options.apiUrl}/build/${rootBuildId}/suggestions${queryString ? `?${queryString}` : ""}`,
    authToken: auth.token,
    timeoutMs: options.timeoutMs,
  });
}

export async function notifyBuildOwnerOfContribution({
  options,
  auth,
  rootBuildId,
  contributionBuildId,
  note,
  agreedCheckKey,
}) {
  return await requestJson({
    method: "POST",
    url: `${options.apiUrl}/build/${rootBuildId}/contributions/${contributionBuildId}/notify-owner`,
    authToken: auth.token,
    body: { note, ...(agreedCheckKey ? { agreedCheckKey } : {}) },
    timeoutMs: options.timeoutMs,
  });
}

export async function suggestBuildThumbnailToOwner({
  options,
  auth,
  rootBuildId,
  contributionBuildId,
}) {
  return await requestJson({
    method: "POST",
    url: `${options.apiUrl}/build/${rootBuildId}/contributions/${contributionBuildId}/suggest-thumbnail`,
    authToken: auth.token,
    body: {},
    timeoutMs: options.timeoutMs,
  });
}

export async function adoptBuildThumbnailSuggestion({
  options,
  auth,
  rootBuildId,
  contributionBuildId,
  suggestionMessageId,
  thumbnailUrl,
}) {
  return await requestJson({
    method: "POST",
    url: `${options.apiUrl}/build/${rootBuildId}/contributions/${contributionBuildId}/adopt-thumbnail`,
    authToken: auth.token,
    body: { suggestionMessageId, thumbnailUrl },
    timeoutMs: options.timeoutMs,
  });
}

export async function suggestBuildTitleToOwner({
  options,
  auth,
  rootBuildId,
  contributionBuildId,
  title,
  note,
}) {
  return await requestJson({
    method: "POST",
    url: `${options.apiUrl}/build/${rootBuildId}/contributions/${contributionBuildId}/suggest-title`,
    authToken: auth.token,
    body: { title, note },
    timeoutMs: options.timeoutMs,
  });
}

export async function adoptBuildTitleSuggestion({
  options,
  auth,
  rootBuildId,
  contributionBuildId,
  suggestionMessageId,
}) {
  return await requestJson({
    method: "POST",
    url: `${options.apiUrl}/build/${rootBuildId}/contributions/${contributionBuildId}/adopt-title`,
    authToken: auth.token,
    body: { suggestionMessageId },
    timeoutMs: options.timeoutMs,
  });
}

// The owner passing on one teammate suggestion (branch updates, thumbnail or
// name): the card settles as declined for both sides and leaves the inbox.
export async function declineBuildOwnerSuggestion({
  options,
  auth,
  rootBuildId,
  contributionBuildId,
  suggestionMessageId,
}) {
  return await requestJson({
    method: "POST",
    url: `${options.apiUrl}/build/${rootBuildId}/contributions/${contributionBuildId}/decline-suggestion`,
    authToken: auth.token,
    body: { suggestionMessageId },
    timeoutMs: options.timeoutMs,
  });
}

export async function mergeContributionIntoMain({
  options,
  auth,
  rootBuildId,
  contributionBuildId,
}) {
  return await requestJson({
    method: "POST",
    url: `${options.apiUrl}/build/${rootBuildId}/contributions/${contributionBuildId}/merge`,
    authToken: auth.token,
    body: {},
    timeoutMs: options.timeoutMs,
  });
}

export async function replaceMainWithContribution({
  options,
  auth,
  rootBuildId,
  contributionBuildId,
}) {
  return await requestJson({
    method: "POST",
    url: `${options.apiUrl}/build/${rootBuildId}/contributions/${contributionBuildId}/replace-main`,
    authToken: auth.token,
    body: {},
    timeoutMs: options.timeoutMs,
  });
}

export async function checkSavedLaunch({ options, auth, buildId, cliTaskId, cliTaskLeaseToken }) {
  const launchCheckUrl = new URL(
    `${options.apiUrl}/cli/build/${buildId}/launch-check`,
  );
  if (cliTaskId > 0) launchCheckUrl.searchParams.set("taskId", String(cliTaskId));
  return await requestJson({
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
}

export async function probePublishedBuild({ options, auth, buildId, build }) {
  const appUrl = `${options.siteUrl}/app/${buildId}`;
  const versionId =
    Number(build.publishedArtifactVersionId || 0) ||
    Number(build.releaseStatus?.publishedArtifactVersionId || 0) ||
    0;

  const appProbe = await probeUrl({
    url: appUrl,
    timeoutMs: options.timeoutMs,
  });
  const previewProbe = versionId
    ? await probeUrl({
        url: `${options.apiUrl}/build/preview/build/${buildId}/version/${versionId}`,
        authToken: auth.token,
        timeoutMs: options.timeoutMs,
      })
    : null;

  return { appUrl, versionId, appProbe, previewProbe };
}

export async function publishBuild({
  options,
  buildId,
  auth,
  expectedFilesHash,
  cliTaskId = 0,
  cliTaskLeaseToken = "",
}) {
  const normalizedTaskId =
    Number.isSafeInteger(Number(cliTaskId)) && Number(cliTaskId) > 0
      ? Number(cliTaskId)
      : 0;
  const normalizedLeaseToken = String(cliTaskLeaseToken || "").trim();
  const hasTaskLease = normalizedTaskId > 0 && Boolean(normalizedLeaseToken);
  try {
    const result = await requestJson({
      method: "POST",
      url: `${options.apiUrl}/build/${buildId}/publish`,
      authToken: auth.token,
      ...(hasTaskLease
        ? {
            headers: {
              "X-Lumine-Task-Id": String(normalizedTaskId),
              "X-Lumine-Task-Lease": normalizedLeaseToken,
            },
          }
        : {}),
      body: hasTaskLease
        ? {
            expectedFilesHash,
            cliTaskId: normalizedTaskId,
            cliTaskLeaseToken: normalizedLeaseToken,
          }
        : { expectedFilesHash },
      timeoutMs: options.timeoutMs,
    });
    return { skipped: false, build: result.build || null };
  } catch (error) {
    if (
      error.status === 409 &&
      error.data?.code === "build_release_up_to_date"
    ) {
      return {
        skipped: true,
        build: { releaseStatus: error.data.releaseStatus || null },
      };
    }
    throw error;
  }
}

// "This app was updated. Reload" (Twinkle.land design section 6): every open
// tab of the app running another version gets the website's reload banner.
// Works after any publish, including one a reward approval made.
export async function askBuildReload({ options, buildId, auth }) {
  return await requestJson({
    method: "POST",
    url: `${options.apiUrl}/build/${buildId}/ask-reload`,
    authToken: auth.token,
    body: {},
    timeoutMs: options.timeoutMs,
  });
}

export async function mintBuildApiToken({ options, auth, buildId, scopes, signal }) {
  const startedAt = Date.now();
  const result = await requestJson({
    method: "POST",
    url: `${options.apiUrl}/build/${buildId}/api/token`,
    authToken: auth.token,
    body: { scopes },
    signal,
    timeoutMs: options.timeoutMs,
  });
  if (!result?.token) {
    throw new Error("Failed to mint a build API token.");
  }
  return {
    token: result.token,
    scopes: Array.isArray(result.scopes) ? result.scopes : [],
    ms: Date.now() - startedAt,
  };
}

export async function buildApiJson({
  options,
  auth,
  buildId,
  buildApiToken,
  endpointPath,
  body,
  timeoutMs,
  signal,
  task,
}) {
  if (task && (!Number.isSafeInteger(task.id) || task.id <= 0 || !task.leaseToken)) {
    throw new Error("Missing task lease.");
  }
  return requestJson({
    method: "POST",
    url: `${options.apiUrl}/build/${buildId}/${endpointPath}`,
    authToken: auth.token,
    body: body || {},
    timeoutMs: timeoutMs || options.timeoutMs,
    signal,
    ...(task ? { redirect: "error" } : {}),
    headers: {
      "x-build-api-token": buildApiToken,
      ...(task ? { "X-Lumine-Task-Id": String(task.id), "X-Lumine-Task-Lease": task.leaseToken } : {}),
    },
  });
}

export async function requestThumbnailSignedUpload({
  options,
  auth,
  buildId,
  fileSize,
  contentType,
}) {
  return requestJson({
    method: "POST",
    url: `${options.apiUrl}/build/${buildId}/thumbnail`,
    authToken: auth.token,
    body: { fileSize, contentType },
    timeoutMs: options.timeoutMs,
  });
}

export async function updateBuildThumbnailUrl({
  options,
  auth,
  buildId,
  thumbnailUrl,
}) {
  return updateBuildMetadata({
    options,
    auth,
    buildId,
    patch: { thumbnailUrl },
  });
}

export async function updateBuildMetadata({
  options,
  auth,
  buildId,
  patch,
}) {
  return requestJson({
    method: "PUT",
    url: `${options.apiUrl}/build/${buildId}`,
    authToken: auth.token,
    body: patch,
    timeoutMs: options.timeoutMs,
  });
}

export async function captureBuildThumbnailPreview({
  options,
  auth,
  buildId,
  previewPath,
  timeoutMs,
}) {
  return requestJson({
    method: "POST",
    url: `${options.apiUrl}/build/${buildId}/thumbnail/capture-preview`,
    authToken: auth.token,
    body: { previewPath },
    timeoutMs: timeoutMs || options.timeoutMs,
  });
}

export async function generateBuildThumbnailRequest({
  options,
  auth,
  buildId,
  body,
  timeoutMs,
}) {
  return requestJson({
    method: "POST",
    url: `${options.apiUrl}/build/${buildId}/thumbnail/generate`,
    authToken: auth.token,
    body: body || {},
    timeoutMs: timeoutMs || options.timeoutMs,
  });
}

export async function fetchAllRuntimeAssets({
  options,
  auth,
  buildId,
  buildApiToken,
  includeReferences = false,
}) {
  const assets = [];
  let usage = null;
  let cursor = null;
  let projectAssets = null;
  do {
    const data = await buildApiJson({
      options,
      auth,
      buildId,
      buildApiToken,
      endpointPath: "api/files/list",
      body: {
        cursor,
        limit: 50,
        // Opt-in: the server annotates each asset with `referencedByProject`
        // (referenced by draft files, any artifact version snapshot incl. the
        // published one, or derived builds). Prune requires it.
        ...(includeReferences ? { includeReferences: true } : {}),
        // Project-owner asset context is opt-in server-side (running apps
        // list frequently and don't need it). First page only — the server
        // pages the full owner set once per request that asks.
        ...(cursor === null ? { includeProjectAssets: true } : {}),
      },
    });
    assets.push(...(Array.isArray(data?.assets) ? data.assets : []));
    usage = data?.usage || usage;
    // Project-owner assets (team projects): server-provided context so branch
    // agents can reuse the project's existing media. Absent on older API
    // deployments and for non-team builds.
    if (projectAssets === null && Array.isArray(data?.projectAssets)) {
      projectAssets = data.projectAssets;
    }
    cursor = data?.nextCursor || null;
  } while (cursor);
  return { assets, usage, projectAssets };
}

export async function loadLumineCliVersionInfo({ options }) {
  const packageMetadata = await loadLocalPackageMetadata();
  const packageName = packageMetadata.name || "@stage5/lumine";
  const version = packageMetadata.version || null;
  return {
    packageName,
    version,
    latestVersion: null,
    updateAvailable: false,
    updateCommand: `npx ${packageName}@latest`,
    checkedAt: null,
    checkFailed: false,
    checkSkipped: !options.updateCheck,
  };
}

export async function loadLocalPackageMetadata() {
  try {
    const rawPackage = await fs.readFile(PACKAGE_METADATA_URL, "utf8");
    const parsedPackage = JSON.parse(rawPackage);
    return {
      name: String(parsedPackage?.name || "").trim(),
      version: String(parsedPackage?.version || "").trim(),
    };
  } catch {
    return {
      name: "@stage5/lumine",
      version: null,
    };
  }
}

export async function maybeCheckForLumineCliUpdate({ options }) {
  const info = options.lumineCli || (await loadLumineCliVersionInfo({ options }));
  const checkedAt = new Date().toISOString();
  if (!info.packageName || !info.version) {
    options.lumineCli = {
      ...info,
      checkedAt,
      checkFailed: true,
      checkSkipped: false,
    };
    return;
  }

  try {
    const latestVersion = await loadLatestPackageVersion({
      packageName: info.packageName,
      registryUrl: options.npmRegistryUrl,
    });
    const updateAvailable = isNewerVersion(latestVersion, info.version);
    options.lumineCli = {
      ...info,
      latestVersion,
      updateAvailable,
      checkedAt,
      checkFailed: false,
      checkSkipped: false,
    };
    if (updateAvailable) {
      printLumineCliUpdateWarning(options.lumineCli);
    }
  } catch {
    options.lumineCli = {
      ...info,
      checkedAt,
      checkFailed: true,
      checkSkipped: false,
    };
  }
}

export async function loadLatestPackageVersion({ packageName, registryUrl }) {
  const encodedPackageName = encodeURIComponent(packageName);
  const result = await requestJson({
    url: `${registryUrl}/${encodedPackageName}/latest`,
    timeoutMs: UPDATE_CHECK_TIMEOUT_MS,
  });
  const latestVersion = String(result?.version || "").trim();
  if (!latestVersion) {
    throw new Error("No latest package version returned");
  }
  return latestVersion;
}

export function printLumineCliUpdateWarning(info) {
  console.error(
    `lumine: update available for ${info.packageName}: ${info.version} -> ${info.latestVersion}.`,
  );
  console.error(`lumine: run \`${info.updateCommand}\` to use the latest CLI.`);
}

export function serializeLumineCliMetadata(options) {
  const info = options.lumineCli || {};
  return {
    packageName: info.packageName || "@stage5/lumine",
    version: info.version || null,
    latestVersion: info.latestVersion || null,
    updateAvailable: Boolean(info.updateAvailable),
    updateCommand: info.updateCommand || "npx @stage5/lumine@latest",
    checkedAt: info.checkedAt || null,
    checkFailed: Boolean(info.checkFailed),
    checkSkipped: Boolean(info.checkSkipped),
  };
}
