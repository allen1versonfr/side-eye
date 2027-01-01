/* Better watching: quiet ads and an easy way back to live, replaying the moments chat went off, and waking you when a
 * break ends. The live video itself is never paused, seeked or reloaded here: a replay is a second video laid over it,
 * and "quiet" only turns down the sound coming out of the page, not Twitch's own volume. */
(() => {
  "use strict";
  const C = globalThis.TCWChat;
  const V = globalThis.TCWLive;
  if (!C || !C.isTop || !C.player || C.watch) return;
  const S = () => C.settings;
  const P = C.player;
  const el = (...a) => C.el(...a);
  const ROOT_SEL = "[data-a-target='video-player'], .video-player";
  const WINDOW = 240000; // how far back the strip goes: Twitch deletes the video about 4 to 5 minutes after it aired

  let pulse = V.newPulse();
  let skew = 0;        // Twitch's clock minus this computer's
  let began = Date.now(); // when this channel was opened
  let fresh = 0;       // chat messages since the last look (for "wake me")
  const now = () => Date.now() + skew;
  const channel = () => C.currentChannel();
  const on = (k) => !!S().enabled && !!S()[k];
  const isLive = () => !!channel() && !/^\/videos\/|\/(clip|v)\//.test(location.pathname);

  // ---------- quiet ----------
  // Turns down the <video> element only. Twitch's player keeps your real volume, so nothing is remembered wrong even if
  // the tab is closed in the middle. Touching the volume yourself always wins.

  const quiet = new Map(); // reason -> volume
  let hushed = null;

  function applyQuiet() {
    const vid = P.mainVideo();
    if (hushed && (hushed !== vid || !quiet.size)) {
      hushed.removeEventListener("volumechange", onVolume);
      hushed.volume = P.getVolume().volume;
      hushed = null;
    }
    if (!quiet.size || !vid) return;
    if (!hushed) { hushed = vid; vid.addEventListener("volumechange", onVolume); }
    const want = Math.min(...quiet.values());
    if (Math.abs(vid.volume - want) > 0.0005) vid.volume = want;
  }
  function onVolume() {
    if (!hushed || !quiet.size || Math.abs(hushed.volume - Math.min(...quiet.values())) < 0.0005) return;
    if (P.touched() < 2000) { // you moved the slider: you want to hear it
      quiet.delete("ad");
      quiet.delete("wake");
      if (replay) { replay.video.volume = replayVolume(); replay.video.muted = P.getVolume().muted; }
    }
    applyQuiet();
  }
  function hush(why, level = 0) { quiet.set(why, level); applyQuiet(); }
  function unhush(why) { if (quiet.delete(why)) applyQuiet(); }

  // ---------- the one small label in the player's corner ----------

  const notes = new Map(); // kind -> { text, buttons }, most important first
  const ORDER = ["replay", "ad", "after", "wake"];
  let pillSig = "";

  function setNote(kind, text, ...buttons) {
    if (text) notes.set(kind, { text, buttons }); else notes.delete(kind);
    drawPill();
  }
  function drawPill() {
    const old = document.getElementById("tcw-watch-pill");
    const kind = ORDER.find((k) => notes.has(k));
    const root = kind && document.querySelector(ROOT_SEL);
    if (!root) { if (old) old.remove(); pillSig = ""; return; }
    const { text, buttons } = notes.get(kind);
    const sig = kind + "|" + buttons.map((b) => b[0]).join("|");
    if (old && old.parentElement === root && sig === pillSig) { old.firstChild.textContent = text; return; }
    if (old) old.remove();
    P.hideCatchPrompt(); // one box at a time
    pillSig = sig;
    root.append(el("div", { id: "tcw-watch-pill", class: "tcw-catchup tcw-watch-pill" + (kind === "ad" ? " tcw-right" : ""), role: "status" }, el("span", {}, text),
      ...buttons.map(([label, fn, main]) => {
        const b = el("button", { type: "button", class: "tcw-btn" + (main ? " tcw-primary" : "") }, label);
        b.addEventListener("click", (e) => { e.stopPropagation(); fn(); });
        return b;
      })));
  }

  // ---------- ads ----------

  let ads = [];
  let adTimer = 0;
  let ad = null;        // the break on screen: { start, end, seen }
  let heard = false;    // you asked to hear this one
  const delays = [];    // your own usual delay, and how much video you usually have in hand
  const buffers = [];
  let stalledAt = 0;
  let stallVid = null;
  let frames = null;
  let dropped = 0;
  let afterTimer = 0;

  const onStall = () => { stalledAt = Date.now(); };

  function health() {
    const vid = P.mainVideo();
    if (vid !== stallVid) {
      if (stallVid) stallVid.removeEventListener("waiting", onStall);
      stallVid = vid;
      if (vid) vid.addEventListener("waiting", onStall);
      frames = null;
    }
    if (!vid || !vid.getVideoPlaybackQuality) return;
    const q = vid.getVideoPlaybackQuality();
    if (frames && q.totalVideoFrames > frames.total) {
      dropped = 0.7 * dropped + 0.3 * ((q.droppedVideoFrames - frames.lost) / (q.totalVideoFrames - frames.total));
    }
    frames = { total: q.totalVideoFrames, lost: q.droppedVideoFrames };
  }

  // How far behind the broadcast your picture is (s). Worked out from the picture itself: Twitch's own number jumps around ads.
  const behind = () => { const at = P.playPos(skew, ads); return at == null ? null : (now() - at) / 1000; };
  const usual = (list) => (list.length < 5 ? null : [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]);

  function onAds(msg) {
    if (msg.channel && msg.channel !== channel()) return;
    ads = msg.ads || [];
    skew = msg.skew || 0;
    if (on("adRecovery") && !adTimer) adTimer = setInterval(adTick, 500);
    adTick();
  }

  // An ad at the very start can be announced before this page is listening, so it also asks for a while after opening a channel.
  let askTimers = [];
  function askAds() {
    askTimers.forEach(clearTimeout);
    askTimers = [0, 1000, 2500, 5000, 10000].map((ms) => setTimeout(async () => {
      if (!on("adRecovery") || ads.length || !isLive()) return;
      const ch = channel();
      const r = await browser.runtime.sendMessage({ type: "live:ask", channel: ch }).catch(() => null);
      if (r && r.ads.length && !ads.length && ch === channel()) onAds({ channel: ch, ...r });
    }, ms));
  }

  function adTick() {
    const at = P.playPos(skew, ads);
    const vid = P.mainVideo();
    if (at == null || !vid) return;
    // Both have to agree: the playlist has an ad here, and the picture isn't the real stream. Muting the stream itself
    // would be far worse than hearing a second of an ad.
    const real = P.onStream(skew);
    const cur = on("adRecovery") && !real ? V.adBreak(ads, at) : null;
    if (cur && !ad) {
      ad = { ...cur, seen: Date.now() };
      heard = false;
      setNote("after", "");
      hush("ad");
    }
    if (cur) {
      ad.start = cur.start;
      ad.end = cur.end;
      if (!quiet.has("ad")) heard = true;
      else applyQuiet(); // Twitch can swap the video when an ad starts
      const left = "Ad · back in " + V.clock((cur.end - at) / 1000);
      if (heard) setNote("ad", left); else setNote("ad", left, ["Hear it", () => { heard = true; unhush("ad"); adTick(); }]);
    } else if (ad) {
      const was = ad;
      ad = null;
      unhush("ad");
      setNote("ad", "");
      if (on("adRecovery")) afterAd(was);
    }
    if (!ad && !ads.some((a) => Math.max(a.till || 0, a.start + a.dur) > at)) { clearInterval(adTimer); adTimer = 0; }
  }

  async function afterAd(was) {
    askCatchUp();
    const here = channel();
    const line = V.pulseLine(pulse, now() - WINDOW, now());
    const from = was.seen + skew;
    const top = V.pulsePeaks(line).find((p) => p.start >= from + 1500 && p.start <= now() - 3000 && p.times >= 2);
    // needs a minute of chat to know what's normal here
    if (!top || Date.now() - was.seen < 8000 || Date.now() - began < 60000) return;
    const when = V.clock((top.start - from) / 1000);
    const r = await seeAgain(top);
    if (here !== channel() || ad) return;
    setNote("after", `During the ad, chat went wild at ${when}`, ...(r ? [["Watch it", r, true]] : []), ["✕", () => setNote("after", "")]);
    clearTimeout(afterTimer);
    afterTimer = setTimeout(() => setNote("after", ""), 15000);
  }

  // The missed part comes from what this tab already downloaded, or else the stream's own VOD.
  async function seeAgain(top) {
    const r = V.replayRange(top.t, [top]);
    if (on("rewind")) {
      const info = await liveInfo();
      const segs = V.pickSegs(info.segs, r.from, r.to);
      if (segs.length && segs[0].t <= top.start - 4000 && segs[segs.length - 1].t + 2000 >= top.t) {
        return () => { setNote("after", ""); startReplay(top.t, [top]); };
      }
    }
    const url = await browser.runtime.sendMessage({ type: "live:vod", channel: channel(), at: r.from }).catch(() => "");
    return url ? () => { setNote("after", ""); window.open(url, "_blank", "noopener"); } : null;
  }

  // An ad can leave you further behind than you were. Twitch's player makes that up by itself, 3% faster, which takes a few
  // minutes; this offers to do it now. Only offers: the video never jumps unless you press it.
  function gainNow() {
    const d = P.delayInfo();
    if (!d || d.vid.paused || ad || replay || P.catchingUp()) return 0;
    return V.recoverGain({ behind: behind(), buffer: d.buffer, usual: usual(delays), usualBuffer: usual(buffers), stalledAgo: (Date.now() - stalledAt) / 1000, dropped });
  }
  function askCatchUp() {
    const here = channel();
    setTimeout(() => {
      const gain = gainNow();
      if (!gain || here !== channel() || notes.has("after")) return;
      setNote("after", `Back · the ad left you ${Math.round(gain)} s behind`, ["Catch up", () => {
        const g = gainNow();
        const vid = P.mainVideo();
        if (g && vid) vid.currentTime += g;
        setNote("after", "");
      }, true], ["✕", () => setNote("after", "")]);
      clearTimeout(afterTimer);
      afterTimer = setTimeout(() => setNote("after", ""), 12000);
    }, 3000);
  }

  // ---------- rewind ----------

  let info = null; // { t, segs }
  async function liveInfo() {
    const d = await browser.runtime.sendMessage({ type: "live:get", channel: channel() }).catch(() => null);
    info = { t: Date.now(), ch: channel(), segs: (d && d.segs) || [] };
    if (d) skew = d.skew || 0;
    return info;
  }

  let replay = null;  // { video, url, stop }
  let loading = null;

  // One piece at a time, and only while the live stream has enough video in hand, so it never competes with it.
  async function download(segs, job, note) {
    const parts = [];
    for (const [i, s] of segs.entries()) {
      if (note) setNote("replay", `${note} ${Math.round((i / segs.length) * 100)}%`, ["Cancel", stopReplay]);
      for (let w = 0; w < 40 && !job.off; w++) {
        const d = P.delayInfo();
        if (!d || d.vid.paused || d.buffer == null || d.buffer > 0.8) break;
        await new Promise((r) => setTimeout(r, 250));
      }
      if (job.off) return null;
      if (s.map && !parts.length) parts.push(await piece(s.map, job));
      parts.push(await piece(s.url, job));
    }
    if (job.off) return null;
    if (segs[0].map) return { parts, seconds: segs.reduce((n, s) => n + s.d, 0) / 1000, raw: true };
    return V.toMp4(parts);
  }
  async function piece(url, job) {
    // what the player downloaded is usually still in Firefox's own cache
    const r = await fetch(url, { cache: "force-cache", credentials: "omit", priority: "low", signal: job.ctl.signal });
    if (!r.ok) throw new Error("video piece " + r.status);
    return new Uint8Array(await r.arrayBuffer());
  }
  const newJob = () => { const job = { off: false, ctl: new AbortController() }; job.stop = () => { job.off = true; job.ctl.abort(); }; return job; };

  function replayVolume() {
    const gain = P.levelGain();
    return Math.max(0, Math.min(1, P.getVolume().volume * (gain != null && gain < 0 ? Math.pow(10, gain / 20) : 1)));
  }

  async function startReplay(at, peaks) {
    stopReplay();
    const job = loading = newJob();
    const r = V.replayRange(at, peaks);
    setNote("replay", "Loading replay…", ["Cancel", stopReplay]);
    try {
      const live = await liveInfo();
      const segs = V.pickSegs(live.segs, r.from, r.to);
      if (!segs.length) throw new Error("gone");
      const mp4 = await download(segs, job, "Loading replay…");
      if (job.off) return;
      if (!mp4) throw new Error("format");
      const main = P.mainVideo();
      if (!main) throw new Error("no player");
      const blob = new Blob(mp4.parts, { type: "video/mp4" });
      const url = URL.createObjectURL(blob);
      const video = el("video", { class: "tcw-replay", playsinline: "" });
      const mine = { video, url, blob, t: r.from };
      video.preload = "auto";
      video.volume = replayVolume();
      video.muted = P.getVolume().muted;
      video.src = url;
      main.after(video);
      replay = mine;
      video.addEventListener("ended", () => { if (replay === mine) stopReplay(); });
      video.addEventListener("error", () => { if (replay === mine) { stopReplay(); C.toast("Couldn't play that replay"); } });
      await new Promise((ok, no) => { video.addEventListener("loadeddata", ok, { once: true }); video.addEventListener("error", no, { once: true }); setTimeout(no, 8000); });
      if (job.off || replay !== mine) return;
      const lead = Math.max(0, (r.from - segs[0].t) / 1000);
      const start = video.buffered.length ? video.buffered.start(0) : 0;
      video.currentTime = start + lead;
      await video.play();
      if (job.off || replay !== mine) return;
      loading = null;
      hush("replay");
      video.classList.add("tcw-on");
      const ago = () => setNote("replay", `Replay · ${V.clock((now() - at) / 1000)} ago`, ["Save", () => saveBlob(blob, "replay")], ["Back to live", stopReplay, true]);
      ago();
    } catch (e) {
      if (job.off) return;
      C.debug("replay failed", e);
      stopReplay();
      C.toast(String(e && e.message) === "format" ? "This stream's video can't be replayed" : "That part of the stream isn't available any more");
    }
  }

  function stopReplay() {
    if (loading) { loading.stop(); loading = null; }
    if (replay) {
      const r = replay;
      replay = null;
      r.video.pause();
      r.video.remove();
      r.video.removeAttribute("src");
      setTimeout(() => URL.revokeObjectURL(r.url), 60000); // a save may still be reading it
    }
    unhush("replay");
    setNote("replay", "");
  }

  function saveBlob(blob, what) {
    const d = new Date();
    const two = (n) => String(n).padStart(2, "0");
    const name = `${channel() || "twitch"} ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())} ${what}.mp4`;
    const url = URL.createObjectURL(blob);
    const a = el("a", { href: url, download: name });
    a.style.display = "none";
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    C.toast("Saved to your downloads. Open it in Clip Radar to make a clip");
  }

  let saving = false;
  async function saveLast() {
    if (saving) return;
    saving = true;
    if (stripUi) stripUi.save.textContent = "Saving…";
    try {
      const live = await liveInfo();
      const to = P.playPos(skew, ads) || now() - 4000; // up to what's on your screen
      const segs = V.pickSegs(live.segs, to - 30000, to);
      const mp4 = segs.length ? await download(segs, newJob()) : null;
      if (!mp4) throw new Error("nothing to save");
      saveBlob(new Blob(mp4.parts, { type: "video/mp4" }), "last 30s");
    } catch (e) {
      C.debug("save failed", e);
      C.toast("Couldn't save that. Wait a moment and try again");
    }
    saving = false;
    if (stripUi) stripUi.save.textContent = "Save last 30 s";
  }

  // The strip: part of Twitch's own control bar, so it comes and goes with it. Nothing is drawn unless it's in view.
  let stripUi = null;
  let stripTimer = 0;
  let lastMove = 0;
  let peaks = [];
  let span = null;
  const SVG = "http://www.w3.org/2000/svg";
  const svg = (tag, attr) => { const n = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attr)) n.setAttribute(k, v); return n; };

  function buildStrip() {
    const chart = svg("svg", { viewBox: "0 0 1000 100", preserveAspectRatio: "none", "aria-hidden": "true" });
    const area = svg("path", { class: "tcw-strip-area" });
    const hot = svg("g", { class: "tcw-strip-hot" });
    chart.append(area, hot);
    const cursor = el("i", { class: "tcw-strip-cursor" });
    const tip = el("span", { class: "tcw-strip-tip" });
    const track = el("div", { class: "tcw-strip-track", role: "button", tabindex: "0", "aria-label": "Chat activity over the last few minutes. Click a spike to replay it" }, chart, cursor, tip);
    const save = el("button", { type: "button", class: "tcw-strip-save", title: "Save the last 30 seconds as a video file, for Clip Radar" }, "Save last 30 s");
    const box = el("div", { id: "tcw-strip", class: "tcw-strip" }, track, save);
    const timeAt = (e) => { const r = track.getBoundingClientRect(); return span.from + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (span.to - span.from); };
    const nearest = (t) => { const p = peaks.find((x) => Math.abs(x.t - t) < 7000); return p ? p.t : t; };
    track.addEventListener("pointermove", (e) => {
      if (!span) return;
      const t = nearest(timeAt(e));
      const x = ((t - span.from) / (span.to - span.from)) * 100;
      const p = peaks.find((q) => q.t === t);
      cursor.style.left = x + "%";
      tip.style.left = Math.max(9, Math.min(91, x)) + "%";
      tip.textContent = V.clock((now() - t) / 1000) + " ago" + (p ? ` · chat ${p.times >= 2 ? Math.round(p.times) + "× busier" : "got busier"}` : "");
    });
    const stop = (e) => e.stopPropagation();
    for (const type of ["pointerdown", "mousedown", "dblclick"]) box.addEventListener(type, stop);
    track.addEventListener("click", (e) => { stop(e); if (span) startReplay(nearest(timeAt(e)), peaks); });
    track.addEventListener("keydown", (e) => { if (e.key === "Enter" && peaks[0]) { stop(e); startReplay(peaks[0].t, peaks); } });
    save.addEventListener("click", (e) => { stop(e); saveLast(); });
    return { box, area, hot, save };
  }

  async function drawStrip() {
    const group = on("rewind") && isLive() ? document.querySelector(".player-controls__right-control-group") : null;
    const bar = group && group.closest(".player-controls");
    if (!bar) return dropStrip();
    if (!info || info.ch !== channel() || Date.now() - info.t > 5000) await liveInfo();
    const first = info.segs.length ? info.segs[0].t : 0;
    const to = now();
    const from = Math.max(first, to - WINDOW);
    if (!first || to - from < 45000) return dropStrip(); // nothing to go back to yet
    span = { from, to };
    const line = V.pulseLine(pulse, from, to);
    peaks = V.pulsePeaks(line);
    if (!stripUi) stripUi = buildStrip();
    if (stripUi.box.parentElement !== bar) bar.prepend(stripUi.box);
    const top = Math.max(4, ...line.map((x) => x.v));
    const X = (t) => ((t - from) / (to - from)) * 1000;
    const Y = (v) => 96 - (v / top) * 88;
    const shape = (pts) => `M${X(pts[0].t).toFixed(1)} 100` + pts.map((q) => `L${X(q.t).toFixed(1)} ${Y(q.v).toFixed(1)}`).join("") + `L${X(pts[pts.length - 1].t).toFixed(1)} 100Z`;
    stripUi.area.setAttribute("d", shape(line));
    stripUi.hot.replaceChildren(...peaks.map((p) => svg("path", { d: shape(line.filter((q) => q.t >= p.start - 2000 && q.t <= p.t + 6000)) })));
  }
  function dropStrip() { if (stripUi && stripUi.box.isConnected) stripUi.box.remove(); }

  document.addEventListener("pointermove", (e) => {
    if (!on("rewind") || !(e.target instanceof Element) || Date.now() - lastMove < 300 || !e.target.closest(ROOT_SEL)) return;
    lastMove = Date.now();
    if (stripTimer) return;
    const go = () => {
      if (Date.now() - lastMove > 5000 || document.hidden) { clearInterval(stripTimer); stripTimer = 0; return; }
      drawStrip().catch((err) => C.debug("strip", err));
    };
    stripTimer = setInterval(go, 1000);
    go();
  }, { passive: true, capture: true });

  // ---------- wake me when they're back ----------

  let wake = null;

  function startWake() {
    if (wake) return true;
    const vid = P.mainVideo();
    if (!vid || !isLive()) { C.toast("Open a live stream first"); return false; }
    const cv = document.createElement("canvas");
    cv.width = 24;
    cv.height = 14;
    wake = { m: V.newWake(), g: cv.getContext("2d", { willReadFrequently: true }), ear: P.listen(), ch: channel(), lost: 0, timer: setInterval(wakeTick, 1000), t: Date.now() };
    fresh = 0;
    hush("wake", 0.001); // not zero: Side Eye still has to hear it
    setNote("wake", "Quiet until they're back", ["Stop", () => stopWake()]);
    return true;
  }

  function bands(ear) {
    const f = new Float32Array(ear.frequencyBinCount);
    ear.getFloatFrequencyData(f);
    const hz = ear.context.sampleRate / ear.fftSize;
    const out = new Array(8).fill(0);
    let sum = 0;
    for (let i = 1; i < f.length; i++) {
      const b = Math.floor(Math.log2((i * hz) / 60));
      if (b < 0 || b > 7) continue;
      const p = Math.pow(10, f[i] / 20); // -Infinity (silence) is 0
      out[b] += p;
      sum += p;
    }
    const vol = Math.max(0.0005, hushed ? hushed.volume : 1);
    return sum / vol > 0.02 ? out.map((x) => x / sum) : null;
  }

  function wakeTick() {
    if (!wake) return;
    if (wake.ch !== channel()) return stopWake();
    if (!quiet.has("wake")) return stopWake(); // you turned the sound up yourself
    const vid = P.mainVideo();
    if (!vid || vid.paused || vid.readyState < 2) {
      if (++wake.lost > 60) { stopWake(); C.toast("The stream stopped, so Side Eye isn't waiting any more"); }
      return;
    }
    wake.lost = 0;
    applyQuiet();
    const chat = fresh;
    fresh = 0;
    if (ad || (!P.onStream(skew) && V.adBreak(ads, P.playPos(skew, ads) || 0))) return; // an ad isn't them coming back
    let px = null;
    try {
      wake.g.drawImage(vid, 0, 0, 24, 14);
      const d = wake.g.getImageData(0, 0, 24, 14).data;
      px = new Uint8Array(24 * 14 * 3);
      for (let i = 0, o = 0; i < d.length; i += 4) { px[o++] = d[i]; px[o++] = d[i + 1]; px[o++] = d[i + 2]; }
    } catch (e) { C.debug("wake picture", e); }
    if (!wake.ear) wake.ear = P.listen();
    const why = V.wakeStep(wake.m, { px, bands: wake.ear ? bands(wake.ear) : null, chat });
    if (!why) return;
    C.debug("they're back:", why);
    const name = wake.ch;
    stopWake();
    setNote("after", "They're back", ["✕", () => setNote("after", "")]);
    clearTimeout(afterTimer);
    afterTimer = setTimeout(() => setNote("after", ""), 8000);
    browser.runtime.sendMessage({ type: "live:back", channel: name, name }).catch(() => {});
  }

  function stopWake() {
    if (!wake) return;
    clearInterval(wake.timer);
    if (wake.ear) try { wake.ear.disconnect(); } catch (e) { /* already gone */ }
    wake = null;
    P.unlisten();
    unhush("wake");
    setNote("wake", "");
  }

  // ---------- wiring ----------

  browser.runtime.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === "live:ads") onAds(msg);
    if (msg.type === "wake:set") { if (msg.on) startWake(); else stopWake(); return Promise.resolve({ on: !!wake }); }
    if (msg.type === "watch:get") {
      const line = V.pulseLine(pulse, now() - WINDOW, now());
      return Promise.resolve({ channel: isLive() ? channel() : "", wake: !!wake, peaks: V.pulsePeaks(line).map((p) => ({ t: p.t, times: p.times })), now: now(), rewind: on("rewind") });
    }
    if (msg.type === "watch:replay") {
      const line = V.pulseLine(pulse, now() - WINDOW, now());
      startReplay(Number(msg.t), V.pulsePeaks(line));
      return Promise.resolve(true);
    }
  });

  function reset() {
    stopWake();
    stopReplay();
    clearInterval(adTimer);
    clearTimeout(afterTimer);
    adTimer = 0;
    ad = null;
    ads = [];
    info = null;
    pulse = V.newPulse();
    began = Date.now();
    delays.length = 0;
    buffers.length = 0;
    quiet.clear();
    applyQuiet();
    notes.clear();
    drawPill();
    dropStrip();
  }

  C.attach({
    line: (line, m) => {
      if (!m.live) return;
      fresh++;
      V.pulseAdd(pulse, now(), m.login);
    },
    nav: () => { reset(); askAds(); },
    settings: (s, keys) => {
      if (!keys) return;
      if (keys.has("enabled") && !s.enabled) return reset();
      if (keys.has("adRecovery") && !s.adRecovery) { quiet.delete("ad"); applyQuiet(); setNote("ad", ""); ad = null; }
      if (keys.has("rewind") && !s.rewind) { stopReplay(); dropStrip(); }
    }
  });

  C.every(() => {
    if (!on("adRecovery") || !isLive()) return;
    health();
    if (ad || P.catchingUp() || Date.now() - stalledAt < 10000) return;
    const d = P.delayInfo();
    const b = behind();
    if (!d || b == null || d.vid.paused) return;
    delays.push(b);
    if (d.buffer != null) buffers.push(d.buffer);
    // about three minutes, so it follows a set-up that changes but not the ad itself
    if (delays.length > 90) { delays.shift(); buffers.shift(); }
  }, true);

  askAds();

  C.watch = { busy: () => notes.size > 0, startWake, stopWake, waking: () => !!wake, startReplay, stopReplay, saveLast, onAds };
})();
