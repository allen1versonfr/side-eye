// The real sync code from background.js, with two computers sharing one pretend Firefox account.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { computer } = require("./helper.js");

async function start(cloud, link) { const c = computer(cloud, link); await c.settle(); await c.sync(); return c; }

test("people and long word lists survive a restart when sync can't take them", async () => {
  const cloud = {};
  const a = await start(cloud);
  const words = Array.from({ length: 1200 }, (_, i) => "word" + i).join("\n");
  await a.add("first");
  await a.set({ filterWords: words, volume: 0.3 });
  await a.add("second");
  await a.restart();
  assert.equal(a.people(), "first,second");
  assert.equal(a.local.settings.filterWords, words);
  assert.equal(a.local.syncState.ok, true);
  assert.deepEqual(a.local.syncState.left, ["filterWords"]);
  assert.equal(cloud.settings.volume, 0.3); // the rest still syncs

  // another computer with its own short list doesn't overwrite the long one
  const b = await start(cloud);
  assert.equal(b.people(), "first,second");
  await b.set({ filterWords: "short" });
  await a.restart();
  assert.equal(a.local.settings.filterWords, words);
});

test("nothing is lost while sync is down, and it all goes through afterwards", async () => {
  const cloud = {};
  const a = await start(cloud);
  await a.add("keep");
  await a.add("drop");
  a.link.down = true;
  await a.add("fresh");
  await a.remove("drop");
  await a.note("keep", "friend");
  await a.set({ sound: false });
  await a.restart();
  assert.equal(a.people(), "fresh,keep");
  assert.equal(a.local.syncState.ok, false);
  a.link.down = false;
  await a.restart();
  assert.equal(a.people(), "fresh,keep");
  assert.equal(a.local.settings.sound, false);
  assert.equal(Object.keys(cloud).filter((k) => k.startsWith("u:")).sort().join(), "u:fresh,u:keep");
  assert.equal(cloud["u:keep"].note, "friend");
});

test("adding, changing and removing on one computer reaches the other", async () => {
  const cloud = {};
  const a = await start(cloud);
  await a.add("one");
  await a.add("two");
  const b = await start(cloud);
  await b.remove("one");
  await b.add("three");
  await b.note("two", "hi");
  await b.set({ volume: 0.2 });
  await a.sync();
  assert.equal(a.people(), "three,two");
  assert.equal(a.local.users.find((u) => u.login === "two").note, "hi");
  assert.equal(a.local.settings.volume, 0.2);
  // both add someone before hearing from each other: neither is lost
  await a.add("four");
  await b.add("five");
  await a.sync();
  await b.sync();
  assert.equal(a.people(), "five,four,three,two");
  assert.equal(b.people(), "five,four,three,two");
});

test("updating from a version without the record: a failed save keeps your people, a good one still removes", async () => {
  for (const ok of [false, true]) {
    const cloud = {};
    const a = await start(cloud);
    await a.add("one");
    await a.add("two");
    delete a.local.syncBase;
    a.local.syncState = { ok };
    delete cloud["u:two"];
    await a.restart();
    assert.equal(a.people(), ok ? "one" : "one,two");
  }
});

test("erasing everything also empties sync", async () => {
  const cloud = {};
  const a = await start(cloud);
  await a.add("one");
  await a.erase();
  assert.equal(Object.keys(cloud).filter((k) => k.startsWith("u:")).length, 0);
  await a.restart();
  assert.equal(a.people(), "");
});
