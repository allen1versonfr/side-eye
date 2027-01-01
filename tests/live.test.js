// Run with: node --test tests/
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const V = require("../livelib.js");
const L = require("../chatlib.js");

const iso = (ms) => new Date(ms).toISOString();
const T = Date.parse("2026-12-31T20:00:00Z");
const adTag = (start, nth, count, all = count * 30) => `#EXT-X-DATERANGE:ID="stitched-ad-${start}",CLASS="twitch-stitched-ad",START-DATE="${iso(start)}",DURATION=30.235,X-TV-TWITCH-AD-POD-LENGTH="${count}",X-TV-TWITCH-AD-POD-POSITION="${nth}",X-TV-TWITCH-AD-POD-FILLED-DURATION="${all}"`;
const piece = (t, name, title = "live") => `#EXT-X-PROGRAM-DATE-TIME:${iso(t)}\n#EXTINF:2.000,${title}\n${name}.ts`;

test("a playlist gives the live pieces and the ads, never an ad's own pieces", () => {
  const p = V.parseLive(["#EXTM3U", adTag(T + 4000, 0, 1), piece(T, "a"), piece(T + 2000, "b"), piece(T + 4000, "x", "Amazon|123")].join("\n"), "https://v.example/p/list.m3u8");
  assert.deepEqual(p.segs.map((s) => [s.t - T, s.d, s.url]), [[0, 2000, "https://v.example/p/a.ts"], [2000, 2000, "https://v.example/p/b.ts"]]);
  assert.equal(p.ads.length, 1);
  assert.equal(p.end, T + 6000);
  assert.deepEqual(V.parseLive("not a playlist", "https://v.example/"), { segs: [], ads: [], end: 0 });
});

test("the countdown covers the whole break from its first ad", () => {
  const ads = V.parseLive([adTag(T, 0, 6), piece(T, "x", "Amazon|1")].join("\n"), "https://v.example/").ads;
  assert.equal(V.adBreak(ads, T + 1000).end - T, 180000);
  // later ads don't make it jump, and the very last seconds are still the break
  const more = [...ads, ...[1, 2, 3, 4, 5].flatMap((i) => V.parseLive([adTag(T + i * 30235, i, 6), piece(T, "x", "A")].join("\n"), "https://v.example/").ads)];
  assert.ok(Math.abs(V.adBreak(more, T + 100000).end - T - 181410) < 5);
  assert.equal(V.adBreak(more, T - 1), null);
  assert.equal(V.adBreak(more, T + 182000), null);
  // joined in the middle of a break: counts the ads still to come
  const late = V.parseLive([adTag(T, 2, 3), piece(T, "x", "A")].join("\n"), "https://v.example/").ads;
  assert.equal(V.adBreak(late, T + 1).end - T, 30235);
});

test("the real stream is never taken for an ad, and a held video doesn't change the answer", () => {
  const p = { sync: null, at: 0 };
  assert.equal(V.streamProof(p, T, 10000, T + 5000), true);
  assert.equal(V.streamProof(p, T + 1000, 11000, T + 6000), true);
  assert.equal(V.streamProof(p, T + 1000, 11000, T + 60000), true, "paused: neither clock moves");
  assert.equal(V.streamProof(p, T + 1000, 14500, T + 63500), false, "the video runs on but the stream's clock stands still");
  assert.equal(V.streamProof(p, T - 62 * 86400000, 15000, T + 64000), false, "an ad's own old clock");
  assert.equal(V.streamProof(p, T + 60000, 16000, T + 65000), true, "back");
  assert.equal(V.streamProof(p, NaN, 16000, T + 65000), false);
});

test("catching up is only offered when it's worth it and there's video to spare", () => {
  const ok = { behind: 10, usual: 4, buffer: 9, usualBuffer: 3, stalledAgo: 60, dropped: 0 };
  assert.equal(V.recoverGain(ok), 6);
  assert.equal(V.recoverGain({ ...ok, buffer: 6.5 }), 3.5, "keeps the spare video this set-up normally has");
  assert.equal(V.recoverGain({ ...ok, buffer: 4 }), 0);
  assert.equal(V.recoverGain({ ...ok, usual: 9 }), 0, "a set-up that always runs behind is left alone");
  assert.equal(V.recoverGain({ ...ok, stalledAgo: 3 }), 0);
  assert.equal(V.recoverGain({ ...ok, dropped: 0.2 }), 0);
  assert.equal(V.recoverGain({ ...ok, usual: null }), 0);
});

