import assert from "node:assert/strict";
import { test } from "node:test";
import { networkLines, similarAccountLines } from "../lib/admin.js";

const at = 1798695416;
const address = { address: "203.0.x.77", addressId: "ab", actions: 0, sessions: 1, signedUpHere: true, firstAt: at, lastAt: at };

test("nothing recorded never reads as no match", () => {
  assert.match(networkLines({ addresses: [], status: "no_address_recorded" })[0], /NOT CHECKED.*not "no match"/);
  // an older server that never looked at sign-up
  assert.match(networkLines({ addresses: [] })[0], /sign-up was not checked here/);
  assert.match(networkLines({ unavailable: true, addresses: [] })[0], /could not be read/);
  assert.deepEqual(networkLines(undefined), []);
});

test("sign-up address, who shares it, and crowds", () => {
  const [, alone] = networkLines({ status: "checked", addresses: [{ ...address, kind: "only_this_account" }] });
  assert.match(alone, /signed up here · only this account · 0 actions · 1 sign-in\/connection records/);
  const shared = networkLines({ addresses: [{ ...address, kind: "small_network", accounts: [{ userId: 9, username: "kid", age: 12, actions: 3, sessions: 2, firstAt: at, lastAt: at }] }] });
  assert.match(shared[2], /kid \(#9\) · age 12 · member · 3 actions · 2 sign-in/);
  const crowd = networkLines({ addresses: [{ ...address, kind: "shared_network", otherAccountsAtLeast: 40 }] });
  assert.equal(crowd.length, 2);
  assert.match(crowd[1], /shared network: 40\+ other accounts/);
  // an older server sends no session counts
  const old = networkLines({ addresses: [{ address: "1.2.x.4", addressId: "c", actions: 5, kind: "only_this_account", firstAt: at, lastAt: at }] });
  assert.doesNotMatch(old[1], /sign-in|signed up|undefined/);
});

test("similar accounts are labelled weak", () => {
  const lines = similarAccountLines({ weak: true, more: true, accounts: [{ userId: 7, username: "jj", alike: ["same_email_name", "similar_username"], joinedAt: at, lastActive: at }] });
  assert.match(lines[0], /weak clues, not a match\): 1\+/);
  assert.match(lines[1], /jj \(#7\) · same email name, similar username/);
  assert.deepEqual(similarAccountLines(undefined), []);
  assert.match(similarAccountLines({ accounts: [] })[0], /none found/);
});

test("a part that could not be read is said, never shown as nobody", () => {
  const lines = networkLines({ status: "partly_checked", addresses: [{ ...address, kind: "not_read", accounts: [] }] });
  assert.match(lines[0], /PARTLY CHECKED/);
  assert.match(lines[2], /who else used it could not be read/);
  assert.match(networkLines({ status: "partly_checked", addresses: [] })[0], /PARTLY CHECKED/);
});
