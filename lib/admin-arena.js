import fs from "node:fs";
import path from "node:path";

// `lumine admin arena queue|import|status`: Arena's mock-exam item bank
// (twinkle-api controllers/cli/admin/arena.ts). Papers are written, blind-
// solved and style-checked by Claude Code agents before they arrive here.
//   queue                      per exam, mode and item type: live items, the
//                              fewest unseen left for an active member, refills due
//   import --dir <paper>       a paper folder of <number>.json items; --audio
//                              audio/<exam>/<paper> attaches its recordings
//                              (uploaded first with twinkle-api
//                              scripts/arena-upload-media.ts); --live serves it
//                              at once; a dry run (validation only) unless --confirm;
//                              re-importing a folder retires that paper's earlier items
//   status --item <id> --to live|retired|checked
//   items --exam <key> --difficulty <d> [--cursor/--limit | --items <ids> [--user <id>]]
//                              [--with-content --json]   read-only, bounded: IDs,
//                              versions, hashes, publications, battle membership,
//                              assembly preflight, a member's seen/practised flags;
//                              content is key-free
//   paper-assemble --file <manifest.json>   publish a complete paper from existing,
//                              never-served IDs, including reviewed text passages
//                              and unscored writing; preview unless --confirm;
//                              preserves content versions and exposures
//   revise --file <revisions.json>   in-place text/passage/visual/review fixes to
//                              live items: same item id, a new content version;
//                              a dry run unless --confirm; audited
//   today-withdraw --user <id> (--keys <k,...> | --file <withdraw.json>) --reason <text>
//                              withdraw that member's unserved queued Today's
//                              Challenge questions (preview unless --confirm; audited)
//   picture-audit [--items <ids> | --cursor <id>] [--limit 1-20] [--renders <dir>]
//                              advisory JEV image review list of live picture
//                              items; never retires or edits. --renders holds
//                              <itemId>.png renders of picture-option items
//                              (panels are drawn by the web, not stored)
export const ARENA_USAGE =
  "Usage: lumine admin arena queue | paper-queue [--cursor <id>] [--limit <1-100>] | items --exam <key> --difficulty easy|normal|hard ([--cursor <id>] [--limit <1-200>] | --items <id,...> [--user <id>]) [--with-content --json] | marking [--cursor <id>] [--limit <1-200>] | import (--dir <paper folder> | --additive --file <reviewed-items.json>) [--audio audio/<exam>/<paper>] [--live] [--confirm] | allocate-items --file <allocation.json> [--confirm] | paper-assemble --file <manifest.json> [--confirm] | status --item <id> --to live|retired|checked [--confirm] | revise --file <revisions.json> [--confirm] | today-queue [--cursor <id>] [--limit <1-100>] | today-member --user <id> | today-import --file <reviewed-questions.json> [--confirm] | today-withdraw --user <id> (--keys <key,...> | --file <withdraw.json>) --reason <text> [--confirm] | picture-audit [--items <id,id,...> | --cursor <id>] [--limit <1-20>] [--renders <dir of <itemId>.png>] [--output <review-list.json>] [--json]";
const MAX_ITEMS = 300;

function validationError(message) {
  const error = new Error(message);
  error.code = "CLI_ADMIN_CLI_VALIDATION";
  return error;
}

function confirmed(options) {
  const confirm = options.adminConfirm;
  // absent is "", a bare --confirm is "true"
  if (confirm !== "" && confirm !== "true") {
    throw validationError("Pass --confirm on its own, without a value.");
  }
  return confirm === "true";
}

function readPaper(dir) {
  if (!dir) throw validationError(ARENA_USAGE);
  const folder = path.resolve(dir);
  let names;
  try {
    names = fs.readdirSync(folder).filter((name) => /^\d+\.json$/.test(name));
  } catch {
    throw validationError(`Cannot read the folder ${folder}.`);
  }
  if (!names.length || names.length > MAX_ITEMS) {
    throw validationError(`A paper folder holds 1 to ${MAX_ITEMS} <number>.json items.`);
  }
  return names
    .map((name) => JSON.parse(fs.readFileSync(path.join(folder, name), "utf8")))
    .sort((a, b) => a.number - b.number);
}

