"use strict";

const tabStatus = new Map();   // "tabId:frameId" -> latest status from a Twitch page
const lastAlert = new Map();   // login -> time of last sound/notification (cooldown)
const notifTargets = new Map(); // notification id -> { tabId, frameId, msgId, channel }
let unread = 0;
let audioCtx = null;

// All storage writes go through one queue so the UI, Firefox Sync and incoming chat hits never overwrite each other.
let queue = Promise.resolve();
function serial(fn) {
  const run = queue.then(fn);
  queue = run.catch((err) => console.error("[Side Eye]", err));
  return run;
}

function logCap(settings) {
  const n = Number(settings.logLimit);
  return Number.isFinite(n) && n >= 10 ? Math.min(n, 1000) : 200;
}

async function load() {
  const d = await browser.storage.local.get(["settings", "users", "log"]);
  return {
    settings: { ...TCW.DEFAULT_SETTINGS, ...(d.settings || {}) },
    users: (Array.isArray(d.users) ? d.users : []).map((u, i) => TCW.fixUser(u, i)).filter(Boolean),
    log: Array.isArray(d.log) ? d.log : []
  };
}

async function migrate() {
  const d = await browser.storage.local.get(null);
  const settings = { ...TCW.DEFAULT_SETTINGS, ...(d.settings || {}) };
  if (!d.settings) {
    // v1 kept these at the top level
    if (typeof d.sound === "boolean") settings.sound = d.sound;
    if (typeof d.volume === "number") settings.volume = d.volume;
    if (typeof d.cooldown === "number") settings.cooldown = d.cooldown;
  }
  const seen = new Set();
  const users = [];
  (Array.isArray(d.users) ? d.users : []).forEach((u, i) => {
    const f = TCW.fixUser(u, i);
    if (f && !seen.has(f.login)) {
      seen.add(f.login);
      users.push(f);
    }
  });
  await browser.storage.local.set({ settings, users, log: Array.isArray(d.log) ? d.log : [] });
  const legacy = ["sound", "volume", "cooldown"].filter((k) => k in d);
  if (legacy.length) await browser.storage.local.remove(legacy);
}

// ---------- Firefox Sync ----------
// Each person is stored under their own "u:<login>" key (sync items are capped at 8 KB each),
// plus one "settings" key. Local storage stays the working copy; sync mirrors the shareable parts.

const syncArea = browser.storage.sync;
const SYNCABLE_SETTINGS = Object.keys(TCW.DEFAULT_SETTINGS).filter((k) => !TCW.LOCAL_ONLY_SETTINGS.includes(k));

function syncedUser(u) {
  const out = {};
  for (const k of TCW.SYNC_USER_FIELDS) out[k] = u[k];
  return out;
}

function syncedSettings(s) {
  const out = {};
  for (const k of SYNCABLE_SETTINGS) out[k] = s[k];
  return out;
}

function sameFields(a, b, keys) {
  if (!a || !b) return false;
  return keys.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
}

async function setSyncState(state) {
  await browser.storage.local.set({ syncState: { ...state, time: Date.now() } });
}

// What this computer and sync last agreed on: { settings: {key: value}, people: {login: fields} }. Without it, someone
// whose save failed would look exactly like someone removed on another computer.
async function syncBase() {
  const { syncBase: b } = await browser.storage.local.get("syncBase");
  return b && b.settings && b.people ? b : null;
}

const peopleByLogin = (users) => Object.fromEntries(users.map((u) => [u.login, syncedUser(u)]));

// Copy local -> sync, writing only what differs.
async function pushSync() {
  const { settings, users } = await load();
  if (!settings.syncEnabled) return;
  const base = (await syncBase()) || { settings: {}, people: {} };
  const problems = [];
  const attempt = async (job) => { try { await job(); } catch (e) { problems.push(String(e && e.message ? e.message : e)); } };
  const { settings: s, left } = TCWChatLib.syncFit(syncedSettings(settings));
  await attempt(async () => {
    const remote = await syncArea.get(null);
    // people and settings are saved separately, so one failing doesn't take the other with it
    await attempt(async () => {
      const people = peopleByLogin(users);
      const toSet = {};
      for (const [login, rec] of Object.entries(people)) if (!sameFields(remote["u:" + login], rec, TCW.SYNC_USER_FIELDS)) toSet["u:" + login] = rec;
      // someone we never had here was just added on another computer: leave them, the next pull brings them in
      const toRemove = Object.keys(remote).filter((k) => k.startsWith("u:") && !(k.slice(2) in people) && k.slice(2) in base.people);
      if (toRemove.length) await syncArea.remove(toRemove);
      if (Object.keys(toSet).length) await syncArea.set(toSet);
      base.people = people;
    });
    await attempt(async () => {
      if (!sameFields(remote.settings, s, Object.keys(s))) await syncArea.set({ settings: s });
      base.settings = s;
    });
  });
  await browser.storage.local.set({ syncBase: base });
  await setSyncState(problems.length ? { ok: false, error: problems[0] } : { ok: true, people: users.length, left });
}

