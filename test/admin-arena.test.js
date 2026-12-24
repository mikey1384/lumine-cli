import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../lib/commands.js';
import { parseAdminOperation } from '../lib/admin.js';
import { formatArenaResult } from '../lib/admin-arena.js';
import fs from 'node:fs';
import { testWorkRoot } from './helpers/work-directory.js';

const paper = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/arena-paper');

test('waiting-member paper queue is a bounded read and shows continuation without pretending an empty page is exhausted', () => {
  const op = parseAdminOperation(parseArgs(['admin', 'arena', 'paper-queue', '--cursor', '12', '--limit', '25']));
  assert.equal(op.path, '/cli/admin/arena/paper-queue?cursor=12&limit=25');
  assert.equal(op.mutates, false);
  assert.throws(() => parseAdminOperation(parseArgs(['admin', 'arena', 'paper-queue', '--limit', '101'])));
  assert.match(formatArenaResult({ operation: op, data: { scannedMembers: 25, entries: [], nextCursor: 37 } }).join('\n'), /--cursor 37/);
});

test('Today’s Q queue/member reads paginate; publication needs explicit confirmation and overrides file dryRun', () => {
  const op = parseAdminOperation(parseArgs(['admin', 'arena', 'today-queue', '--cursor', '123', '--limit', '25']));
  assert.equal(op.path, '/cli/admin/arena/today/queue?cursor=123&limit=25');
  assert.equal(op.mutates, false);
  assert.throws(() => parseAdminOperation(parseArgs(['admin', 'arena', 'today-queue', '--limit', '101'])));
  assert.equal(parseAdminOperation(parseArgs(['admin', 'arena', 'today-member', '--user', '123'])).path, '/cli/admin/arena/today/member/123');
  assert.throws(() => parseAdminOperation(parseArgs(['admin', 'arena', 'today-member', '--user', '-1'])));
  const file = path.join(testWorkRoot(), `arena-today-${process.pid}.json`);
  try {
    fs.writeFileSync(file, JSON.stringify({ userId: 123, revision: 2, items: [], dryRun: false }));
    const args = ['admin', 'arena', 'today-import', '--file', file];
    const preview = parseAdminOperation(parseArgs(args));
    assert.equal(preview.body.dryRun, true); assert.equal(preview.mutates, false);
    const real = parseAdminOperation(parseArgs([...args, '--confirm']));
    assert.equal(real.body.dryRun, false); assert.equal(real.mutates, true);
    assert.equal(real.path, '/cli/admin/arena/today/import');
  } finally { fs.unlinkSync(file); }
});

test('today-withdraw previews by default, takes --keys or a withdrawal file, and needs a reason', () => {
  const reason = 'Options-only blind check failed (absolute-word giveaways)';
  const base = ['admin', 'arena', 'today-withdraw', '--user', '5', '--reason', reason];
  const preview = parseAdminOperation(parseArgs([...base, '--keys', 'kor-a, kor-b']));
  assert.equal(preview.name, 'arena.today.withdraw.preview');
  assert.equal(preview.path, '/cli/admin/arena/today/withdraw');
  assert.equal(preview.mutates, false);
  assert.deepEqual(preview.body, { userId: 5, keys: ['kor-a', 'kor-b'], reason, dryRun: true });
  const real = parseAdminOperation(parseArgs([...base, '--keys', 'kor-a', '--confirm']));
  assert.equal(real.name, 'arena.today.withdraw');
  assert.equal(real.mutates, true);
  assert.equal(real.body.dryRun, false);
  for (const bad of [
    ['admin', 'arena', 'today-withdraw', '--keys', 'kor-a', '--reason', reason],
    ['admin', 'arena', 'today-withdraw', '--user', '5', '--keys', 'kor-a'],
    ['admin', 'arena', 'today-withdraw', '--user', '5', '--keys', 'kor-a', '--reason', 'short'],
    [...base, '--keys', 'kor-a,kor-a'],
    [...base, '--keys', 'bad key'],
    [...base],
  ]) assert.throws(() => parseAdminOperation(parseArgs(bad)), undefined, bad.join(' '));
  const file = path.join(testWorkRoot(), `arena-withdraw-${process.pid}.json`);
  try {
    fs.writeFileSync(file, JSON.stringify({ userId: 5, keys: ['kor-a', { authorKey: 'kor-b' }], reason }));
    const fromFile = parseAdminOperation(parseArgs(['admin', 'arena', 'today-withdraw', '--user', '5', '--file', file]));
    assert.deepEqual(fromFile.body, { userId: 5, keys: ['kor-a', 'kor-b'], reason, dryRun: true });
    assert.throws(() => parseAdminOperation(parseArgs(['admin', 'arena', 'today-withdraw', '--user', '6', '--file', file])), /member 5/);
    assert.throws(() => parseAdminOperation(parseArgs([...base, '--file', file, '--keys', 'kor-a'])), /exactly one/);
    fs.writeFileSync(file, JSON.stringify(['kor-c']));
    assert.deepEqual(parseAdminOperation(parseArgs([...base, '--file', file])).body.keys, ['kor-c']);
  } finally { fs.unlinkSync(file); }
  const lines = formatArenaResult({ operation: preview, data: {
    dryRun: true, userId: 5, revision: 3, withdrawn: [{ key: 'kor-b' }],
    skipped: [{ key: 'kor-a', reason: 'served', detail: 'Assigned to the member today' }],
    readyBefore: 4, readyAfter: 3, refillDue: true, target: 20,
  } }).join('\n');
  assert.match(lines, /would withdraw 1 queued question\(s\) for member 5: kor-b/);
  assert.match(lines, /Skipped kor-a: served/);
  assert.match(lines, /4 before, 3 after; refill to 20/);
  assert.match(lines, /--confirm/);
});

