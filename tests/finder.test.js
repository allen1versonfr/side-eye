"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../chatlib.js");

const rnd = (n) => { const s = new Set(); while (s.size < Math.min(100, n)) s.add("u" + Math.floor(Math.random() * n)); return s; };

test("finder: finds someone, notices them leaving, and doesn't rush to say they're not there", () => {
  const f = L.newFinder();
  assert.deepEqual(L.finderFind(f, "bob"), { s: "unknown", t: 0, sure: 0 });
  L.finderAdd(f, ["bob", "al"], 1000, 5);
  assert.equal(L.finderFind(f, "bob").s, "here");
  assert.equal(L.finderFind(f, "cy").s, "unknown");
  for (let i = 0; i < 49; i++) L.finderAdd(f, ["al"], 1000, 6);
  assert.equal(L.finderFind(f, "bob").s, "here"); // 49 misses in a row still happen to people who are there
  for (let i = 0; i < 5; i++) L.finderAdd(f, ["al"], 1000, 7);
  assert.deepEqual([L.finderFind(f, "bob").s, L.finderFind(f, "bob").t], ["away", 5]);
  assert.equal(L.finderFind(f, "cy").s, "away");
});

test("finder: a chat of up to 100 is settled by one call", () => {
  const f = L.newFinder();
  L.finderAdd(f, ["bob"], 40);
  assert.equal(L.finderFind(f, "bob").s, "here");
  assert.equal(L.finderFind(f, "cy").s, "away");
  L.finderAdd(f, ["cy"], 40);
  assert.equal(L.finderFind(f, "bob").s, "away");
});

test("finder: almost never calls someone who is there away", () => {
  const f = L.newFinder();
  const n = 3000;
  for (let i = 0; i < 400; i++) L.finderAdd(f, rnd(n), n);
  let wrong = 0;
  for (let i = 0; i < n; i++) if (L.finderFind(f, "u" + i).s !== "here") wrong++;
  assert.ok(wrong < n * 0.015, `${wrong} of ${n}`);
});

test("finder: works harder in bigger chats, up to a limit", () => {
  const pace = (total) => { const f = L.newFinder(); f.total = total; return L.finderPace(f, 24, 25); };
  assert.deepEqual([0, 50, 1500, 5000, 100000].map(pace), [2, 1, 4, 11, 25]);
});
