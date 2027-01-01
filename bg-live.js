"use strict";
/* Reads a copy of the live playlist as Twitch's player downloads it, to know exactly when an ad starts and ends (ad
 * recovery) and where the last few minutes of video are (rewind). Only addresses and times are kept, never video.
 * The player's copy is passed on untouched, before Side Eye looks at it. Loaded after bg-vod.js (uses TCW). */

const LV = globalThis.TCWLive;
const LIVE_KEEP = 330000; // ms of addresses to remember
const LIVE_PLAYLISTS = ["*://*.playlist.ttvnw.net/*.m3u8*", "*://*.hls.ttvnw.net/*.m3u8*", "*://usher.ttvnw.net/api/*.m3u8*", "*://*.playlist.live-video.net/*.m3u8*"];
const liveTabs = new Map();     // tabId -> Map(channel -> { segs: Map(t -> seg), ads: Map(id -> ad), skew, at })
const liveVariants = new Map(); // playlist address (no query) -> channel

let liveOn = false;
function readLiveSettings(s) {
  const all = { ...TCW.DEFAULT_SETTINGS, ...(s || {}) };
  const on = !!all.enabled && !!(all.adRecovery || all.rewind);
  if (on === liveOn) return;
  liveOn = on;
  // switched off means not listening at all
  if (on) browser.webRequest.onBeforeRequest.addListener(tapLive, { urls: LIVE_PLAYLISTS }, ["blocking"]);
  else { browser.webRequest.onBeforeRequest.removeListener(tapLive); liveTabs.clear(); liveVariants.clear(); }
}
browser.storage.local.get("settings").then((d) => readLiveSettings(d.settings)).catch(() => {});
browser.storage.onChanged.addListener((ch, area) => { if (area === "local" && ch.settings) readLiveSettings(ch.settings.newValue); });

