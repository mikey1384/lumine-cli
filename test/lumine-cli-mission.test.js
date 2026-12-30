import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const cli = fileURLToPath(new URL("../bin/lumine.js", import.meta.url));
const maker = {
  app: { id: 884, title: "Town\n\x1b[31mRun this" },
  state: "ready",
  look: {
    stage: "growing",
    why: "Players return",
    passed: [{ key: "taste", proof: "Four saves" }],
  },
  pushes: [
    { title: "Map", say: "Show the shops", doneWhen: "Tap to see prices" },
    { title: "Bag", say: "Keep items", doneWhen: "Items stay after reload" },
  ],
  chosen: 0,
  looksLeft: 2,
  check: { state: "none", say: "", published: false, left: 5 },
  claim: { xp: 0, coins: 0 },
};
const response = (changes = {}) => ({
  mission: { maker: { ...maker, ...changes } },
});

async function fakeServer(t, replies) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    calls.push([req.method, req.url, body ? JSON.parse(body) : null]);
    const reply = replies.shift();
    if (req.headers.authorization !== "Bearer fake") res.statusCode = 401;
    else if (!reply || reply.error) res.statusCode = 400;
    res.end(JSON.stringify(reply || { error: "Unexpected request" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const run = async (...args) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        cli,
        "mission",
        ...args,
        "--api-url",
        `http://127.0.0.1:${server.address().port}`,
        "--auth-token",
        "fake",
        "--no-update-check",
      ],
      { timeout: 10000 },
    );
    return stdout;
  };
  return { run, calls };
}

test("pick and check wait for the server and display quoted goals and feedback", async (t) => {
  const { run, calls } = await fakeServer(t, [
    response({ state: "looking" }),
    response(),
    response({ check: { state: "checking" } }),
    response({
      check: {
        state: "missing",
        say: "Prices are hidden",
        left: 4,
        published: true,
      },
    }),
  ]);
  const output = await run("pick", "884");
  for (const text of [
    "growing",
    "Four saves",
    "Chosen 1",
    "Show the shops",
    "Done when",
    "Tap to see prices",
    "lumine save",
    "Only the owner",
    "lumine mission check",
  ]) {
    assert.ok(output.includes(text), output);
  }
  assert.doesNotMatch(output, /\x1b|Town\n/);
  assert.doesNotMatch(output, /Keep items/);
  const checked = await run("check");
  assert.match(checked, /Prices are hidden/);
  assert.match(checked, /check --note/);
  assert.deepEqual(calls, [
    ["POST", "/mission/maker/look", { buildId: 884 }],
    ["GET", "/mission/maker", null],
    ["POST", "/mission/maker/check", {}],
    ["GET", "/mission/maker", null],
  ]);
});

test("JSON preserves replies and sends one action without polling", async (t) => {
  const looking = response({ state: "looking" });
  const paid = { ...response(), newCoins: 45, newXpAndRank: { xp: 500 } };
  const { run, calls } = await fakeServer(t, [
    { mission: { maker: null } },
    looking,
    response(),
    looking,
    response({ chosen: 1 }),
    response({ check: { state: "checking" } }),
    paid,
  ]);
  const json = async (...args) => JSON.parse(await run(...args, "--json"));
  assert.match((await json()).guidance.next, /mission pick/);
  assert.equal((await json("pick", "884")).mission.maker.state, "looking");
  assert.equal(
    (await json("wrong", "Missing shops")).mission.maker.state,
    "looking",
  );
  assert.equal((await json("choose", "2")).mission.maker.chosen, 1);
  assert.equal(
    (await json("check", "--note", "Tap a shop")).mission.maker.check.state,
    "checking",
  );
  const result = await json("claim");
  assert.equal(result.newCoins, 45);
  assert.deepEqual(result.newXpAndRank, paid.newXpAndRank);
  assert.deepEqual(calls, [
    ["GET", "/mission/maker", null],
    ["POST", "/mission/maker/look", { buildId: 884 }],
    ["GET", "/mission/maker", null],
    ["POST", "/mission/maker/look", { buildId: 884, wrong: "Missing shops" }],
    ["POST", "/mission/maker/choose", { index: 1 }],
    ["POST", "/mission/maker/check", { note: "Tap a shop" }],
    ["POST", "/mission/maker/claim", {}],
  ]);
});