// Copy sync -> local. union=true keeps local people that sync doesn't have (first sync on a computer).
async function pullSync(union) {
  const { settings, users } = await load();
  if (!settings.syncEnabled) return;
  let remote;
  try {
    remote = await syncArea.get(null);
  } catch (e) {
    await setSyncState({ ok: false, error: String(e && e.message ? e.message : e) });
    return;
  }

  const here = { settings: syncedSettings(settings), people: peopleByLogin(users) };
  const there = { settings: {}, people: {} };
  if (remote.settings && typeof remote.settings === "object") {
    for (const k of SYNCABLE_SETTINGS) if (typeof remote.settings[k] === typeof TCW.DEFAULT_SETTINGS[k]) there.settings[k] = remote.settings[k];
  }
  const byLogin = new Map(users.map((u) => [u.login, u]));
  Object.keys(remote).filter((k) => k.startsWith("u:")).forEach((k, i) => {
    const f = TCW.fixUser({ ...remote[k], login: k.slice(2) }, i);
    if (!f) return;
    if (typeof remote[k]?.vip !== "boolean" && byLogin.has(f.login)) f.vip = byLogin.get(f.login).vip; // saved before VIP existed
    there.people[f.login] = syncedUser(f);
  });

  // The first time after updating there's no record yet. If the last save failed, what's here is newer; otherwise sync is.
  let base = union ? null : await syncBase();
  if (!base) {
    const { syncState } = await browser.storage.local.get("syncState");
    const failed = !union && syncState && syncState.ok === false;
    base = { settings: failed ? there.settings : here.settings, people: {} };
    for (const [login, rec] of Object.entries(here.people)) {
      if (login in there.people) base.people[login] = failed ? there.people[login] : rec;
      else if (!union && !failed) base.people[login] = rec; // removed on another computer
    }
  }

  // a setting sync doesn't have (too long, or from a newer version) is never a reason to change it here
  // ...and one we never agreed on (our own list was too long to send) only gives way if it's still untouched here
  const nextSettings = { ...settings, ...TCWChatLib.syncMerge(here.settings, { ...here.settings, ...there.settings }, { ...TCW.DEFAULT_SETTINGS, ...base.settings }) };
  const people = TCWChatLib.syncMerge(here.people, there.people, base.people);
  const next = users.filter((u) => u.login in people).map((u) => ({ ...u, ...people[u.login] }));
  const added = Object.keys(people).filter((l) => !byLogin.has(l)).map((login, i) => TCW.fixUser({ ...people[login], login }, i)).filter(Boolean);
  next.push(...added.sort((a, b) => a.added - b.added));

  const patch = { syncBase: { settings: { ...base.settings, ...there.settings }, people: there.people } };
  if (JSON.stringify(next) !== JSON.stringify(users)) patch.users = next;
  if (JSON.stringify(nextSettings) !== JSON.stringify(settings)) patch.settings = nextSettings;
  await browser.storage.local.set(patch);
  await setSyncState({ ok: true, people: next.length });
}

async function startSync() {
  const { settings } = await load();
  if (!settings.syncEnabled) return;
  const { syncJoined } = await browser.storage.local.get("syncJoined");
  await pullSync(!syncJoined);
  await browser.storage.local.set({ syncJoined: true });
  await pushSync();
}

browser.storage.onChanged.addListener((changes, area) => {
  if (area === "sync") serial(() => pullSync(false));
});

// ---------- watchlist edits ----------

async function addUsers(names) {
  const { users } = await load();
  const added = [];
  const existing = [];
  for (const raw of names || []) {
    const login = TCW.normalize(raw);
    if (!login) continue;
    if (users.some((u) => u.login === login)) {
      existing.push(String(raw).trim());
      continue;
    }
    const user = TCW.newUser(raw, users);
    users.push(user);
    added.push(user.name);
  }
  if (added.length) {
    await browser.storage.local.set({ users });
    await pushSync();
  }
  return { added, existing };
}

const EDITABLE = ["name", "color", "enabled", "vip", "sound", "notify", "note", "hits", "lastSeen"];

async function updateUser(login, patch) {
  const { users } = await load();
  const u = users.find((x) => x.login === login);
  if (!u) return false;
  for (const k of EDITABLE) if (patch && k in patch) u[k] = patch[k];
  users[users.indexOf(u)] = TCW.fixUser(u);
  await browser.storage.local.set({ users });
  if (patch && TCW.SYNC_USER_FIELDS.some((k) => k in patch)) await pushSync();
  return true;
}

async function removeUser(login) {
  const { users } = await load();
  await browser.storage.local.set({ users: users.filter((u) => u.login !== login) });
  lastAlert.delete(login);
  await pushSync();
}

async function setSettings(patch) {
  const { settings } = await load();
  const next = { ...settings };
  for (const k of Object.keys(TCW.DEFAULT_SETTINGS)) if (patch && k in patch) next[k] = patch[k];
  await browser.storage.local.set({ settings: next });
  if (!next.enabled) setBadge();
  if (patch && ("paintServer" in patch || "paintsOthers" in patch)) {
    paintCache.clear();
    paintBackoffUntil = 0;
    paintFails = 0;
  }
  if (patch && "syncEnabled" in patch) {
    if (next.syncEnabled && !settings.syncEnabled) {
      // turning sync back on: merge with what's in sync instead of overwriting it
      await browser.storage.local.set({ syncJoined: false });
      await startSync();
    } else if (!next.syncEnabled) {
      await setSyncState({ ok: true, off: true });
    }
  } else if (patch && SYNCABLE_SETTINGS.some((k) => k in patch)) {
    await pushSync();
  }
}

async function importData(data) {
  if (!data || typeof data !== "object" || !Array.isArray(data.users)) throw new Error("Not a Side Eye backup file.");
  const { log, settings: current } = await load();
  const seen = new Set();
  const users = [];
  data.users.forEach((u, i) => {
    const f = TCW.fixUser(u, i);
    if (f && !seen.has(f.login)) {
      seen.add(f.login);
      users.push(f);
    }
  });
  const settings = { ...TCW.DEFAULT_SETTINGS, syncEnabled: current.syncEnabled };
  if (data.settings && typeof data.settings === "object") {
    for (const k of SYNCABLE_SETTINGS.concat("debug")) {
      if (typeof data.settings[k] === typeof TCW.DEFAULT_SETTINGS[k]) settings[k] = data.settings[k];
    }
  }
  await browser.storage.local.set({ settings, users, log });
  await pushSync();
  return { users: users.length };
}

// ---------- alerts ----------

async function playHere(type, volume) {
  try {
    if (!audioCtx) audioCtx = new AudioContext();
    if (audioCtx.state !== "running") {
      await Promise.race([audioCtx.resume(), new Promise((r) => setTimeout(r, 300))]);
    }
    if (audioCtx.state !== "running") return false;
    TCW.playSound(audioCtx, type, volume);
    return true;
  } catch (e) {
    return false;
  }
}

// ---------- read aloud ----------
// Highlighted messages (and optionally watchlist messages and mentions) are spoken with the computer's voices.
// "Only when Firefox isn't in focus" uses Firefox's own focus events: no window focused = you're in another app.