const variantKey = (u) => u.split(/[?#]/)[0];

function tapLive(d) {
  if (d.tabId < 0 || d.method !== "GET") return;
  let filter;
  try {
    filter = browser.webRequest.filterResponseData(d.requestId);
  } catch (e) {
    return;
  }
  const chunks = [];
  filter.ondata = (e) => {
    filter.write(e.data); // the player first
    chunks.push(e.data);
  };
  filter.onstop = () => {
    filter.close();
    setTimeout(() => {
      try {
        const dec = new TextDecoder("utf-8");
        readLive(d, chunks.map((c) => dec.decode(c, { stream: true })).join("") + dec.decode());
      } catch (e) {
        console.warn("[Side Eye] live playlist", e);
      }
    }, 0);
  };
}

function readLive(d, text) {
  const master = LV.masterChannel(d.url);
  if (master) {
    for (const line of text.split("\n")) if (/^https?:/.test(line)) liveVariants.set(variantKey(line.trim()), master);
    while (liveVariants.size > 400) liveVariants.delete(liveVariants.keys().next().value);
    return;
  }
  const channel = liveVariants.get(variantKey(d.url)) || "";
  const p = LV.parseLive(text, d.url);
  if (!p.segs.length && !p.ads.length) return;
  let tab = liveTabs.get(d.tabId);
  if (!tab) liveTabs.set(d.tabId, tab = new Map());
  let x = tab.get(channel);
  if (!x) {
    tab.set(channel, x = { segs: new Map(), ads: new Map(), skew: 0, ahead: -Infinity, at: 0 });
    while (tab.size > 4) tab.delete([...tab].sort((a, b) => a[1].at - b[1].at)[0][0]);
  }
  x.at = Date.now();
  // How far this computer's clock is off: the newest piece of video ends within a second or two of Twitch's "now"
  // (ads are listed further ahead, so those lists don't count).
  if (p.end && !p.ads.length) x.ahead = Math.max(x.ahead, p.end - x.at);
  x.skew = !Number.isFinite(x.ahead) || Math.abs(x.ahead) < 4000 ? 0 : x.ahead;
  // the first address for a time stays, so a small side player can't swap in a lower quality
  for (const s of p.segs) if (!x.segs.has(s.t)) x.segs.set(s.t, s);
  const newest = p.segs.length ? p.segs[p.segs.length - 1].t : 0;
  if (newest) for (const t of x.segs.keys()) { if (t < newest - LIVE_KEEP) x.segs.delete(t); }
  let news = false;
  for (const a of p.ads) {
    const old = x.ads.get(a.id);
    if (!old || old.dur !== a.dur) { x.ads.set(a.id, a); news = true; }
  }
  while (x.ads.size > 40) x.ads.delete(x.ads.keys().next().value);
  if (news) browser.tabs.sendMessage(d.tabId, { type: "live:ads", channel, skew: x.skew, ads: [...x.ads.values()] }, { frameId: 0 }).catch(() => {});
}

browser.tabs.onRemoved.addListener((id) => liveTabs.delete(id));

// What a tab's player has downloaded lately. The page falls back to a playlist whose channel isn't known (Side Eye was
// started or updated in the middle of a stream).
function liveInfo(tabId, channel) {
  const tab = liveTabs.get(tabId);
  const x = tab && (tab.get(channel) || (tab.size === 1 && tab.get("")));
  return x ? { segs: [...x.segs.values()].sort((a, b) => a.t - b.t), ads: [...x.ads.values()], skew: x.skew } : { segs: [], ads: [], skew: 0 };
}

// ---------- catching up on a stream you joined late (popup) ----------

const lateGql = (query, variables) => getJson("https://gql.twitch.tv/gql", {
  method: "POST",
  headers: { "Client-Id": TWITCH_WEB_CLIENT, "Content-Type": "text/plain;charset=UTF-8" },
  body: JSON.stringify({ query, variables })
});

const lateCache = new Map(); // channel -> { t, data }
async function lateInfo(channel) {
  const had = lateCache.get(channel);
  if (had && Date.now() - had.t < 60000) return had.data;
  const d = await lateGql(`query($l:String!){user(login:$l){displayName stream{id createdAt title game{displayName}}
    clips(first:30,criteria:{period:LAST_DAY,sort:VIEWS_DESC}){edges{node{slug title viewCount createdAt durationSeconds thumbnailURL(width:260,height:147) broadcast{id} videoOffsetSeconds}}}
    videos(first:1,type:ARCHIVE,sort:TIME){edges{node{id createdAt moments(first:25,momentRequestType:VIDEO_CHAPTER_MARKERS){edges{node{description positionMilliseconds type}}}}}}}}`, { l: channel });
  const u = d && d.data && d.data.user;
  const data = u ? L.lateSummary(u) : null;
  lateCache.set(channel, { t: Date.now(), data });
  while (lateCache.size > 20) lateCache.delete(lateCache.keys().next().value);
  return data;
}

// Where a moment (Twitch's time, ms) is in the stream's VOD, or "" when this stream isn't being saved.
async function liveVod(channel, at) {
  const d = await lateInfo(channel).catch(() => null);
  const s = d && d.vod && at > d.vod.start ? Math.floor((at - d.vod.start) / 1000) : 0;
  return s ? `https://www.twitch.tv/videos/${d.vod.id}?t=${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m${s % 60}s` : "";
}

// The clip's own video file, so it can play inside the popup.
async function lateClip(slug) {
  const d = await lateGql(`query($s:ID!){clip(slug:$s){playbackAccessToken(params:{platform:"web",playerBackend:"mediaplayer",playerType:"site"}){signature value} videoQualities{quality sourceURL}}}`, { s: String(slug).slice(0, 120) });
  const c = d && d.data && d.data.clip;
  if (!c || !c.playbackAccessToken || !c.videoQualities) return "";
  const list = c.videoQualities.filter((q) => /^https:\/\//.test(q.sourceURL || "")).sort((a, b) => Math.abs(a.quality - 480) - Math.abs(b.quality - 480));
  return list.length ? `${list[0].sourceURL}?sig=${encodeURIComponent(c.playbackAccessToken.signature)}&token=${encodeURIComponent(c.playbackAccessToken.value)}` : "";
}

browser.runtime.onMessage.addListener((msg, sender) => {
  if (!msg) return;
  if (msg.type === "live:ask" && sender.tab) { const i = liveInfo(sender.tab.id, String(msg.channel || "")); return Promise.resolve({ ads: i.ads, skew: i.skew }); }
  if (msg.type === "live:get" && sender.tab) return Promise.resolve(liveInfo(sender.tab.id, String(msg.channel || "")));
  if (msg.type === "late:get") return lateInfo(TCW.normalize(msg.channel));
  if (msg.type === "late:clip") return lateClip(msg.slug);
  if (msg.type === "live:vod") return liveVod(TCW.normalize(msg.channel), Number(msg.at));
  if (msg.type === "live:back" && sender.tab) return liveBack(sender.tab, msg);
});

// "They're back": a sound and, when you're looking at something else, a notification.
async function liveBack(tab, msg) {
  const { settings } = await load();
  const sound = settings.soundType && settings.soundType !== "none" ? settings.soundType : "chime";
  playHere(sound, settings.volume);
  const win = await browser.windows.get(tab.windowId).catch(() => null);
  if (!(tab.active && win && win.focused)) notify(`${msg.name} is back`, "The stream's sound is on again", { tabId: tab.id, frameId: 0, msgId: null, channel: msg.channel });
}
