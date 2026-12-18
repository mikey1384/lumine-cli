import test from "node:test";
import assert from "node:assert/strict";
import { serializeMathLabSets, verifyRefillPlaygrounds } from "../lib/math-lab-build-sheet.js";
import {
  LEVELS,
  verifyApprovedPrefix,
  verifyRewardEconomy,
} from "../lib/math-lab-preservation.js";

function fixture() {
  const sets = (level) => [
    {
      key: `${level}-01`,
      questions: [
        {
          prompt: "A puzzle",
          answer: -1,
          hint: "Try it",
          guide: { title: "Why", steps: [1, 2] },
        },
      ],
    },
  ];
  return {
    sheet: {
      rules: Object.fromEntries(
        LEVELS.map((level) => [`${level}-daily`, { sets: sets(level) }]),
      ),
    },
    response: {
      ok: true,
      data: {
        review: {
          id: 1,
          buildId: 2460,
          status: "approved",
          isLive: true,
          publishedArtifactVersionId: 100,
          publishedVersionId: 100,
          config: {
            rules: LEVELS.map((level) => ({
              id: `${level}-daily`,
              sets: sets(level),
            })),
          },
        },
      },
    },
  };
}
test("refills preserve all grades and accept only new trailing questions", () => {
  const { sheet, response } = fixture();
  sheet.rules["e3-daily"].sets.push({
    key: "e3-02",
    questions: [{ prompt: "New", answer: 2 }],
  });
  assert.equal(
    verifyApprovedPrefix(sheet, response).rules.find(
      (r) => r.rule === "e3-daily",
    ).added,
    1,
  );
});
test("refills require prebuilt playgrounds for every new puzzle and variant while preserving historic guides", () => {
  const { sheet, response } = fixture();
  const grade = sheet.rules["e3-daily"];
  const check = () => verifyRefillPlaygrounds(sheet, verifyApprovedPrefix(sheet, response));
  check();
  const q = { prompt: "New", answer: 4, hint: "Pair up", guide: { idea: "Pairs", explanation: "Count the pairs." } };
  grade.sets.push({ key: "e3-02", questions: [q] });
  assert.throws(check, /e3-02.*interactiveLab/);
  q.guide.interactiveLab = { title: "Pairs", html: "<button>Pair</button>" };
  check();
  const variant = structuredClone(q);
  grade.sets.push({ key: "e3-03", variantOf: "e3-01", questions: [variant] });
  variant.guide.interactiveLab.html = " ";
  assert.throws(check, /e3-03.*interactiveLab/);
  variant.guide.interactiveLab.html = "<button>Group</button>";
  variant.guide.steps = [];
  assert.throws(check, /legacy/);
  delete variant.guide.steps;
  check();
});
test("stale grades, reordered questions, answer and guide changes all fail", () => {
  for (const edit of [
    (s) => s.rules["e1-daily"].sets.pop(),
    (s) => (s.rules["h2-daily"].sets[0].questions[0].answer = 3),
    (s) => s.rules["e6-daily"].sets[0].questions[0].guide.steps.reverse(),
    (s) => delete s.rules["m2-daily"],
  ]) {
    const { sheet, response } = fixture();
    edit(sheet);
    assert.throws(() => verifyApprovedPrefix(sheet, response));
  }
});
test("foreign, superseded and incomplete approvals cannot be a baseline", () => {
  for (const edit of [
    (r) => (r.buildId = 2),
    (r) => (r.status = "pending"),
    (r) => (r.isLive = false),
    (r) => (r.publishedVersionId = 101),
    (r) => r.config.rules.pop(),
  ]) {
    const { sheet, response } = fixture();
    edit(response.data.review);
    assert.throws(() => verifyApprovedPrefix(sheet, response));
  }
});
test("object key order is immaterial, duplicate appended keys fail", () => {
  const { sheet, response } = fixture();
  const set = sheet.rules["e1-daily"].sets[0];
  sheet.rules["e1-daily"].sets[0] = { questions: set.questions, key: set.key };
  assert.equal(verifyApprovedPrefix(sheet, response).preservedExact, true);
  sheet.rules["e1-daily"].sets.push(set);
  assert.throws(() => verifyApprovedPrefix(sheet, response), /unique/);
});
test("refilling questions cannot silently change budgets, rewards or other rules", () => {
  const { response } = fixture();
  const before = response.data.review.config;
  before.budgets = { userDailyCoins: 100 };
  before.rules.push({ id: "rematch", kind: "event", coins: 2 });
  const config = structuredClone(before);
  config.rules[0].sets.push({ key: "new", questions: [] });
  verifyRewardEconomy(config, response);
  for (const edit of [
    (c) => c.budgets.userDailyCoins++,
    (c) => c.rules.at(-1).coins++,
    (c) => c.rules.pop(),
    (c) => (c.rules[0].xp = 1),
  ]) {
    const changed = structuredClone(config);
    edit(changed);
    assert.throws(
      () => verifyRewardEconomy(changed, response),
      /preserve the approved reward/,
    );
  }
});

test("building a refill preserves approved rematches and their ordinary parents", () => {
  const { sheet, response } = fixture();
  const variant = {
    key: "e1-01-v1",
    variantOf: "e1-01",
    questions: [{ prompt: "Another puzzle", answer: 0 }],
  };
  response.data.review.config.rules[0].sets.push(variant);
  sheet.rules["e1-daily"].sets.push(structuredClone(variant));
  sheet.rules["e1-daily"].sets = serializeMathLabSets(sheet.rules["e1-daily"].sets);
  assert.equal(verifyApprovedPrefix(sheet, response).preservedExact, true);
  assert.equal(Object.hasOwn(sheet.rules["e1-daily"].sets[0], "variantOf"), false);
});

test("new variants retain rematch eligibility as well as ordinary collection membership", () => {
  const { sheet, response } = fixture();
  sheet.rules["e3-daily"].sets.push({
    key: "e3-01-v1",
    variantOf: "e3-01",
    questions: [{ prompt: "A different transfer puzzle", answer: 2 }],
  });
  sheet.rules["e3-daily"].sets = serializeMathLabSets(sheet.rules["e3-daily"].sets);
  const unlinked = sheet.rules["e3-daily"].sets.filter((set) => set.variantOf === undefined);
  const rematches = sheet.rules["e3-daily"].sets.filter((set) => set.variantOf === "e3-01");
  assert.equal(unlinked.length, 1);
  assert.equal(rematches.length, 1);
  assert.equal(verifyApprovedPrefix(sheet, response).rules.find((r) => r.rule === "e3-daily").added, 1);
});
