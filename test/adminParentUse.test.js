import assert from "node:assert/strict";
import test from "node:test";
import { hagwonParentLines, parentUseLines } from "../lib/admin-families.js";

test("a missing or failed record is never shown as zero visits", () => {
  assert.match(parentUseLines(undefined)[0], /not measured, not zero/);
  assert.match(parentUseLines({ status: "unavailable" })[0], /not checked, not zero/);
  assert.match(parentUseLines({ status: "not_recording" })[0], /nothing recorded yet/);
});

test("each parent: hagwon, came back, what they used, and their child", () => {
  const count = { parents: 1, new7d: 1, withChild: 1, seen7d: 1, cameBack: 1, neverCameBack: 0, notRecorded: 0, usedSomething: 1, childUsedIt: 1 };
  const text = parentUseLines({ status: "ok", recordingSince: 1798450000, hagwon: count, others: { ...count, parents: 0 }, parents: [
    { userId: 7, username: "mom1", joinedAt: 1798450000, hagwon: "says", cameBack: "yes", daysSeen: 2, lastSeenAt: 1798540000, used: ["limits", "pause"], children: 2, childrenActive: 1, childrenActive7d: 1 },
    { userId: 8, username: "dad1", joinedAt: 1798450000, hagwon: "not_known", cameBack: "no", daysSeen: 1, lastSeenAt: 1798450000, used: [], children: 0, stuckAt: "no_child_added" },
  ] }).join("\n");
  assert.match(text, /mom1 .*says hagwon · came back, seen on 2 day\(s\).*used: time limit or bedtime, pause · 1 of 2 children signed in/);
  assert.match(text, /dad1 .*never came back.*used: nothing yet · no child connected · held up:/);
});

test("hagwon students with a parent: counted, or said to be missing", () => {
  assert.match(hagwonParentLines(undefined)[0], /not measured, not zero/);
  assert.match(hagwonParentLines({ status: "unavailable" })[0], /not checked, not zero/);
  assert.match(hagwonParentLines({ status: "ok", students: 36, withParent: 8, new14d: 11, new14dWithParent: 8 })[0], /8 of 36 .*8 of 11/);
});