function readAdditiveItems(file) {
  const resolved = path.resolve(file);
  if (fs.statSync(resolved).size > 5_000_000) {
    throw validationError("The additive import file must be under 5 MB.");
  }
  const items = JSON.parse(fs.readFileSync(resolved, "utf8"));
  if (!Array.isArray(items) || !items.length || items.length > MAX_ITEMS ||
      items.some((item) => !item || typeof item !== "object" || Array.isArray(item))) {
    throw validationError(`An additive import file must contain an array of 1 to ${MAX_ITEMS} reviewed items.`);
  }
  return items;
}

const PICTURE_AUDIT_MAX = 20;
const RENDER_MAX_BYTES = 3 * 1024 * 1024;
// The API's JSON body limit is 8 MB; keep a margin for base64 framing.
const RENDERS_TOTAL_MAX_BYTES = 5 * 1024 * 1024;

function readRenders(dir, itemIds) {
  const folder = path.resolve(dir);
  let names;
  try {
    names = fs.readdirSync(folder).filter((name) => /^\d{1,10}\.(png|jpe?g)$/i.test(name));
  } catch {
    throw validationError(`Cannot read the renders folder ${folder}.`);
  }
  const renders = {};
  let total = 0;
  for (const name of names) {
    const id = name.replace(/\..*$/, "");
    if (itemIds && !itemIds.includes(Number(id))) continue;
    const bytes = fs.readFileSync(path.join(folder, name));
    if (!bytes.length || bytes.length > RENDER_MAX_BYTES) throw validationError(`${name} must be a PNG or JPEG of at most 3 MB.`);
    total += bytes.length;
    if (total > RENDERS_TOTAL_MAX_BYTES) throw validationError("Renders for one call must total under 5 MB; audit fewer --items at a time.");
    renders[id] = bytes.toString("base64");
  }
  if (Object.keys(renders).length > PICTURE_AUDIT_MAX) throw validationError(`Send renders for at most ${PICTURE_AUDIT_MAX} items per call (use --items).`);
  return renders;
}

const TODAY_WITHDRAW_USAGE =
  'Use today-withdraw --user <member id> (--keys <key,key,...> | --file <withdraw.json>) --reason "<why>" [--confirm].';
const TODAY_WITHDRAW_MAX_KEYS = 100;

// A withdrawal file is an array of keys, or an object with `keys` (or
// `authorKeys`, or `items` of {key|authorKey}), an optional `userId` that must
// match --user, and an optional `reason` used when --reason is absent.
function readWithdrawFile(file, userId) {
  const resolved = path.resolve(file);
  let parsed;
  try {
    if (fs.statSync(resolved).size > 200_000) throw validationError("The withdrawal file must be under 200 KB.");
    parsed = JSON.parse(fs.readFileSync(resolved, "utf8"));
  } catch (error) {
    if (error.code === "CLI_ADMIN_CLI_VALIDATION") throw error;
    throw validationError(`Cannot read the withdrawal file ${resolved}: ${error.message}`);
  }
  const object = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  if (object?.userId !== undefined && Number(object.userId) !== userId) {
    throw validationError(`The withdrawal file is for member ${object.userId}, not --user ${userId}.`);
  }
  const list = Array.isArray(parsed) ? parsed : object?.keys || object?.authorKeys || object?.items;
  if (!Array.isArray(list)) throw validationError("The withdrawal file needs a list of question keys (an array, or {keys:[...]}).");
  const keys = list.map((entry) => (typeof entry === "string" ? entry : entry?.authorKey ?? entry?.key));
  return { keys, reason: typeof object?.reason === "string" ? object.reason : "" };
}

