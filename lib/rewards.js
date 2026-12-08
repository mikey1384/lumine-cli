import fs from "fs/promises";
import path from "path";

import { requestJson } from "./http.js";
import { findLocalProjectMetadata } from "./workspace.js";
import { ensureAuth, assertAuthScope } from "./auth.js";
import { resolveRequiredBuildIdOrSelected } from "./commands.js";

// Creator-side reward tooling.
//
// An app that pays XP or Coins declares its economy in `rewards.json` at the
// project root: rule ids, titles, amounts, tries, retry share, budgets. The
// reviewer reads that file next to the code. Quiz rules also need questions
// with answer keys, and those must never be project files (published source
// is readable by every player), so they travel separately as the private
// question sheet: `lumine rewards sheet <file.json>` uploads it to Twinkle,
// where it is merged with rewards.json when the version is sent for review.

const REWARDS_FILE = "rewards.json";

export function reviewApprovalFromReceipt(receipt, buildId) {
  if (!receipt || receipt.ready !== true || receipt.buildId !== buildId ||
      !Number.isSafeInteger(receipt.sourceVersionId) || receipt.sourceVersionId <= 0 ||
      !["sourceHash", "sheetHash", "configHash"].every(key => /^[a-f0-9]{64}$/.test(receipt[key] || ""))) {
    throw new Error("Use the complete, ready preflight JSON for this Build as --approval-file.");
  }
  return Object.fromEntries(["buildId", "sourceVersionId", "sourceHash", "sheetHash", "configHash"].map(key => [key, receipt[key]]));
}

async function readWorkspaceRewardsJson(options) {
  const localProject = await findLocalProjectMetadata(
    path.resolve(options.dir || process.cwd()),
  );
  if (!localProject?.rootDir) return { present: false, value: undefined };
  const filePath = path.join(localProject.rootDir, REWARDS_FILE);
  let raw;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return { present: false, value: undefined };
    throw error;
  }
  try {
    return { present: true, value: JSON.parse(raw), filePath };
  } catch (error) {
    throw new Error(
      `${REWARDS_FILE} is not valid JSON: ${error?.message || error}`,
    );
  }
}

async function checkDeclaration({
  options,
  auth,
  buildId,
  rewardsJson,
  sheet,
}) {
  return await requestJson({
    url: `${options.apiUrl}/cli/build/${buildId}/rewards/check`,
    method: "POST",
    authToken: auth.token,
    timeoutMs: options.timeoutMs,
    body: {
      ...(rewardsJson === undefined ? {} : { rewardsJson }),
      ...(sheet === undefined ? {} : { sheet }),
    },
  });
}

