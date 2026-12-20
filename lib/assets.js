import fs from "fs/promises";
import path from "path";
import readline from "readline/promises";
import { stdin as input, stdout as output } from "process";

import {
  ASSET_GENERATE_TIMEOUT_MS,
  ASSET_MIME_BY_EXTENSION,
  ASSET_UPLOAD_CHUNK_BYTES,
  ASSETS_METADATA_FILE,
  GENERATE_MODEL_ALIASES,
  GENERATE_QUALITIES,
  PROJECT_METADATA_DIR,
  RUNTIME_ASSET_REFERENCE_PATTERN,
} from "./constants.js";
import {
  buildApiJson,
  fetchAllRuntimeAssets,
  getRuntimeStorageLimit,
  loadBuildFiles,
  mintBuildApiToken,
  requestRuntimeStorageLimit,
} from "./api.js";
import { assertAuthScope, ensureAuth } from "./auth.js";
import { resolveSdkBuildId } from "./sdk.js";
import { formatBytes, parseStorageSizeBytes, sleep } from "./util.js";
import {
  collectWorkspaceTextFilesLenient,
  findLocalProjectMetadata,
} from "./workspace.js";

// ---------------------------------------------------------------------------
// Build assets (runtime files): binary media referenced from project files by
// absolute URL. Uploads go straight to S3 via presigned multipart URLs — the
// same prepare -> PUT parts -> complete flow the web workspace uses.
// ---------------------------------------------------------------------------

export async function assetsCommand(options) {
  const subcommand = String(options.positional[0] || "list");
  if (subcommand === "list") {
    await assetsList(options);
    return;
  }
  if (subcommand === "upload") {
    await assetsUpload(options);
    return;
  }
  if (subcommand === "delete") {
    await assetsDelete(options);
    return;
  }
  if (subcommand === "prune") {
    await assetsPrune(options);
    return;
  }
  if (subcommand === "generate") {
    await assetsGenerate(options);
    return;
  }
  if (subcommand === "storage") {
    await assetsStorage(options);
    return;
  }
  if (subcommand === "request-storage") {
    await assetsRequestStorage(options);
    return;
  }
  throw new Error(
    'Usage: lumine assets [list] | lumine assets upload <file...> | lumine assets generate "<prompt>" --model <flare|sunburst|gpt-image-2|nano-banana|nano-banana-pro> | lumine assets delete <assetId> | lumine assets prune [--yes] | lumine assets storage | lumine assets request-storage [--size 500MB|1GB|2GB] [--reason "<what it is for>"]',
  );
}

// Lumine file storage is counted per user across all their Builds. Past the
// default quota, Mikey approves more (like the per-project file-limit unlock).
export function formatStorageApproval(approval) {
  if (!approval) return [];
  const lines = [
    `Storage limit: ${formatBytes(approval.maxRuntimeFileStorageBytes)}${approval.hasOverride ? " (approved by Mikey)" : ""} · ${formatBytes(approval.runtimeFileStorageBytes || 0)} used across ${Number(approval.runtimeFileCount || 0)} file(s) in all your builds`,
  ];
  const latest = approval.latestRequest;
  if (latest?.status === "pending") {
    lines.push(
      `Request #${latest.requestId} for ${formatBytes(latest.requestedMaxRuntimeFileStorageBytes)} is waiting for Mikey's review.`,
    );
  } else if (latest?.status === "rejected") {
    lines.push(
      `Request #${latest.requestId} was declined${latest.reviewReason ? `: ${latest.reviewReason}` : "."}`,
    );
  } else if (latest?.status === "approved") {
    lines.push(
      `Request #${latest.requestId} was approved (${formatBytes(latest.approvedMaxRuntimeFileStorageBytes || latest.requestedMaxRuntimeFileStorageBytes)}).`,
    );
  }
  if (approval.canRequest && latest?.status !== "pending") {
    lines.push(
      `Need more? \`lumine assets request-storage --size <${(approval.requestTiers || []).map((tier) => formatBytes(tier).replace(".0 ", "")).join("|")}> --reason "<what it is for>"\` asks Mikey.`,
    );
  } else if (!approval.canRequest) {
    lines.push("This is the most Lumine file storage that can be approved.");
  }
  return lines;
}

export async function assetsStorage(options) {
  const auth = await ensureAuth(options);
  await assertAuthScope({ options, auth, scope: "build:read" });
  const result = await getRuntimeStorageLimit({ options, auth });
  const approval = result?.storageLimitApproval;
  if (!approval) {
    throw new Error("Twinkle did not return your storage limit.");
  }
  if (options.json) {
    console.log(JSON.stringify(approval, null, 2));
    return;
  }
  for (const line of formatStorageApproval(approval)) console.log(line);
}