let firefoxFocused = true;
browser.windows.getLastFocused().then((w) => { firefoxFocused = !!(w && w.focused); }).catch(() => {});
browser.windows.onFocusChanged.addListener((id) => { firefoxFocused = id !== browser.windows.WINDOW_ID_NONE; });

const spokenRecently = new Map(); // message -> time, so the same message isn't read twice
let lastSpokenChannel = "";

// msg: the alert from the page ({ hidden, plain } come from content.js speechInfo)
function speak(settings, display, channel, text, msg = {}) {
  if (!settings.ttsOn || !window.speechSynthesis) return;
  // "unfocused": you're in another app · "hidden": ...or the Twitch tab is out of view · "always"
  const away = !firefoxFocused || (settings.ttsWhen === "hidden" && msg.hidden === true);
  if (settings.ttsWhen !== "always" && !away) return;
  const words = String(settings.ttsEmotes ? text : typeof msg.plain === "string" ? msg.plain : text).trim();
  if (!words) return; // nothing but emotes
  const now = Date.now();
  const key = String(display).toLowerCase() + "|" + words.toLowerCase();
  if (now - (spokenRecently.get(key) || 0) < 60000) return;
  spokenRecently.set(key, now);
  if (spokenRecently.size > 300) for (const [k, t] of spokenRecently) if (now - t > 60000) spokenRecently.delete(k);
  const synth = window.speechSynthesis;
  // a busy chat shouldn't build a backlog: if one is already waiting, skip to the newest
  if (synth.pending) synth.cancel();
  // say the channel only when it changes, so one channel's messages aren't all prefixed with its name
  const sayChannel = channel && channel !== lastSpokenChannel ? channel : "";
  lastSpokenChannel = channel || lastSpokenChannel;
  const u = new SpeechSynthesisUtterance(TCWChatLib.ttsText(display, sayChannel, words, { names: settings.ttsNames !== false }));
  const voice = settings.ttsVoice && synth.getVoices().find((v) => v.name === settings.ttsVoice);
  if (voice) u.voice = voice;
  u.rate = Math.max(0.5, Math.min(2, Number(settings.ttsRate) || 1));
  u.volume = Math.max(0, Math.min(1, Number(settings.ttsVolume) || 1));
  synth.speak(u);
}

function notify(title, message, target) {
  const id = "tcw-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7);
  if (target) notifTargets.set(id, target);
  browser.notifications
    .create(id, {
      type: "basic",
      iconUrl: browser.runtime.getURL("icons/icon-96.png"),
      title,
      message: message || " "
    })
    .catch((e) => console.warn("[Side Eye] notification failed", e));
}

function setBadge() {
  browser.browserAction.setBadgeText({ text: unread > 0 ? String(Math.min(unread, 999)) : "" });
}

// The activity list is saved at most every 2 seconds, however many alerts come in: each save writes the whole list.
// The first one after a quiet moment is saved right away.
const LOG_EVERY = 2000;
let logWaiting = [];          // newest last
let hitsWaiting = new Map();  // login -> { n, lastSeen }
let logTimer = 0;
let logSaved = 0;

function addActivity(entry, lastSeen) {
  logWaiting.push(entry);
  if (lastSeen) hitsWaiting.set(entry.login, { n: ((hitsWaiting.get(entry.login) || {}).n || 0) + 1, lastSeen });
  if (!logTimer) logTimer = setTimeout(() => serial(saveActivity), Math.max(0, logSaved + LOG_EVERY - Date.now()));
}

async function saveActivity() {
  logTimer = 0;
  if (!logWaiting.length) return;
  logSaved = Date.now();
  const entries = logWaiting.reverse();
  const hits = hitsWaiting;
  forgetActivity();
  const { settings, users, log } = await load();
  const patch = { log: [...entries, ...log].slice(0, logCap(settings)) };
  if (hits.size) {
    for (const u of users) {
      const h = hits.get(u.login);
      if (h) { u.hits = (u.hits || 0) + h.n; u.lastSeen = h.lastSeen; }
    }
    patch.users = users;
  }
  await browser.storage.local.set(patch);
}

function forgetActivity() {
  logWaiting = [];
  hitsWaiting = new Map();
}

async function onHit(msg, sender) {
  const { settings, users } = await load();
  if (!settings.enabled) return {};
  const user = users.find((u) => u.login === msg.login);
  if (!user || !user.enabled) return {};

  const now = Date.now();
  const text = String(msg.text || "").slice(0, 300);
  const channel = String(msg.channel || "");
  const display = String(msg.display || user.name);
  const target = {
    tabId: sender.tab ? sender.tab.id : null,
    frameId: sender.frameId || 0,
    msgId: msg.msgId ? String(msg.msgId) : null,
    channel
  };

  addActivity({ login: user.login, display, channel, text, time: now, color: user.color, ...target }, { time: now, channel, text });

  unread++;
  setBadge();

  if (now - (lastAlert.get(user.login) || 0) < settings.cooldown * 1000) return {};
  lastAlert.set(user.login, now);

  const result = {};
  const soundType = user.sound !== "default" ? user.sound : settings.soundType;
  if (settings.sound && soundType !== "none") {
    const ok = await playHere(soundType, settings.volume);
    if (!ok) result.localSound = { type: soundType, volume: settings.volume };
  }
  if (settings.notifications && user.notify) {
    notify(channel ? `${display} in #${channel}` : display, text || "sent a message", target);
  }
  if (settings.ttsWatch) speak(settings, display, channel, text, msg);
  return result;
}

// ---------- mentions & replies to you ----------

let lastMentionSound = 0;