function buildTodayWithdraw(options) {
  const userId = Number(options.adminUser);
  if (!Number.isSafeInteger(userId) || userId <= 0) throw validationError(TODAY_WITHDRAW_USAGE);
  const keyList = String(options.adminArenaKeys || "");
  if (Boolean(keyList) === Boolean(options.adminFile)) throw validationError(`Pass exactly one of --keys or --file. ${TODAY_WITHDRAW_USAGE}`);
  const fromFile = options.adminFile ? readWithdrawFile(options.adminFile, userId) : null;
  const keys = fromFile ? fromFile.keys : keyList.split(",").map((key) => key.trim()).filter(Boolean);
  if (!keys.length || keys.length > TODAY_WITHDRAW_MAX_KEYS ||
      keys.some((key) => typeof key !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(key))) {
    throw validationError(`Withdraw 1-${TODAY_WITHDRAW_MAX_KEYS} question keys (letters, digits, _ and -).`);
  }
  if (new Set(keys).size !== keys.length) throw validationError("Each question key may appear once.");
  const reason = String(options.adminReason || fromFile?.reason || "").trim();
  if (reason.length < 10 || reason.length > 500) throw validationError(`Give a 10-500 character --reason. ${TODAY_WITHDRAW_USAGE}`);
  const confirm = confirmed(options);
  return {
    name: confirm ? "arena.today.withdraw" : "arena.today.withdraw.preview",
    method: "POST",
    path: "/cli/admin/arena/today/withdraw",
    body: { userId, keys, reason, dryRun: !confirm },
    mutates: confirm,
    requiresRun: false,
  };
}

