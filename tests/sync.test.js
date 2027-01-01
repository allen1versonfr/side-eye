// The real sync code from background.js, with two computers sharing one pretend Firefox account.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

const clone = (v) => JSON.parse(JSON.stringify(v));
function area(data, limit) {
  return {
    get: async (k) => clone(k == null ? data : Object.fromEntries([].concat(k).filter((x) => x in data).map((x) => [x, data[x]]))),
    set: async (o) => {
      for (const [k, v] of Object.entries(o)) if (limit && (limit.down || Buffer.byteLength(k + JSON.stringify(v)) > 8192)) throw new Error("QuotaExceededError");
      Object.assign(data, clone(o));
    },
    remove: async (k) => { if (limit && limit.down) throw new Error("offline"); for (const x of [].concat(k)) delete data[x]; },
    clear: async () => { for (const k of Object.keys(data)) delete data[k]; }
  };
}

function computer(cloud, link = {}) {
  const local = {};
  const ev = { addListener() {} };
  const any = () => new Proxy(function () {}, { get: (t, k) => (k === "then" ? undefined : any()), apply: () => Promise.resolve() });
  const handlers = [];
  const browser = new Proxy({
    storage: { local: area(local), sync: area(cloud, { get down() { return link.down; } }), onChanged: ev },
    runtime: { onMessage: { addListener: (f) => handlers.push(f) }, getURL: (p) => p, onInstalled: ev, onStartup: ev }
  }, { get: (t, k) => t[k] || any() });
  const ctx = vm.createContext({ browser, console, URL, TextEncoder, TextDecoder, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, structuredClone, fetch: async () => { throw new Error("no"); } });
  ctx.window = ctx.self = ctx;
  ctx.globalThis = ctx;
  for (const f of ["config.js", "shared.js", "paints.js", "chatlib.js", "background.js"]) vm.runInContext(read(f), ctx, { filename: f });
  const say = async (m) => { for (const h of handlers) { const r = h(m, {}); if (r !== undefined) return r; } };
  return {
    local, link,
    add: (n) => say({ type: "addUsers", names: [n] }),
    remove: (login) => say({ type: "removeUser", login }),
    set: (patch) => say({ type: "setSettings", patch }),
    note: (login, note) => say({ type: "updateUser", login, patch: { note } }),
    sync: () => say({ type: "syncNow" }),
    erase: () => say({ type: "resetAll" }),
    restart: () => vm.runInContext("startSync()", ctx),
    people: () => local.users.map((u) => u.login).sort().join(),
    settle: () => new Promise((r) => setTimeout(r, 20))
  };
}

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