export async function assetsRequestStorage(options) {
  const requestedBytes = options.storageSize
    ? parseStorageSizeBytes(options.storageSize)
    : null;
  const reason = String(options.adminReason || "").trim();
  const auth = await ensureAuth(options);
  await assertAuthScope({ options, auth, scope: "build:write" });
  const result = await requestRuntimeStorageLimit({
    options,
    auth,
    requestedBytes,
    reason,
  });
  const request = result?.request;
  const approval = result?.storageLimitApproval;
  if (result?.success !== true || !request) {
    throw new Error("Twinkle did not confirm the storage request.");
  }
  if (options.json) {
    console.log(JSON.stringify({ request, storageLimitApproval: approval }, null, 2));
    return;
  }
  if (request.status === "approved") {
    console.log(
      `Approved: your Lumine file storage is now ${formatBytes(approval?.maxRuntimeFileStorageBytes || request.approvedMaxRuntimeFileStorageBytes)}.`,
    );
    return;
  }
  console.log(
    result.changed
      ? `Sent storage request #${request.requestId} for ${formatBytes(request.requestedMaxRuntimeFileStorageBytes)} to Mikey. Nothing changes until he approves it.`
      : `Storage request #${request.requestId} for ${formatBytes(request.requestedMaxRuntimeFileStorageBytes)} is already waiting for Mikey.`,
  );
}

export function resolveGenerateModel(options) {
  const rawModel = String(options.model || "").trim();
  const model = GENERATE_MODEL_ALIASES[rawModel];
  if (!model) {
    throw new Error(
      "--model is required: flare (GPT Image 2.6 Flare, fast generation), sunburst (GPT Image 2.6 Sunburst, precise editing), gpt-image-2, nano-banana (Nano Banana 2.1) or nano-banana-pro. No default model is applied.",
    );
  }
  const rawQuality = String(options.quality || "").trim();
  if (rawQuality && !GENERATE_QUALITIES.has(rawQuality)) {
    throw new Error("--quality must be low, medium, high, xhigh, or max.");
  }
  if (rawQuality && !model.startsWith("gpt-image-")) {
    throw new Error(
      "--quality only applies to GPT Image models; nano-banana and nano-banana-pro have a single quality tier.",
    );
  }
  if (model === "gpt-image-2" && ["xhigh", "max"].includes(rawQuality)) {
    throw new Error("xhigh and max require a GPT Image 2.6 model (flare or sunburst).");
  }
  return { model, quality: rawQuality || null };
}

export function formatBatteryPercent(energyUnits, fullBatteryUnits) {
  const total = Number(fullBatteryUnits);
  const units = Number(energyUnits);
  if (
    !Number.isFinite(total) ||
    total <= 0 ||
    !Number.isFinite(units) ||
    units < 0
  ) {
    return "unavailable";
  }
  const percent = (units / total) * 100;
  if (percent <= 0) return "~0%";
  if (percent < 1) return "<1%";
  return `~${Math.round(percent)}%`;
}

export function describeGenerateHttpError(error) {
  const code = String(error?.data?.code || "").trim();
  if (error?.status === 429 && code === "ai_energy_depleted") {
    return "Your AI battery is empty. Recharge on Twinkle or try again tomorrow.";
  }
  if (error?.status === 409) {
    return "Another image generation is already running for your account — wait for it to finish, then retry.";
  }
  if (code === "build_runtime_file_storage_limit_exceeded") {
    return `${error?.data?.error || "Storage quota exceeded."} Free space with \`lumine assets prune\`.`;
  }
  if (error?.status === 404) {
    return "Twinkle API does not support asset generation yet (deploy the latest API first).";
  }
  return null;
}