async function onMention(msg, sender) {
  const { settings } = await load();
  if (!settings.enabled || !settings.mentionAlert) return {};
  const kind = msg.kind === "reply" ? "reply" : "mention";
  const login = TCW.normalize(msg.login);
  if (!/^[a-z0-9_]{1,25}$/.test(login)) return {};
  const now = Date.now();
  const text = String(msg.text || "").slice(0, 300);
  const channel = String(msg.channel || "");
  const display = String(msg.display || login).slice(0, 40);
  const target = {
    tabId: sender.tab ? sender.tab.id : null,
    frameId: sender.frameId || 0,
    msgId: msg.msgId ? String(msg.msgId) : null,
    channel
  };
  addActivity({ kind, login, display, channel, text, time: now, color: "#ff5f5f", ...target });
  unread++;
  setBadge();

  const result = {};
  if (now - lastMentionSound >= 1500) { // a burst of pings plays one sound
    lastMentionSound = now;
    if (settings.sound && settings.mentionSound !== "none") {
      const ok = await playHere(settings.mentionSound, settings.volume);
      if (!ok) result.localSound = { type: settings.mentionSound, volume: settings.volume };
    }
    if (settings.mentionNotify) {
      const where = channel ? ` in #${channel}` : "";
      notify(kind === "reply" ? `${display} replied to you${where}` : `${display} mentioned you${where}`, text || " ", target);
    }
  }
  if (settings.ttsMentions) speak(settings, display, channel, text, msg);
  return result;
}

// ---------- jump to a message ----------

async function jumpTo(target) {
  if (!target) return { ok: false };
  if (target.tabId != null) {
    let tab = null;
    try { tab = await browser.tabs.get(target.tabId); } catch (e) { /* closed */ }
    if (tab && /^https?:\/\/([a-z0-9-]+\.)?twitch\.tv\//i.test(tab.url || "")) {
      await browser.tabs.update(tab.id, { active: true });
      await browser.windows.update(tab.windowId, { focused: true }).catch(() => {});
      let ok = false;
      try {
        ok = await browser.tabs.sendMessage(tab.id, { type: "jump", msgId: target.msgId, channel: target.channel }, { frameId: target.frameId || 0 });
      } catch (e) { /* page reloaded */ }
      if (!ok) browser.tabs.sendMessage(tab.id, { type: "toast", text: "That message has scrolled out of chat" }).catch(() => {});
      return { ok: !!ok, focused: true };
    }
  }
  if (target.channel) {
    await browser.tabs.create({ url: "https://www.twitch.tv/" + encodeURIComponent(target.channel) });
    return { ok: false, opened: true };
  }
  return { ok: false };
}

// ---------- nametag paints ----------
// Library, active paint and hidden list live in storage.local. Other people's published paints are
// looked up from the paint server in batches (never per message) and cached here for every tab.

const PAINT_LOGIN_RE = /^[a-z0-9_]{1,25}$/;
const PAINT_HIT_TTL = 15 * 60 * 1000;
const PAINT_MISS_TTL = 30 * 60 * 1000;
const PAINT_ERR_TTL = 2 * 60 * 1000;
const PAINT_CACHE_MAX = 5000;
const paintCache = new Map(); // login -> { paint|null, exp }
const paintInflight = new Map(); // login -> Promise
let paintChain = Promise.resolve();
let paintLastFetch = 0;
let paintFails = 0;
let paintBackoffUntil = 0;
let paintFetchCount = 0;

function paintConfig(settings) {
  const cfg = typeof TCW_CONFIG !== "undefined" ? TCW_CONFIG : {};
  let server = String(settings.paintServer || cfg.paintServer || "").trim().replace(/\/+$/, "");
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?(\/[\w./-]*)?$/i.test(server) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(server)) server = "";
  let clientId = String(settings.twitchClientId || cfg.twitchClientId || "").trim();
  if (!/^[a-z0-9]{10,64}$/i.test(clientId)) clientId = "";
  let redirectUrl = "";
  try { redirectUrl = browser.identity.getRedirectURL(); } catch (e) { /* identity unavailable */ }
  return { server, clientId, redirectUrl, canPublish: !!(server && clientId) };
}