export function formatCoinPrices(result) {
  const prices = Array.isArray(result?.prices) ? result.prices : [];
  if (!prices.length) return [];
  const lines = [`Coin prices: ${prices.length}${result.spendBudget ? ` · at most ${result.spendBudget.userDailyCoins} Coins a player a day` : " · no daily spend budget"}`];
  for (const price of prices) {
    const group = price.keyGroup || price.id;
    const geometry = result.land?.keyGroup === group ? result.land : prices.find(
      (other) => other.uniqueKey && (other.keyGroup || other.id) === group && other.builders?.tally,
    )?.builders?.tally;
    const limits = [
      price.uniqueKey && geometry?.flexibleArea ? `base price for ${geometry.plotSize}x${geometry.plotSize}, scaled by area` : "",
      price.userDailyLimit ? `${price.userDailyLimit} a day` : "",
      price.maxLifetime ? `${price.maxLifetime} ever` : "",
      price.maxPerRegion ? `${price.maxPerRegion} per world per player (Twinkle counts purchases and grants, also after a sale)` : "",
      price.uniqueKey ? `one holder per key${price.keyGroup ? ` (key group ${price.keyGroup})` : ""}` : "",
      price.offers
        ? `resale: offers from ${price.offers.minCoins} to ${price.offers.maxCoins ?? "?"} Coins, each Sell or takeover pays the previous holder (a person: extra review); ${price.offers.maxOpenPerPlayer || 1} open per player`
        : price.uniqueKey && price.keyGroup ? "no offers on items bought with this price" : "",
    ].filter(Boolean).join(" · ");
    lines.push(
      `  ${price.id}: ${price.title} · ${coinPriceDestination(price, geometry)}${limits ? ` · ${limits}` : ""}`,
    );
  }
  return [...lines, ...formatLand(result.land)];
}
// Server-held land (Twinkle.land), reviewed with the prices. Takes the
// server's summary (rewards check) or the declaration itself (admin review);
// the plain sentence comes with the server's warnings.
export function formatLand(land) {
  if (!land || !Array.isArray(land.regions)) return [];
  const switches = Array.isArray(land.switches)
    ? land.switches
    : Object.entries(land.switches || {}).map(([name, entry]) => ({ name, ...entry }));
  const reserved = (land.reserved || []).map(
    (spot) => {
      const bounds = "radius" in spot
        ? `(${spot.x}, ${spot.z}) radius ${spot.radius}`
        : `(x ${spot.x0}..${spot.x1}, z ${spot.z0}..${spot.z1})`;
      return `${spot.why || "reserved"} ${bounds}${spot.region ? ` in ${spot.region}` : ""}`;
    },
  );
  return [
    `Land: ${land.regions.length} world${land.regions.length === 1 ? "" : "s"} (${land.regions.join(", ")}) · ${land.plotSize}x${land.plotSize} plots named "${land.keyFormat}" in key group ${land.keyGroup}`,
    ...(land.flexibleArea ? [
      `  flexible rectangles "region:x0:z0:x1:z1" · ${land.flexibleArea.minSize ?? Math.min(4, land.plotSize)} to ${land.flexibleArea.maxSize ?? Math.max(32, land.plotSize)} blocks per side · paid prices scale with area · the starter covers up to ${land.plotSize ** 2} blocks`,
    ] : []),
    // Worlds Twinkle stores with no plots (only declared worlds are stored).
    ...(land.freeRegions?.length ? [`  free worlds (no plots): ${land.freeRegions.join(", ")}`] : []),
    `  no plots near: ${reserved.length ? reserved.join("; ") : "none"} · holder switches: ${switches.length ? switches.map((entry) => `${entry.name} (${entry.cause} → ${(entry.values || []).join(", ")})`).join("; ") : "none"} · empty values: ${(land.empty?.length ? land.empty : [0]).join(", ")}`,
    // Land zones (11-10): one line per area, short.
    ...(land.locked || []).map((area) => `  locked: ${area.why} · ${area.region} x ${area.x0}..${area.x1}, z ${area.z0}..${area.z1} · nobody can change blocks${area.allowCauses?.length ? ` (except ${area.allowCauses.map((entry) => `${entry.cause} → ${(entry.values || []).join(", ")}`).join("; ")})` : ""}`),
    ...(land.resettable || []).map((area) => `  resettable "${area.id}": ${area.why} · ${area.region} x ${area.x0}..${area.x1}, z ${area.z0}..${area.z1} · any player can put it back, every ${area.cooldownSeconds ?? 30} s`),
    // Terrain versions (11-10): one line. The server's summary lists them;
    // the declaration itself is { world: version }.
    ...formatLandTerrain(land.terrain),
  ];
}
function formatLandTerrain(terrain) {
  const entries = Array.isArray(terrain)
    ? terrain.map((entry) => [entry.region, entry.version])
    : Object.entries(terrain || {});
  if (!entries.length) return [];
  return [
    `  terrain versions: ${entries.map(([region, version]) => `${region} ${version}`).join(", ")} · a tab on an older version cannot change blocks there until it reloads`,
  ];
}
// Where a price's Coins go, including builder payments (they are not removed).
export function coinPriceDestination(price, geometry = price.builders?.tally) {
  // A 0-Coin price that pays builders is not free (round-2 review N7).
  const base = price.coins > 0
    ? `${price.coins} Coins ${price.destination === "owner" ? "to the app owner (extra review)" : "removed"}`
    : price.builders ? "0 Coins of its own" : "free";
  const b = price.builders;
  if (!b) return base;
  const most = Math.min(
    b.maxCoinsPerPurchase || 100000,
    b.coinsPerUnit * b.maxUnitsPerRecipient * (b.maxRecipients || 64),
  );
  const unit = b.unitName || "block";
  const plot = b.tally
    ? geometry?.flexibleArea ? "the rectangle its key names" : `the ${b.tally.plotSize}x${b.tally.plotSize} plot its key names ("${b.tally.keyFormat}")`
    : "no tally declared, so nobody can be paid";
  // r2: builders are paid from Twinkle's own block record, never the app's
  // counts; review-r2 M2/M5: each builder paid for at most the limit.
  return `${base} + ${b.coinsPerUnit} Coins per ${unit} to other players for the ${unit}s credited to them in Twinkle's record inside ${plot} (never the buyer or the owner; each paid for at most ${b.maxUnitsPerRecipient}; land with more than ${b.maxRecipients || 64} builders or over ${most} Coins for builders cannot be bought; extra review)`;
}