export async function assetsGenerate(options) {
  const prompt = String(options.positional[1] || "").trim();
  if (!prompt) {
    throw new Error(
      'Usage: lumine assets generate "<prompt>" --model <flare|sunburst|gpt-image-2|nano-banana|nano-banana-pro> [--quality low|medium|high|xhigh|max] [--name <fileName>] [--yes]',
    );
  }
  const { model, quality } = resolveGenerateModel(options);
  const fileName = String(options.assetName || "").trim();
  const buildId = await resolveSdkBuildId(options);
  const auth = await ensureAuth(options);
  await assertAuthScope({ options, auth, scope: "build:sdk" });
  const { token } = await mintBuildApiToken({
    options,
    auth,
    buildId,
    scopes: ["files:read", "files:write"],
  });

  const requestBody = {
    prompt,
    model,
    ...(quality ? { quality } : {}),
    ...(fileName ? { fileName } : {}),
    ...(options.transparent ? { transparentBackground: true } : {}),
  };

  if (!options.assumeYes) {
    let estimate = null;
    try {
      const estimateResult = await buildApiJson({
        options,
        auth,
        buildId,
        buildApiToken: token,
        endpointPath: "api/assets/generate",
        body: { ...requestBody, estimateOnly: true },
      });
      estimate = estimateResult?.estimate || null;
    } catch (error) {
      const friendly = describeGenerateHttpError(error);
      if (friendly) throw new Error(friendly);
      throw error;
    }
    const selectedOption = (estimate?.options || []).find(
      (option) => option.model === model,
    );
    const costLine = selectedOption
      ? `  Estimated image output: ${formatBatteryPercent(selectedOption.energyUnits, estimate?.fullBatteryUnits)} of a full AI battery (~$${Number(selectedOption.estimatedUsd || 0).toFixed(2)}). Prompt input uses additional energy.`
      : "  Estimated image output: unavailable";
    const remainingLine = estimate
      ? `  Battery remaining now:  ${formatBatteryPercent(estimate.energyRemaining, estimate.fullBatteryUnits)}`
      : "";
    console.log(
      `Generate 1 image with ${model}${quality ? ` (quality ${quality})` : ""}?`,
    );
    console.log(costLine);
    if (remainingLine) console.log(remainingLine);
    const confirmed = await confirmPrompt("Proceed? [y/N] ");
    if (confirmed === null) {
      console.log("Not a TTY — re-run with --yes to generate.");
      return;
    }
    if (!confirmed) {
      console.log("Aborted. Nothing generated.");
      return;
    }
  }

  console.log("Generating image... this can take a minute.");
  let result;
  try {
    result = await buildApiJson({
      options,
      auth,
      buildId,
      buildApiToken: token,
      endpointPath: "api/assets/generate",
      body: requestBody,
      timeoutMs: ASSET_GENERATE_TIMEOUT_MS,
    });
  } catch (error) {
    const friendly = describeGenerateHttpError(error);
    if (friendly) throw new Error(friendly);
    throw error;
  }
  const asset = result?.asset;
  if (!asset?.url) {
    throw new Error("Generation finished but no asset was returned.");
  }
  console.log(
    `Generated ${asset.originalFileName || asset.fileName} (${formatBytes(asset.sizeBytes)}) as asset #${asset.id}`,
  );
  console.log(`  ${asset.url}`);
  const remaining = result?.aiUsagePolicy?.energyRemaining;
  if (Number.isFinite(Number(remaining))) {
    console.log(
      `Battery remaining: ${formatBatteryPercent(Number(remaining), result?.aiUsagePolicy?.baseEnergyUnitsPerDay)}`,
    );
  }
  console.log(
    "Reference this URL from your project files (e.g. a src/assets.js module).",
  );
  await refreshWorkspaceAssetsManifest({
    options,
    auth,
    buildId,
    buildApiToken: token,
  });
  return asset;
}

export async function assetsList(options) {
  const buildId = await resolveSdkBuildId(options);
  const auth = await ensureAuth(options);
  await assertAuthScope({ options, auth, scope: "build:sdk" });
  const { token } = await mintBuildApiToken({
    options,
    auth,
    buildId,
    scopes: ["files:read"],
  });
  const { assets, usage, projectAssets } = await fetchAllRuntimeAssets({
    options,
    auth,
    buildId,
    buildApiToken: token,
  });
  if (!assets.length) {
    console.log(
      `No uploaded assets for Build #${buildId} (your uploads). Add one with \`lumine assets upload <file>\`.`,
    );
  } else {
    console.log(`Assets for Build #${buildId} (your uploads):`);
    for (const asset of assets) {
      console.log(
        `  #${asset.id}  ${asset.fileType || "file"}  ${formatBytes(asset.sizeBytes)}  ${asset.originalFileName || asset.fileName}`,
      );
      console.log(`      ${asset.url}`);
    }
  }
  if (projectAssets?.length) {
    console.log(
      `Project assets (the project owner's uploads — reuse, do not re-upload):`,
    );
    for (const asset of projectAssets) {
      console.log(
        `  #${asset.id}  ${asset.fileType || "file"}  ${formatBytes(asset.sizeBytes)}  ${asset.originalFileName || asset.fileName}`,
      );
      console.log(`      ${asset.url}`);
    }
  }
  printAssetUsage(usage);
  const manifest = await maybeWriteWorkspaceAssetsManifest({
    options,
    buildId,
    assets,
    usage,
    projectAssets,
  });
  if (manifest) {
    console.log(
      `Manifest refreshed: ${path.join(manifest.dir, PROJECT_METADATA_DIR, ASSETS_METADATA_FILE)}`,
    );
  }
}