function setPaintCache(login, paint, ttl) {
  paintCache.delete(login);
  paintCache.set(login, { paint: paint || null, exp: Date.now() + ttl });
  if (paintCache.size > PAINT_CACHE_MAX) paintCache.delete(paintCache.keys().next().value);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchPaintBatch(server, logins) {
  const wait = paintLastFetch + 1000 - Date.now(); // at most one request per second
  if (wait > 0) await sleep(wait);
  paintLastFetch = Date.now();
  paintFetchCount++;
  const r = await fetch(server + "/v1/paints?logins=" + logins.map(encodeURIComponent).join(","), {
    credentials: "omit",
    referrerPolicy: "no-referrer"
  });
  if (!r.ok) throw new Error("paint server " + r.status);
  const data = await r.json();
  const paints = data && typeof data.paints === "object" && data.paints ? data.paints : {};
  for (const l of logins) {
    const rec = Object.prototype.hasOwnProperty.call(paints, l) ? paints[l] : null;
    const p = rec ? TCWPaint.sanitize(rec.paint) : null;
    setPaintCache(l, p, p ? PAINT_HIT_TTL : PAINT_MISS_TTL);
  }
  paintFails = 0;
}

async function lookupPaints(logins) {
  const { settings } = await load();
  const cfg = paintConfig(settings);
  const list = [...new Set((logins || []).map((l) => String(l).toLowerCase()))].filter((l) => PAINT_LOGIN_RE.test(l)).slice(0, 300);
  const out = {};
  const need = [];
  const now = Date.now();
  for (const l of list) {
    const c = paintCache.get(l);
    if (c && c.exp > now) out[l] = c.paint;
    else need.push(l);
  }
  if (!need.length || !settings.paintsOn || !settings.paintsOthers || !cfg.server || now < paintBackoffUntil) return out;

  const missing = need.filter((l) => !paintInflight.has(l));
  for (let i = 0; i < missing.length; i += 100) {
    const batch = missing.slice(i, i + 100);
    const job = (paintChain = paintChain.then(() => fetchPaintBatch(cfg.server, batch)).catch(() => {
      paintFails++;
      paintBackoffUntil = Date.now() + Math.min(10 * 60 * 1000, 15000 * 2 ** (paintFails - 1));
      batch.forEach((l) => setPaintCache(l, null, PAINT_ERR_TTL));
    }));
    batch.forEach((l) => paintInflight.set(l, job));
    job.finally(() => batch.forEach((l) => paintInflight.delete(l)));
  }
  await Promise.all([...new Set(need.map((l) => paintInflight.get(l)).filter(Boolean))]);
  for (const l of need) {
    const c = paintCache.get(l);
    out[l] = c ? c.paint : null;
  }
  return out;
}

async function loadPaintState() {
  const d = await browser.storage.local.get(["paintLib", "paintMe", "paintHidden", "paintRecent"]);
  return {
    lib: (Array.isArray(d.paintLib) ? d.paintLib : []).map(TCWPaint.sanitizeEntry).filter(Boolean),
    me: d.paintMe && typeof d.paintMe === "object" ? d.paintMe : { activeId: null, login: "", userId: "", published: null },
    hidden: Array.isArray(d.paintHidden) ? d.paintHidden.filter((l) => PAINT_LOGIN_RE.test(l)) : [],
    recent: Array.isArray(d.paintRecent) ? d.paintRecent.map(TCWPaint.hex).filter(Boolean) : []
  };
}

function findPaint(lib, id) {
  return lib.find((p) => p.id === id) || TCWPaint.PRESETS.find((p) => p.id === id) || null;
}

async function savePaintEntry(entry) {
  const clean = TCWPaint.sanitizeEntry({ ...entry, updated: Date.now() });
  if (!clean) throw new Error("That paint isn't valid.");
  if (clean.id.startsWith("preset-")) clean.id = TCWPaint.newId(); // presets are read-only; save a copy
  const st = await loadPaintState();
  const i = st.lib.findIndex((p) => p.id === clean.id);
  if (i >= 0) st.lib[i] = clean;
  else st.lib.unshift(clean);
  if (st.lib.length > 200) throw new Error("You can keep up to 200 paints.");
  const recent = [...new Set(clean.colors.map((c) => c.c).concat(st.recent))].slice(0, 12);
  await browser.storage.local.set({ paintLib: st.lib, paintRecent: recent });
  return clean;
}

async function deletePaintEntry(id) {
  const st = await loadPaintState();
  const lib = st.lib.filter((p) => p.id !== id);
  const patch = { paintLib: lib };
  if (st.me.activeId === id) patch.paintMe = { ...st.me, activeId: null };
  await browser.storage.local.set(patch);
}

async function setActivePaint(id) {
  const st = await loadPaintState();
  if (id && !findPaint(st.lib, id)) throw new Error("That paint doesn't exist any more.");
  await browser.storage.local.set({ paintMe: { ...st.me, activeId: id || null } });
}

async function importPaints(data) {
  if (!data || typeof data !== "object" || !Array.isArray(data.paints)) throw new Error("Not a paint export file.");
  const st = await loadPaintState();
  let added = 0;
  for (const raw of data.paints.slice(0, 200)) {
    const e = TCWPaint.sanitizeEntry({ ...raw, id: undefined }); // always new ids, never overwrite
    if (!e) continue;
    st.lib.push(e);
    added++;
  }
  if (st.lib.length > 200) st.lib.length = 200;
  await browser.storage.local.set({ paintLib: st.lib });
  return { added, skipped: data.paints.length - added };
}

async function twitchSignIn(cfg) {
  if (!cfg.clientId) throw new Error("Sharing isn't set up in this version yet.");
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const state = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  const url = new URL("https://id.twitch.tv/oauth2/authorize");
  url.search = new URLSearchParams({
    response_type: "token",
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUrl,
    scope: "",
    state
  }).toString();
  let result;
  try {
    result = await browser.identity.launchWebAuthFlow({ url: url.href, interactive: true });
  } catch (e) {
    throw new Error("Twitch sign-in was closed before it finished.");
  }
  const frag = new URLSearchParams(new URL(result).hash.slice(1));
  if (frag.get("error")) throw new Error(frag.get("error_description") || "Twitch sign-in was cancelled.");
  if (frag.get("state") !== state) throw new Error("Twitch sign-in didn't match. Try again.");
  const token = frag.get("access_token");
  if (!token) throw new Error("Twitch didn't return a sign-in.");
  return token;
}

async function paintServerCall(cfg, method, body) {
  const token = await twitchSignIn(cfg);
  let r;
  try {
    r = await fetch(cfg.server + "/v1/me/paint", {
      method,
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      credentials: "omit",
      referrerPolicy: "no-referrer"
    });
  } catch (e) {
    throw new Error("Couldn't reach the paint server. Check your connection and try again.");
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(typeof data.error === "string" ? data.error.slice(0, 200) : `Paint server error (${r.status}).`);
  return data;
}

async function setPaintMe(patch) {
  const st = await loadPaintState();
  const me = { ...st.me, ...patch };
  await browser.storage.local.set({ paintMe: me });
  return me;
}

async function publishPaint() {
  const { settings } = await load();
  const cfg = paintConfig(settings);
  if (!cfg.canPublish) throw new Error("Sharing isn't set up in this version yet.");
  const st = await loadPaintState();
  const entry = findPaint(st.lib, st.me.activeId);
  if (!entry) throw new Error("Choose a paint to use first.");
  const paint = TCWPaint.sanitize(entry);
  await setPaintMe({ busy: true, lastError: "" });
  try {
    const data = await paintServerCall(cfg, "PUT", { paint });
    const saved = TCWPaint.sanitize(data.paint) || paint;
    setPaintCache(String(data.login), saved, PAINT_HIT_TTL);
    return await setPaintMe({
      busy: false, login: String(data.login), userId: String(data.user_id),
      published: { key: TCWPaint.key(saved), at: data.updated, name: entry.name }
    });
  } catch (e) {
    await setPaintMe({ busy: false, lastError: e.message });
    throw e;
  }
}

async function unpublishPaint() {
  const { settings } = await load();
  const cfg = paintConfig(settings);
  if (!cfg.canPublish) throw new Error("Sharing isn't set up in this version yet.");
  await setPaintMe({ busy: true, lastError: "" });
  try {
    const data = await paintServerCall(cfg, "DELETE");
    setPaintCache(String(data.login), null, PAINT_MISS_TTL);
    return await setPaintMe({ busy: false, login: String(data.login), userId: String(data.user_id), published: null });
  } catch (e) {
    await setPaintMe({ busy: false, lastError: e.message });
    throw e;
  }
}

async function hidePaint(login, hidden) {
  login = String(login || "").toLowerCase();
  if (!PAINT_LOGIN_RE.test(login)) return;
  const st = await loadPaintState();
  const set = new Set(st.hidden);
  if (hidden) set.add(login);
  else set.delete(login);
  await browser.storage.local.set({ paintHidden: [...set].slice(0, 2000) });
}

// ---------- watch time ----------
// Twitch tabs report "I'm playing channel X" every few seconds. The clock runs here, once per
// channel, so two tabs on the same stream never count double, and a sleeping computer doesn't
// add hours (each tick adds at most a few seconds).
//
// Stored only in storage.local (never synced), in a format meant to last:
//   watch = { v: 1, updated, channels: { login: { display, total, liveTotal, first, last, sessions,
//             days: { "YYYY-MM-DD": seconds } } } }
//   watchSessions = [ { c: login, s: startMs, e: endMs, live: bool } ]   (newest last, capped)
//   watchNow = { channels, sessions }   only what changed since those two were last written. They grow with the years, so
//             they're written every 10 minutes and this small one every 30 seconds; loading puts them together.

const WT = Object.assign({ tick: 5000, beatTTL: 15000, maxStep: 15000, flushEvery: 30000, fullEvery: 600000, sessionGap: 120000, maxSessions: 5000 },
  typeof globalThis.TCW_WATCH_TUNING === "object" ? globalThis.TCW_WATCH_TUNING : {});
const WATCH_LOGIN_RE = /^[a-z0-9_]{1,25}$/;
const watchBeats = new Map(); // tabId -> { channel, live, display, t }
const watchOpen = new Map();  // channel -> current session object (also inside watchSessions)
let watchData = null;
let watchSessions = null;
let watchDirty = false;
let watchLastTick = Date.now();
let watchLastFlush = Date.now();
let watchLastFull = Date.now();
let watchChanged = new Set();         // channels since the last full write
let watchChangedSessions = new Set(); // sessions since then

function emptyWatch() {
  return { v: 1, updated: 0, channels: {} };
}

async function loadWatch() {
  const d = await browser.storage.local.get(["watch", "watchSessions", "watchNow"]);
  watchData = d.watch && typeof d.watch === "object" && d.watch.channels ? d.watch : emptyWatch();
  watchSessions = Array.isArray(d.watchSessions) ? d.watchSessions : [];
  const late = d.watchNow;
  if (!late || !late.channels || !Array.isArray(late.sessions)) return;
  for (const [ch, c] of Object.entries(late.channels)) {
    const cur = watchData.channels[ch];
    if (!cur || c.last >= cur.last) watchData.channels[ch] = c;
    watchChanged.add(ch);
  }
  for (const s of late.sessions) {
    const cur = watchSessions.find((x) => x.c === s.c && x.s === s.s);
    if (cur) Object.assign(cur, s);
    else watchSessions.push(s);
    watchChangedSessions.add(cur || s);
  }
  watchDirty = true;
}

// Writes everything, and empties the small record.
function saveWatch() {
  watchDirty = false;
  watchLastFlush = watchLastFull = Date.now();
  watchChanged = new Set();
  watchChangedSessions = new Set();
  return browser.storage.local.set({ watch: watchData, watchSessions, watchNow: null });
}

function watchTick() {
  const now = Date.now();
  const step = Math.min(now - watchLastTick, WT.maxStep);
  watchLastTick = now;
  if (!watchData) return;
  const active = new Map();
  for (const [tabId, b] of watchBeats) {
    if (now - b.t > WT.beatTTL) watchBeats.delete(tabId);
    else if (!active.has(b.channel) || b.live) active.set(b.channel, b);
  }
  for (const [ch, s] of watchOpen) if (!active.has(ch) && now - s.e > WT.sessionGap) watchOpen.delete(ch);
  if (!active.size || step <= 0) return maybeFlushWatch(now);

  const secs = step / 1000;
  const day = TCW.dayKey(now);
  for (const [ch, b] of active) {
    const c = watchData.channels[ch] || (watchData.channels[ch] = { display: ch, total: 0, liveTotal: 0, first: now, last: now, sessions: 0, days: {} });
    c.total = Math.round((c.total + secs) * 10) / 10;
    if (b.live) c.liveTotal = Math.round((c.liveTotal + secs) * 10) / 10;
    c.days[day] = Math.round(((c.days[day] || 0) + secs) * 10) / 10;
    c.last = now;
    if (b.display) c.display = b.display;
    let s = watchOpen.get(ch);
    if (!s || now - s.e > WT.sessionGap) {
      s = { c: ch, s: now - step, e: now, live: !!b.live };
      watchSessions.push(s);
      if (watchSessions.length > WT.maxSessions) watchSessions.splice(0, watchSessions.length - WT.maxSessions);
      watchOpen.set(ch, s);
      c.sessions = (c.sessions || 0) + 1;
    } else {
      s.e = now;
      if (b.live) s.live = true;
    }
    watchChanged.add(ch);
    watchChangedSessions.add(s);
  }
  watchData.updated = now;
  watchDirty = true;
  maybeFlushWatch(now);
}

function maybeFlushWatch(now, force) {
  if (!watchDirty || (!force && now - watchLastFlush < WT.flushEvery)) return Promise.resolve();
  if (force || now - watchLastFull >= WT.fullEvery) return serial(saveWatch);
  watchLastFlush = now;
  watchDirty = false;
  const channels = Object.fromEntries([...watchChanged].map((ch) => [ch, watchData.channels[ch]]));
  return serial(() => browser.storage.local.set({ watchNow: { channels, sessions: [...watchChangedSessions] } }));
}

function watchFor(channel) {
  const c = watchData && watchData.channels[channel];
  if (!c) return { total: 0, today: 0 };
  return { total: c.total, today: c.days[TCW.dayKey()] || 0, liveTotal: c.liveTotal, first: c.first, last: c.last, sessions: c.sessions, display: c.display };
}

setInterval(watchTick, WT.tick);
browser.tabs.onRemoved.addListener((tabId) => watchBeats.delete(tabId));

// Wraps a promise so errors reach the UI as { error } instead of a rejected message.
const safe = (p) => p.then((v) => ({ ok: true, value: v }), (e) => ({ ok: false, error: e && e.message ? e.message : String(e) }));

// ---------- status of open Twitch tabs ----------

function statusList() {
  const now = Date.now();
  const out = [];
  for (const [k, s] of tabStatus) {
    if (now - s.updated > 15000) tabStatus.delete(k);
    else out.push(s);
  }
  const byTab = new Map();
  for (const s of out) {
    const cur = byTab.get(s.tabId);
    if (!cur || s.linesSeen > cur.linesSeen) byTab.set(s.tabId, s);
  }
  return [...byTab.values()].sort((a, b) => b.linesSeen - a.linesSeen);
}

// ---------- messaging ----------

browser.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || typeof msg !== "object") return;
  switch (msg.type) {
    case "hit":
      return onHit(msg, sender); // not in the storage queue: a sound that has to wait shouldn't hold up saving
    case "mention":
      return onMention(msg, sender);
    case "addUsers":
      return serial(() => addUsers(msg.names));
    case "updateUser":
      return serial(() => updateUser(msg.login, msg.patch));
    case "fixDuplicateColors":
      return serial(async () => {
        const { users } = await load();
        const changed = TCW.fixDuplicateColors(users);
        if (changed) {
          await browser.storage.local.set({ users });
          await pushSync();
        }
        return changed;
      });
    case "removeUser":
      return serial(() => removeUser(msg.login));
    case "setSettings":
      return serial(() => setSettings(msg.patch));
    case "sidebarPin:set":
      return serial(async () => {
        if (!/^[a-z0-9_]{1,25}$/.test(msg.login) || typeof msg.pinned !== "boolean") return;
        const { sidebarPins } = await browser.storage.local.get("sidebarPins");
        const pins = Array.isArray(sidebarPins) ? sidebarPins : [];
        const existing = pins.some((p) => p.login === msg.login);
        if (existing === msg.pinned) return;
        const label = String(msg.label || "").trim().slice(0, 40) || msg.login;
        const next = msg.pinned ? [{ login: msg.login, label }, ...pins] : pins.filter((p) => p.login !== msg.login);
        await browser.storage.local.set({ sidebarPins: next });
      });
    case "clearLog":
      return serial(() => { forgetActivity(); return browser.storage.local.set({ log: [] }); });
    case "pins:add":
      return serial(() => addPinned(msg.pin, sender, "twitch"));
    case "pins:ended":
      return serial(async () => {
        if (!msg.pin || typeof msg.pin !== "object") return;
        const d = await browser.storage.local.get("pins");
        const r = TCWChatLib.endPin(d.pins, msg.pin);
        if (r.ended) await browser.storage.local.set({ pins: r.pins });
      });
    case "pins:remove":
      return serial(async () => {
        const d = await browser.storage.local.get("pins");
        const pins = (Array.isArray(d.pins) ? d.pins : []).filter((p) => p.id !== msg.id);
        await browser.storage.local.set({ pins });
      });
    case "pins:clear":
      return serial(() => browser.storage.local.set({ pins: [] }));
    case "resetStats":
      return serial(async () => {
        hitsWaiting = new Map();
        const { users } = await load();
        users.forEach((u) => { u.hits = 0; u.lastSeen = null; });
        await browser.storage.local.set({ users });
      });
    case "import":
      return serial(() => importData(msg.data));
    case "resetAll":
      return serial(async () => {
        const synced = await syncArea.get(null).catch(() => ({}));
        forgetActivity();
        await browser.storage.local.clear();
        lastAlert.clear();
        unread = 0;
        setBadge();
        await migrate();
        watchData = emptyWatch();
        watchSessions = [];
        watchOpen.clear();
        watchChanged.clear();
        watchChangedSessions.clear();
        watchDirty = false;
        // an erase is deliberate: clear the synced copy too instead of merging it back in
        const people = Object.fromEntries(Object.keys(synced).filter((k) => k.startsWith("u:")).map((k) => [k.slice(2), {}]));
        await browser.storage.local.set({ syncJoined: true, syncBase: { settings: {}, people } });
        await pushSync();
      });
    case "syncNow":
      return serial(async () => { await pullSync(false); await pushSync(); });
    case "jump":
      return jumpTo(msg.target);
    case "test":
      return serial(async () => {
        const { settings } = await load();
        if (settings.notifications) notify("Side Eye test", "This is what an alert looks like.", null);
        return { notifications: settings.notifications };
      });
    case "status":
      if (sender.tab) {
        tabStatus.set(`${sender.tab.id}:${sender.frameId || 0}`, {
          ...msg.status,
          tabId: sender.tab.id,
          title: sender.tab.title || "",
          updated: Date.now()
        });
      }
      return;
    case "getStatus":
      return Promise.resolve(statusList());
    case "watch:beat": {
      if (!sender.tab || !WATCH_LOGIN_RE.test(String(msg.channel || ""))) return;
      return load().then(({ settings }) => {
        if (!settings.watchTrack) return;
        const display = typeof msg.display === "string" ? msg.display.trim().slice(0, 40) : "";
        watchBeats.set(sender.tab.id, { channel: msg.channel, live: !!msg.live, display, t: Date.now() });
      });
    }
    case "watch:stop":
      if (sender.tab) watchBeats.delete(sender.tab.id);
      return;
    case "watch:get":
      return Promise.resolve(watchFor(String(msg.channel || "").toLowerCase()));
    case "watch:all":
      return maybeFlushWatch(Date.now(), true).then(() => ({ data: watchData, sessions: watchSessions }));
    case "watch:reset":
      return serial(async () => {
        watchData = emptyWatch();
        watchSessions = [];
        watchOpen.clear();
        await saveWatch();
      });
    case "watch:import":
      return safe(serial(async () => {
        const d = msg.data;
        if (!d || typeof d !== "object" || !d.watch || typeof d.watch.channels !== "object") throw new Error("Not a watch-time export file.");
        let n = 0;
        for (const [login, c] of Object.entries(d.watch.channels)) {
          if (!WATCH_LOGIN_RE.test(login) || !c || typeof c !== "object") continue;
          const cur = watchData.channels[login] || (watchData.channels[login] = { display: login, total: 0, liveTotal: 0, first: Date.now(), last: 0, sessions: 0, days: {} });
          const num = (v) => (Number.isFinite(v) && v >= 0 && v < 1e9 ? v : 0);
          for (const [day, sec] of Object.entries(c.days || {})) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
            cur.days[day] = Math.max(cur.days[day] || 0, num(sec)); // max, so importing twice doesn't double
          }
          cur.total = Math.max(cur.total, num(c.total), Object.values(cur.days).reduce((a, b) => a + b, 0));
          cur.liveTotal = Math.max(cur.liveTotal, num(c.liveTotal));
          if (typeof c.display === "string") cur.display = c.display.slice(0, 40);
          if (num(c.first)) cur.first = Math.min(cur.first, c.first);
          cur.last = Math.max(cur.last, num(c.last));
          n++;
        }
        // already inside the storage queue, so write directly (queuing again would wait on itself)
        await saveWatch();
        return { channels: n };
      }));
    case "paints:lookup":
      return lookupPaints(msg.logins);
    case "paints:config":
      return load().then(({ settings }) => ({ ...paintConfig(settings), fetches: paintFetchCount, cached: paintCache.size }));
    case "paints:save":
      return safe(serial(() => savePaintEntry(msg.entry)));
    case "paints:delete":
      return safe(serial(() => deletePaintEntry(msg.id)));
    case "paints:setActive":
      return safe(serial(() => setActivePaint(msg.id)));
    case "paints:import":
      return safe(serial(() => importPaints(msg.data)));
    case "paints:hide":
      return safe(serial(() => hidePaint(msg.login, msg.hidden)));
    case "paints:reset":
      return safe(serial(async () => {
        const st = await loadPaintState();
        await browser.storage.local.set({ paintLib: [], paintRecent: [], paintHidden: [], paintMe: { ...st.me, activeId: null } });
      }));
    case "paints:publish":
      return safe(publishPaint());
    case "paints:unpublish":
      return safe(unpublishPaint());
    case "paints:clearCache":
      paintCache.clear();
      paintBackoffUntil = 0;
      paintFails = 0;
      return Promise.resolve(true);
    case "clearBadge":
      unread = 0;
      setBadge();
      return Promise.resolve(true);
  }
});

