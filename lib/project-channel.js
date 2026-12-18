import crypto from "node:crypto";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { loadBuildMetadata } from "./api.js";
import { assertAuthScope, resolveAuth } from "./auth.js";
import { requestJson } from "./http.js";
import {
  findLocalProjectMetadata,
  isReadOnlyProjectMetadata,
} from "./workspace.js";

export const CHANNEL_HELP = `lumine channel context [buildId] [--limit 20] [--json]
  lumine channel post [buildId] --prompt "<clean direction>" --reply "<Lumine-voice summary>" [--version <artifactVersionId>] [--source-message <id>] [--agent "<name>"] [--json]
  Read authorized Project Channel context or mirror a completed external-agent turn
  (polished creator prompt + Lumine-voice reply + preview/diff card) with the
  canonical "via Lumine CLI" badge. Local paths, ANSI codes, and secrets are stripped
  or rejected fail-closed before upload.`;

const CONTROL_AND_BIDI_RE =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g;
const FILE_URL_RE = /\bfile:\/\/[^\s"'<>)]+/gi;
const LOCAL_UNIX_PATH_RE =
  /(?:^|[\s(`"'])\/(?:Users|home|private\/var|var\/folders|tmp|opt\/homebrew)\/[^\s"'`)>]+/g;
const LOCAL_WINDOWS_PATH_RE =
  /(?:^|[\s(`"'])[A-Za-z]:\\(?:Users|Documents|Temp|Windows)\\[^\s"'`)>]+/g;

// Aligned with twinkle-api/helpers/build/secrets/scan.ts (client-side fail-closed layer).
const CREDENTIAL_PATTERN =
  /(?:^|[^A-Za-z0-9])(sk-[A-Za-z0-9_-]{16,}|AIza[A-Za-z0-9_-]{35}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{12,}|AKIA[A-Z0-9]{16})|-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)|\b[Bb][Ee][Aa][Rr][Ee][Rr][ \t]+([A-Za-z0-9._~+/-]{20,})/;
const KEY_ASSIGNMENT_PATTERN =
  /\b(?:api[_-]?key|access[_-]?token|client[_-]?secret|appid)["']?\s*[:=]\s*["']?(sk-[A-Za-z0-9_-]{5,}|[A-Za-z0-9._~+/-]{24,})/i;
const PLACEHOLDER_PATTERN =
  /^(?:sk-)?(?:YOUR[_-]|REPLACE[_-]|INSERT[_-]|EXAMPLE[_-]|PLACEHOLDER|[A-Z][A-Z0-9_]*_(?:API_KEY|SECRET|TOKEN)$)/i;

function normalizeSecretScanText(text) {
  return String(text ?? "")
    .replace(/\\(?:x|u00)[0-9a-f]{2}|%[0-9a-f]{2}/gi, (m) =>
      String.fromCharCode(parseInt(m.slice(-2), 16)),
    )
    .replace(/\\["']/g, (m) => m[1])
    .replace(/["']\s*\+\s*["']/g, "");
}

function isExampleSecret(token) {
  if (!token || token.startsWith("-----BEGIN ")) return false;
  if (PLACEHOLDER_PATTERN.test(token)) return true;
  const value = token.replace(
    /^(?:sk-(?:proj-|ant-)?|AIza|ghp_|github_pat_|xox[baprs]-|AKIA)/,
    "",
  );
  return (
    (value.length >= 5 && new Set(value).size <= 2) ||
    (/^test-placeholder(?:[-_a-z0-9.]*)$/.test(value)) ||
    /^sk-(?!(?:proj|ant)-)[a-z]{2,14}(?:-[a-z]{2,14}){2,}$/.test(token)
  );
}

export function scrubCliMirrorText(value, maxLength = 3200) {
  const cleaned = stripVTControlCharacters(String(value ?? ""))
    .replace(CONTROL_AND_BIDI_RE, " ")
    .replace(FILE_URL_RE, "[local-file]")
    .replace(LOCAL_UNIX_PATH_RE, (match) => {
      const lead = match.startsWith("/") ? "" : match[0];
      return `${lead}[local-path]`;
    })
    .replace(LOCAL_WINDOWS_PATH_RE, (match) => {
      const lead = /^[A-Za-z]:\\/.test(match) ? "" : match[0];
      return `${lead}[local-path]`;
    })
    .replace(/\r\n?/g, "\n")
    .trim();
  if (cleaned.length <= maxLength) return cleaned;
  return cleaned.slice(0, maxLength).trimEnd();
}

export function assertNoClientSideSecret(values) {
  for (const raw of values) {
    const normalized = normalizeSecretScanText(raw);
    if (!normalized) continue;
    for (const pattern of [CREDENTIAL_PATTERN, KEY_ASSIGNMENT_PATTERN]) {
      const match = normalized.match(pattern);
      if (!match) continue;
      const token = match[1] || match[2] || match[0];
      if (isExampleSecret(token)) continue;
      if (
        pattern === KEY_ASSIGNMENT_PATTERN &&
        !/^sk-/i.test(token) &&
        !(/\d/.test(token) && /[a-z]/i.test(token))
      ) {
        continue;
      }
      const error = new Error(
        "Refused to mirror message: detected an API key, token, or private key.",
      );
      error.code = "secret_detected";
      throw error;
    }
  }
}

export function validateSaveMirrorOptions(options) {
  if (options.noMirror) return false;
  const hasPrompt = Boolean(String(options.mirrorPrompt || "").trim());
  const hasReply = Boolean(String(options.mirrorReply || "").trim());
  if (!hasPrompt && !hasReply) return false;
  if (hasPrompt !== hasReply) {
    throw new Error(
      "Pass both --mirror-prompt and --mirror-reply together when mirroring a save to the Project Channel.",
    );
  }
  assertNoClientSideSecret([
    options.mirrorPrompt,
    options.mirrorReply,
    options.mirrorAgent || options.agent || "",
    options.idempotencyKey || "",
  ]);
  return true;
}

export function detectDefaultAgentLabel(explicitLabel) {
  if (explicitLabel && String(explicitLabel).trim()) {
    return scrubCliMirrorText(explicitLabel, 48);
  }
  if (process.env.CLAUDECODE || process.env.CLAUDE_CODE_ENTRYPOINT) {
    return "Claude Code";
  }
  if (process.env.CODEX_CI || process.env.OPENAI_CODEX) {
    return "Codex";
  }
  if (process.env.GEMINI_CLI) {
    return "Gemini CLI";
  }
  return "External Agent";
}

export function normalizeDiffSummaryInput({
  filesChanged,
  addedLines,
  removedLines,
  paths,
}) {
  const pathList = Array.isArray(paths)
    ? paths
    : typeof paths === "string" && paths.trim()
      ? paths.split(",")
      : [];
  const cleanPaths = pathList
    .map((p) => scrubCliMirrorText(p, 180).replace(/\\/g, "/"))
    .filter((p) => p && !p.includes("..") && !p.includes("[local-"))
    .map((p) => (p.startsWith("/") ? p : `/${p}`))
    .slice(0, 24);
  const fc = Math.max(
    0,
    Math.floor(Number(filesChanged || cleanPaths.length || 0)),
  );
  const added = Math.max(0, Math.floor(Number(addedLines || 0)));
  const removed = Math.max(0, Math.floor(Number(removedLines || 0)));
  if (fc === 0 && added === 0 && removed === 0 && cleanPaths.length === 0) {
    return null;
  }
  return {
    filesChanged: fc || cleanPaths.length,
    addedLines: added,
    removedLines: removed,
    paths: cleanPaths,
  };
}

export function resolveChannelTargetOptions(options) {
  const action = String(options.positional?.[0] || "").trim().toLowerCase();
  const restPositionals = (options.positional || []).slice(1);
  const explicitTarget = String(restPositionals[0] || "").trim();
  const fallbackTarget = String(options.target || "").trim();
  const resolvedTarget =
    explicitTarget ||
    (fallbackTarget && fallbackTarget.toLowerCase() !== action
      ? fallbackTarget
      : "");
  return {
    ...options,
    positional: restPositionals,
    target: resolvedTarget,
  };
}

export function resolveCanonicalRootBuildId(buildId, buildMetadata) {
  const rootId = Number(buildMetadata?.contributionRootBuildId || 0);
  return rootId > 0 ? rootId : Number(buildId);
}

export async function fetchProjectChannelContext({
  options,
  auth,
  buildId,
  limit = 20,
}) {
  const safeLimit = Math.max(1, Math.min(40, Math.floor(Number(limit || 20))));
  const url = `${options.apiUrl}/build/${buildId}/project-channel/context?limit=${safeLimit}`;
  return requestJson({
    url,
    authToken: auth.token,
    timeoutMs: options.timeoutMs,
  });
}

export async function postProjectChannelMirror({
  options,
  auth,
  buildId,
  prompt,
  reply,
  artifactVersionId,
  sourceMessageId,
  agentLabel,
  diffSummary,
  idempotencyKey,
}) {
  assertNoClientSideSecret([
    prompt,
    reply,
    agentLabel || "",
    idempotencyKey || "",
    ...(Array.isArray(diffSummary?.paths) ? diffSummary.paths : []),
  ]);
  const polishedPrompt = scrubCliMirrorText(prompt, 1600);
  const lumineReply = scrubCliMirrorText(reply, 3200);
  if (!polishedPrompt) {
    throw new Error("--prompt is required and cannot be empty.");
  }
  if (!lumineReply) {
    throw new Error("--reply is required and cannot be empty.");
  }
  const resolvedAgent = detectDefaultAgentLabel(agentLabel);
  const resolvedKey =
    scrubCliMirrorText(idempotencyKey, 120) ||
    `cli-mirror:${buildId}:${crypto.randomUUID()}`;
  const body = {
    idempotencyKey: resolvedKey,
    polishedPrompt,
    lumineReply,
    agentLabel: resolvedAgent,
    cliVersion: options.lumineCli?.currentVersion || null,
    ...(artifactVersionId && Number(artifactVersionId) > 0
      ? { artifactVersionId: Math.floor(Number(artifactVersionId)) }
      : {}),
    ...(sourceMessageId && Number(sourceMessageId) > 0
      ? { sourceMessageId: Math.floor(Number(sourceMessageId)) }
      : {}),
    ...(diffSummary ? { diffSummary } : {}),
  };
  return requestJson({
    url: `${options.apiUrl}/build/${buildId}/project-channel/cli-mirror`,
    method: "POST",
    authToken: auth.token,
    body,
    timeoutMs: options.timeoutMs,
  });
}

export async function projectChannelCommand(
  options,
  { resolveRequiredBuildIdOrSelected },
) {
  const action = String(options.positional?.[0] || "").trim().toLowerCase();
  if (!["context", "post"].includes(action)) {
    throw new Error(CHANNEL_HELP);
  }
  const targetOptions = resolveChannelTargetOptions(options);

  // P1 #11: Allow read-only `channel context` from `--main` / `--version` checkouts,
  // but refuse mutating `channel post` when no explicit target is given from a read-only checkout.
  const localProject = await findLocalProjectMetadata(
    path.resolve(options.dir || process.cwd()),
  );
  if (
    action === "post" &&
    !targetOptions.target &&
    localProject?.metadata &&
    isReadOnlyProjectMetadata(localProject.metadata)
  ) {
    throw new Error(
      "Cannot run `lumine channel post` from a read-only (--main / --version) checkout. Run it from your writable workspace or pass an explicit build ID.",
    );
  }

  const auth = await resolveAuth(options);
  await assertAuthScope({
    options,
    auth,
    scope: action === "post" ? "build:write" : "build:read",
  });
  const resolvedBuildId = await resolveRequiredBuildIdOrSelected(
    targetOptions,
    auth,
    { localProject },
  );

  // P1 #11: Resolve canonical rootBuildId when invoked inside a contribution branch workspace.
  let canonicalBuildId = resolveCanonicalRootBuildId(
    resolvedBuildId,
    localProject?.metadata?.build,
  );
  if (
    canonicalBuildId === resolvedBuildId &&
    (!localProject?.metadata?.build ||
      Number(localProject.metadata.build.id) !== Number(resolvedBuildId))
  ) {
    const remoteBuild = await loadBuildMetadata({
      options,
      auth,
      buildId: resolvedBuildId,
    }).catch(() => null);
    canonicalBuildId = resolveCanonicalRootBuildId(resolvedBuildId, remoteBuild);
  }

  if (action === "context") {
    const data = await fetchProjectChannelContext({
      options,
      auth,
      buildId: canonicalBuildId,
      limit: options.limit || 20,
    });
    if (options.json) {
      console.log(JSON.stringify(data));
      return data;
    }
    if (!data?.hasActiveChannel) {
      console.log(
        `Build #${canonicalBuildId} (${scrubCliMirrorText(data?.build?.title || "Untitled", 80)}) has no active Project Channel yet.`,
      );
      return data;
    }
    console.log(
      `${scrubCliMirrorText(data.build?.title || "", 80)} · #${canonicalBuildId} · Channel: ${scrubCliMirrorText(data.channel?.channelName || "", 80)} (Lumine: ${data.channel?.lumineDutyMode || "owner_only"})`,
    );
    for (const msg of data.messages || []) {
      const originTag = msg.origin === "lumine_cli" ? " [via Lumine CLI]" : "";
      console.log(
        `#${msg.id} @${scrubCliMirrorText(msg.authorUsername, 40)}${originTag}: ${scrubCliMirrorText(msg.content, 240)}`,
      );
    }
    return data;
  }

  const diffSummary = normalizeDiffSummaryInput({
    filesChanged: options.filesChanged,
    addedLines: options.addedLines,
    removedLines: options.removedLines,
    paths: options.paths,
  });
  const data = await postProjectChannelMirror({
    options,
    auth,
    buildId: canonicalBuildId,
    prompt: options.prompt,
    reply: options.reply,
    artifactVersionId: options.version,
    sourceMessageId: options.sourceMessage,
    agentLabel: options.agent,
    diffSummary,
    idempotencyKey: options.idempotencyKey,
  });
  if (options.json) {
    console.log(JSON.stringify(data));
    return data;
  }
  console.log(
    `Mirrored turn to Project Channel #${data.channelId} (prompt #${data.promptMessage?.id || "?"}, Lumine reply #${data.replyMessage?.id || "?"}) [via Lumine CLI].`,
  );
  return data;
}