export async function assetsUpload(options) {
  const filePaths = options.positional.slice(1);
  if (!filePaths.length) {
    throw new Error(
      "Usage: lumine assets upload <file...> (runtime media: images, audio/MIDI, GLB/self-contained glTF, KTX2, HDR, EXR, BIN, DRC)",
    );
  }
  const buildId = await resolveSdkBuildId(options);
  // Validate local input fully before any auth/remote side effects.
  const candidates = [];
  for (const filePath of filePaths) {
    candidates.push(await readAssetUploadCandidate(filePath));
  }
  const auth = await ensureAuth(options);
  await assertAuthScope({ options, auth, scope: "build:sdk" });
  const { token } = await mintBuildApiToken({
    options,
    auth,
    buildId,
    scopes: ["files:read", "files:write"],
  });
  // Duplicate-name heads-up: uploading never replaces — same name creates a
  // second asset with a new URL, and the old one keeps eating quota. Project-
  // owner assets are checked too: re-uploading media the project already has
  // defeats the reuse flow.
  const referencedGltfAssetUrls = candidates.flatMap(
    (candidate) => candidate.referencedGltfAssetUrls || [],
  );
  let existingAssets = [];
  let existingProjectAssets = [];
  try {
    const listedAssets = await fetchAllRuntimeAssets({
      options,
      auth,
      buildId,
      buildApiToken: token,
    });
    existingAssets = listedAssets.assets;
    existingProjectAssets = listedAssets.projectAssets || [];
  } catch (error) {
    if (referencedGltfAssetUrls.length > 0) {
      throw new Error(
        "Could not verify this glTF's Twinkle asset URLs. Refresh the asset list and try again.",
        { cause: error },
      );
    }
  }
  if (referencedGltfAssetUrls.length > 0) {
    const knownAssets = [...existingAssets, ...existingProjectAssets];
    const unverifiedUrls = referencedGltfAssetUrls.filter(
      (referencedUrl) =>
        !knownAssets.some((asset) =>
          runtimeAssetUrlMatchesGltfReference(asset, referencedUrl),
        ),
    );
    if (unverifiedUrls.length > 0) {
      throw new Error(
        `The glTF references Twinkle asset URL${
          unverifiedUrls.length === 1 ? "" : "s"
        } that do not belong to this Build: ${unverifiedUrls
          .slice(0, 3)
          .map((url) => `"${url}"`)
          .join(
            ", ",
          )}${unverifiedUrls.length > 3 ? ", ..." : ""}. Upload or reuse assets listed by \`lumine assets list\`, then use their exact URLs.`,
      );
    }
  }
  if (existingAssets.length > 0 || existingProjectAssets.length > 0) {
    try {
      const nameMatches = (asset, fileName) =>
        asset.originalFileName === fileName || asset.fileName === fileName;
      for (const candidate of candidates) {
        const existing = existingAssets.find((asset) =>
          nameMatches(asset, candidate.fileName),
        );
        if (existing) {
          console.error(
            `lumine: note — an asset named "${candidate.fileName}" already exists (#${existing.id}). ` +
              `Uploading creates a NEW asset with a new URL; if this replaces #${existing.id}, update the code and run \`lumine assets delete ${existing.id}\` (or \`lumine assets prune\`).`,
          );
          continue;
        }
        const projectExisting = existingProjectAssets.find((asset) =>
          nameMatches(asset, candidate.fileName),
        );
        if (projectExisting) {
          console.error(
            `lumine: note — the project owner already has an asset named "${candidate.fileName}" (#${projectExisting.id}). ` +
              `Consider reusing its URL instead of uploading a duplicate:\n  ${projectExisting.url}`,
          );
        }
      }
    } catch {
      // Duplicate-name warnings are advisory only.
    }
  }
  const uploaded = [];
  for (const candidate of candidates) {
    const asset = await uploadRuntimeAsset({
      options,
      auth,
      buildId,
      buildApiToken: token,
      candidate,
    });
    uploaded.push(asset);
    console.log(
      `Uploaded ${candidate.fileName} (${formatBytes(candidate.buffer.length)}) as asset #${asset.id}`,
    );
    console.log(`  ${asset.url}`);
  }
  console.log(
    `Reference ${uploaded.length === 1 ? "this URL" : "these URLs"} from your project files (e.g. a src/assets.js module).`,
  );
  await refreshWorkspaceAssetsManifest({
    options,
    auth,
    buildId,
    buildApiToken: token,
  });
}

export async function assetsDelete(options) {
  const assetId = Number(options.positional[1] || 0);
  if (!Number.isInteger(assetId) || assetId <= 0) {
    throw new Error(
      "Usage: lumine assets delete <assetId> (ids come from `lumine assets list`)",
    );
  }
  const buildId = await resolveSdkBuildId(options);
  const auth = await ensureAuth(options);
  await assertAuthScope({ options, auth, scope: "build:sdk" });
  const { token } = await mintBuildApiToken({
    options,
    auth,
    buildId,
    scopes: ["files:read", "files:write"],
  });
  const result = await buildApiJson({
    options,
    auth,
    buildId,
    buildApiToken: token,
    endpointPath: "api/files/delete",
    body: { assetId },
  });
  console.log(
    `Deleted asset #${assetId}. Remove any references to it from your project files.`,
  );
  printAssetUsage(result?.usage);
  await refreshWorkspaceAssetsManifest({
    options,
    auth,
    buildId,
    buildApiToken: token,
  });
}