test("chat jumping is a moment, one spammer and steady fast chat aren't", () => {
  const run = (add) => { const p = V.newPulse(); for (let s = 0; s < 240; s++) add(p, s); return V.pulsePeaks(V.pulseLine(p, T, T + 240000)); };
  const person = (p, s, n) => { for (let i = 0; i < n; i++) V.pulseAdd(p, T + s * 1000 + i, `u${s}_${i}`); };
  assert.equal(run((p, s) => person(p, s, 5)).length, 0);
  assert.equal(run((p, s) => { person(p, s, 1); if (s > 100 && s < 110) for (let i = 0; i < 30; i++) V.pulseAdd(p, T + s * 1000 + i, "spammer"); }).length, 0);
  const peaks = run((p, s) => person(p, s, s >= 120 && s < 128 ? 12 : 2));
  assert.equal(peaks.length, 1);
  assert.ok(Math.abs(peaks[0].t - T - 123000) < 5000);
  const r = V.replayRange(peaks[0].t, peaks);
  assert.ok(r.from < peaks[0].start - 5000 && r.to > peaks[0].t && r.to - r.from <= 40000);
});

test("a replay never joins pieces across a gap", () => {
  const seg = (s) => ({ t: T + s * 1000, d: 2000, url: String(s) });
  assert.deepEqual(V.pickSegs([0, 2, 4, 40, 42].map(seg), T, T + 60000).map((s) => s.url), ["0", "2", "4"]);
  assert.deepEqual(V.pickSegs([], T, T + 1), []);
});

test("wake me: stays quiet through the break, wakes when a new picture stays", () => {
  const pic = (f) => { const px = new Uint8Array(24 * 14 * 3); for (let i = 0; i < 24 * 14; i++) { const c = f(i % 24, Math.floor(i / 24)); px.set(c, i * 3); } return px; };
  const brb = pic((x, y) => [20 + x * 4, 30, 90 + y * 6]);
  const cam = (n) => pic((x, y) => (Math.hypot(x - 12 - (n % 3), y - 7) < 5 ? [210, 160, 130] : [60, 60 + y * 8, 40]));
  const w = V.newWake();
  let said = "";
  for (let i = 0; i < 200; i++) said = said || V.wakeStep(w, { px: brb, bands: null, chat: 2 });
  assert.equal(said, "");
  // an alert for a few seconds isn't them
  const alert = pic((x, y) => (y < 7 ? [250, 220, 40] : [200, 20, 160]));
  for (let i = 0; i < 4; i++) said = said || V.wakeStep(w, { px: alert, bands: null, chat: 2 });
  for (let i = 0; i < 30; i++) said = said || V.wakeStep(w, { px: brb, bands: null, chat: 2 });
  assert.equal(said, "");
  let n = 0;
  while (!said && n < 60) { said = V.wakeStep(w, { px: cam(n), bands: null, chat: 2 }); n++; }
  assert.ok(said && n <= 15, `woke after ${n} s`);
});

test("what you missed: this stream's best clips, one per moment", () => {
  const clip = (slug, views, offset, id = "s1") => ({ node: { slug, title: " " + slug, viewCount: views, createdAt: iso(T + offset * 1000), durationSeconds: 30, thumbnailURL: "https://clips-media-assets2.twitch.tv/a.jpg", broadcast: { id }, videoOffsetSeconds: offset } });
  const s = L.lateSummary({
    displayName: "Someone", stream: { id: "s1", createdAt: iso(T), title: "hi", game: { displayName: "Chess" } },
    clips: { edges: [clip("same", 5, 105), clip("top", 50, 100), clip("old", 900, 50, "s0"), clip("other", 9, 900)] },
    videos: { edges: [{ node: { id: "7", createdAt: iso(T + 5000), moments: { edges: [{ node: { type: "GAME_CHANGE", description: "Chess", positionMilliseconds: 0 } }] } } }] }
  });
  assert.deepEqual(s.clips.map((c) => [c.slug, c.title, c.at]), [["top", "top", 100000], ["other", "other", 900000]]);
  assert.equal(s.chapters.length, 1);
  assert.equal(L.lateSummary({ stream: null }).live, false);
  assert.equal(L.lateSummary(null).live, false);
});
