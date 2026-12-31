"use strict";
/* Keeps an eye out for the watchlist in the streams you have open, and says when someone turns up or leaves.
 * Chats of up to ~1,000 people: Twitch's own list (rosters in bg-chat.js). Bigger ones, with "Look for my people" on: random
 * lists from Viewer Metrics' API manager, counted by the finder in chatlib.js. Nothing is stored. */

const FIND = { tick: 5000, rounds: 24, perRound: 25, idle: 90000, wait: 10000, again: 10 * 60000, rest: 60000, maxChannels: 2 };
const finders = new Map(); // channel -> { f, on, tabId, t, since, fails, restUntil, busy, asked, here, left, told }

// presence.js calls this every few seconds while a stream is open.
function finderTouch(channel, tabId) {
  if (!CH_RE.test(channel)) return;
  let x = finders.get(channel);
  if (!x) {
    x = { f: L.newFinder(), on: false, tabId, t: 0, since: Date.now(), fails: 0, restUntil: 0, asked: 0, busy: false, here: new Set(), left: new Map(), told: new Map() };
    finders.set(channel, x);
  }
  x.t = Date.now();
  x.tabId = tabId;
}

// Someone is checking a name that may not be on the watchlist.
function finderAsk() {
  for (const x of finders.values()) x.asked = Date.now();
}

vmBackground.apiManager.onViewerList = (channel, logins, total) => {
  const x = finders.get(channel);
  if (x && total && logins.length) L.finderAdd(x.f, logins, total);
};

async function finderSearch(channel, x) {
  const now = Date.now();
  const tracking = vmBackground.trackingSessions.get(channel);
  if (x.busy || now < x.restUntil || (tracking && !tracking.paused)) return; // the tracker's lists come in here too
  x.busy = true;
  try {
    const before = x.f.calls;
    await vmBackground.apiManager.getViewerListParallel(channel, L.finderPace(x.f, FIND.rounds, FIND.perRound));
    x.fails = x.f.calls > before ? 0 : x.fails + 1;
    if (x.fails >= 3) x.restUntil = Date.now() + FIND.rest;
  } finally {
    x.busy = false;
  }
}

async function finderTell(channel, x, users, settings, self) {
  const now = Date.now();
  const { people } = await whosHere(users.map((u) => u.login), channel);
  const news = [];
  for (const u of users) {
    const p = people[u.login];
    if (!p) continue;
    if (p.s === "here" || (p.s === "chatted" && now - p.t < 10 * 60000)) {
      x.left.delete(u.login);
      if (x.here.has(u.login)) continue;
      x.here.add(u.login);
      if (u.login === channel || u.login === self || now - (x.told.get(u.login) || 0) < FIND.again) continue;
      x.told.set(u.login, now);
      news.push(u);
    } else if (p.s === "away" && x.here.delete(u.login)) {
      x.left.set(u.login, now);
      x.told.set(u.login, now); // back within a few minutes isn't news
    }
  }
  if (!news.length || !settings.hereAlert) return;
  const names = news.slice(0, 5).map((u) => u.name).join(", ") + (news.length > 5 ? ` and ${news.length - 5} more` : "");
  const text = `${names} ${news.length > 1 ? "are" : "is"} watching #${channel}`;
  browser.tabs.sendMessage(x.tabId, { type: "toast", text: "👀 " + text }, { frameId: 0 }).catch(() => {});
  const loud = news.find((u) => u.sound !== "none");
  const sound = loud && (loud.sound !== "default" ? loud.sound : settings.soundType);
  if (settings.sound && sound && sound !== "none") playHere(sound, settings.volume);
  if (settings.notifications && news.some((u) => u.notify)) notify(text, "On your watchlist", { tabId: x.tabId, frameId: 0, msgId: null, channel });
}

async function finderTick() {
  const now = Date.now();
  for (const [ch, x] of finders) if (now - x.t > FIND.idle) finders.delete(ch);
  if (!finders.size) return;
  const { settings, users: all } = await load();
  const users = all.filter((u) => u.enabled);
  const self = (await browser.storage.local.get("twitchSelf")).twitchSelf;
  const open = [...finders].sort((a, b) => b[1].t - a[1].t);
  for (const [i, [channel, x]] of open.entries()) {
    const roster = rosters.get(channel);
    const listed = roster && L.rosterWhole(roster, now);
    x.on = settings.enabled && settings.findPeople && i < FIND.maxChannels;
    // give Twitch's own list a moment to arrive before asking for anything
    if (x.on && (users.length || now - x.asked < FIND.idle) && !listed && now - x.since > FIND.wait) finderSearch(channel, x).catch((e) => console.warn("[Side Eye] finder", e));
    if (settings.enabled && users.length) await finderTell(channel, x, users, settings, self);
  }
}

setInterval(() => finderTick().catch((e) => console.warn("[Side Eye] finder", e)), FIND.tick);