test('arena revise sends a reviewed revision file as a dry run unless --confirm', () => {
  const file = path.join(testWorkRoot(), `arena-revise-${process.pid}.json`);
  const item = { itemId: 101, expectedVersion: 1, expectedPassageVersion: 4, paper: 'kor-E1', number: 12, content: { passage: 'Reviewed replacement text', visual: null, choices: ['a', 'b', 'c', 'd', 'e'], answer: 2, review: { explanation: 'x' } }, review: 'options-only check and blind solve notes' };
  try {
    fs.writeFileSync(file, JSON.stringify({ reason: 'Absolute-word giveaways replaced', items: [item] }));
    const preview = parseAdminOperation(parseArgs(['admin', 'arena', 'revise', '--file', file]));
    assert.equal(preview.name, 'arena.revise.preview');
    assert.equal(preview.path, '/cli/admin/arena/items/revise');
    assert.equal(preview.mutates, false);
    assert.deepEqual(preview.body, { items: [item], reason: 'Absolute-word giveaways replaced', dryRun: true });
    const real = parseAdminOperation(parseArgs(['admin', 'arena', 'revise', '--file', file, '--confirm']));
    assert.equal(real.name, 'arena.revise');
    assert.equal(real.mutates, true);
    assert.equal(real.body.dryRun, false);
    fs.writeFileSync(file, JSON.stringify([item]));
    assert.deepEqual(parseAdminOperation(parseArgs(['admin', 'arena', 'revise', '--file', file])).body, { items: [item], dryRun: true });
    fs.writeFileSync(file, JSON.stringify({ items: [] }));
    assert.throws(() => parseAdminOperation(parseArgs(['admin', 'arena', 'revise', '--file', file])), /1 to 300/);
    fs.writeFileSync(file, '{not json');
    assert.throws(() => parseAdminOperation(parseArgs(['admin', 'arena', 'revise', '--file', file])), /Cannot read/);
  } finally { fs.unlinkSync(file); }
  assert.throws(() => parseAdminOperation(parseArgs(['admin', 'arena', 'revise'])), /--file/);
  const lines = formatArenaResult({ operation: { name: 'arena.revise' }, data: {
    dryRun: false, revised: [{ itemId: 101, paper: 'kor-E1', number: 12, fromVersion: 1, toVersion: 2, changed: ['choices', 'review'], passageId: 7, fromPassageVersion: 4, toPassageVersion: 5 }],
    unchanged: [{ itemId: 102, version: 3, status: 'already_applied' }], problems: [],
  } }).join('\n');
  assert.match(lines, /Revised 1 item\(s\); 1 already as written/);
  assert.match(lines, /Item 101 \(kor-E1 #12\): v1 -> v2, choices, review/);
  assert.match(lines, /passage 7 v4 -> v5/);
  assert.match(lines, /Item 102: already revised \(v3\)/);
});

test('arena import is a validation-only dry run without --confirm and carries the audio prefix', () => {
  const op = parseAdminOperation(parseArgs(['admin', 'arena', 'import', '--dir', paper, '--audio', 'audio/suneung-eng/eng-08']));
  assert.equal(op.name, 'arena.import.preview');
  assert.equal(op.path, '/cli/admin/arena/items/import');
  assert.equal(op.mutates, false);
  assert.equal(op.body.dryRun, true);
  assert.equal(op.body.audioPrefix, 'audio/suneung-eng/eng-08');
  assert.deepEqual(op.body.items.map((i) => i.number), [1, 2]);
  assert.equal(op.body.paper, 'arena-paper');
  const real = parseAdminOperation(parseArgs(['admin', 'arena', 'import', '--dir', paper, '--live', '--confirm']));
  assert.equal(real.name, 'arena.import');
  assert.equal(real.body.dryRun, false);
  assert.equal(real.body.live, true);
});

test('explicit --live=false imports checked items without serving them to members', () => {
  const op = parseAdminOperation(parseArgs(['admin', 'arena', 'import', '--dir', paper, '--live=false', '--confirm']));
  assert.equal(op.body.dryRun, false);
  assert.equal(op.body.live, false);
  assert.throws(() => parseAdminOperation(parseArgs(['admin', 'arena', 'import', '--dir', paper, '--confirm=false'])));
});

test('additive refill preserves repeated blueprint slots and never replaces a complete paper', () => {
  const file = path.join(testWorkRoot(), `arena-additive-${process.pid}.json`);
  const items = [
    { number: 20, sourceId: 'refill-a', stem: 'First reviewed question' },
    { number: 20, sourceId: 'refill-b', stem: 'Second reviewed question' },
  ];
  try {
    fs.writeFileSync(file, JSON.stringify(items));
    const args = ['admin', 'arena', 'import', '--additive', '--file', file, '--live'];
    const preview = parseAdminOperation(parseArgs(args));
    assert.deepEqual(preview.body.items, items);
    assert.equal(Object.hasOwn(preview.body, 'paper'), false);
    assert.equal(preview.body.dryRun, true);
    assert.equal(preview.mutates, false);
    const real = parseAdminOperation(parseArgs([...args, '--confirm']));
    assert.equal(real.body.dryRun, false);
    assert.equal(real.body.live, true);
    assert.equal(real.mutates, true);
    assert.equal(Object.hasOwn(real.body, 'paper'), false);
    assert.throws(() => parseAdminOperation(parseArgs(['admin', 'arena', 'import', '--file', file])));
    assert.throws(() => parseAdminOperation(parseArgs([...args, '--dir', paper])));
    assert.throws(() => parseAdminOperation(parseArgs([...args, '--additive=false'])));
    fs.writeFileSync(file, JSON.stringify({ items }));
    assert.throws(() => parseAdminOperation(parseArgs(args)));
    fs.writeFileSync(file, '[]');
    assert.throws(() => parseAdminOperation(parseArgs(args)));
    const folder = parseAdminOperation(parseArgs(['admin', 'arena', 'import', '--additive', '--dir', paper]));
    assert.equal(Object.hasOwn(folder.body, 'paper'), false);
  } finally { fs.unlinkSync(file); }
});

test('additive import with neither --file nor --dir refuses instead of reading the current folder', () => {
  assert.throws(() => parseAdminOperation(parseArgs(['admin', 'arena', 'import', '--additive'])), /never reads the current folder/);
  assert.throws(() => parseAdminOperation(parseArgs(['admin', 'arena', 'import', '--additive', '--confirm'])), /--file/);
  assert.throws(() => parseAdminOperation(parseArgs(['admin', 'arena', 'import'])), /Usage/);
});

test('a switch followed by a spaced off value is refused rather than turned on', () => {
  for (const value of ['false', 'no', 'off', '0', 'FALSE']) {
    assert.throws(() => parseArgs(['admin', 'arena', 'import', '--dir', paper, '--live', value]), /--live is a switch[\s\S]*--live=false/);
  }
  assert.equal(parseAdminOperation(parseArgs(['admin', 'arena', 'import', '--dir', paper, '--live=false'])).body.live, false);
  assert.equal(parseAdminOperation(parseArgs(['admin', 'arena', 'import', '--dir', paper, '--live'])).body.live, true);
  assert.equal(parseAdminOperation(parseArgs(['admin', 'arena', 'import', '--live', '--dir', paper])).body.live, true);
});

test('arena queue reads; status needs --confirm', () => {
  assert.equal(parseAdminOperation(parseArgs(['admin', 'arena', 'queue'])).method, 'GET');
  assert.throws(() => parseAdminOperation(parseArgs(['admin', 'arena', 'status', '--item', '5', '--to', 'retired'])));
  const op = parseAdminOperation(parseArgs(['admin', 'arena', 'status', '--item', '5', '--to', 'retired', '--confirm']));
  assert.equal(op.path, '/cli/admin/arena/items/5/status');
  assert.deepEqual(op.body, { status: 'retired' });
});

test('arena marking is read-only and preserves a cursor even when a page has no issues', () => {
  const op = parseAdminOperation(parseArgs(['admin', 'arena', 'marking', '--cursor', '123', '--limit', '50', '--json']));
  assert.equal(op.path, '/cli/admin/arena/marking?cursor=123&limit=50');
  assert.equal(op.method, 'GET');
  assert.equal(op.mutates, false);
  assert.equal(op.requiresRun, false);
  const lines = formatArenaResult({ operation: op, data: { scannedBattles: 50, entries: [], nextCursor: '200' } });
  assert.match(lines.at(-1), /--cursor 200/);
  assert.throws(() => parseAdminOperation(parseArgs(['admin', 'arena', 'marking', '--limit', '201'])));
  assert.throws(() => parseAdminOperation(parseArgs(['admin', 'arena', 'marking', '--cursor', '-1'])));
});
test('arena queue separates low stock without demand from an active refill', () => {
  const lines = formatArenaResult({ operation: { name: 'arena.queue' }, data: { types: [
    { examFamily: 'english', difficulty: 'normal', itemType: 'reading', live: 4, activeLearners: 0, minFresh: 4, stockLow: true, refillDue: false, toWrite: 0 },
    { examFamily: 'english', difficulty: 'hard', itemType: 'listening', live: 25, activeLearners: 1, minFresh: 3, stockLow: false, refillDue: true, toWrite: 17 }
  ] } });
  assert.match(lines[0], /0 active learner\(s\).*low stock; no active demand/);
  assert.ok(!lines[0].includes('write'));
  assert.match(lines[1], /1 active learner\(s\).*3 unseen -> write 17/);
  assert.equal(lines[2], '1 type(s) due for a refill.');
});

test('paper-only stock is not described as no demand or as a completed paper refill', () => {
  const lines = formatArenaResult({ operation: { name: 'arena.queue' }, data: { types: [
    { examFamily: 'ssat-elementary-3', difficulty: 'hard', itemType: 'ssat.e3.writing', live: 4,
      activeLearners: 2, minFresh: 0, stockLow: true, refillDue: false, toWrite: 0, refillUse: 'complete-paper-only' },
    { examFamily: 'historical', itemType: 'unknown', live: 0, activeLearners: 1, minFresh: 0,
      stockLow: true, refillDue: false, toWrite: 0, refillUse: 'unknown-type' }
  ] } });
  assert.match(lines[0], /2 active learner\(s\).*complete paper required; check paper-queue/);
  assert.match(lines[1], /unknown current type; review before authoring/);
  assert.ok(lines.every(line => !line.includes('no active demand') && !line.includes('-> write')));
  assert.match(lines.at(-1), /check paper-queue for waiting exams/);
});

test('bank item listing is a bounded read; member checks name their items; content needs --json', () => {
  const page = parseAdminOperation(parseArgs(['admin', 'arena', 'items', '--exam', 'lt-math-e6', '--difficulty', 'hard', '--cursor', '40', '--limit', '150']));
  assert.equal(page.method, 'GET');
  assert.equal(page.mutates, false);
  assert.equal(page.path, '/cli/admin/arena/items?exam=lt-math-e6&difficulty=hard&cursor=40&limit=150');
  assert.equal(parseAdminOperation(parseArgs(['admin', 'arena', 'items', '--exam', 'sat-math', '--difficulty', 'normal'])).path,
    '/cli/admin/arena/items?exam=sat-math&difficulty=normal&cursor=0&limit=100');
  const member = parseAdminOperation(parseArgs(['admin', 'arena', 'items', '--exam', 'lt-math-e6', '--difficulty', 'hard', '--user', '16965', '--items', '70,77', '--with-content', '--json']));
  assert.equal(member.path, '/cli/admin/arena/items?exam=lt-math-e6&difficulty=hard&user=16965&items=70%2C77&content=1');
  assert.throws(() => parseAdminOperation(parseArgs(['admin', 'arena', 'items', '--exam', 'sat-math'])));
  assert.throws(() => parseAdminOperation(parseArgs(['admin', 'arena', 'items', '--exam', 'sat-math', '--difficulty', 'normal', '--limit', '201'])));
  assert.throws(() => parseAdminOperation(parseArgs(['admin', 'arena', 'items', '--exam', 'sat-math', '--difficulty', 'normal', '--user', '7'])), /--items/);
  assert.throws(() => parseAdminOperation(parseArgs(['admin', 'arena', 'items', '--exam', 'sat-math', '--difficulty', 'normal', '--user', '7', '--items', '1', '--cursor', '3'])), /replaces/);
  assert.throws(() => parseAdminOperation(parseArgs(['admin', 'arena', 'items', '--exam', 'sat-math', '--difficulty', 'normal', '--with-content'])), /--json/);
  const sized = parseAdminOperation(parseArgs(['admin', 'arena', 'items', '--exam', 'lt-math-e6', '--difficulty', 'hard', '--limit', '10', '--with-content', '--json']));
  const lines = formatArenaResult({ operation: sized, data: { exam: 'lt-math-e6', difficulty: 'hard', nextCursor: 77, items: [
    { itemId: 70, version: 2, itemType: 'ltm.calc', publications: [], servedInBattle: false, passage: null, assemblable: true },
    { itemId: 77, version: 1, itemType: 'ltm.calc', publications: [{ edition: 'H1', number: 1 }, { edition: 'R1', number: 1, reuseOf: 'H1' }], servedInBattle: true, passage: null, assemblable: false }
  ] } });
  assert.match(lines[0], /2 live items, 1 pass the assembly preflight/);
  assert.match(lines[1], /#70 v2 ltm\.calc assemblable/);
  assert.match(lines[2], /in H1\/1 in R1\/1 served/);
  assert.match(lines.at(-1), /--cursor 77 --limit 10 --with-content --json/);
  const checked = formatArenaResult({ operation: member, data: { exam: 'lt-math-e6', difficulty: 'hard', userId: 16965, missing: [5], nextCursor: null, items: [
    { itemId: 70, version: 2, itemType: 'ltm.calc', publications: [], passage: null, assemblable: true, member: { seen: false, practised: false, fresh: true } },
    { itemId: 71, version: 1, itemType: 'ltm.calc', publications: [], passage: null, assemblable: true, member: { seen: true, practised: true, fresh: false } }
  ] } });
  assert.match(checked[1], /assemblable fresh/);
  assert.match(checked[2], /seen practised/);
  assert.match(checked.join('\n'), /Not live in lt-math-e6 hard: 5/);
  assert.equal(checked.at(-1), 'Member check complete.');
});

test('arena items looks up named questions without a member, and never reads an empty ID list as "list everything"', () => {
  const base = ['admin', 'arena', 'items', '--exam', 'lt-math-e6', '--difficulty', 'hard'];
  const lookup = parseAdminOperation(parseArgs([...base, '--items', '70,77', '--with-content', '--json']));
  assert.equal(lookup.path, '/cli/admin/arena/items?exam=lt-math-e6&difficulty=hard&items=70%2C77&content=1');
  assert.equal(lookup.mutates, false);
  for (const extra of [['--items='], ['--user='], ['--user', '7'], ['--user=', '--items', '70'], ['--items', '70', '--limit', '5']]) {
    assert.throws(() => parseAdminOperation(parseArgs([...base, ...extra])), undefined, extra.join(' '));
  }
  assert.match(formatArenaResult({ operation: lookup, data: { exam: 'lt-math-e6', difficulty: 'hard', items: [], nextCursor: null } }).join('\n'), /Item lookup complete\./);
  const page = parseAdminOperation(parseArgs(base));
  assert.match(formatArenaResult({ operation: page, data: { items: [], nextCursor: 77 } }).join('\n'),
    /--exam lt-math-e6 --difficulty hard --cursor 77 --limit 100/);
});
