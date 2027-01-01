import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { plan } from "../lib/channel-codex.js";
import { SourceWindow } from "../lib/channel-source.js";
import { DEFAULT_API_URL } from "../lib/constants.js";

const library = "/build/vendor/twinkle-engine/0.1.5/index.js";
const app = `import {createEngine} from '${library}'; mount({});`;
const source = () => new Map([["/app.js", app]]);
const read = (path, start = 0) => ({ path, start });
const javascript = body => new Response(body, { headers: { "content-type": "text/javascript; charset=utf-8" } });
const accept = { verdict: "accept", finding: "" };
const inspect = { action: "inspect", reads: [read(library), read("/app.js")], searches: ["runScene"] };

async function run(t, execute, saveDraft = assert.fail) {
  const cwd = await fs.mkdtemp(".runner-library-");
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  return plan({
    cwd, task: { buildPrompt: "Check the animation", canPublish: false }, files: source(),
    trace: () => {}, stopped: () => false, saveDraft,
    execute: async ({ input }) => JSON.stringify(execute(JSON.parse(input.split("\n").at(-1)))),
  });
}

test("inspection follows the pinned import, locates late matches and only saves project files", async t => {
  const fetched = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    fetched.push([url, options]);
    return javascript("runScene();" + " ".repeat(60000) + "function runScene(){tick()}");
  });
  let calls = 0, saved;
  await run(t, view => {
    switch (++calls) {
      case 1:
        assert.equal(fetched.length, 0);
        assert.deepEqual(view.readOnlyLibraries, [{ path: library, status: "unread" }]);
        return inspect;
      case 2:
        assert.equal(view.readOnlyLibraries[0].status, "loaded");
        assert.deepEqual(view.files, [["/app.js", app.length]]);
        assert.equal(view.matches[0].matches.length, 2);
        return { action: "inspect", reads: [view.matches[0].matches[1]] };
      case 3:
        assert.ok(view.excerpts.some(e => e.path === library && e.text.includes("tick()")));
        return { action: "edit", reply: "Updated.", edits: [{ path: "/app.js", before: "mount({})", after: "mount({active:true})" }] };
      case 4:
        assert.ok(view.proposal);
        assert.ok(view.excerpts.some(e => e.path === library && e.text.includes("tick()")));
        return accept;
      default: assert.fail();
    }
  }, async draft => { saved = draft; });
  assert.equal(fetched.length, 1);
  const [[url, options]] = fetched;
  assert.equal(url, DEFAULT_API_URL + library);
  assert.equal(options.redirect, "error");
  assert.equal(options.credentials, "omit");
  assert.equal(options.headers, undefined);
  assert.equal(options.body, undefined);
  assert.deepEqual([...saved.keys()], ["/app.js"]);
  assert.match(saved.get("/app.js"), /active:true/);
});

test("a proposed new file cannot shadow a referenced runtime module, even if loading failed", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response("not found", { status: 404 }));
  let calls = 0;
  await assert.rejects(run(t, () => ++calls === 1 ? inspect : {
    action: "edit", edits: [{ path: "." + library, before: "", after: "overwrite" }], reply: "Changed."
  }), /read-only/);
});

test("unreferenced, malformed, external, and model-selected URLs cause no request", async t => {
  const spy = t.mock.method(globalThis, "fetch", async () => assert.fail());
  const paths = ["https://example.org" + library, library + "?x=1", library + "/../index.js",
    library.replace("twinkle-engine", "private"), library.replace("index", "private")];
  const files = new Map([["/main.js", JSON.stringify(paths)]]);
  const window = new SourceWindow(files);
  await window.inspectWithLibraries({ reads: [...paths, library].map(name => read(name)) });
  assert.equal(window.libraries.available.size, 0);
  await new SourceWindow(source(), "https://unrelated.invalid").inspectWithLibraries(inspect);
  assert.equal(spy.mock.calls.length, 0);
});

test("non-source, oversized and failed responses are unavailable and are not retried every round", async t => {
  for (const result of [() => new Response("<html/>"), () => javascript("x".repeat(2 * 1024 * 1024 + 1)),
    () => { throw new Error("private details"); }]) {
    const spy = t.mock.method(globalThis, "fetch", async () => result());
    const window = new SourceWindow(source());
    await window.inspectWithLibraries(inspect);
    await window.inspectWithLibraries(inspect);
    assert.equal(spy.mock.calls.length, 1);
    assert.equal(window.libraries.available.get(library).status, "unavailable");
    assert.deepEqual(window.excerpts.map(e => e.path), ["/app.js"]);
    spy.mock.restore();
  }
});

test("stopping the watcher aborts a pending module read", async t => {
  const controller = new AbortController();
  t.mock.method(globalThis, "fetch", async (_, { signal }) => {
    controller.abort();
    assert.ok(signal.aborted);
    signal.throwIfAborted();
  });
  await assert.rejects(new SourceWindow(source()).inspectWithLibraries(inspect, controller.signal), { name: "AbortError" });
});

test("search preserves project anchors and finds late hits in every loaded bundle", async t => {
  const second = "/build/vendor/three/0.184.0/three.module.min.js";
  const files = new Map(Array.from({ length: 20 }, (_, i) => ["/" + i + ".js", "tick()"]));
  files.set("/app.js", app + "import '" + second + "'");
  const window = new SourceWindow(files);
  t.mock.method(globalThis, "fetch", async () => javascript("tick();".repeat(20000) + "function tick(){late()}"));
  await window.inspectWithLibraries({ reads: [read("/app.js"), read(second), read(library)], searches: ["tick"] });
  for (const name of [library, second]) {
    assert.ok(window.results[0].matches.some(hit => hit.path === name && hit.snippet.includes("late()")));
  }
  await window.inspectWithLibraries({ reads: Array.from({ length: 6 }, (_, i) => read(library, i * 24000)) });
  assert.ok(window.projectExcerpts.some(e => e.text.includes("mount({})")));
  assert.ok(window.libraryExcerpts.reduce((n, e) => n + e.text.length, 0) <= 48000);
});

test("reserved vendor names cannot be created even when absent from the dependency list", async t => {
  await assert.rejects(run(t, () => ({
    action: "edit", edits: [{ path: "/build/vendor/other.js", before: "", after: "shadow" }], reply: "Changed."
  })), /read-only/);
});