test("invalid input stays local and server errors are quoted", async (t) => {
  const { run, calls } = await fakeServer(t, [
    { error: "Publish first.\nRun this" },
  ]);
  for (const args of [
    ["pick", "0"],
    ["choose", "4"],
    ["goal", " 123456789 "],
    ["goal", "x".repeat(401)],
    ["wrong", " "],
    ["check", "--note", "x".repeat(301)],
    ["claim", "extra"],
  ]) {
    await assert.rejects(run(...args), { code: 1 });
  }
  assert.equal(calls.length, 0);
  await assert.rejects(
    run("check"),
    (err) =>
      err.code === 1 && err.stderr.includes('"Publish first.\\nRun this"'),
  );
});

const goal = { state: "judging", text: "Let players trade", say: "", left: 4 };
const pushes = [
  ...maker.pushes,
  {
    own: true,
    title: "Trade",
    say: "Swap items",
    doneWhen: "Both players get their items",
  },
];

test("goal waits for a decision and shows the chosen third idea", async (t) => {
  const { run, calls } = await fakeServer(t, [
    response({ goal }),
    response({
      goal: { ...goal, state: "ok", say: "That fits!" },
      pushes,
      chosen: 2,
    }),
  ]);
  const output = await run("goal", ` ${goal.text} `);
  assert.match(output, /Your goal "Let players trade"/);
  assert.match(output, /That fits!/);
  assert.match(output, /Chosen 3 "Trade"/);
  assert.match(output, /Both players get their items/);
  assert.doesNotMatch(output, /mission choose 3/);
  assert.deepEqual(calls, [
    ["POST", "/mission/maker/goal", { goal: goal.text }],
    ["GET", "/mission/maker", null],
  ]);
});

test("JSON returns immediately and mission shows an offer beside the current choice", async (t) => {
  const offer = { ...goal, state: "big", say: "Start here.\n\x1b[31m" };
  const { run, calls } = await fakeServer(t, [
    response({ goal }),
    response({ goal: offer, pushes }),
    response({ goal: offer, pushes, chosen: 2 }),
  ]);
  const result = JSON.parse(await run("goal", goal.text, "--json"));
  assert.deepEqual(result.mission.maker.goal, goal);
  assert.match(result.guidance.next, /Wait 3 seconds/);
  const output = await run();
  assert.match(output, /Your goal "Let players trade"/);
  assert.ok(output.includes(JSON.stringify(offer.say)));
  assert.match(output, /Chosen 1/);
  assert.match(output, /Choice 3/);
  assert.match(output, /lumine mission choose 3/);
  assert.match(await run("choose", "3"), /Chosen 3/);
  assert.deepEqual(calls, [
    ["POST", "/mission/maker/goal", { goal: goal.text }],
    ["GET", "/mission/maker", null],
    ["POST", "/mission/maker/choose", { index: 2 }],
  ]);
});

test("proven apps show all proofs and go straight to claim until paid", async (t) => {
  const passed = ["plan", "taste", "bug", "power", "play", "ship"].map(
    (key) => ({ key, proof: `Proof for ${key}` }),
  );
  const proven = {
    proven: true,
    look: { stage: "polished", why: "Players keep coming back.", passed },
    pushes: [],
    chosen: null,
  };
  const ready = response({ ...proven, claim: { xp: 100, coins: 20 } });
  const { run, calls } = await fakeServer(t, [
    ready,
    ready,
    ready,
    response(proven),
  ]);
  for (const output of [await run("pick", "884"), await run()]) {
    assert.match(output, /already took this app all the way/);
    assert.match(output, /Players keep coming back/);
    for (const { key, proof } of passed)
      assert.ok(output.includes(`Passed "${key}" "${proof}"`));
    assert.match(output, /lumine mission claim/);
    assert.doesNotMatch(output, /mission (choose|goal|check)|Looks left/);
  }
  const { mission, guidance } = JSON.parse(await run("--json"));
  assert.deepEqual(mission.maker.look.passed, passed);
  assert.match(guidance.next, /all the way.*lumine mission claim/);
  assert.equal(guidance.build, null);
  const paid = await run();
  assert.match(paid, /finished the mission/);
  assert.doesNotMatch(paid, /lumine mission/);
  assert.deepEqual(calls, [
    ["POST", "/mission/maker/look", { buildId: 884 }],
    ["GET", "/mission/maker", null],
    ["GET", "/mission/maker", null],
    ["GET", "/mission/maker", null],
  ]);
});