browser.tabs.onRemoved.addListener((tabId) => {
  for (const k of [...tabStatus.keys()]) if (k.startsWith(tabId + ":")) tabStatus.delete(k);
});

browser.notifications.onClicked.addListener((id) => {
  const target = notifTargets.get(id);
  notifTargets.delete(id);
  browser.notifications.clear(id);
  if (target) jumpTo(target);
});
browser.notifications.onClosed.addListener((id) => notifTargets.delete(id));

// Right-click a chat message -> "Watch this chat user"
browser.menus.create(
  {
    id: "tcw-watch",
    title: "Watch this chat user",
    contexts: ["all"],
    documentUrlPatterns: ["*://*.twitch.tv/*"]
  },
  () => void browser.runtime.lastError
);

// ---------- pinned messages ----------
// The Pins tab: messages pinned in Twitch chat (seen automatically, if "pinsAuto" is on) and ones you pin yourself
// (right-click a message → Pin this message). Stored only on this computer.

async function addPinned(pin, sender, by) {
  if (!pin || typeof pin !== "object") return { added: false };
  if (by === "twitch") {
    const { settings } = await load();
    if (!settings.pinsAuto) return { added: false };
  }
  const d = await browser.storage.local.get("pins");
  const target = sender && sender.tab ? { tabId: sender.tab.id, frameId: sender.frameId || 0 } : {};
  const r = TCWChatLib.addPin(d.pins, { ...pin, ...target, by });
  await browser.storage.local.set({ pins: r.pins });
  return { added: r.added };
}