export function buildArenaOperation({ action, options }) {
  if (action === "allocate-items") {
    if (!options.adminFile || options.adminDir || options.adminArenaAdditive || options.adminArenaLive || options.adminArenaAudio) {
      throw validationError("Use allocate-items --file <allocation.json> [--confirm].");
    }
    const file = path.resolve(options.adminFile);
    let payload;
    try {
      if (fs.statSync(file).size > 5_000_000) throw validationError("The allocation file must be under 5 MB.");
      payload = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      if (error.code === "CLI_ADMIN_CLI_VALIDATION") throw error;
      throw validationError("Cannot read the allocation JSON file.");
    }
    if (typeof payload?.allocationKey !== "string" || !/^[a-z0-9][a-z0-9.-]{0,63}$/.test(payload.allocationKey) ||
        !Array.isArray(payload.entries) || !payload.entries.length || payload.entries.length > MAX_ITEMS) {
      throw validationError("Supply a stable allocationKey and 1–300 reviewed entries.");
    }
    const confirm = confirmed(options);
    if (confirm && options.adminDryRun) throw validationError("Choose --confirm or --dry-run.");
    return { name: confirm ? "arena.allocate" : "arena.allocate.preview", method: "POST",
      path: "/cli/admin/arena/items/allocate",
      body: { allocationKey: payload.allocationKey, entries: payload.entries, dryRun: !confirm },
      mutates: confirm, requiresRun: false, timeoutMs: 120000 };
  }
  if (action === "paper-assemble") {
    if (!options.adminFile || options.adminDir || options.adminArenaAdditive || options.adminArenaAudio) {
      throw validationError("Use paper-assemble --file <manifest.json> [--confirm]; it uses existing item IDs, never a content import.");
    }
    const file = path.resolve(options.adminFile);
    let parsed;
    try {
      if (fs.statSync(file).size > 200_000) throw validationError("The assembly manifest must be under 200 KB.");
      parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      if (error.code === "CLI_ADMIN_CLI_VALIDATION") throw error;
      throw validationError(`Cannot read the assembly manifest ${file}: ${error.message}`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
        typeof parsed.exam !== "string" || !["easy", "normal", "hard"].includes(parsed.difficulty) ||
        typeof parsed.paper !== "string" || !/^[A-Za-z0-9][A-Za-z0-9-]{0,39}$/.test(parsed.paper) ||
        !Array.isArray(parsed.items) || !parsed.items.length || parsed.items.length > MAX_ITEMS || !parsed.review) {
      throw validationError("The manifest needs exam, difficulty, paper, reviewed existing items and review evidence.");
    }
    for (const item of parsed.items) {
      if (!item || !Number.isSafeInteger(item.itemId) || item.itemId <= 0 ||
          !Number.isSafeInteger(item.expectedVersion) || item.expectedVersion < 1 ||
          !Number.isSafeInteger(item.number) || item.number < 1 ||
          typeof item.contentHash !== "string" || !/^[a-f0-9]{64}$/.test(item.contentHash) ||
          (item.passageId !== undefined && (!Number.isSafeInteger(item.passageId) || item.passageId <= 0)) ||
          Object.keys(item).some(key => !["itemId", "expectedVersion", "number", "contentHash", "passageId"].includes(key))) {
        throw validationError("Each entry needs itemId, expectedVersion, number and contentHash; replacement content is not accepted.");
      }
    }
    if (new Set(parsed.items.map(i => i.itemId)).size !== parsed.items.length || new Set(parsed.items.map(i => i.number)).size !== parsed.items.length) {
      throw validationError("Item IDs and blueprint numbers must be unique.");
    }
    if (parsed.passages !== undefined && (!Array.isArray(parsed.passages) || parsed.passages.length > MAX_ITEMS ||
        parsed.passages.some(p => !p || !Number.isSafeInteger(p.passageId) || p.passageId <= 0 ||
          !Number.isSafeInteger(p.expectedVersion) || p.expectedVersion <= 0 ||
          typeof p.contentHash !== "string" || !/^[a-f0-9]{64}$/.test(p.contentHash) ||
          Object.keys(p).some(key => !["passageId", "expectedVersion", "contentHash"].includes(key))) ||
        new Set(parsed.passages.map(p => p.passageId)).size !== parsed.passages.length)) {
      throw validationError("Passages need unique existing IDs, expectedVersion and canonical hashes, never replacement text.");
    }
    const referenced = [...new Set(parsed.items.flatMap(i => i.passageId === undefined ? [] : [i.passageId]))].sort((a, b) => a - b);
    const reviewed = (parsed.passages || []).map(p => p.passageId).sort((a, b) => a - b);
    if (JSON.stringify(referenced) !== JSON.stringify(reviewed)) throw validationError("Review every referenced passage exactly once and omit unreferenced passages.");
    const confirm = confirmed(options);
    return { name: confirm ? "arena.paper.assemble" : "arena.paper.assemble.preview", method: "POST",
      path: "/cli/admin/arena/papers/assemble",
      body: { exam: parsed.exam, difficulty: parsed.difficulty, paper: parsed.paper, items: parsed.items,
        ...(parsed.passages !== undefined ? { passages: parsed.passages } : {}), review: parsed.review, dryRun: !confirm },
      mutates: confirm, requiresRun: false, timeoutMs: 120000 };
  }
  if (action === "picture-audit") {
    const limit = Number(options.adminLimit ?? 10);
    if (!Number.isInteger(limit) || limit < 1 || limit > PICTURE_AUDIT_MAX) throw validationError(`Use --limit from 1 to ${PICTURE_AUDIT_MAX}.`);
    let itemIds = null;
    if (options.adminArenaItems) {
      itemIds = options.adminArenaItems.split(",").map((value) => Number(value.trim()));
      if (!itemIds.length || itemIds.length > PICTURE_AUDIT_MAX || itemIds.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
        throw validationError(`--items is 1-${PICTURE_AUDIT_MAX} comma-separated item ids.`);
      }
      if (options.adminCursor) throw validationError("Use --items or --cursor, not both.");
    }
    const cursor = Number(options.adminCursor || 0);
    if (!Number.isSafeInteger(cursor) || cursor < 0) throw validationError("Use a non-negative --cursor.");
    const body = { limit, ...(itemIds ? { itemIds } : { cursor }) };
    if (options.adminArenaRenders) body.renders = readRenders(options.adminArenaRenders, itemIds);
    return {
      name: "arena.picture-audit",
      method: "POST",
      path: "/cli/admin/arena/picture-audit",
      body,
      mutates: false,
      requiresRun: false,
      timeoutMs: 600000,
    };
  }
  if (action === "items") {
    const exam = options.adminArenaExam;
    const difficulty = options.adminArenaDifficulty;
    const usage = "Use items --exam <key> --difficulty easy|normal|hard ([--cursor <id>] [--limit <1-200>] | --items <id,...> [--user <id>]), plus --with-content --json for key-free item text.";
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(exam) || !["easy", "normal", "hard"].includes(difficulty)) throw validationError(usage);
    // Content is for review tooling: it needs --json, never a truncated text view.
    if (options.adminArenaWithContent && !options.json) throw validationError("--with-content needs --json (the text view lists items only).");
    const query = new URLSearchParams({ exam, difficulty });
    // An empty --items or --user (an unset shell variable) is refused, never read as "list everything".
    const named = Boolean(options.adminArenaItems || options.adminArenaItemsGiven);
    const member = Boolean(options.adminUser || options.adminUserGiven);
    if (member || named) {
      // Named items, with one member's flags when --user is given: member history is never paged.
      const user = Number(options.adminUser);
      if (member && (!Number.isSafeInteger(user) || user <= 0 || !options.adminArenaItems)) throw validationError("A member check uses --user <id> --items <id,...> (list the page first, then check its candidates once).");
      const ids = options.adminArenaItems.split(",").map(value => Number(value.trim()));
      if (!ids.length || ids.length > 200 || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) throw validationError("--items takes 1-200 item IDs.");
      if (options.adminCursor || options.adminLimit != null) throw validationError("--items replaces --cursor and --limit.");
      if (member) query.set("user", String(user));
      query.set("items", ids.join(","));
    } else {
      const cursor = Number(options.adminCursor || 0);
      const limit = Number(options.adminLimit ?? 100);
      if (!Number.isSafeInteger(cursor) || cursor < 0 || !Number.isInteger(limit) || limit < 1 || limit > 200) throw validationError("Use a non-negative --cursor and --limit from 1 to 200.");
      query.set("cursor", String(cursor));
      query.set("limit", String(limit));
    }
    if (options.adminArenaWithContent) query.set("content", "1");
    return { name: "arena.items", method: "GET", path: `/cli/admin/arena/items?${query}`, mutates: false, requiresRun: false,
      continuation: { exam, difficulty, limit: query.get("limit"), withContent: options.adminArenaWithContent === true } };
  }
  if (action === "paper-queue") {
    const cursor = Number(options.adminCursor || 0);
    const limit = Number(options.adminLimit ?? 50);
    if (!Number.isSafeInteger(cursor) || cursor < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) throw validationError("Use a non-negative --cursor and --limit from 1 to 100.");
    return { name: "arena.paper.queue", method: "GET", path: `/cli/admin/arena/paper-queue?cursor=${cursor}&limit=${limit}`, mutates: false, requiresRun: false };
  }
  if (action === "today-queue") {
    const cursor = Number(options.adminCursor || 0);
    const limit = Number(options.adminLimit ?? 50);
    if (!Number.isSafeInteger(cursor) || cursor < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) throw validationError("Use a non-negative --cursor and --limit from 1 to 100.");
    return { name: "arena.today.queue", method: "GET", path: `/cli/admin/arena/today/queue?cursor=${cursor}&limit=${limit}`, mutates: false, requiresRun: false };
  }
  if (action === "today-member") {
    const id = Number(options.adminUser);
    if (!Number.isSafeInteger(id) || id <= 0) throw validationError("Use today-member --user <member id>.");
    return { name: "arena.today.member", method: "GET", path: `/cli/admin/arena/today/member/${id}`, mutates: false, requiresRun: false };
  }
  if (action === "today-import") {
    if (!options.adminFile) throw validationError("Use today-import --file <reviewed-questions.json> [--confirm].");
    const file = path.resolve(options.adminFile);
    if (fs.statSync(file).size > 1000000) throw validationError("The import file must be under 1 MB.");
    const payload = JSON.parse(fs.readFileSync(file, "utf8"));
    const confirm = confirmed(options);
    return { name: confirm ? "arena.today.import" : "arena.today.preview", method: "POST", path: "/cli/admin/arena/today/import", body: { ...payload, dryRun: !confirm }, mutates: confirm, requiresRun: false };
  }
  if (action === "today-withdraw") return buildTodayWithdraw(options);
  if (action === "marking") {
    const cursor = Number(options.adminCursor || 0);
    const limit = Number(options.adminLimit ?? 100);
    if (!Number.isSafeInteger(cursor) || cursor < 0 || !Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw validationError("Use a non-negative --cursor and --limit from 1 to 200.");
    }
    return {
      name: "arena.marking", method: "GET",
      path: `/cli/admin/arena/marking?cursor=${cursor}&limit=${limit}`,
      body: undefined, mutates: false, requiresRun: false,
    };
  }
  if (!action || action === "queue") {
    return {
      name: "arena.queue",
      method: "GET",
      path: "/cli/admin/arena/queue",
      body: undefined,
      mutates: false,
      requiresRun: false,
    };
  }
  if (action === "import") {
    const additive = Boolean(options.adminArenaAdditive);
    if (!options.adminFile && !options.adminDir) {
      throw validationError(
        additive
          ? "--additive needs --file <reviewed-items.json> or --dir <folder>; it never reads the current folder."
          : ARENA_USAGE,
      );
    }
    if ((options.adminFile && options.adminDir) || (options.adminFile && !additive)) {
      throw validationError("Use --dir for a complete paper, or --additive with exactly one of --file or --dir for a refill.");
    }
    const items = options.adminFile ? readAdditiveItems(options.adminFile) : readPaper(options.adminDir);
    const confirm = confirmed(options);
    return {
      name: confirm ? "arena.import" : "arena.import.preview",
      method: "POST",
      path: "/cli/admin/arena/items/import",
      body: {
        items,
        live: Boolean(options.adminArenaLive),
        dryRun: !confirm,
        ...(options.adminArenaAudio ? { audioPrefix: options.adminArenaAudio } : {}),
        // Full papers retain their replacement semantics. Additive refills
        // preserve the existing bank without retiring another paper's items.
        ...(!additive ? { paper: path.basename(path.resolve(options.adminDir)) } : {}),
      },
      mutates: confirm,
      requiresRun: false,
      timeoutMs: 120000,
    };
  }
  if (action === "revise") {
    if (!options.adminFile) throw validationError("Use revise --file <revisions.json> [--confirm].");
    const file = path.resolve(options.adminFile);
    let parsed;
    try {
      if (fs.statSync(file).size > 5_000_000) throw validationError("The revision file must be under 5 MB.");
      parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      if (error.code === "CLI_ADMIN_CLI_VALIDATION") throw error;
      throw validationError(`Cannot read the revision file ${file}: ${error.message}`);
    }
    const items = Array.isArray(parsed) ? parsed : parsed?.items;
    if (!Array.isArray(items) || !items.length || items.length > MAX_ITEMS) {
      throw validationError(`A revision file holds 1 to ${MAX_ITEMS} revisions: an array, or {reason, items:[...]}.`);
    }
    const confirm = confirmed(options);
    return {
      name: confirm ? "arena.revise" : "arena.revise.preview",
      method: "POST",
      path: "/cli/admin/arena/items/revise",
      body: { items, ...(typeof parsed?.reason === "string" ? { reason: parsed.reason } : {}), dryRun: !confirm },
      mutates: confirm,
      requiresRun: false,
      timeoutMs: 120000,
    };
  }
  if (action === "status") {
    const id = Number(options.adminArenaItem);
    const to = String(options.adminArenaTo || "");
    if (!Number.isInteger(id) || id <= 0 || !["live", "retired", "checked"].includes(to)) {
      throw validationError(ARENA_USAGE);
    }
    if (!confirmed(options)) {
      throw validationError(`This changes what members are served: add --confirm to set item ${id} ${to}.`);
    }
    return {
      name: "arena.status",
      method: "POST",
      path: `/cli/admin/arena/items/${id}/status`,
      body: { status: to },
      mutates: true,
      requiresRun: false,
    };
  }
  throw validationError(ARENA_USAGE);
}