// Delete uploaded assets that nothing the platform can see references.
// Reference truth is threefold: (1) the server's persisted-content scan
// (`referencedByProject`: draft files, every artifact version snapshot
// including the published one, and derived builds), (2) the build's saved
// files scanned locally, and (3) unsaved local edits when run inside the
// matching workspace. An asset must be unreferenced by ALL THREE to be a
// candidate. If the server does not provide `referencedByProject` (older API
// deployment), prune shows the plan but refuses to delete — the published-
// snapshot check cannot be done client-side. Structural blind spots, always
// disclosed: references stored in app data (privateDb/sharedDb/viewer DB by
// Twinkle.files-using apps), and references stored only inside uploaded asset
// files such as .gltf manifests, are invisible to every scan.
export async function assetsPrune(options) {
  const buildId = await resolveSdkBuildId(options);
  const auth = await ensureAuth(options);
  await assertAuthScope({ options, auth, scope: "build:sdk" });
  const { token } = await mintBuildApiToken({
    options,
    auth,
    buildId,
    scopes: ["files:read", "files:write"],
  });
  const { assets, usage } = await fetchAllRuntimeAssets({
    options,
    auth,
    buildId,
    buildApiToken: token,
    includeReferences: true,
  });
  if (!assets.length) {
    console.log(`No uploaded assets for Build #${buildId}. Nothing to prune.`);
    return;
  }
  const serverVerified = assets.every(
    (asset) => typeof asset.referencedByProject === "boolean",
  );
  const remote = await loadBuildFiles({
    options,
    auth,
    buildId,
    includeContent: true,
  });
  const referenceFiles = Array.isArray(remote.projectFiles)
    ? [...remote.projectFiles]
    : [];
  const localProject = await findLocalProjectMetadata(
    options.dir ? path.resolve(options.dir) : process.cwd(),
  );
  if (Number(localProject?.metadata?.buildId || 0) === buildId) {
    referenceFiles.push(
      ...(await collectWorkspaceTextFilesLenient(localProject.rootDir)),
    );
  }
  // Content-level matching (not URL extraction): unsaved local edits may
  // reference an asset by any backend-supported variant, including bare
  // filePath ("123/7/5") or uploadKey forms that no URL regex would find.
  const contentBlob = referenceFiles
    .map((file) => String(file?.content || ""))
    .join("\n");
  const unreferenced = assets.filter(
    (asset) =>
      asset.referencedByProject !== true &&
      !contentReferencesRuntimeAsset(asset, contentBlob),
  );
  if (!unreferenced.length) {
    console.log(
      `All ${assets.length} uploaded asset${assets.length === 1 ? " is" : "s are"} referenced by the build's project files. Nothing to prune.`,
    );
    return;
  }
  console.log(
    `Unreferenced assets for Build #${buildId} (${unreferenced.length} of ${assets.length}):`,
  );
  for (const asset of unreferenced) {
    console.log(
      `  #${asset.id}  ${formatBytes(asset.sizeBytes)}  ${asset.originalFileName || asset.fileName}`,
    );
  }
  console.log(
    "Caution: asset URLs stored in app data (privateDb/sharedDb/user DBs by apps using Twinkle.files), or referenced only inside uploaded files such as .gltf manifests, cannot be detected. Keep those URLs in project files too, or do not prune this build's assets.",
  );
  if (!serverVerified) {
    console.log(
      "The server did not report published/version reference info for these assets, so deletion is disabled — an asset may still be referenced by the published app. Update the Twinkle API (files/list includeReferences) to enable pruning.",
    );
    return;
  }
  if (!options.assumeYes) {
    const confirmed = await confirmPrompt(
      `Delete ${unreferenced.length} unreferenced asset${unreferenced.length === 1 ? "" : "s"}? [y/N] `,
    );
    if (confirmed === null) {
      console.log("Not a TTY — re-run with --yes to delete these assets.");
      return;
    }
    if (!confirmed) {
      console.log("Aborted. Nothing deleted.");
      return;
    }
  }
  let lastUsage = usage;
  for (const asset of unreferenced) {
    const result = await buildApiJson({
      options,
      auth,
      buildId,
      buildApiToken: token,
      endpointPath: "api/files/delete",
      body: { assetId: asset.id },
    });
    lastUsage = result?.usage || lastUsage;
    console.log(
      `Deleted #${asset.id} ${asset.originalFileName || asset.fileName}`,
    );
  }
  printAssetUsage(lastUsage);
  await refreshWorkspaceAssetsManifest({
    options,
    auth,
    buildId,
    buildApiToken: token,
  });
}