export function printDeclaration(result, { prefix = "" } = {}) {
  const rules = Array.isArray(result?.rules) ? result.rules : [];
  if (result?.ok) {
    console.log(
      `${prefix}Rewards declaration: ok (${rules.length} rule${rules.length === 1 ? "" : "s"}${result.sheetPresent ? ", question sheet on file" : ""}).`,
    );
    for (const rule of rules) {
      const what =
        rule.verifier === "completion"
          ? `completion · at least ${rule.minSeconds || 0}s`
          : rule.verifier === "generated-quiz"
            ? "question bank · server-written, double-checked questions on a step ladder"
            : rule.verifier === "archive-rematch"
              ? "daily rematch · one retired puzzle a day for players who never met it"
            : `quiz · ${rule.questionSets} set(s)${rule.progression ? ` · ${rule.progression}` : ""}${rule.standingQuestions ? ` · ${rule.standingQuestions} standing` : ""}`;
      console.log(
        `${prefix}  ${rule.id}: ${rule.title} · ${rule.xp} XP + ${rule.coins} Coins · ${what}`,
      );
    }
    // Coin prices and where each price's Coins go (approved in the same review)
    for (const line of formatCoinPrices(result)) console.log(`${prefix}${line}`);
    // rules only a timer checks (the server's warning; never blocks)
    for (const warning of result.warnings || [])
      console.log(`${prefix}WARNING: ${warning}`);
    if (result.nextStep) console.log(`${prefix}${result.nextStep}`);
    return;
  }
  console.log(`${prefix}Rewards declaration: NOT ready.`);
  for (const error of result?.errors || [])
    console.log(`${prefix}  - ${error}`);
}

// Part of `lumine check`: only speaks up when the workspace declares rewards
// or the server says the code uses the rewards SDK.
export async function reportRewardDeclaration({ options, auth, buildId }) {
  let local;
  try {
    local = await readWorkspaceRewardsJson(options);
  } catch (error) {
    console.error(`Local check error: ${error.message}`);
    process.exitCode = 1;
    return;
  }
  if (!local.present) return;
  try {
    const result = await checkDeclaration({
      options,
      auth,
      buildId,
      rewardsJson: local.value,
    });
    printDeclaration(result, { prefix: "Local check: " });
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    const reason = String(error?.message || error)
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 140);
    console.error(
      `Local check error: rewards declaration not verified (${reason}).`,
    );
    process.exitCode = 1;
  }
}

