import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { forum, parseArgs } from "../lib/commands.js";
import { COMMANDS, LUMINE_AGENT_INSTRUCTIONS } from "../lib/constants.js";
import {
  assertNoClientSideSecret,
  normalizeDiffSummaryInput,
  projectChannelCommand,
  resolveCanonicalRootBuildId,
  resolveChannelTargetOptions,
  scrubCliMirrorText,
  validateSaveMirrorOptions,
} from "../lib/project-channel.js";

test("lumine channel command is registered, parses flags, and updates options.target for explicit buildId", () => {
  assert.equal(COMMANDS.has("channel"), true);

  const ctx = parseArgs(["channel", "context", "363", "--limit", "15", "--json"]);
  assert.equal(ctx.command, "channel");
  assert.deepEqual(ctx.positional, ["context", "363"]);
  assert.equal(ctx.json, true);
  const ctxTarget = resolveChannelTargetOptions(ctx);
  assert.equal(ctxTarget.target, "363");

  const post = parseArgs([
    "channel",
    "post",
    "363",
    "--prompt",
    "Tighten ramp landing physics",
    "--reply",
    "Clamped vertical impulse on touch controls.",
    "--version",
    "19422",
    "--agent",
    "Claude Code",
    "--paths",
    "/js/physics.js,/index.html",
  ]);
  assert.equal(post.command, "channel");
  assert.equal(resolveChannelTargetOptions(post).target, "363");
  assert.equal(post.prompt, "Tighten ramp landing physics");
  assert.equal(post.reply, "Clamped vertical impulse on touch controls.");
  assert.equal(post.version, 19422);
  assert.equal(post.agent, "Claude Code");
  assert.equal(post.paths, "/js/physics.js,/index.html");
});

test("resolveCanonicalRootBuildId maps branch buildId to rootBuildId", () => {
  assert.equal(
    resolveCanonicalRootBuildId(901, { id: 901, contributionRootBuildId: 363 }),
    363,
  );
  assert.equal(resolveCanonicalRootBuildId(363, { id: 363 }), 363);
});

test("scrubCliMirrorText strips local paths/ANSI/bidi and secret scan aligns with twinkle-api scan.ts (including paths/concat/assignment)", () => {
  const cleaned = scrubCliMirrorText(
    "\x1b[32mFixed\x1b[0m /Users/alice/dev/game.js and C:\\Users\\alice\\app.js file:///Users/alice/x \u202ehidden",
  );
  assert.ok(!cleaned.includes("/Users/alice"));
  assert.ok(!cleaned.includes("C:\\Users\\alice"));
  assert.ok(!cleaned.includes("file://"));
  assert.ok(!cleaned.includes("\x1b"));
  assert.ok(!cleaned.includes("\u202e"));

  const diff = normalizeDiffSummaryInput({
    filesChanged: 2,
    addedLines: 40,
    removedLines: 5,
    paths: "/js/drift.js,../secret.env,index.html",
  });
  assert.deepEqual(diff, {
    filesChanged: 2,
    addedLines: 40,
    removedLines: 5,
    paths: ["/js/drift.js", "/index.html"],
  });

  // Matches OpenAI/Anthropic, GitHub PAT, Slack, key assignments, and string-concat evasion
  const fakeKey = "sk-" + "proj-1234567890abcdef1234567890";
  assert.throws(
    () => assertNoClientSideSecret([`my key is ${fakeKey}`]),
    (err) => err?.code === "secret_detected",
  );
  const fakeGhPat = "github_pat_" + "11ABCDEF1234567890abcdef";
  assert.throws(
    () => assertNoClientSideSecret([fakeGhPat]),
    (err) => err?.code === "secret_detected",
  );
  assert.throws(
    () => assertNoClientSideSecret([`api_key: "ab12cd34ef56gh78ij90kl12mn"`]),
    (err) => err?.code === "secret_detected",
  );
});

test("validateSaveMirrorOptions rejects unpaired mirror flags and secrets BEFORE saving", () => {
  assert.equal(validateSaveMirrorOptions({}), false);
  assert.throws(
    () => validateSaveMirrorOptions({ mirrorPrompt: "Only prompt" }),
    /both --mirror-prompt and --mirror-reply/,
  );
  const fakeKey = "sk-" + "proj-1234567890abcdef1234567890";
  assert.throws(
    () =>
      validateSaveMirrorOptions({
        mirrorPrompt: "Fix bug",
        mirrorReply: `Used ${fakeKey}`,
      }),
    (err) => err?.code === "secret_detected",
  );
  assert.equal(
    validateSaveMirrorOptions({
      mirrorPrompt: "Fix bug",
      mirrorReply: "Fixed bug cleanly.",
    }),
    true,
  );
});

test("channel post refuses read-only --main checkout when no explicit buildId is passed", async () => {
  const testDir = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    ".tmp-lumine-ro-test",
  );
  await fs.rm(testDir, { recursive: true, force: true });
  try {
    await fs.mkdir(path.join(testDir, ".twinkle"), { recursive: true });
    await fs.writeFile(
      path.join(testDir, ".twinkle", "lumine-project.json"),
      JSON.stringify({ buildId: 363, mainCheckout: true, readOnly: true }),
    );
    await assert.rejects(
      () =>
        projectChannelCommand(
          {
            ...parseArgs([
              "channel",
              "post",
              "--prompt",
              "test",
              "--reply",
              "reply",
            ]),
            dir: testDir,
          },
          { resolveRequiredBuildIdOrSelected: async () => 363 },
        ),
      /read-only/,
    );
  } finally {
    await fs.rm(testDir, { recursive: true, force: true });
  }
});

test("LUMINE_AGENT_INSTRUCTIONS embeds universal Project Channel mirroring guidance", () => {
  assert.match(
    LUMINE_AGENT_INSTRUCTIONS,
    /## Project Channel \(Play Lumine's Role\)/,
  );
  assert.match(LUMINE_AGENT_INSTRUCTIONS, /lumine channel context/);
  assert.match(LUMINE_AGENT_INSTRUCTIONS, /lumine channel post/);
  assert.match(LUMINE_AGENT_INSTRUCTIONS, /via Lumine CLI/);
  assert.match(LUMINE_AGENT_INSTRUCTIONS, /Team Forum \(Archived Read-Only\)/);
});

test("lumine forum post/reply throws clear retirement guidance pointing to lumine channel post", async () => {
  await assert.rejects(
    () => forum(parseArgs(["forum", "post", "363"])),
    /lumine channel post/,
  );
  await assert.rejects(
    () => forum(parseArgs(["forum", "reply", "363"])),
    /lumine channel post/,
  );
});