export function formatArenaResult({ operation, data }) {
  if (operation.name === "arena.allocate" || operation.name === "arena.allocate.preview") {
    return data?.ids
      ? [`Allocation ${data.allocationKey}: ${data.ids.length} items.`, ...data.ids.map(i => `Slot ${i.number}: item ${i.itemId}, passage ${i.passageId ?? "none"}`)]
      : [`Dry run: would allocate ${data.wouldAllocate} items, including ${data.attachments} on existing passages.`];
  }
  if (operation.name === "arena.paper.assemble" || operation.name === "arena.paper.assemble.preview") {
    if (data?.alreadyAssembled) return [`${data.paper}: already assembled from the same existing items; nothing changed.`];
    return [`${data?.dryRun ? "Dry run: would assemble" : "Assembled"} ${data?.wouldAssemble ?? data?.assembled ?? 0} existing items as ${data?.paper}. IDs, content versions and exposures are preserved.`,
      ...(data?.dryRun ? ["Add --confirm to publish this reviewed complete paper."] : [])];
  }
  if (operation.name === "arena.paper.queue") return [
    `Checked ${data?.scannedMembers ?? 0} members; ${data?.entries?.length ?? 0} exam tracks are waiting for fresh papers on this page.`,
    ...(data?.entries || []).map(row => `${row.username} (${row.userId}): ${row.examKey} ${row.difficulty}/${row.length}${row.reason === "solo_mastery_paper" ? " — solo mastery ready" : ""}`),
    data?.nextCursor ? `Continue: lumine admin arena paper-queue --cursor ${data.nextCursor} --json` : "End of waiting-member queue.",
  ];
  if (operation.name === "arena.today.queue") return [
    ...(data?.members || []).map(m => `#${m.userId} ${m.username}: ${m.ready} questions ready${m.refillDue ? `; refill to ${m.target}` : ""} (preferences v${m.revision})`),
    data?.nextCursor ? `Continue: lumine admin arena today-queue --cursor ${data.nextCursor} --json` : "End of Today’s Q queue.",
  ];
  if (operation.name === "arena.today.member") return [JSON.stringify(data, null, 2)];
  if (operation.name === "arena.items") {
    const items = data?.items || [];
    const flag = (item) => item.member ? (item.member.fresh ? " fresh" : `${item.member.seen ? " seen" : ""}${item.member.practised ? " practised" : ""}`) : "";
    const pubs = (item) => (item.publications || []).map(p => ` in ${p.edition}${p.number != null ? `/${p.number}` : ""}`).join("");
    const more = operation.continuation || {};
    return [
      `${data?.exam} ${data?.difficulty}: ${items.length} live items, ${items.filter(i => i.assemblable).length} pass the assembly preflight.`,
      ...items.map(i => `#${i.itemId} v${i.version} ${i.itemType}${pubs(i)}${i.servedInBattle ? " served" : ""}${i.passage ? ` passage ${i.passage.passageId}` : ""}${i.assemblable ? " assemblable" : ""}${flag(i)}`),
      ...(data?.missing?.length ? [`Not live in ${data.exam} ${data.difficulty}: ${data.missing.join(", ")}`] : []),
      data?.nextCursor ? `Continue: lumine admin arena items --exam ${more.exam ?? data.exam} --difficulty ${more.difficulty ?? data.difficulty} --cursor ${data.nextCursor}${more.limit ? ` --limit ${more.limit}` : ""}${more.withContent ? " --with-content --json" : ""}` : (data?.userId ? "Member check complete." : more.limit ? "End of live items." : "Item lookup complete."),
    ];
  }
  if (operation.name === "arena.picture-audit") {
    const items = data?.items || [];
    return [
      `Picture audit (advisory; nothing retired or edited): ${items.length} items, ${data?.review?.length || 0} to review, ${data?.needsRender?.length || 0} need a render.`,
      ...items.map((row) => `#${row.itemId} ${row.examFamily} ${row.itemType}${row.number ? ` no ${row.number}` : ""} [${row.kind || "-"}]: ${
        row.status === "audited" ? `${row.verdict === "flag" ? "REVIEW" : "ok"}${row.cached ? " (saved)" : ""}${row.notes?.length ? ` · ${row.notes.join("; ")}` : ""}` : `${row.status} (${row.reason})`}`),
      data?.nextCursor ? `Continue: lumine admin arena picture-audit --cursor ${data.nextCursor} --output <file> --json` : "End of live picture items.",
      data?.notice || "",
    ].filter(Boolean);
  }
  if (operation.name === "arena.today.preview" || operation.name === "arena.today.import") return [
    `${data?.dryRun ? "Dry run" : "Saved"}: ${data?.questions?.length || 0} reviewed personal questions.${data?.dryRun ? " Add --confirm to make new questions available." : ""}`,
  ];
  if (operation.name === "arena.today.withdraw.preview" || operation.name === "arena.today.withdraw") {
    const withdrawn = data?.withdrawn || [];
    const skipped = data?.skipped || [];
    return [
      `${data?.dryRun ? "Dry run: would withdraw" : "Withdrew"} ${withdrawn.length} queued question(s) for member ${data?.userId}${withdrawn.length ? `: ${withdrawn.map((q) => q.key).join(", ")}` : ""}.`,
      ...skipped.map((s) => `Skipped ${s.key}: ${s.reason} (${s.detail})`),
      `Ready at preferences v${data?.revision ?? "-"}: ${data?.readyBefore ?? 0} before, ${data?.readyAfter ?? 0} after${data?.refillDue ? `; refill to ${data?.target}` : ""}.`,
      ...(data?.dryRun && withdrawn.length ? ["Add --confirm to withdraw them."] : []),
    ];
  }
  if (operation.name === "arena.marking") {
    const entries = data?.entries || [];
    return [
      `Checked ${data?.scannedBattles ?? 0} completed battles; ${entries.length} need follow-up on this page.`,
      ...entries.map((row) => `Battle ${row.battleId}, member ${row.userId}, ${row.examKey}: ${row.reasons.join(", ")} (${row.pendingAnswers} answers pending; ${row.xpEarned}/${row.xpExpected} XP and ${row.coinsEarned}/${row.coinsExpected} Coins paid)`),
      ...(data?.nextCursor ? [`Continue: lumine admin arena marking --cursor ${data.nextCursor} --json`] : ["End of marking/reward census."]),
    ];
  }
  if (operation.name === "arena.queue") {
    const types = data?.types || [];
    if (!types.length) return ["No live Arena items yet."];
    const due = types.filter((t) => t.refillDue);
    return [
      ...types.map(
        (t) =>
          `${t.examFamily} ${t.difficulty || "normal"} ${t.itemType}: ${t.live} live, ${t.activeLearners ?? "unknown"} active learner(s), ${t.minFresh} unseen${
            t.refillUse === "complete-paper-only" ? " (complete paper required; check paper-queue)"
              : t.refillUse === "unknown-type" ? " (unknown current type; review before authoring)"
                : t.stockLow && !t.refillDue && t.activeLearners === 0 ? " (low stock; no active demand)" : ""
          }${
            t.refillDue ? ` -> write ${t.toWrite}` : ""
          }`,
      ),
      due.length ? `${due.length} type(s) due for a refill.` : "No standalone practice refill due; check paper-queue for waiting exams.",
    ];
  }
  if (operation.name === "arena.revise.preview" || operation.name === "arena.revise") {
    const revised = data?.revised || [];
    const unchanged = data?.unchanged || [];
    return [
      `${data?.dryRun ? "Dry run: would revise" : "Revised"} ${revised.length} item(s)${unchanged.length ? `; ${unchanged.length} already as written` : ""}.`,
      ...revised.map((r) => `Item ${r.itemId}${r.paper ? ` (${r.paper} #${r.number})` : r.number ? ` (#${r.number})` : ""}: v${r.fromVersion} -> v${r.toVersion}, ${r.changed.join(", ")}${r.fromPassageVersion !== r.toPassageVersion ? `; passage ${r.passageId} v${r.fromPassageVersion} -> v${r.toPassageVersion}` : ""}`),
      ...unchanged.map((r) => `Item ${r.itemId}: ${r.status === "already_applied" ? "already revised" : "no change"} (v${r.version})`),
      ...(data?.dryRun && revised.length ? ["Add --confirm to publish these versions."] : []),
    ];
  }
  if (operation.name === "arena.import.preview") {
    return [`Dry run: ${data?.wouldImport ?? 0} item(s) pass validation. Add --confirm to import.`];
  }
  if (operation.name === "arena.import") {
    return [`Imported ${data?.imported ?? 0} item(s).`];
  }
  return [`Item ${data?.id} is now ${data?.status}.`];
}
