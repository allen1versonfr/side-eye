// The parts of viewermetrics/ that keep it from interfering with the rest of Side Eye.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

const dir = path.join(__dirname, "..", "viewermetrics");
const PAGE = "moz-extension://abc/";

function load(store = {}) {
  let onMessage;
  const browser = {
    runtime: { onMessage: { addListener: (f) => { onMessage = f; } }, getURL: (p) => PAGE + p },
    storage: { local: {
      get: async (k) => (k === null ? { ...store } : Object.fromEntries(k.filter((x) => x in store).map((x) => [x, store[x]]))),
      set: async (o) => { Object.assign(store, o); },
      remove: async (k) => { for (const x of k) delete store[x]; }
    } }
  };
  const ctx = vm.createContext({ browser, console, setTimeout, setInterval, clearInterval, fetch: () => assert.fail("no requests expected") });
  for (const f of ["shared/side-eye.js", "background/timeout-utils.js", "background/api-manager.js", "background/background.js"]) {
    vm.runInContext(fs.readFileSync(path.join(dir, f), "utf8"), ctx, { filename: f });
  }
  return { ctx, store, message: (m, url = PAGE + "ui.html") => new Promise((resolve) => {
    const r = onMessage(m, { url }, resolve);
    if (r === undefined) resolve("ignored");
    else if (r !== true) resolve(r);
  }) };
}

test("Viewer Metrics leaves Side Eye's messages alone and doesn't take orders from websites", async () => {
  const { message } = load();
  assert.equal(await message({ type: "addUsers", names: ["x"] }), "ignored");
  assert.equal(await message({ type: "GET_AUTH_STATUS" }, "https://www.twitch.tv/someone"), "ignored");
  assert.equal((await message({ type: "GET_AUTH_STATUS" })).success, true);
  assert.equal((await message({ type: "GET_TRACKING_DATA", channelName: 'a"){x}' })).success, false);
});

test("clearing Viewer Metrics' storage keeps the watchlist", async () => {
  const { ctx, store } = load({ users: ["me"], settings: {} });
  await vm.runInContext("VMStorage.set({ config: 1, trackingPageLock: 2 })", ctx);
  assert.equal((await vm.runInContext("VMStorage.get('config')", ctx)).config, 1);
  await vm.runInContext("VMStorage.clear()", ctx);
  assert.deepEqual(Object.keys(store), ["users", "settings"]);
});

test("text from strangers can't become HTML", () => {
  const { ctx } = load();
  assert.equal(vm.runInContext(`vmEsc('"><img src=x>')`, ctx), "&#34;&#62;&#60;img src=x&#62;");
});

test("the tracker is gentle unless Full speed is on", () => {
  const { ctx } = load();
  const speed = (c) => vm.runInContext(`(() => { const c = ${JSON.stringify(c)}; vmBackground.applySpeed(c); return [vmBackground.apiManager.maxRequests, vmBackground.apiManager.concurrentUserInfoBatches, c.viewerListConcurrentCallsInitial].join(); })()`, ctx);
  assert.equal(speed({}), "900,10,10");
  assert.equal(speed({ fullSpeed: true, concurrentUserInfoBatches: 10 }), "5000,50,50");
  assert.equal(speed({ fullSpeed: false }), "900,10,10");
});

test("the tracker asks at the intended pace, and refused requests count towards the limit", async () => {
  const { ctx } = load();
  const pace = vm.runInContext("(n) => BackgroundService.prototype.calculateEffectiveIntervalForCount({ config: { autoAdjustRequestInterval: true, requestInterval: 5000 } }, n)", ctx);
  assert.deepEqual([0, 400, 800, 3000, 6000].map(pace), [5000, 5000, 5000, 2000, 1000]);
  ctx.AbortSignal = AbortSignal;
  const opts = [];
  ctx.fetch = async (u, o) => { opts.push(o); return { ok: false, status: 429 }; };
  const api = vm.runInContext("new ApiManager()", ctx);
  await assert.rejects(api.makeRequest("https://gql.twitch.tv/gql", { method: "POST" }));
  assert.equal(api.sentAt.length, 1);
  assert.ok(opts[0].signal, "a request that never gets an answer is given up on");
});