export async function confirmPrompt(question) {
  if (!input.isTTY || !output.isTTY) return null;
  const rl = readline.createInterface({ input, output });
  try {
    const answer = await rl.question(question);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

// Presigned URL: no Authorization header, no request timeout (parts can be
// 5MB on slow links) — mirrors the web workspace uploader, plus bounded
// retries for transient network/5xx failures. 4xx means the presigned URL
// itself is bad; retrying cannot help.
export async function putAssetPartWithRetry({
  url,
  chunk,
  mimeType,
  partLabel,
  signal,
}) {
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    signal?.throwIfAborted();
    try {
      const response = await fetch(url, {
        method: "PUT",
        headers: { "content-type": mimeType },
        body: chunk,
        signal,
        ...(signal ? { redirect: "error" } : {}),
      });
      if (response.ok) return response;
      lastError = new Error(`Upload ${partLabel} failed (${response.status}).`);
      if (response.status >= 400 && response.status < 500) break;
    } catch (error) {
      signal?.throwIfAborted();
      lastError = error;
    }
    if (attempt < 3) {
      console.error(`lumine: retrying ${partLabel} (attempt ${attempt + 1}/3)`);
      await sleep(attempt * 1000);
    }
  }
  throw lastError || new Error(`Upload ${partLabel} failed.`);
}

export async function readAssetUploadCandidate(filePath) {
  const absolutePath = path.resolve(filePath);
  const fileName = path.basename(absolutePath);
  const extension = path.extname(fileName).toLowerCase();
  const mimeType = ASSET_MIME_BY_EXTENSION[extension];
  if (!mimeType) {
    throw new Error(
      `Unsupported asset type for ${fileName}. Build assets support runtime media files (${Object.keys(ASSET_MIME_BY_EXTENSION).join(", ")}).`,
    );
  }
  let buffer;
  try {
    buffer = await fs.readFile(absolutePath);
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error(`Asset file does not exist: ${filePath}`);
    }
    throw error;
  }
  if (!buffer.length) {
    throw new Error(`Asset file is empty: ${filePath}`);
  }
  const referencedGltfAssetUrls =
    extension === ".gltf"
      ? assertGltfUploadCandidateHasOnlySupportedUris({ fileName, buffer })
      : [];
  return {
    absolutePath,
    fileName,
    mimeType,
    buffer,
    referencedGltfAssetUrls,
  };
}

const TWINKLE_GLTF_ASSET_HOSTS = new Set([
  "d3jvoamd2k4p0s.cloudfront.net",
  "www.twin-kle.com",
  "twin-kle.com",
  "www.twinkle.network",
  "twinkle.network",
]);
const TWINKLE_GLTF_ASSET_PATH_PREFIXES = [
  "/attachments/build-runtime/",
  "/attachments/optimized/",
];

function isSupportedGltfUri(uri) {
  const normalizedUri = String(uri || "").trim();
  if (!normalizedUri) return true;
  const schemeMatch = normalizedUri.match(/^([A-Za-z][A-Za-z0-9+.-]*):/);
  if (!schemeMatch) return false;
  if (schemeMatch[1].toLowerCase() === "data") return true;
  let parsedUri;
  try {
    parsedUri = new URL(normalizedUri);
  } catch {
    return false;
  }
  return (
    parsedUri.protocol === "https:" &&
    !parsedUri.port &&
    !parsedUri.username &&
    !parsedUri.password &&
    !parsedUri.search &&
    !parsedUri.hash &&
    TWINKLE_GLTF_ASSET_HOSTS.has(parsedUri.hostname.toLowerCase()) &&
    TWINKLE_GLTF_ASSET_PATH_PREFIXES.some((prefix) =>
      parsedUri.pathname.startsWith(prefix),
    )
  );
}

function collectUnsupportedGltfUris(parsedGltf) {
  const unsupportedUris = [];
  if (!parsedGltf || typeof parsedGltf !== "object") {
    return unsupportedUris;
  }
  for (const entry of [
    ...(Array.isArray(parsedGltf.buffers) ? parsedGltf.buffers : []),
    ...(Array.isArray(parsedGltf.images) ? parsedGltf.images : []),
  ]) {
    const uri = typeof entry?.uri === "string" ? entry.uri.trim() : "";
    if (uri && !isSupportedGltfUri(uri)) {
      unsupportedUris.push(uri);
    }
  }
  return unsupportedUris;
}

function assertGltfUploadCandidateHasOnlySupportedUris({ fileName, buffer }) {
  let parsedGltf;
  try {
    parsedGltf = JSON.parse(buffer.toString("utf8"));
  } catch {
    throw new Error(`Invalid .gltf JSON in ${fileName}.`);
  }
  const unsupportedUris = collectUnsupportedGltfUris(parsedGltf);
  if (unsupportedUris.length === 0) {
    return [
      ...(Array.isArray(parsedGltf.buffers) ? parsedGltf.buffers : []),
      ...(Array.isArray(parsedGltf.images) ? parsedGltf.images : []),
    ]
      .map((entry) => (typeof entry?.uri === "string" ? entry.uri.trim() : ""))
      .filter((uri) => uri && !uri.toLowerCase().startsWith("data:"));
  }
  const sampleUris = unsupportedUris
    .slice(0, 3)
    .map((uri) => `"${uri}"`)
    .join(", ");
  throw new Error(
    `${fileName} contains unsupported glTF URI${
      unsupportedUris.length === 1 ? "" : "s"
    } (${sampleUris}${unsupportedUris.length > 3 ? ", ..." : ""}). Raw .gltf companion files are stored under separate asset URLs, and Build apps cannot load arbitrary external URLs. Use .glb, embed data URIs, or rewrite .gltf URIs to Twinkle runtime attachment URLs before uploading.`,
  );
}