browser.menus.create(
  {
    id: "tcw-pin",
    title: "Pin this message",
    contexts: ["all"],
    documentUrlPatterns: ["*://*.twitch.tv/*"]
  },
  () => void browser.runtime.lastError
);

browser.menus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "tcw-pin" || !tab) return;
  const opts = { frameId: info.frameId || 0 };
  let m = null;
  try {
    m = await browser.tabs.sendMessage(tab.id, { type: "getContextMessage" }, opts);
  } catch (e) { /* page not ready */ }
  let text;
  if (!m || !m.text) {
    text = "Right-click directly on a chat message to pin it.";
  } else {
    await serial(() => addPinned(m, { tab, frameId: info.frameId || 0 }, "you"));
    text = "Pinned · see the Pins tab";
  }
  browser.tabs.sendMessage(tab.id, { type: "toast", text }, opts).catch(() => {});
});

browser.menus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "tcw-watch" || !tab) return;
  const opts = { frameId: info.frameId || 0 };
  let name = null;
  try {
    name = await browser.tabs.sendMessage(tab.id, { type: "getContextUser" }, opts);
  } catch (e) { /* page not ready */ }
  let text;
  if (!name) {
    text = "Right-click directly on a chat message to watch its author.";
  } else {
    const r = await serial(() => addUsers([name]));
    text = r.added.length ? `Now watching ${name}` : `Already watching ${name}`;
  }
  browser.tabs.sendMessage(tab.id, { type: "toast", text }, opts).catch(() => {});
});

browser.browserAction.setBadgeBackgroundColor({ color: "#9147ff" });
serial(migrate);
serial(startSync);
serial(loadWatch);