export async function rewardsCommand(options) {
  const action = String(options.positional?.[0] || "check");
  if (options.help) {
    printRewardsHelp();
    return;
  }
  const auth = await ensureAuth(options);
  const buildId = await resolveRequiredBuildIdOrSelected(options, auth);
  if (action === "check") {
    const local = await readWorkspaceRewardsJson(options);
    const result = await checkDeclaration({
      options,
      auth,
      buildId,
      rewardsJson: local.present ? local.value : undefined,
    });
    if (options.json) {
      console.log(
        JSON.stringify(
          { ...result, source: local.present ? "workspace" : "saved" },
          null,
          2,
        ),
      );
    } else {
      console.log(
        local.present
          ? `Checked ${REWARDS_FILE} from this workspace against the question sheet on file.`
          : `No ${REWARDS_FILE} in this workspace; checked the saved version instead.`,
      );
      printDeclaration(result);
    }
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (action === "sheet") {
    if (options.show) {
      const result = await requestJson({
        url: `${options.apiUrl}/cli/build/${buildId}/rewards/sheet`,
        authToken: auth.token,
        timeoutMs: options.timeoutMs,
      });
      if (options.json) console.log(JSON.stringify(result, null, 2));
      else if (!result.sheet)
        console.log("No question sheet on file for this app.");
      else {
        const rules = Object.entries(result.sheet.rules || {});
        console.log(`Question sheet on file: ${rules.length} rule(s).`);
        for (const [id, entry] of rules) {
          const sets = Array.isArray(entry.sets) ? entry.sets.length : 0;
          const standing = Array.isArray(entry.questions)
            ? entry.questions.length
            : 0;
          console.log(
            `  ${id}: ${sets} set(s), ${standing} standing question(s)`,
          );
        }
      }
      return;
    }
    const file = options.positional?.[1];
    if (!file)
      throw new Error("Usage: lumine rewards sheet <file.json> | --show");
    await assertAuthScope({ options, auth, scope: "build:write" });
    let sheet;
    try {
      sheet = JSON.parse(await fs.readFile(path.resolve(file), "utf8"));
    } catch (error) {
      throw new Error(`Could not read ${file}: ${error?.message || error}`);
    }
    const result = await requestJson({
      url: `${options.apiUrl}/cli/build/${buildId}/rewards/sheet`,
      method: "PUT",
      authToken: auth.token,
      timeoutMs: options.timeoutMs,
      body: { sheet },
    });
    if (options.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(
        `Question sheet uploaded for Build ${buildId}. It is kept off the project files and merged with ${REWARDS_FILE} when you send the version for review.`,
      );
      printDeclaration(result);
    }
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (action === "review") {
    if (options.rewardPreflight && options.rewardApprovalFile)
      throw new Error("Choose --preflight or --approval-file, not both.");
    let receipt;
    if (options.rewardApprovalFile) {
      receipt = JSON.parse(await fs.readFile(path.resolve(options.rewardApprovalFile), "utf8"));
    } else {
      receipt = await requestJson({
        url: `${options.apiUrl}/build/${buildId}/rewards/review-preflight`,
        authToken: auth.token, timeoutMs: options.timeoutMs,
      });
    }
    if (options.rewardPreflight) {
      if (options.json) console.log(JSON.stringify(receipt, null, 2));
      else {
        console.log(`Build ${buildId}, saved v${receipt.savedVersion} (artifact ${receipt.sourceVersionId}).`);
        console.log(receipt.publicationBehavior);
        console.log(`Source: ${receipt.sourceHash}\nQuestion sheet: ${receipt.sheetHash}\nReward configuration: ${receipt.configHash}`);
        for (const error of receipt.errors || []) console.log(`  - ${error}`);
        console.log("Save this preflight with --json, review the candidate, then pass --approval-file <receipt.json> after approval.");
      }
      if (!receipt.ready) process.exitCode = 1;
      return;
    }
    const expectedApproval = reviewApprovalFromReceipt(receipt, buildId);
    if (receipt.willPublishImmediately && !options.rewardApprovalFile)
      throw new Error("This owner's reward review publishes immediately. Run `lumine rewards review --preflight --json`, approve that exact candidate, then use `--approval-file <receipt.json>`.");
    await assertAuthScope({ options, auth, scope: "build:write" });
    const result = await requestJson({
      url: `${options.apiUrl}/build/${buildId}/rewards/reviews`,
      method: "POST",
      authToken: auth.token,
      timeoutMs: options.timeoutMs,
      body: { expectedApproval },
    });
    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    const reviewId = result?.policy?.latestReviewId;
    console.log(
      `Reward review for Build ${buildId}${reviewId ? ` (request #${reviewId})` : ""}. Server state: ${result?.state || "unknown"}.`,
    );
    console.log(
      receipt.willPublishImmediately
        ? "The server attempted automatic approval and publication. Check the returned state and published artifact before reporting it live."
        : "The approved candidate is frozen for the reviewer. Saving again closes this request.",
    );
    return;
  }
  printRewardsHelp();
  throw new Error(`Unknown rewards action: ${action}`);
}

function printRewardsHelp() {
  console.log(`Usage:
  lumine rewards check              Validate rewards.json (workspace or saved) against the question sheet on file
  lumine rewards sheet <file.json>  Upload the private question sheet ({ rules: { <ruleId>: { questions?, sets? } } })
  lumine rewards sheet --show       Summarize the sheet on file (never prints answer keys)
  lumine rewards review             Send the saved version (with the sheet on file) for XP/Coin review, like "Send for review" on the website
  lumine rewards review --preflight --json  Read exact version/source/sheet/config hashes and publication behavior; no mutation
  lumine rewards review --approval-file <receipt.json>  Request only the exact approved preflight candidate; owner auto-approval publishes immediately

rewards.json (project root) declares the economy the reviewer approves:
  { "userDailyXP", "userDailyCoins", "userDailyClaims"?,
    "rules": [{ "id", "title", "howTo"? (how to earn it, in the player's words), "category"? (section header, up to 40 characters, e.g. "Bring friends"),
                "series"? (lowercase key for repeat rules like friend-1/2/3; they must share category, verifier and amounts), "xp", "coins", "verifier": "numeric-quiz" | "completion" | "generated-quiz" | "archive-rematch",
                "maxAttempts"?, "retry"?: { "xpPercent", "coinsPercent", "paidAttempts"? }, "minSeconds"? (completion), "progression"?: "dated" | "until-earned" (quiz),
                "bank"? (generated-quiz): { "steps": [percent, ...] rising to 100, "startStep"?, "instructions", "topics": [{ "key", "title", "description" }] } }] }
The Earn page shows rules under their category headers and each series as one row ("up to 3 a day").
Coin prices (Twinkle.coins) go in the same file and the same review:
  "prices": [{ "id", "title", "howTo"?, "coins", "destination": "removed" | "owner", "userDailyLimit"?, "maxLifetime"?,
               "uniqueKey"? (one holder per item key), "keyGroup"? (prices sharing keys; offers stay per price; fixed once players hold items),
               "offers"?: { "minCoins", "maxCoins" (highest offer price, required), "maxOpenPerPlayer"? (default 1) } (unique items only),
               "builders"?: { "coinsPerUnit", "maxUnitsPerRecipient" (<= 4096), "maxRecipients"? (<= 64),
                              "maxCoinsPerPurchase"? (<= 100000), "unitName"?,
                              "tally": { "plotSize" (<= 64), "keyFormat": "region:x:z" | "region:cx:cz", "flexibleArea"?: { "minSize"?, "maxSize"? } } (required; uniqueKey too) } }],
  "spendBudget"?: { "userDailyCoins" },
  "land"?: { "keyGroup" (a unique price's key group: plots are its receipts), "plotSize" (<= 64), "keyFormat": "region:x:z" | "region:cx:cz",
             "flexibleArea"?: { "minSize"? (2..plotSize, default 4), "maxSize"? (plotSize..64, default 32) } (region:x:z only),
             "regions": ["<world>", ...], "reserved"?: [{ "x", "z", "radius", "why"?, "region"? } | { "x0", "z0", "x1", "z1", "why"?, "region"? }],
             "switches"?: { "<name>": { "cause", "values": [...] } } (<= 8, one per cause), "empty"?: [values meaning "nothing here"],
             "locked"?: [{ "region", "x0", "z0", "x1", "z1", "why", "allowCauses"?: [{ "cause", "values": [...] }] }] (nobody can change blocks there;
               a listed game-made cause still may, only with its declared values),
             "resettable"?: [{ "id", "region" (a freeRegions world), "x0", "z0", "x1", "z1" (<= 64x64), "cooldownSeconds"? (default 30), "why" }]
               (any signed-in player can put it back to the generated world: Twinkle.land.resetArea),
             "terrain"?: { "<world>": <whole number from 1> } (raise a world's number when a release changes its generated terrain and
               state it in world.join({ land: { region, terrain } }) and land.edit; older tabs cannot change blocks until they reload;
               a number never goes down) }
Land (Twinkle.land): Twinkle stores the app's world (Twinkle.land.edit / session.edit) and, inside a plot someone holds,
refuses block changes from anyone except the holder and the players they allow; a change with a declared cause passes
only when the holder switched that switch on and only with the declared values. A land price may set "maxPerRegion"
(e.g. 1 = the first plot in each world is free, once per world). With land, builders are paid from the block changes
Twinkle accepted; such apps never call recordBlocks.
With flexibleArea, "region:x:z" still names a reference square; "region:x0:z0:x1:z1" names inclusive rectangle bounds.
A tally can inherit the matching land bounds. Paid prices scale by area; zero-Coin starter plots cover at most plotSize squared blocks.
Call Twinkle.land.check({ key, trim: true }) and use its returned key and priceId when buying the trimmed plot.
Set build and use independently to "me", "allow" (this plot’s list), "friends" (mutual Twinkle friends and this list), or "everyone".
Twinkle.land.myFriends() lists mutual friends; setRules({ key, allowed: [memberId] }) edits only this plot’s allow list.
An app that only charges may leave out rules and the XP/Coin budgets. "owner" pays the app owner, "builders" pays
other players for the blocks credited to them in Twinkle's record inside the plot the purchase key names (on top of the
price). Each player's copy of the app records only that player's own blocks (Twinkle.coins.recordBlocks); Twinkle does
not see the world, so it cannot tell whether a recorded block is really there. A block stays credited to its builder when
someone else breaks or builds over it, until that builder removes it or a plot containing it is sold; only the admin can
clear a player's fake records (lumine admin coins tally-clear). Every price in a builders price's keyGroup reads its key
as the same plot: all builders prices there declare the same tally, a price that pays no builders cannot buy land with
other players' recorded blocks, and plots may not overlap. Regions are lowercase a-z 0-9 -, keys are written plainly
("main:112:-48"). "offers" lets players resell items to each other (each Sell or takeover pays the previous holder);
all three pay a person and get extra review.
Offers, Sells and takeovers are not limited by spendBudget; purchases (builder payments included) are.
Questions and answer keys never go in project files; they belong in the sheet.
archive-rematch (at most one) needs no sheet either: each day the server picks one retired
until-earned puzzle for players who never met it and checks the answer against its frozen sheet.
generated-quiz rules need no sheet: the server writes each question for a topic at the learner's step
(GPT-6.1 Sol, billed to that learner's AI Energy), checks it with a second independent solve, and pays
the step's percent of xp/coins. The reviewer approves the ladder, topics and instructions.`);
}
