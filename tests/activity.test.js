// Saving the activity list and watch time without rewriting everything all the time.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { computer } = require("./helper.js");

function timers() {
  const list = [];
  return { list, setTimeout: (f, ms) => { list.push({ f, ms }); return list.length; }, run: async () => { for (const t of list.splice(0)) await t.f(); } };
}

test("a burst of alerts is one save, and nobody's count is lost", async () => {
  const t = timers();
  const a = computer({}, {}, {}, { setTimeout: t.setTimeout });
  await a.settle();
  await a.add("friend");
  t.list.length = 0;
  for (let i = 0; i < 20; i++) await a.say({ type: "hit", login: "friend", channel: "c", text: "m" + i });
  await a.say({ type: "mention", login: "other", channel: "c", text: "hey" });
  const saves = t.list.filter((x) => x.ms <= 2000 && String(x.f).includes("saveActivity"));
  assert.equal(saves.length, 1);
  await saves[0].f();
  assert.equal(a.local.log.length, 21);
  assert.deepEqual(a.local.log.slice(0, 2).map((e) => e.text), ["hey", "m19"]);
  assert.equal(a.local.users[0].hits, 20);
  assert.equal(a.local.users[0].lastSeen.text, "m19");

  // clearing the list also drops what was about to be saved
  await a.say({ type: "hit", login: "friend", channel: "c", text: "late" });
  await a.say({ type: "clearLog" });
  for (const x of t.list.filter((y) => String(y.f).includes("saveActivity"))) await x.f();
  assert.equal(a.local.log.length, 0);
});

test("watch time writes only what changed, and a restart puts it back together", async () => {
  const day = "2026-01-01";
  const old = { v: 1, updated: 1, channels: {
    here: { display: "Here", total: 100, liveTotal: 100, first: 1, last: 5, sessions: 1, days: { [day]: 100 } },
    there: { display: "There", total: 50, liveTotal: 50, first: 1, last: 5, sessions: 1, days: { [day]: 50 } } } };
  const local = { watch: old, watchSessions: [{ c: "there", s: 1, e: 5, live: true }] };
  const a = computer({}, {}, local);
  await a.settle();
  const watch = `watchBeats.set(1, { channel: "here", live: true, display: "", t: Date.now() }); watchLastTick = Date.now() - 5000; watchLastFlush = 0; watchTick();`;
  a.run(watch);
  await a.settle();
  assert.equal(local.watch.channels.here.total, 100); // the big record is left alone...
  assert.deepEqual(Object.keys(local.watchNow.channels), ["here"]); // ...only this channel is written
  assert.equal(local.watchNow.sessions.length, 1);

  const b = computer({}, {}, local); // Firefox restarted
  await b.settle();
  const r = await b.say({ type: "watch:all" });
  assert.ok(r.data.channels.here.total >= 105);
  assert.equal(r.data.channels.there.total, 50);
  assert.equal(r.sessions.length, 2);
  await b.settle();
  assert.ok(local.watch.channels.here.total >= 105); // asking for everything writes it all
  assert.equal(local.watchNow, null);

  const c = computer({}, {}, local);
  await c.settle();
  assert.equal((await c.say({ type: "watch:all" })).sessions.length, 2); // not counted twice
});
