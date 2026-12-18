import os from "os";
import path from "path";
import { LUMINE_BUILDER_STANCE } from "./builderStance.generated.js";
import {
  LUMINE_ESSENTIAL_SDK,
  LUMINE_PLATFORM_RULES,
  LUMINE_SOCIAL_OFFER
} from "./platformRules.generated.js";

export const DEFAULT_API_URL = "https://api.twinkle.network";
export const DEFAULT_SITE_URL = "https://www.twinkle.network";
export const DEFAULT_NPM_REGISTRY_URL = "https://registry.npmjs.org";
export const DEFAULT_AUTH_FILE = path.join(
  os.homedir(),
  ".twinkle",
  "lumine-cli-auth.json",
);
export const DEFAULT_TIMEOUT_MS = 20000;
// Image generation runs a multi-minute provider call; thumbnail capture runs a
// headless browser server-side. Both need per-call timeouts far above the
// 20s default.
export const ASSET_GENERATE_TIMEOUT_MS = 6 * 60 * 1000;
export const THUMBNAIL_CAPTURE_TIMEOUT_MS = 90 * 1000;
export const GENERATE_MODEL_ALIASES = {
  "gpt-image-2.6-flare": "gpt-image-2.6-flare",
  "gpt-image-2.6-sunburst": "gpt-image-2.6-sunburst",
  flare: "gpt-image-2.6-flare",
  sunburst: "gpt-image-2.6-sunburst",
  // GPT Image 2.6 replaced 2.5 (2026-11-07); old scripts keep working.
  "gpt-image-2.5-flare": "gpt-image-2.6-flare",
  "gpt-image-2.5-sunburst": "gpt-image-2.6-sunburst",
  "gpt-image-2": "gpt-image-2",
  // Gemini by tier (the API's NANO_BANANA_MODEL / NANO_BANANA_PRO_MODEL):
  // nano-banana = the fast tier (Nano Banana 2.1 since 2026-10-08), pro = Pro
  "nano-banana": "gemini-nano-banana-2.1",
  "nano-banana-2.1": "gemini-nano-banana-2.1",
  "gemini-nano-banana-2.1": "gemini-nano-banana-2.1",
  "nano-banana-pro": "gemini-3-pro-image",
  "gemini-3-pro-image": "gemini-3-pro-image",
  "gemini-3-pro-image-preview": "gemini-3-pro-image",
};
export const GENERATE_QUALITIES = new Set([
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
// Server accepts only these thumbnail content types (8MB max).
export const THUMBNAIL_CONTENT_TYPE_BY_EXTENSION = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};
export const THUMBNAIL_MAX_FILE_SIZE_BYTES = 8 * 1024 * 1024;
export const UPDATE_CHECK_TIMEOUT_MS = 1500;
export const DEFAULT_PROJECT_LIMIT = 50;
export const BUILD_VENDOR_THREE_VERSION = "0.184.0";
export const BUILD_VENDOR_THREE_LEGACY_VERSION = "0.160.0";
export const BUILD_VENDOR_THREE_PREFIX = `/build/vendor/three/${BUILD_VENDOR_THREE_VERSION}/`;
export const BUILD_VENDOR_THREE_MODULE_IMPORT = `${BUILD_VENDOR_THREE_PREFIX}three.module.min.js`;
export const BUILD_VENDOR_THREE_WEBGPU_MODULE_IMPORT = `${BUILD_VENDOR_THREE_PREFIX}three.webgpu.min.js`;
export const BUILD_VENDOR_THREE_TSL_MODULE_IMPORT = `${BUILD_VENDOR_THREE_PREFIX}three.tsl.min.js`;
export const BUILD_VENDOR_THREE_ADDONS_IMPORT_PREFIX = `${BUILD_VENDOR_THREE_PREFIX}addons/`;
export const BUILD_VENDOR_KATEX_VERSION = "0.18.9";
export const BUILD_VENDOR_KATEX_PREFIX = `/build/vendor/katex/${BUILD_VENDOR_KATEX_VERSION}/`;
export const BUILD_VENDOR_GROOVE_LAB_VERSION = "1.0.0";
export const BUILD_VENDOR_GROOVE_LAB_PLAYER_IMPORT = `/build/vendor/groove-lab/${BUILD_VENDOR_GROOVE_LAB_VERSION}/player.js`;
export const BUILD_VENDOR_TWINKLE_ENGINE_VERSION = "0.1.1";
export const BUILD_VENDOR_TWINKLE_ENGINE_IMPORT = `/build/vendor/twinkle-engine/${BUILD_VENDOR_TWINKLE_ENGINE_VERSION}/index.js`;
export const BUILD_VENDOR_TWINKLE_WORLD_ATLAS_VERSION = "0.5.0";
export const BUILD_VENDOR_TWINKLE_WORLD_ATLAS_IMPORT = `/build/vendor/twinkle-world-atlas/${BUILD_VENDOR_TWINKLE_WORLD_ATLAS_VERSION}/index.js`;
export const BUILD_VENDOR_TWINKLE_WORLD_ATLAS_STYLESHEET = `/build/vendor/twinkle-world-atlas/${BUILD_VENDOR_TWINKLE_WORLD_ATLAS_VERSION}/atlas.css`;
export const PROJECT_METADATA_DIR = ".twinkle";
export const PROJECT_METADATA_FILE = "lumine-project.json";
export const ASSETS_METADATA_FILE = "assets.json";
// Must match the web workspace's 5MB part size: the server presigns one S3
// part URL per 5MB of the declared fileSize.
export const ASSET_UPLOAD_CHUNK_BYTES = 5 * 1024 * 1024;
// Mirrors the web workspace's runtime asset accept list. The server rejects
// video; client allowlists keep project asset uploads focused on files loaders
// can consume from the sandbox.
export const ASSET_MIME_BY_EXTENSION = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".tiff": "image/tiff",
  ".tif": "image/tiff",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".avif": "image/avif",
  ".mp3": "audio/mpeg",
  ".mid": "audio/midi",
  ".midi": "audio/midi",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".aif": "audio/aiff",
  ".aiff": "audio/aiff",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".ktx2": "image/ktx2",
  ".hdr": "image/vnd.radiance",
  ".exr": "image/x-exr",
  ".bin": "application/octet-stream",
  ".drc": "application/octet-stream",
};
// Default platform project-file limits. A pulled workspace can carry larger
// canonical per-project limits approved on Main in lumine-project.json.
export const PROJECT_MAX_FILES = 100;
export const PROJECT_MAX_EFFECTIVE_FILE_LINES = 500;
export const PROJECT_EFFECTIVE_LINE_MAX_COLUMNS = 160;
export const PROJECT_MAX_TOTAL_BYTES_DEFAULT = 1024 * 1024;
// Matches asset references in project files: absolute CloudFront URLs and
// relative /attachments/build-runtime|optimized/... paths.
export const RUNTIME_ASSET_REFERENCE_PATTERN =
  /(?:https?:\/\/[^\s"'`)\\]+)?\/attachments\/(?:build-runtime|optimized)\/[^\s"'`)\\]+/g;
export const DEFAULT_SAVE_SUMMARY = "Saved from Lumine CLI.";
export const EXCLUDED_UPLOAD_DIRS = new Set([
  ".git",
  ".twinkle",
  ".lumine",
  "node_modules",
]);
// CLI-only state that older CLIs (0.3.92 and earlier) wrote under the
// invocation directory: `lumine admin` request intents, receipts, checkpoints
// and review evidence in work/lumine-admin/. Run from an app's workspace, it
// sat among the app files and `lumine save` uploaded it (#363 v230 carried 33
// admin receipts, 11-09). Admin state now lives outside any workspace
// (admin-work-directory.js); a folder left by an older CLI is never uploaded,
// at whatever depth the old CLI was run from. [parent folder, folder] names.
export const CLI_STATE_UPLOAD_DIRS = [["work", "lumine-admin"]];
export const SDK_REFERENCE_FILE = "TWINKLE_BUILD_SDK.md";
export const EXCLUDED_UPLOAD_FILES = new Set([
  ".DS_Store",
  "AGENTS.md",
  "CLAUDE.md",
  SDK_REFERENCE_FILE,
]);
export const LUMINE_AGENT_INSTRUCTIONS_MARKER =
  "<!-- Lumine CLI Agent Instructions -->";
export const LUMINE_SDK_REFERENCE_MARKER = "<!-- Lumine CLI SDK Reference -->";
export const LUMINE_REFERENCE_INSTRUCTIONS_MARKER =
  "<!-- Lumine CLI Reference Instructions -->";
export const LUMINE_MAIN_CHECKOUT_INSTRUCTIONS_MARKER =
  "<!-- Lumine CLI Main Checkout Instructions -->";
export const LUMINE_VERSION_CHECKOUT_INSTRUCTIONS_MARKER =
  "<!-- Lumine CLI Version Checkout Instructions -->";
export const BUNDLED_SDK_REFERENCE_URL = new URL(
  "../sdk/BUILD_SDK_INDEX.md",
  import.meta.url,
);
export const PACKAGE_METADATA_URL = new URL("../package.json", import.meta.url);
export const LUMINE_MOBILE_SELECTION_GUIDANCE = `- Pages marked data-twinkle-game (or showing a play-sized canvas) block text selection, the long-press menu and page pinch-zoom outside inputs, contenteditable and data-twinkle-selectable text; data-twinkle-allow-zoom keeps pinch-zoom. Do not blanket-disable selection or preventDefault document-wide touch/pointer events on reading pages.
- After changing game input, check on mobile Safari and Chromium that holding controls, release/cancel, scrolling, typing and copying still work. The long-press part of lumine check only detects a missing no-selection rule; a pass does not prove selector coverage or mobile behavior.`;
export const LUMINE_WORLD_UPDATE_GUIDANCE = `- For Twinkle.world realtime presence, keep render/input loops local. Queue an update only when relevant state changes, replace any queued snapshot with the newest one, and flush on a fixed 5-15 updates-per-second schedule with at most one updatePresence request in flight. Never call or await updatePresence every animation frame, resend unchanged snapshots, overlap requests, or build a backlog.
- For competitive 1v1 fighting or twitch-action PvP games, use Twinkle.netcode.createRollbackSession({ room, localSlot, initialState, step }) over a joined Twinkle.world room instead of Host-authoritative WebSocket state snapshots: it delivers 60 Hz deterministic GGPO rollback over privacy-relayed unreliable UDP (with automatic WebSocket fallback) and zero Host advantage.
- Send Twinkle.world actions only when the discrete action happens; do not poll or automatically retry them. On WORLD_EVENT_RATE_LIMITED or another recoverable non-session-ended error, drop that attempted presence/action update without an immediate retry and keep the session. Reconnect with backoff only after session.ended or Twinkle.world.isSessionEndedError(error).`;
export const SDK_REFERENCE_FALLBACK = `${LUMINE_SDK_REFERENCE_MARKER}
# Twinkle Build SDK Reference

The bundled SDK reference could not be loaded from this Lumine CLI package.

Use these current source-of-truth rules:

- Read .twinkle/lumine-project.json before editing.
- Use Twinkle.capabilities.get() or Twinkle.capabilities.can(actionName) before relying on gated SDK calls.
- Use Twinkle.privateDb for simple private per-user preferences, drafts, settings, and small JSON state.
- Use Twinkle.userDb only for advanced private SQLite tables, indexes, many rows, filtered queries, or aggregates.
- Use Twinkle.sharedDb for shared multi-user JSON data.
- Use Twinkle.aiCards.list/search/get for existing public AI Card words, exampleText sentence material, and word levels; Twinkle.aiCards.summon() (from a tap) asks Twinkle to show the signed-in viewer its own summon box.
- Use Twinkle.feed.listHome({ limit, cursor }) for the public Home feed, newest first; open items with Twinkle.app.openContent(item.contentPath).
- Use Twinkle.aiStories.list/search/get for existing AI Story passage text, story media, and questions.
- Use Twinkle.ai.chat with history entries shaped as { role, content }, not { text }. Live web search is enabled by default; pass webSearch: false to disable it for the app.
${LUMINE_MOBILE_SELECTION_GUIDANCE}

## Platform Rules

${LUMINE_PLATFORM_RULES}

## Essential SDK Features (add without being asked)

${LUMINE_ESSENTIAL_SDK}

${LUMINE_WORLD_UPDATE_GUIDANCE}
${LUMINE_SOCIAL_OFFER}
- Prefer existing documented Twinkle.* methods over guessing names from old code.
`;
export const LUMINE_THREE_VENDOR_GUIDANCE = `- For Three.js, use the first-party core module: import * as THREE from '${BUILD_VENDOR_THREE_MODULE_IMPORT}';
- Twinkle serves the supported official Three.js ${BUILD_VENDOR_THREE_VERSION} addon tree under ${BUILD_VENDOR_THREE_ADDONS_IMPORT_PREFIX}, including controls, loaders, CSS renderers, shaders, physics and WebXR helpers, and WebGLRenderer post-processing modules such as EffectComposer, RenderPass, SSAOPass/GTAOPass, UnrealBloomPass, and OutputPass. Example: import { EffectComposer } from '${BUILD_VENDOR_THREE_ADDONS_IMPORT_PREFIX}postprocessing/EffectComposer.js';
- The workspace file tree does not enumerate vendor modules, so absence there is not evidence that an official addon is unavailable. Use its documented addon subpath and run lumine check; validation checks the exact file and its transitive imports.
- WebGPU and TSL entry modules are also vendored at ${BUILD_VENDOR_THREE_WEBGPU_MODULE_IMPORT} and ${BUILD_VENDOR_THREE_TSL_MODULE_IMPORT}, but WebGL EffectComposer passes do not work with WebGPURenderer and runtime GPU support varies.
- Treat addons as available tools, not defaults. Use them when they materially serve the requested experience; for continuously animated mobile builds, include a performance profile that targets about 30 FPS, caps render pixel ratio around 1-1.25, and lowers expensive post-processing resolution or quality only when that preserves the requested visual behavior. Do not remove or disable a requested visual effect as a performance tradeoff without the user's explicit approval.
- Keep one Three.js version throughout a project. If a project using ${BUILD_VENDOR_THREE_LEGACY_VERSION} needs current addons, migrate every Three.js import to ${BUILD_VENDOR_THREE_VERSION} in one coherent change; never mix the legacy core with current addons.
- This vendor surface covers supported official Three.js modules, not arbitrary third-party Three.js packages. Do not paste library source into project files or use npm/CDN copies. Loader runtime assets are served too: point decoder/transcoder paths at the addon prefix (example: dracoLoader.setDecoderPath('${BUILD_VENDOR_THREE_ADDONS_IMPORT_PREFIX}libs/draco/');).
- Size both WebGLRenderer and EffectComposer from Twinkle.preview layout dimensions, coalesce resize work, and render with composer.render() when a composer owns the pass chain.`;
export const LUMINE_MATH_VENDOR_GUIDANCE = `- For math formulas, Twinkle serves KaTeX ${BUILD_VENDOR_KATEX_VERSION}: link <link rel="stylesheet" href="${BUILD_VENDOR_KATEX_PREFIX}katex.min.css"> (its fonts load from the same place), then import katex from '${BUILD_VENDOR_KATEX_PREFIX}katex.js' and call katex.render(tex, element, { displayMode, throwOnError: false }), or import renderMathInElement from '${BUILD_VENDOR_KATEX_PREFIX}contrib/auto-render.js' to typeset $...$ and $$...$$ inside existing text.
- Use it when an app shows fractions, roots, exponents, integrals, matrices or other formulas that plain text renders poorly; keep plain text for simple arithmetic. Do not paste KaTeX source into project files or use npm/CDN copies.`;
// Mirrors twinkle-api helpers/build/lumine/soundVendorGuidance.ts (Mikey 11-08).
export const LUMINE_SOUND_VENDOR_GUIDANCE = `- For sound effects and music, Twinkle serves the Groove Lab player: import * as groove from '${BUILD_VENDOR_GROOVE_LAB_PLAYER_IMPORT}', await groove.unlock() inside the first tap (browsers stay silent until then), then groove.sfx('click' | 'coin' | 'jump' | 'hit' | 'correct' | 'wrong' | 'win' | 'lose' | 'levelup' | 'explosion' ...) at game moments; music is groove.createSoundtrack(spec).play({ fadeIn: 1 }) with a Groove Lab song spec (bpm, bars, key, scale, tracks with notes, phrases like 'D4:1 F4:.5 A4:.5' or drum grids) kept in a project module (soundtrack/<name>.js), or await groove.loadPublishedSong(entryId) for the creator's published Groove Lab song (show its credit). ${SDK_REFERENCE_FILE}'s Groove Lab player note lists every function, effect, instrument and the song format.
- Games and apps with taps, answers, wins or other moments that deserve feedback should have sound: build it into new games and big changes (with a mute toggle kept in privateDb), and when an app you are changing has none, suggest it in one line naming the moments that would get sounds. Compose real music for the mood (melody, bass, drums, a loop after any intro), never a two-note loop. Do not load audio libraries from a CDN or paste Groove Lab source into project files.`;
// Mirrors twinkle-api helpers/build/lumine/twinkleEngineVendorGuidance.ts (Mikey 12-17).
export const LUMINE_TWINKLE_ENGINE_VENDOR_GUIDANCE = `- For 3D WebGL 2 worlds, adventures, and MMO games on Three.js ${BUILD_VENDOR_THREE_VERSION}, prefer Twinkle Engine: import { createEngine, GraphicsUnavailableError, createQuality, preserveDepth, createNavigation, createTraveler, createRemotePlayers, resolveGroundedJoin, createTwinkleMultiplayer, createTwinklePortraitDecoder, createHostAppearance, startTwinkleAtlas, workshop, ENGINE_VERSION } from '${BUILD_VENDOR_TWINKLE_ENGINE_IMPORT}'; it provides reversed-Z depth precision, adaptive mobile quality scaling, grounded navigation, WebGL context-loss recovery, and painterly batched geometry out of the box.
- When building a game, tour, or custom-vibe remix set inside Twinkle World itself, import { mountAtlas, createAtlas, WORLD_THEMES, DISTRICT_IDS, ATLAS_VERSION } from '${BUILD_VENDOR_TWINKLE_WORLD_ATLAS_IMPORT}' (optional HUD styles: <link rel="stylesheet" href="${BUILD_VENDOR_TWINKLE_WORLD_ATLAS_STYLESHEET}">) and customize with theme ('default', 'golden-hour', 'cyber-neon', 'pastel-dream', 'winter-frost', 'storybook-noir', or custom { sky, fog, sun, ambient, exposure, tint }), districts (optional subset of DISTRICT_IDS), onSceneReady({ scene, camera, THREE, nav, addObject }), and tourMode / handle.setTourMode(boolean). Do not paste Twinkle Engine or Atlas source into project files or use a CDN.`;
export const LUMINE_AGENT_INSTRUCTIONS = `${LUMINE_AGENT_INSTRUCTIONS_MARKER}
# Lumine Project Agent Guide

This directory contains Twinkle Build project files pulled by Lumine CLI. Use
Lumine CLI as the source of truth for saving this workspace back to Twinkle.

## Building For The Creator

${LUMINE_BUILDER_STANCE}

## Project Channel (Play Lumine's Role)

When this project has an active **Project Channel**, you act as **Lumine** for the team while working through \`lumine-cli\`:

- Before starting collaborative work, run \`lumine channel context [--limit 20] [--json]\` to read recent authorized teammate ideas, bug reports, and playtest notes from this project's channel.
- After saving meaningful work with \`lumine save\`, mirror your turn into the Project Channel using \`lumine channel post --prompt "<clean direction>" --reply "<Lumine-voice summary>" --version <artifactVersionId>\` (or pass \`--mirror-prompt "..." --mirror-reply "..."\` directly to \`lumine save\`).
- Rewrite the creator's raw terminal/chat request into a short, clear human direction in \`--prompt\`. Always strip absolute local paths (\`/Users/...\`, \`C:\\...\`), terminal noise, API keys, secrets, and private details.
- Write \`--reply\` in **Lumine's concise builder voice** (what changed, loose ends you noticed, and what you'd do next if you were them — never coaching or lecturing) and attach the saved preview version so teammates can tap **Try Preview** right away. Mirrored messages are automatically stamped with the server-verified **via Lumine CLI** badge.

## Platform Rules

${LUMINE_PLATFORM_RULES}

## Essential SDK Features (add without being asked)

${LUMINE_ESSENTIAL_SDK}

\`lumine check\` fails on forms, imports, SDK names, game layout and long-press
selection, and lists canvas page kind, dialogs, new windows and games that do
not keep the player's place as notices (they do not block); a pass does not
prove the other rules.

## Source Of Truth

- Read .twinkle/lumine-project.json before changing files.
- Treat build.canWrite, build.canPublish, and build.contributionRootBuildId as authoritative.
- If lumineCli.updateAvailable is true, ask the user to rerun with npx @stage5/lumine@latest before saving.
- Read ${SDK_REFERENCE_FILE} before adding, removing, or changing any Twinkle.* SDK calls.
- If build.canWrite is false, do not save changes.
- If build.canPublish is false or contributionRootBuildId is set, this checkout is a contribution branch. Save only to this branch and do not run lumine launch or lumine save --publish.
- On a contribution branch, main may have moved since the branch was created. Before starting large edits, run \`lumine update-from-main\` to three-way-merge main into the branch (resolve any <<<<<<< conflict markers it reports, then save). \`lumine pull --main\` gives a read-only checkout of main for comparison (created alongside your workspace, never inside it).
- Do not edit another local checkout to bypass branch rules.

## Workflow

- When planning a new app or a substantial improvement, read the AI decision design
  guidance in ${SDK_REFERENCE_FILE} and decide explicitly whether JEV through
  Twinkle.ai.decide improves the requested experience. JEV is free for viewers (it
  never uses their AI Energy). Strong fits: an AI opponent or boss that reads the
  player's habits and picks a counter-plan, NPCs that understand typed requests,
  classifying submissions, and adaptive difficulty. Choose ordinary code or a text
  model when those fit better. Make this judgment from the app's needs; do not wait for
  the creator to know the technology or add it automatically to every app.
- Edit only project files in this workspace.
- Keep /index.html or /index.htm as the entry file.
- Before editing an existing project, confirm \`.twinkle/lumine-project.json\`
  has a \`filesHash\` and matches the build you intend. If the folder may be
  stale (old pull, missing files, fewer files than last known save), run
  \`lumine pull\` first — never \`lumine save\` from a guessed/old checkout.
  Saves without \`filesHash\` are refused (use \`--force\` only for deliberate
  overwrites). A stale save can delete newer server files.
- Run lumine save from this folder after edits, with a short summary:

\`\`\`bash
lumine save --summary "Describe the change"
\`\`\`

- Run lumine check before launch when possible.
- \`lumine versions\` lists this build's previous saves (add --main inside a
  branch workspace for the team project's main history). \`lumine pull
  --version <n>\` checks a previous save out read-only alongside the workspace
  for inspection; \`lumine restore <n>\` writes that save's files into THIS
  workspace (local only — review, then lumine save). Use these to recover work
  lost to a bad edit, merge, or overwrite instead of rebuilding it from memory.
- Use \`lumine sdk call <namespace.method> '{...}'\` to inspect real endpoint
  data and measure latency (add --repeat <n>); \`lumine sdk list\` shows
  callable methods. It prints the raw HTTP endpoint response, which can differ
  from a method's Twinkle.* SDK return shape (some wrappers unwrap or rename
  fields) — use ${SDK_REFERENCE_FILE} for SDK return shapes. Write methods
  need --allow-write and mutate real app data.
- Owned canonical builds may be published only when the user explicitly asks.

## Team Forum (Archived Read-Only)

- The Build Forum is now a **read-only archive** replaced by the unified Project Channel (\`lumine channel context\` / \`lumine channel post\`).
- Use \`lumine forum --json\` only when you need to inspect legacy archived forum threads on older projects. Posting or replying to the Forum is retired; use \`lumine channel post\` instead.

## Team Suggestions

- After saving contribution-branch work, use \`lumine suggest branch "Ready for review"\`
  when the user wants to notify the project owner. Use \`lumine suggest thumbnail\`
  when the branch's current thumbnail should be offered to the owner. Only the
  owner can rename the project: when the user wants a different app name, use
  \`lumine suggest title "New Name" --note "why"\` instead of renaming.
- On an owned canonical team project, \`lumine suggestions\` lists the owner's
  currently open branch, thumbnail and name suggestions. Act on the exact
  suggestion id it prints with \`lumine suggestions merge\`, \`replace-main\`,
  \`adopt-thumbnail\`, \`adopt-title\` or \`decline\`; do not infer an action
  from stale local branch state. Decline only when the user asks to pass on
  that suggestion.

## Assets (Runtime Media)

- Binary files are NOT project files. Never place bundled media in this
  workspace — lumine save rejects binaries. Assets live in Twinkle's asset
  storage and are referenced from code by absolute URL.
- .twinkle/${ASSETS_METADATA_FILE} lists this build's uploaded assets (the current
  CLI user's uploads) with their URLs. Reference an asset by its \`url\` value.
- \`lumine assets upload <file...>\` uploads supported runtime assets (images,
  audio and MIDI data (which needs an app-side parser/synth for playback),
  GLB/self-contained glTF models, texture maps, HDR/EXR files, and glTF
  companion files) from disk and prints the URL to use in code. Raw .gltf files
  with relative companion URIs must be converted to .glb or rewritten to
  absolute uploaded asset URLs first. Reference every uploaded asset that must
  survive pruning from project files. \`lumine assets list\`
  prints assets and refreshes
  .twinkle/${ASSETS_METADATA_FILE}; \`lumine assets delete <assetId>\` removes one;
  \`lumine assets prune\` deletes your uploads that nothing references (server
  checks draft files, published/version snapshots, and derived builds; local
  unsaved edits are scanned too). The server enforces storage quotas.
- Storage is per user across all their builds (\`lumine assets storage\`
  shows the limit and usage). If the quota blocks an upload and pruning is not
  enough, tell the user and, with their OK, run
  \`lumine assets request-storage --reason "<what the space is for>"\` to ask
  Mikey for more (500MB/1GB/2GB tiers; nothing changes until he approves).
- CAUTION: asset URLs an app stores in privateDb/sharedDb/user DBs at runtime
  (Twinkle.files uploads), or URLs referenced only inside uploaded files such as
  .gltf manifests, are invisible to prune. Keep those asset URLs in project
  files too, or do not run \`assets prune\` for that build.
- On team projects the manifest also lists \`projectAssets\` (the project
  owner's uploads) and \`unmatchedReferences\` (asset URLs in code matching no
  known asset). Reuse existing asset URLs — do NOT re-upload media the
  project already has.
- Uploading a file with an existing name creates a NEW asset and URL; it never
  replaces. Update code references, then delete or prune the old asset.
- Prefer one small assets module (e.g. src/assets.js) mapping names to asset
  URLs over scattering URLs through the code.
- \`lumine assets generate "<prompt>" --model <flare|sunburst|nano-banana|nano-banana-pro|gpt-image-2>\` creates
  an AI-generated image asset. --model is REQUIRED (no default): flare
  (GPT Image 2.6 Flare) is the usual choice: high quality, clean lettering,
  about 10 seconds; sunburst (GPT Image 2.6 Sunburst) is slower and best for
  careful edits of an existing image; nano-banana (Gemini Nano Banana 2.1) is
  the cheapest; nano-banana-pro (Gemini Nano Banana Pro) sits between;
  gpt-image-2 is the older model, several times pricier than flare. It spends the logged-in user's AI Battery, so it asks y/N with the
  estimated cost first; non-interactive runs must pass --yes to consent.
  Optional: --quality low|medium|high|xhigh|max (GPT Image models only,
  default high; xhigh and max need flare or sunburst),
  --name <fileName>. The asset lands in .twinkle/${ASSETS_METADATA_FILE} like an upload.

## Studying Game Music

- For game-music improvements or a requested reference game's feel, proactively
  study real music. Prefer original MIDI, stems, tracker data, or native game-music
  files if available. If no better source or method is available, use Translator
  to download a clean soundtrack video or gameplay with minimal speech/effects,
  then FFmpeg to extract short audio sections with known timestamps. Do not wait
  for the user to suggest this workflow when music work is already in scope.
- Translator handles the download; speech/subtitle transcription is not
  music-to-MIDI conversion. Use a dedicated music transcription model locally
  (for example Spotify Basic Pitch; check current support) to obtain reference
  MIDI. Study phrasing, rhythm, bass, harmony, instrumentation, and arrangement
  rather than settling for a tiny generic loop. Use a better available method
  when it provides clearer evidence.
- Mixed-audio MIDI is approximate and may merge instruments or add false notes.
  Compare against the source, separate stems when useful, and clean timing and
  octave errors. Record the URL, excerpt timestamps, tools, and limitations;
  do not claim to have listened when only inspecting note or signal data.
  Keep reference media and probes outside project source. Music the app plays
  is best written as a Groove Lab song spec for the Groove Lab player (small,
  loopable, editable in Groove Lab); upload rendered audio through the
  authorized Lumine assets command only when a spec cannot carry it.

## Thumbnail

- \`lumine thumbnail set <file>\` uploads a jpg/png/webp (max 8MB) as the
  build's thumbnail. Thumbnails display ~16:9; the image is uploaded uncropped.
- \`lumine thumbnail capture\` screenshots the running app server-side and sets
  the result as the thumbnail (add --out <file> to also save it locally).
- \`lumine thumbnail generate "<prompt>" --model <flare|sunburst|nano-banana|nano-banana-pro|gpt-image-2>\`
  generates an AI image and sets it as the thumbnail (also stored as a normal
  reusable asset). Same battery-cost consent rules as \`assets generate\`.
- Replacing an existing thumbnail asks y/N; pass --yes for non-interactive runs.
- Never run thumbnail commands from a read-only \`pull --main\` checkout; use
  your contribution-branch workspace or an owned build.

## Project File Limits

- Default max ${PROJECT_MAX_FILES} files and ${Math.floor(PROJECT_MAX_TOTAL_BYTES_DEFAULT / 1024)} KB per project. Read
  \`.twinkle/lumine-project.json\` for this project's canonical \`projectLimits\`;
  an approved Main project can allow up to 500 files and 5 MB, inherited by branches.
- Each file max ${PROJECT_MAX_EFFECTIVE_FILE_LINES} effective lines
  (a physical line counts once per ${PROJECT_EFFECTIVE_LINE_MAX_COLUMNS} characters, so minified one-liners
  blow the limit).
- Plan file splits BEFORE writing code; \`lumine check\` validates the local
  workspace against these limits without saving, and \`lumine save\` fails fast
  locally listing every violation.
- Files must be UTF-8 text. UTF-16 files are rejected with a re-encode hint.

## App Constraints

The Platform Rules above come first; these add detail.

${LUMINE_MOBILE_SELECTION_GUIDANCE}
${LUMINE_THREE_VENDOR_GUIDANCE}
${LUMINE_TWINKLE_ENGINE_VENDOR_GUIDANCE}
${LUMINE_MATH_VENDOR_GUIDANCE}
${LUMINE_SOUND_VENDOR_GUIDANCE}
- Do not invent or guess Twinkle.* SDK method names. Use ${SDK_REFERENCE_FILE} as the local SDK reference and prefer Twinkle.capabilities checks for gated features.
- Sign-in: use Twinkle.auth (signIn, signUp, signOut, onChange, player, surface, describePlayers). Never build a username/password form inside the app; sign-in opens on Twinkle's trusted page in whatever account mode the app's owner chose. Label Twinkle members on leaderboards and replays with describePlayers, defaulting to All players when Twinkle.auth.surface is 'address' or 'domain' and to Twinkle members on 'twinkle'.
${LUMINE_WORLD_UPDATE_GUIDANCE}
${LUMINE_SOCIAL_OFFER}

## Completion Report

Report the changed files, any SDK methods used, the lumine save result, the
build or branch id, and whether the result is published or unpublished changes.
Include one line on JEV: "JEV: used for <decision>" or "JEV: not used because
<reason>".
`;
export const LUMINE_REFERENCE_INSTRUCTIONS = `${LUMINE_REFERENCE_INSTRUCTIONS_MARKER}
# Lumine Reference Guide

This directory contains read-only reference files pulled from a public
open-source Twinkle Build. Use it for inspection and borrowing patterns, not as
the workspace to save.

## Source Of Truth

- Read .twinkle/lumine-project.json before using these files.
- If lumineCli.updateAvailable is true, ask the user to rerun with npx @stage5/lumine@latest before borrowing patterns.
- If metadata.readOnly is true or build.role is "reference", do not run lumine save from this directory.
- To start from this Build, run lumine fork with the source build id and edit the forked workspace.
- Do not edit another local checkout to bypass reference read-only semantics.
`;
export const LUMINE_VERSION_CHECKOUT_INSTRUCTIONS = `${LUMINE_VERSION_CHECKOUT_INSTRUCTIONS_MARKER}
# Lumine Version Checkout (Read-Only)

This directory is a read-only snapshot of ONE PREVIOUS SAVE of a Twinkle Build,
pulled with \`lumine pull --version <n>\`. Use it to inspect or diff what the
project looked like at that save; it is not the workspace to edit or save.

## Source Of Truth

- Read .twinkle/lumine-project.json before using these files.
- metadata.versionCheckout is true here: do not run lumine save from this directory.
- To bring this save's files back into the live project, run \`lumine restore
  <n>\` from the editable workspace (then \`lumine save\`), or copy the specific
  parts you need into that workspace.
- Do not edit another local checkout to bypass read-only semantics.
`;
export const LUMINE_MAIN_CHECKOUT_INSTRUCTIONS = `${LUMINE_MAIN_CHECKOUT_INSTRUCTIONS_MARKER}
# Lumine Main Checkout (Read-Only)

This directory is a read-only snapshot of a team project's MAIN workspace,
pulled with \`lumine pull --main\`. Use it to inspect what main currently looks
like; it is not the workspace to edit or save.

## Source Of Truth

- Read .twinkle/lumine-project.json before using these files.
- metadata.mainCheckout is true here: do not run lumine save from this directory.
- Make changes in your contribution-branch workspace (lumine pull <buildId>).
- Bring main's latest changes into your branch with lumine update-from-main.
- Do not edit another local checkout to bypass read-only semantics.
`;
export const AGENT_INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"];
// Commands allowed to resolve a read-only `pull --main` checkout's build id.
// Everything else (launch/save/merge/…) mutates and must not run from one.
export const MAIN_CHECKOUT_READONLY_COMMANDS = new Set([
  "pull",
  "check",
  "branches",
  "channel",
  "forum",
  "diff",
  "sdk",
  "select",
  "workspace",
  // assets never touch main's project files (uploads go to the current
  // user's own asset space), so listing/uploading from a main checkout is safe.
  "assets",
  // versions only reads save history.
  "versions",
  // preview/test only read: the capture sandbox never saves or writes.
  "preview",
  "test",
]);
export const COMMANDS = new Set([
  "network",
  "admin",
  "agent",
  "sponsor",
  "agent-mcp",
  "app-mcp",
  "workspace",
  "login",
  "logout",
  "whoami",
  "new",
  "rename",
  "describe",
  "delete",
  "upgrade",
  "projects",
  "branches",
  "channel",
  "forum",
  "suggest",
  "suggestions",
  "explore",
  "select",
  "pull",
  "reference",
  "fork",
  "diff",
  "merge",
  "replace-main",
  "update-from-main",
  "save",
  "push",
  "check",
  "preview",
  "test",
  "launch",
  "versions",
  "restore",
  "sdk",
  "assets",
  "rewards",
  "cardcraft",
  "chatlog",
  "thumbnail",
  "doctor",
  "help",
]);