function runtimeAssetUrlMatchesGltfReference(asset, referencedUrl) {
  const normalizedReference = String(referencedUrl || "").trim();
  if (!normalizedReference) return false;
  return [asset?.url, asset?.thumbUrl].some(
    (assetUrl) => String(assetUrl || "").trim() === normalizedReference,
  );
}

export async function uploadRuntimeAsset({
  options,
  auth,
  buildId,
  buildApiToken,
  candidate,
  task,
  signal,
}) {
  const prepared = await buildApiJson({
    options,
    auth,
    buildId,
    buildApiToken,
    endpointPath: "api/files/prepare-upload",
    task,
    signal,
    body: {
      fileName: candidate.fileName,
      fileSize: candidate.buffer.length,
      mimeType: candidate.mimeType,
    },
  });
  const uploadId = String(prepared?.uploadId || "");
  const key = String(prepared?.key || "");
  const urls = Array.isArray(prepared?.urls) ? prepared.urls : [];
  const assetId = Number(prepared?.asset?.id);
  if (!uploadId || !key || urls.length === 0 || !assetId) {
    throw new Error(`Failed to prepare upload for ${candidate.fileName}.`);
  }

  try {
    if (task && prepared.codexImageTaskId !== task.id) throw new Error("Could not verify the image lease.");
    const parts = [];
    for (let partNumber = 0; partNumber < urls.length; partNumber += 1) {
      const start = partNumber * ASSET_UPLOAD_CHUNK_BYTES;
      const end = Math.min(
        start + ASSET_UPLOAD_CHUNK_BYTES,
        candidate.buffer.length,
      );
      const response = await putAssetPartWithRetry({
        url: urls[partNumber],
        chunk: candidate.buffer.subarray(start, end),
        mimeType: candidate.mimeType,
        signal,
        partLabel: `part ${partNumber + 1}/${urls.length} of ${candidate.fileName}`,
      });
      const etag = response.headers.get("etag");
      if (!etag) {
        throw new Error(
          `Missing ETag in upload response for part ${partNumber + 1} of ${candidate.fileName}.`,
        );
      }
      parts.push({
        ETag: etag.replace(/['"]/g, ""),
        PartNumber: partNumber + 1,
      });
    }

    const completed = await buildApiJson({
      options,
      auth,
      buildId,
      buildApiToken,
      endpointPath: "api/files/complete-upload",
      task,
      signal,
      body: { assetId, uploadId, key, parts },
    });
    const asset = completed?.asset || (!task && prepared?.asset);
    if (task && (completed?.codexImageTaskId !== task.id || asset?.id !== assetId)) {
      throw new Error("Upload could not be confirmed.");
    }
    if (!asset?.url) {
      throw new Error(
        `Upload of ${candidate.fileName} completed without an asset URL.`,
      );
    }
    return asset;
  } catch (error) {
    await buildApiJson({
      options,
      auth,
      buildId,
      buildApiToken,
      endpointPath: "api/files/abort-upload",
      body: { assetId, reason: "upload_failed" },
    }).catch(() => {});
    throw error;
  }
}

// Re-fetch the asset list and rewrite .twinkle/assets.json when running inside
// the matching workspace. Best-effort: a manifest failure must not fail the
// command that already did its real work.
export async function refreshWorkspaceAssetsManifest({
  options,
  auth,
  buildId,
  buildApiToken,
}) {
  try {
    const localProject = await findLocalProjectMetadata(
      options.dir ? path.resolve(options.dir) : process.cwd(),
    );
    if (Number(localProject?.metadata?.buildId || 0) !== buildId) return;
    const { assets, usage, projectAssets } = await fetchAllRuntimeAssets({
      options,
      auth,
      buildId,
      buildApiToken,
    });
    await writeAssetsManifest({
      dir: localProject.rootDir,
      buildId,
      assets,
      usage,
      projectAssets,
      codeFiles: await collectWorkspaceTextFilesLenient(localProject.rootDir),
    });
    console.log(
      `Manifest refreshed: ${path.join(localProject.rootDir, PROJECT_METADATA_DIR, ASSETS_METADATA_FILE)}`,
    );
  } catch (error) {
    console.error(
      `lumine: could not refresh ${ASSETS_METADATA_FILE} (${error?.message || error})`,
    );
  }
}

export async function maybeWriteWorkspaceAssetsManifest({
  options,
  buildId,
  assets,
  usage,
  projectAssets,
}) {
  const localProject = await findLocalProjectMetadata(
    options.dir ? path.resolve(options.dir) : process.cwd(),
  );
  if (Number(localProject?.metadata?.buildId || 0) !== buildId) return null;
  await writeAssetsManifest({
    dir: localProject.rootDir,
    buildId,
    assets,
    usage,
    projectAssets,
    codeFiles: await collectWorkspaceTextFilesLenient(localProject.rootDir),
  });
  return { dir: localProject.rootDir };
}

export async function writeAssetsManifest({
  dir,
  buildId,
  assets,
  usage,
  codeFiles,
  projectAssets,
}) {
  // Annotation is content-level (covers bare filePath/uploadKey variants);
  // the URL regex is only used below to DISCOVER references that match no
  // known asset.
  const contentBlob = codeFiles
    ? codeFiles.map((file) => String(file?.content || "")).join("\n")
    : null;
  const refs = codeFiles
    ? Array.from(collectRuntimeAssetReferences(codeFiles))
    : null;
  const annotate = (list) =>
    contentBlob !== null
      ? list.map((asset) => ({
          ...asset,
          referencedInCode: contentReferencesRuntimeAsset(asset, contentBlob),
        }))
      : list;
  const annotatedAssets = annotate(assets);
  const annotatedProjectAssets = projectAssets ? annotate(projectAssets) : null;
  // Asset references in code that match neither the current user's uploads
  // nor the project owner's assets: stale references to deleted assets, or
  // assets of a collaborator the server did not include.
  const knownAssets = [...assets, ...(projectAssets || [])];
  const unmatchedReferences = refs
    ? refs.filter(
        (ref) =>
          !knownAssets.some((asset) =>
            runtimeAssetMatchesReference(asset, ref),
          ),
      )
    : null;
  const metadataDir = path.join(dir, PROJECT_METADATA_DIR);
  await fs.mkdir(metadataDir, { recursive: true });
  await fs.writeFile(
    path.join(metadataDir, ASSETS_METADATA_FILE),
    JSON.stringify(
      {
        schemaVersion: 2,
        buildId,
        note: "Runtime assets for this build. `assets` are the current CLI user's uploads; `projectAssets` are the project owner's uploads (team projects) — reference either from project files by its absolute `url`, and reuse `projectAssets` instead of re-uploading media the project already has. `unmatchedReferences` are asset URLs found in the code that match no known asset (stale, or another collaborator's). Refresh with `lumine assets list`; add with `lumine assets upload <file>`; remove your unreferenced uploads with `lumine assets prune`.",
        fetchedAt: new Date().toISOString(),
        usage: usage || null,
        assets: annotatedAssets,
        ...(annotatedProjectAssets
          ? { projectAssets: annotatedProjectAssets }
          : {}),
        ...(unmatchedReferences ? { unmatchedReferences } : {}),
      },
      null,
      2,
    ),
    "utf8",
  );
}

export function collectRuntimeAssetReferences(files) {
  const refs = new Set();
  for (const file of files || []) {
    const content = String(file?.content || "");
    for (const match of content.matchAll(RUNTIME_ASSET_REFERENCE_PATTERN)) {
      refs.add(match[0]);
    }
  }
  return refs;
}

// Content-level reference test mirroring the backend's variant support: the
// filePath ("buildId/userId/assetId") is a substring of every non-thumb
// variant it recognizes (absolute URL, URL pathname, uploadKey, bare
// filePath), so one substring check covers them all. Likewise for thumbs: the
// bare object key ("attachments/optimized/...", no leading slash) is a
// substring of every thumb form the backend recognizes (full thumbUrl,
// pathname, and /key), so matching the bare key covers them all. Plain
// substring matching errs toward "referenced" — the safe direction.
export function contentReferencesRuntimeAsset(asset, contentBlob) {
  if (!contentBlob) return false;
  if (asset?.filePath && contentBlob.includes(asset.filePath)) return true;
  if (asset?.thumbUrl) {
    if (contentBlob.includes(asset.thumbUrl)) return true;
    const thumbPathname = urlPathname(asset.thumbUrl);
    const bareThumbKey = thumbPathname
      ? thumbPathname.replace(/^\//, "")
      : null;
    if (bareThumbKey && contentBlob.includes(bareThumbKey)) return true;
  }
  return false;
}

function urlPathname(value) {
  try {
    return new URL(String(value)).pathname;
  } catch {
    return null;
  }
}

// Errs toward "referenced": filePath ("buildId/userId/assetId") is a substring
// of every server-recognized reference variant (full URL, pathname, uploadKey),
// and thumb URLs are matched separately since they live under a different path.
export function runtimeAssetMatchesReference(asset, ref) {
  if (asset?.filePath && ref.includes(asset.filePath)) return true;
  if (asset?.thumbUrl) {
    if (ref === asset.thumbUrl || asset.thumbUrl.endsWith(ref)) return true;
  }
  return false;
}

export function printAssetUsage(usage) {
  if (!usage) return;
  const total = Number(usage.totalBytes || 0);
  const max = Number(usage.maxRuntimeFileStorageBytes || 0);
  const remaining = Number(usage.remainingBytes || 0);
  console.log(
    `Storage: ${formatBytes(total)} of ${formatBytes(max)} used · ${formatBytes(remaining)} free (across all your builds)`,
  );
}
