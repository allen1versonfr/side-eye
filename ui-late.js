"use strict";
/* The Stream tab: what you missed on the stream you have open. Its top clips play right here, chat's biggest reactions replay in the
 * Twitch tab, and "Wake me" is for breaks. Uses h(), $, $$, send(), isPopup from ui.js. Asks Twitch only while this tab is showing. */

const late = { tabId: 0, live: null, data: null, channel: "", sig: "", playing: "", busy: false };

const lateSpan = (ms) => {
  const m = Math.max(0, Math.round(ms / 60000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
};
const lateClock = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const lateViews = (n) => `${n >= 1000 ? (n / 1000).toFixed(n < 9950 ? 1 : 0).replace(/\.0$/, "") + "K" : n} ${n === 1 ? "view" : "views"}`;

// The Twitch tab you're on, or the last one you used.
async function lateTab() {
  const tabs = await browser.tabs.query({ url: "*://*.twitch.tv/*" });
  tabs.sort((a, b) => (b.active - a.active) || ((b.lastAccessed || 0) - (a.lastAccessed || 0)));
  for (const t of tabs.slice(0, 6)) {
    const r = await browser.tabs.sendMessage(t.id, { type: "watch:get" }, { frameId: 0 }).catch(() => null);
    if (r && r.channel) return { id: t.id, windowId: t.windowId, r };
  }
  return null;
}

async function refreshLate() {
  if (late.busy || document.hidden || $("[data-panel='stream']").hidden) return;
  late.busy = true;
  try {
    const tab = await lateTab();
    late.tabId = tab ? tab.id : 0;
    late.windowId = tab ? tab.windowId : 0;
    late.live = tab ? tab.r : null;
    const ch = tab ? tab.r.channel : "";
    if (ch !== late.channel) { late.channel = ch; late.data = null; late.playing = ""; paintLate(); }
    if (ch) late.data = await send("late:get", { channel: ch }).catch(() => late.data || { failed: true });
  } finally {
    late.busy = false;
  }
  paintLate();
}

async function toTwitch(msg) {
  await browser.tabs.sendMessage(late.tabId, msg, { frameId: 0 }).catch(() => {});
}

function lateClipRow(c) {
  const row = h("div", { class: "late-clip" });
  const btn = h("button", { type: "button", class: "late-clip-btn", "aria-label": `Play clip: ${c.title}` },
    h("span", { class: "late-thumb" }, c.thumb ? h("img", { src: c.thumb, alt: "", loading: "lazy" }) : null, h("i", {}, lateClock(c.secs * 1000))),
    h("span", { class: "late-clip-text" }, h("b", {}, c.title), h("small", {}, `${lateViews(c.views)} · ${lateSpan(c.at)} in`)));
  btn.addEventListener("click", async () => {
    for (const v of $$(".late-player")) v.remove();
    if (late.playing === c.slug) { late.playing = ""; return; }
    late.playing = c.slug;
    const url = await send("late:clip", { slug: c.slug }).catch(() => "");
    if (late.playing !== c.slug) return;
    if (!url) { late.playing = ""; browser.tabs.create({ url: "https://clips.twitch.tv/" + encodeURIComponent(c.slug) }); return; }
    const v = h("video", { class: "late-player", src: url, controls: true, autoplay: true });
    row.append(v);
    v.scrollIntoView({ block: "nearest" });
  });
  row.append(btn);
  return row;
}

function paintLate() {
  const box = $("#late");
  const { live, data } = late;
  const sig = JSON.stringify([late.channel, live && [live.wake, live.rewind, live.peaks.map((p) => Math.round(p.t / 4000))], data && [data.start, data.game, data.clips, data.chapters, data.failed, data.live]]);
  if (sig === late.sig) return lateTimes();
  // a clip that's playing isn't interrupted by the list changing
  if (late.playing && $(".late-player") && live) return;
  late.sig = sig;
  if (!live) return box.replaceChildren(h("p", { class: "late-empty" }, "Open a stream on Twitch and this shows what you missed: its best clips today, when chat went off, and what they've been playing."));
  const wake = h("button", { type: "button", class: "btn ghost small" }, live.wake ? "Stop waiting" : "Wake me when they're back");
  wake.title = "For breaks and starting-soon screens: the stream goes quiet, and you hear a sound when they come back";
  wake.addEventListener("click", async () => { await toTwitch({ type: "wake:set", on: !live.wake }); refreshLate(); });
  const parts = [h("div", { class: "late-head" },
    h("div", {}, h("b", {}, (data && data.name) || late.channel), h("small", { "data-since": data && data.start ? String(data.start) : null })), wake)];

  if (live.rewind) {
    parts.push(h("h3", {}, "When chat went off"));
    parts.push(live.peaks.length
      ? h("div", { class: "late-peaks" }, ...[...live.peaks].sort((a, b) => b.t - a.t).map((p) => {
        const b = h("button", { type: "button", class: "btn ghost small", title: "Replay it in the Twitch tab" }, h("span", { "data-ago": String(p.t) }));
        b.addEventListener("click", async () => {
          await toTwitch({ type: "watch:replay", t: p.t });
          await browser.tabs.update(late.tabId, { active: true }).catch(() => {});
          if (isPopup) window.close();
        });
        return b;
      }))
      : h("p", { class: "hint" }, "Nothing big in the last few minutes."));
  }

  parts.push(h("h3", {}, "Best clips from this stream"));
  if (!data) parts.push(h("p", { class: "hint" }, "Loading…"));
  else if (data.failed) parts.push(h("p", { class: "hint" }, "Twitch didn't answer. This tries again by itself."));
  else if (!data.clips.length) parts.push(h("p", { class: "hint" }, "Nobody has clipped this stream yet."));
  else parts.push(h("div", { class: "late-clips" }, ...data.clips.map(lateClipRow)));

  if (data && data.chapters && data.chapters.length > 1) {
    parts.push(h("h3", {}, "What they've been doing"));
    parts.push(h("ol", { class: "late-chapters" }, ...data.chapters.map((c, i) => h("li", {},
      h("span", {}, c.name),
      h("small", {}, i ? `from ${lateSpan(c.at)} in` : "at the start")))));
  }
  box.replaceChildren(...parts);
  lateTimes();
}

function lateTimes() {
  const now = late.live ? late.live.now : Date.now();
  for (const n of $$("#late [data-ago]")) n.textContent = `${lateClock(now - Number(n.dataset.ago))} ago`;
  for (const n of $$("#late [data-since]")) n.textContent = `Live for ${lateSpan(now - Number(n.dataset.since))}${late.data && late.data.game ? " · " + late.data.game : ""}`;
}

for (const b of $$("[data-tab='stream']")) b.addEventListener("click", () => setTimeout(refreshLate, 0));
setInterval(refreshLate, 4000);
setTimeout(refreshLate, 100);
