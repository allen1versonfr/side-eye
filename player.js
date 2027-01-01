/* Player tools: stream delay next to the watch time, a prompt to catch up to live, stable volume (automatic leveling), an audio compressor (with
 * presets, makeup gain and a safety limiter), volume boost, mono, scroll-wheel volume, middle-click mute and
 * per-channel volume memory.
 *
 * Volume goes through Twitch's own player when we can reach it (so its slider stays in sync), otherwise the
 * <video> element. Audio processing uses Web Audio; a video is only routed through it once you actually turn
 * on the compressor, boost or mono, and only after the page is allowed to play sound (a click or key press),
 * so it can never leave the stream silent. */
(() => {
  "use strict";
  const C = globalThis.TCWChat;
  if (!C || C.player || !C.isTop) return;
  const S = () => C.settings;
  const el = (...a) => C.el(...a);

  const VIEWERS_SEL = "[data-a-target='animated-channel-viewers-count'], [data-a-target='channel-viewers-count'], [data-a-target*='viewers-count' i]";
  const PLAYER_SEL = "[data-a-target='video-player'], .video-player";
  const CONTROLS_SEL = ".player-controls__right-control-group, [data-a-target='player-controls'] .player-controls__right-control-group";

  // threshold dB, knee dB, ratio, attack s, release s, makeup gain
  const PRESETS = {
    light: [-24, 30, 3, 0.01, 0.25, 1.4],
    medium: [-40, 30, 8, 0.005, 0.25, 2.2],
    strong: [-50, 40, 15, 0.003, 0.3, 3.0]
  };

  // ---------- Twitch's player ----------

  function mainVideo() {
    let best = null;
    let bestArea = 200 * 110;
    for (const v of document.querySelectorAll("video:not(.tcw-replay)")) { // a replay (watch.js) lies on top of the live one
      const r = v.getBoundingClientRect();
      if (r.width * r.height >= bestArea) { best = v; bestArea = r.width * r.height; }
    }
    return best;
  }

  // The page's media player object, found through React's internals (read-only lookups, like 7TV and FFZ do).
  // It's searched upward from the <video> element and from the player container, since the component that
  // holds it sits somewhere between the two. A miss isn't remembered, so a player that loads late is still found.
  let instCache = null;
  function fiberOf(node) {
    const page = node.wrappedJSObject || node;
    const key = Object.keys(page).find((k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
    return key ? page[key] : null;
  }
  function instanceFrom(p) {
    if (!p) return null;
    for (const c of [p.mediaPlayerInstance, p.player, p.mediaPlayer, p.playerInstance]) {
      if (c && typeof c.getVolume === "function") return c;
    }
    return null;
  }
  function playerInstance() {
    const vid = mainVideo();
    const root = document.querySelector(PLAYER_SEL);
    if (!vid && !root) return null;
    if (instCache && instCache.vid === vid && instCache.root === root) return instCache.inst;
    let inst = null;
    for (const start of [vid, root]) {
      if (!start || inst) continue;
      try {
        let f = fiberOf(start);
        for (let i = 0; f && i < 200 && !inst; i++, f = f.return) {
          inst = instanceFrom(f.memoizedProps) || instanceFrom(f.stateNode && f.stateNode.props);
        }
      } catch (e) {
        C.debug("player lookup failed", e);
      }
    }
    if (inst) instCache = { vid, root, inst };
    return inst;
  }

  function call(inst, fn, ...args) {
    try { return inst && typeof inst[fn] === "function" ? inst[fn](...args) : undefined; } catch (e) { return undefined; }
  }

  function getVolume() {
    const inst = playerInstance();
    const v = call(inst, "getVolume");
    const muted = call(inst, "isMuted");
    const vid = mainVideo();
    return {
      volume: typeof v === "number" ? v : vid ? vid.volume : 1,
      muted: typeof muted === "boolean" ? muted : vid ? vid.muted : false
    };
  }

  function setVolume(v, muted) {
    v = Math.max(0, Math.min(1, Math.round(v * 100) / 100));
    const inst = playerInstance();
    if (inst && typeof inst.setVolume === "function") {
      call(inst, "setVolume", v);
      if (muted != null) call(inst, "setMuted", muted);
    } else {
      const vid = mainVideo();
      if (!vid) return;
      vid.volume = v;
      if (muted != null) vid.muted = muted;
    }
  }

  // ---------- stream delay ----------

  function delayInfo() {
    const vid = mainVideo();
    if (!vid) return null;
    let buffer = null;
    try {
      if (vid.buffered.length) buffer = Math.max(0, vid.buffered.end(vid.buffered.length - 1) - vid.currentTime);
    } catch (e) { /* no buffer yet */ }
    let lat = call(playerInstance(), "getLiveLatency");
    if (!(typeof lat === "number" && lat > 0 && lat < 600)) lat = statsLatency();
    return { latency: lat, buffer, vid };
  }

  // Twitch's own "Video Stats" overlay (gear → Advanced → Video Stats), when it's open.
  function statsLatency() {
    for (const row of document.querySelectorAll("[data-a-target='player-overlay-video-stats'] tr, .tw-video-stats tr, [data-a-target='player-overlay-video-stats'] div")) {
      const t = row.textContent || "";
      if (!/latency to (the )?broadcaster/i.test(t)) continue;
      const m = /(\d+(?:\.\d+)?)\s*(s|sec|ms)/i.exec(t.replace(/latency to (the )?broadcaster/i, ""));
      if (m) {
        const v = Number(m[1]) / (m[2].toLowerCase() === "ms" ? 1000 : 1);
        if (v > 0 && v < 600) return v;
      }
    }
    return null;
  }

  function catchUp() {
    const d = delayInfo();
    if (!d || !d.vid || !d.vid.buffered.length || !isLive(d.vid)) return;
    const end = d.vid.buffered.end(d.vid.buffered.length - 1);
    if (end - d.vid.currentTime > 1.5) {
      d.vid.currentTime = end - 1;
      C.toast("Jumped closer to live");
    } else {
      C.toast("Already as close to live as the player allows");
    }
  }

  function delayText(d) {
    const main = d.latency != null ? d.latency : d.buffer;
    const parts = [];
    if (d.latency != null) parts.push(`Delay to the streamer: ${d.latency.toFixed(1)} s`);
    if (d.buffer != null) parts.push(`buffered: ${d.buffer.toFixed(1)} s`);
    const title = parts.join(" · ") +
      (d.latency == null ? " (Twitch's player didn't report the full delay, so this is how much video is buffered)" : "") +
      ". Click to jump closer to live.";
    return { main, label: "⏳ " + main.toFixed(1) + "s", title };
  }

  function styleDelay(node, t) {
    node.textContent = t.label;
    node.title = t.title;
    node.setAttribute("aria-label", t.title);
    node.classList.toggle("tcw-delay-mid", t.main >= 4 && t.main < 8);
    node.classList.toggle("tcw-delay-high", t.main >= 8);
  }

  function delayNode(id, cls) {
    let n = document.getElementById(id);
    if (!n) {
      n = el("span", { id, class: cls, role: "button", tabindex: "0" });
      n.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); catchUp(); });
      n.addEventListener("keydown", (e) => { if (e.key === "Enter") catchUp(); });
    }
    return n;
  }

  // Shown in two places: next to the viewer count (with the watch time) and in the player's control bar,
  // so it's visible even in layouts where Twitch hides or renames the viewer count.
  function updateDelayBadge() {
    const d = S().delayBadge ? delayInfo() : null;
    const ok = d && (d.latency != null || d.buffer != null) && !d.vid.paused && isLive(d.vid); // a VOD or clip has no delay
    const t = ok ? delayText(d) : null;
    C.debug("delay", d && { latency: d.latency, buffer: d.buffer });

    const anchor = ok ? document.querySelector(VIEWERS_SEL) : null;
    if (!anchor) {
      const old = document.getElementById("tcw-delay-badge");
      if (old) old.remove();
    } else {
      const badge = delayNode("tcw-delay-badge", "tcw-watch tcw-delay");
      styleDelay(badge, t);
      const watch = document.getElementById("tcw-watch-badge");
      const after = watch && watch.isConnected && watch.parentElement === anchor.parentElement ? watch : anchor;
      if (after.nextElementSibling !== badge) after.after(badge);
    }

    const group = ok ? document.querySelector(CONTROLS_SEL) : null;
    const root = ok ? document.querySelector(PLAYER_SEL) : null;
    const chip = document.getElementById("tcw-delay-chip");
    if (!group && !root) {
      if (chip) chip.remove();
      return;
    }
    const c = delayNode("tcw-delay-chip", "tcw-delay-chip");
    styleDelay(c, t);
    if (group) {
      c.classList.remove("tcw-delay-float");
      const btn = document.getElementById("tcw-audio-btn");
      if (btn && btn.parentElement === group) { if (btn.nextElementSibling !== c) btn.after(c); }
      else if (c.parentElement !== group) group.prepend(c);
    } else {
      c.classList.add("tcw-delay-float"); // no control bar found: a small label in the player's corner
      if (c.parentElement !== root) root.append(c);
    }
  }

  // ---------- catch-up prompt ----------
  // When you've fallen behind, a small prompt under the delay offers to catch up. Accepting plays the stream
  // slightly faster until it's close to live. Nothing speeds up without your click.

  let catching = null;      // the <video> being sped up
  let catchTimer = 0;
  let behindTicks = 0;
  let catchDismissed = false; // until you open another channel

  function isLive(vid) {
    if (/^\/videos\/|\/(clip|v)\//.test(location.pathname)) return false;
    const d = Number(call(playerInstance(), "getDuration"));
    const dur = d > 0 ? d : vid.duration;
    return !(isFinite(dur) && dur < 1e6); // Twitch reports live streams as endless (or an absurdly long time)
  }

  function catchState() {
    const d = delayInfo();
    return d && { vid: d.vid, ...TCWChatLib.catchUpPlan(d, Math.max(4, Number(S().catchupAt) || 8)) };
  }

  function stopCatchUp(message) {
    if (!catching) return;
    clearInterval(catchTimer);
    catching.removeEventListener("waiting", onStall);
    catching.playbackRate = 1;
    catching = null;
    behindTicks = 0;
    updateCatchPrompt();
    if (message) C.toast(message);
  }

  function onStall() {
    stopCatchUp("Stopped catching up: the stream needs to buffer");
  }

  function startCatchUp() {
    const st = catchState();
    if (catching || !st || st.done || st.vid.paused) return updateCatchPrompt();
    catching = st.vid;
    catching.addEventListener("waiting", onStall);
    catching.playbackRate = TCWChatLib.CATCHUP.rate;
    catchTimer = setInterval(catchTick, 500);
    updateCatchPrompt();
  }

  function catchTick() {
    const st = catchState();
    if (!st || st.vid !== catching || st.vid.paused) return stopCatchUp();
    if (st.done) return stopCatchUp(`Caught up: ${st.delay.toFixed(1)} s behind`);
    if (catching.playbackRate !== TCWChatLib.CATCHUP.rate) catching.playbackRate = TCWChatLib.CATCHUP.rate;
    updateCatchPrompt();
  }

  // every 2 s: three in a row, so a short hiccup doesn't bring up the prompt
  function checkBehind() {
    if (catching) return;
    // not while the corner of the player already says something (an ad, a replay, a break)
    const busy = !!C.watch && C.watch.busy();
    const st = S().catchupPrompt && S().enabled && !catchDismissed && !busy ? catchState() : null;
    behindTicks = st && st.offer && !st.vid.paused && isLive(st.vid) ? behindTicks + 1 : 0;
    updateCatchPrompt();
  }

  function hideCatchPrompt() {
    if (catching) return;
    behindTicks = 0;
    updateCatchPrompt();
  }

  function resetCatchUp() {
    stopCatchUp();
    catchDismissed = false;
    behindTicks = 0;
    updateCatchPrompt();
  }

  function updateCatchPrompt() {
    let box = document.getElementById("tcw-catchup");
    const st = catching || behindTicks >= 3 ? catchState() : null;
    if (!st) { if (box) box.remove(); return; }
    if (!box) {
      const go = el("button", { type: "button", class: "tcw-btn tcw-primary" });
      go.addEventListener("click", (e) => { e.stopPropagation(); if (catching) stopCatchUp(); else startCatchUp(); });
      const no = el("button", { type: "button", class: "tcw-btn tcw-icon", title: "Not on this stream", "aria-label": "Don't offer to catch up on this stream" }, "✕");
      no.addEventListener("click", (e) => { e.stopPropagation(); catchDismissed = true; behindTicks = 0; stopCatchUp(); updateCatchPrompt(); });
      box = el("div", { id: "tcw-catchup", class: "tcw-catchup", role: "group", "aria-label": "Catch up to live" }, el("span", {}), go, no);
    }
    const [text, go] = box.children;
    const secs = Math.max(1, Math.round(st.gain / (TCWChatLib.CATCHUP.rate - 1)));
    text.textContent = catching ? `Catching up… ${st.delay.toFixed(1)} s behind` : `You're ${st.delay.toFixed(0)} s behind`;
    go.textContent = catching ? "Stop" : "Catch up";
    go.title = catching ? "Back to normal speed" : `Plays slightly faster (${TCWChatLib.CATCHUP.rate}×) for about ${secs} s`;
    placeCatchPrompt(box);
  }

  // Under the delay below the video; if that isn't on screen (fullscreen, theater mode), above the player controls.
  function placeCatchPrompt(box = document.getElementById("tcw-catchup")) {
    if (!box) return;
    const badge = document.getElementById("tcw-delay-badge");
    const r = badge && !document.fullscreenElement ? badge.getBoundingClientRect() : null;
    const top = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
    const seen = !!r && r.width > 0 && r.bottom + 44 < window.innerHeight && !!top && (badge.contains(top) || box.contains(top));
    const root = seen ? document.body : document.querySelector(PLAYER_SEL);
    if (!root) return box.remove();
    if (box.parentElement !== root) root.append(box);
    box.classList.toggle("tcw-in-player", !seen);
    box.style.left = seen ? Math.max(8, Math.min(r.left, window.innerWidth - box.offsetWidth - 8)) + "px" : "";
    box.style.top = seen ? r.bottom + 6 + "px" : "";
  }

  window.addEventListener("scroll", () => placeCatchPrompt(), { passive: true, capture: true });
  window.addEventListener("resize", () => placeCatchPrompt(), { passive: true });
  document.addEventListener("fullscreenchange", () => placeCatchPrompt());

  // ---------- VIP chat banners ----------

  const VIP_BANNER_DURATION = 12000;
  const VIP_QUEUE_LIMIT = 3;
  const vipQueue = [];
  let vipBanner = null;
  let vipTimer = 0;

  function closeVipBanner() {
    clearTimeout(vipTimer);
    vipBanner?.remove();
    vipBanner = null;
  }

  function clearVipBanners() {
    vipQueue.length = 0;
    closeVipBanner();
  }

  function nextVipBanner() {
    closeVipBanner();
    const root = document.querySelector(PLAYER_SEL);
    if (!S().enabled || !root || document.hidden) return clearVipBanners();

    const current = location.pathname;
    while (vipQueue.length) {
      const { login, display, text, color, path, time } = vipQueue.shift();
      const user = C.users.get(login);
      if (path !== current || Date.now() - time > VIP_BANNER_DURATION * VIP_QUEUE_LIMIT || !user?.enabled || !user.vip) continue;
      vipBanner = el("div", { class: "tcw-vip-banner", style: { "--tcw-vip-color": color } },
        el("div", { class: "tcw-vip-copy", role: "status" },
          el("strong", {}, display), el("span", {}, text.trim().slice(0, 500))),
        el("button", { type: "button", title: "Dismiss VIP message", "aria-label": "Dismiss VIP message" }, "×"));
      const dismiss = vipBanner.querySelector("button");
      dismiss.addEventListener("click", (event) => {
        event.stopPropagation();
        nextVipBanner();
      });
      root.append(vipBanner);
      vipTimer = setTimeout(nextVipBanner, VIP_BANNER_DURATION);
      break;
    }
  }

  function showVipBanner(message) {
    if (document.hidden) return;
    vipQueue.push({ ...message, path: location.pathname, time: Date.now() });
    if (vipQueue.length > VIP_QUEUE_LIMIT) vipQueue.shift();
    if (!vipBanner?.isConnected) nextVipBanner();
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearVipBanners();
  });

  // ---------- audio processing ----------

  let ctx = null;
  const graphs = new WeakMap(); // video -> { src, mono, level, comp, makeup, boost, limiter, hp, meter, sink }
  let gestured = false;
  let lastInput = 0; // when you last clicked, pressed a key or scrolled on the page

  // Once a stream's sound goes through our audio context, the stream is silent whenever that context isn't
  // running (Firefox can suspend it, e.g. when the audio device changes), even though the player says unmuted.
  // So it's started again right away instead of waiting for your next click.
  function newContext() {
    ctx = new AudioContext();
    ctx.addEventListener("statechange", () => {
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
    });
  }
  document.addEventListener("visibilitychange", () => {
    if (ctx && ctx.state === "suspended") ctx.resume().catch(() => {});
  });

  function wantProcessing() {
    const s = S();
    return s.audioComp !== "off" || Number(s.audioBoost) > 100 || s.audioMono || levelOn();
  }

  function levelOn() {
    return !!TCWChatLib.LEVEL_PRESETS[S().audioLevel];
  }

  function graphFor(vid) {
    let g = graphs.get(vid);
    if (g) return g;
    if (!ctx) newContext();
    if (ctx.state !== "running") return null; // never route audio into a context that can't play
    let src;
    try {
      src = ctx.createMediaElementSource(vid);
    } catch (e) {
      return null; // already routed by an earlier copy of the add-on; Twitch gives the next stream a fresh video
    }
    const mono = ctx.createGain();
    const level = ctx.createGain(); // stable volume: turned up and down by the leveler below
    const hp = ctx.createBiquadFilter(); // its ears: bass counts less, like loudness meters do
    hp.type = "highpass";
    hp.frequency.value = 100;
    const shelf = ctx.createBiquadFilter(); // ...and presence/treble a bit more (roughly the K-weighting loudness meters use)
    shelf.type = "highshelf";
    shelf.frequency.value = 1500;
    shelf.gain.value = 4;
    const meter = ctx.createAnalyser();
    meter.fftSize = 2048;
    const peaks = ctx.createAnalyser();
    peaks.fftSize = 4096;
    const sink = ctx.createGain(); // keeps the meter running without adding sound
    sink.gain.value = 0;
    const comp = ctx.createDynamicsCompressor();
    const makeup = ctx.createGain();
    const boost = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -1;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.1;
    g = { src, mono, level, comp, makeup, boost, limiter, hp, shelf, meter, peaks, sink };
    graphs.set(vid, g);
    vid.addEventListener("playing", () => { if (g.off) wire(g, vid); });
    wire(g, vid);
    vid.addEventListener("volumechange", () => updateThreshold(g, vid));
    return g;
  }

  function updateThreshold(g, vid) {
    const preset = PRESETS[S().audioComp];
    if (!preset) return;
    const offset = levelOn() ? 20 * Math.log10(Math.max(0.001, vid.volume)) : 0;
    g.comp.threshold.setTargetAtTime(Math.max(-100, preset[0] + offset), ctx.currentTime, 0.03);
  }

  // Twitch swaps in a fresh <video> now and then. The sound stages of one that has been gone for a while are let go;
  // if it ever plays again, they're connected again.
  const gone = new Map(); // video -> when it left the page
  function releaseOld(now) {
    for (const [vid, t] of gone) {
      const g = graphs.get(vid);
      if (vid.isConnected || !g) gone.delete(vid);
      else if (now - t > 30000 && vid.paused) {
        gone.delete(vid);
        g.off = true;
        unplug(g);
      }
    }
  }

  function unplug(g) {
    for (const n of Object.values(g)) if (n && typeof n.disconnect === "function") try { n.disconnect(); } catch (e) { /* not connected */ }
  }

  // Connects only the stages that are in use, so "off" really is the untouched sound.
  function wire(g, vid) {
    const s = S();
    g.off = false;
    unplug(g);
    if (ear && ear.g === g) g.src.connect(ear.node);
    const chain = [g.src];
    if (s.audioMono) {
      g.mono.channelCount = 1;
      g.mono.channelCountMode = "explicit";
      g.mono.channelInterpretation = "speakers";
      chain.push(g.mono);
    }
    const leveling = levelOn();
    const p = PRESETS[s.audioComp];
    if (p) {
      const [, knee, ratio, attack, release, gain] = p;
      updateThreshold(g, vid);
      g.comp.knee.value = knee;
      g.comp.ratio.value = ratio;
      g.comp.attack.value = attack;
      g.comp.release.value = release;
      g.makeup.gain.value = gain;
      chain.push(g.comp, g.makeup);
    }
    g.boost.gain.value = Math.max(100, Math.min(400, Number(s.audioBoost) || 100)) / 100;
    if (leveling) {
      const tap = chain[chain.length - 1];
      tap.connect(g.hp);
      tap.connect(g.peaks);
      g.hp.connect(g.shelf);
      g.shelf.connect(g.meter);
      g.meter.connect(g.sink);
      g.peaks.connect(g.sink);
      g.sink.connect(ctx.destination);
      resetLevel(g);
      chain.push(g.level);
    } else {
      g.lvl = null;
      g.levelKey = null;
      g.level.gain.cancelScheduledValues(ctx.currentTime);
      g.level.gain.value = 1;
    }
    if (g.boost.gain.value > 1) chain.push(g.boost);
    if (p || g.boost.gain.value > 1 || leveling) chain.push(g.limiter);
    chain.push(ctx.destination);
    for (let i = 0; i < chain.length - 1; i++) chain[i].connect(chain[i + 1]);
  }

  async function applyAudio() {
    const vid = mainVideo();
    if (!vid) return;
    const g = graphs.get(vid);
    if (g) return wire(g, vid);
    if (!wantProcessing() || !gestured) return;
    try {
      if (!ctx) newContext();
      if (ctx.state !== "running") await ctx.resume().catch(() => {});
      graphFor(vid);
    } catch (e) {
      C.debug("audio processing unavailable", e);
    }
  }

  // ---------- stable volume ----------
  // Measures how loud the stream is (before your own volume) and turns the level stage up or down to keep it even.

  let levelBuf = null;
  let peakBuf = null;

  // Each channel's settled level is remembered, so a new stream, a refresh or the next visit starts at the right
  // volume instead of taking a few seconds to find it. Stored only on this computer.
  let levelMem = {};
  let levelSaved = 0;
  browser.storage.local.get("levelMem").then((d) => { levelMem = d.levelMem && typeof d.levelMem === "object" ? d.levelMem : {}; }).catch(() => {});

  function levelKey() {
    return channelNow() || (/^\/videos\/\d+/.exec(location.pathname) || [])[0] || "";
  }

  function resetLevel(g) {
    const key = levelKey();
    const { audioLevel, audioComp, audioMono } = S();
    const mode = [audioLevel, audioComp, audioMono].join("/");
    if (g.levelKey === key && g.levelMode === mode) return;
    g.levelKey = key;
    g.levelMode = mode;
    g.levelAt = 0;
    g.peakDb = -Infinity;
    const m = levelMem[key];
    const valid = m && m.mode === mode && Date.now() - m.t <= 30 * 86400000;
    g.lvl = valid ? { gain: Number(m.gain) || 0, loud: Number(m.loud) || TCWChatLib.LEVEL_TARGET, hold: 0 } : null;
    g.level.gain.cancelScheduledValues(ctx.currentTime);
    g.level.gain.value = g.lvl ? Math.pow(10, g.lvl.gain / 20) : 1;
  }

  function saveLevel(g) {
    const { levelKey: key, lvl, levelMode: mode } = g;
    if (!key || !lvl || Date.now() - levelSaved < 15000) return;
    levelSaved = Date.now();
    levelMem[key] = { mode, gain: Math.round(lvl.gain * 10) / 10, loud: Math.round(lvl.loud * 10) / 10, t: Date.now() };
    const keys = Object.keys(levelMem);
    if (keys.length > 200) {
      keys.sort((a, b) => levelMem[a].t - levelMem[b].t);
      for (const k of keys.slice(0, keys.length - 200)) delete levelMem[k];
    }
    browser.storage.local.set({ levelMem }).catch(() => {});
  }

  function levelTick() {
    if (!levelOn() || !ctx) return;
    // measuring every video on the page 20 times a second would make Firefox redo its layout each time
    const vid = watchedVideo && watchedVideo.isConnected ? watchedVideo : mainVideo();
    const g = vid && graphs.get(vid);
    if (!g) return;
    resetLevel(g);
    const now = performance.now();
    const dt = g.levelAt ? Math.min(0.25, (now - g.levelAt) / 1000) : 0.05;
    g.levelAt = now;
    if (vid.paused || vid.muted || vid.volume <= 0) return; // nothing to measure; keep the current level
    if (!levelBuf || levelBuf.length !== g.meter.fftSize) levelBuf = new Float32Array(g.meter.fftSize);
    g.meter.getFloatTimeDomainData(levelBuf);
    let sum = 0;
    for (let i = 0; i < levelBuf.length; i++) sum += levelBuf[i] * levelBuf[i];
    const rms = Math.sqrt(sum / levelBuf.length);
    // the element's own volume is applied before us; take it back out so your slider still means what it says
    const inDb = rms > 0 ? 20 * Math.log10(rms) - 20 * Math.log10(vid.volume) : -100;
    if (!peakBuf || peakBuf.length !== g.peaks.fftSize) peakBuf = new Float32Array(g.peaks.fftSize);
    g.peaks.getFloatTimeDomainData(peakBuf);
    let peak = 0;
    for (const sample of peakBuf) peak = Math.max(peak, Math.abs(sample));
    // Reserve headroom for the user's boost. The limiter still catches peaks between measurements.
    g.peakDb = Math.max(20 * Math.log10(peak), g.peakDb - 12 * dt);
    const boostedPeak = g.peakDb + 20 * Math.log10(g.boost.gain.value);
    g.lvl = TCWChatLib.levelerStep(g.lvl, inDb, dt, S().audioLevel, boostedPeak);
    g.level.gain.setTargetAtTime(Math.pow(10, g.lvl.gain / 20), ctx.currentTime, g.lvl.hold === 2 ? 0.005 : 0.04);
    if (inDb >= -50) saveLevel(g);
  }

  function onGesture() {
    gestured = true;
    lastInput = Date.now();
    if (ctx && ctx.state !== "running") ctx.resume().catch(() => {});
    applyAudio();
  }
  window.addEventListener("pointerdown", onGesture, true);
  window.addEventListener("keydown", onGesture, true);

  // ---------- volume: wheel, middle click, OSD, memory ----------

  let osdTimer = 0;
  function osd(text) {
    const root = document.querySelector(PLAYER_SEL);
    if (!root) return;
    let box = document.getElementById("tcw-osd");
    if (!box) box = el("div", { id: "tcw-osd", class: "tcw-osd" });
    if (box.parentElement !== root) root.append(box);
    box.textContent = text;
    box.hidden = false;
    clearTimeout(osdTimer);
    osdTimer = setTimeout(() => { box.hidden = true; }, 900);
  }

  function volumeText(v, muted) {
    const boost = Number(S().audioBoost) > 100 && graphs.get(mainVideo()) ? ` (+${S().audioBoost - 100}% boost)` : "";
    return muted ? "🔇 Muted" : `🔊 ${Math.round(v * 100)}%${boost}`;
  }

  function overVideo(e) {
    const t = e.target instanceof Element ? e.target : null;
    if (!t || !t.closest(PLAYER_SEL)) return false;
    // leave Twitch's menus and the chat overlay alone
    return !t.closest("[role='menu'], [role='dialog'], .tcw-audio, input, select, textarea, .chat-shell");
  }

  window.addEventListener("wheel", (e) => {
    if (!S().wheelVolume || e.ctrlKey || !overVideo(e)) return;
    lastInput = Date.now();
    const vid = mainVideo();
    if (!vid) return;
    e.preventDefault();
    e.stopPropagation();
    const step = Math.max(1, Math.min(25, Number(S().volumeStep) || 5)) / 100 * (e.shiftKey ? 0.2 : 1);
    const cur = getVolume();
    const next = cur.volume + (e.deltaY < 0 ? step : -step);
    setVolume(next, next <= 0 ? null : false);
    osd(volumeText(Math.max(0, Math.min(1, next)), false));
  }, { capture: true, passive: false });

  window.addEventListener("mousedown", (e) => {
    // middle-clicking a link or button (to open it in a new tab) shouldn't mute the stream
    if (e.button !== 1 || !S().wheelVolume || !overVideo(e) || e.target.closest("a, button, [role='button']")) return;
    e.preventDefault();
    const cur = getVolume();
    setVolume(cur.volume, !cur.muted);
    osd(volumeText(cur.volume, !cur.muted));
  }, true);

  // per-channel volume memory
  let volChannel = "";
  let saveTimer = 0;
  let restoring = 0;

  function channelNow() {
    const parts = location.pathname.split("/").filter(Boolean);
    return parts.length === 1 && /^[a-z0-9_]{1,25}$/i.test(parts[0]) ? parts[0].toLowerCase() : "";
  }

  async function restoreVolume(ch) {
    if (!S().rememberVolume || !ch) return;
    const d = await browser.storage.local.get("channelVolumes").catch(() => ({}));
    const v = d.channelVolumes && d.channelVolumes[ch];
    if (!v || typeof v.v !== "number" || channelNow() !== ch) return; // you may have moved on by now
    restoring = Date.now();
    // only the volume level comes back, never "muted": a channel muted once (or by Twitch on its own) shouldn't
    // stay muted on every later visit
    setVolume(v.v, null);
  }

  function rememberVolume() {
    const ch = volChannel;
    if (!S().rememberVolume || !ch || channelNow() !== ch || Date.now() - restoring < 3000) return;
    // only remember changes you made; Twitch also changes volume/mute by itself (autoplay, ads, loading a channel)
    if (Date.now() - lastInput > 2000) return;
    const { volume, muted } = getVolume(); // now, not when it's saved: by then another channel may be open
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      const d = await browser.storage.local.get("channelVolumes").catch(() => ({}));
      const all = d.channelVolumes && typeof d.channelVolumes === "object" ? d.channelVolumes : {};
      delete all[ch];
      all[ch] = { v: Math.round(volume * 100) / 100, m: muted };
      const keys = Object.keys(all);
      if (keys.length > 300) for (const k of keys.slice(0, keys.length - 300)) delete all[k];
      browser.storage.local.set({ channelVolumes: all }).catch(() => {});
    }, 1500);
  }

  let watchedVideo = null;
  setInterval(levelTick, 50);
  function trackVideo() {
    const vid = mainVideo();
    if (gone.size) releaseOld(Date.now());
    if (vid === watchedVideo) return;
    if (watchedVideo && graphs.has(watchedVideo)) gone.set(watchedVideo, Date.now());
    watchedVideo = vid;
    if (vid) vid.addEventListener("volumechange", rememberVolume);
    applyAudio();
  }

  // ---------- refresh button ----------
  // Reloads the stream inside Twitch's player, the way FFZ's "reset player" does: the React component that feeds
  // the player its source (the one with setSrc) is asked to set it again. VODs go back to where they were.
  // If that component can't be found, the page is reloaded instead.

  function sourceComponent() {
    const starts = [mainVideo(), document.querySelector(PLAYER_SEL)].filter(Boolean);
    for (const start of starts) {
      try {
        let f = fiberOf(start);
        for (let i = 0; f && i < 200; i++, f = f.return) {
          const n = f.stateNode;
          if (n && typeof n.setSrc === "function" && typeof n.setInitialPlaybackSettings === "function") return n;
        }
      } catch (e) {
        C.debug("player source lookup failed", e);
      }
    }
    return null;
  }

  let refreshing = false;
  async function refreshPlayer() {
    if (refreshing) return;
    const src = sourceComponent();
    if (!src) {
      C.toast("Reloading the page (couldn't reach Twitch's player)");
      setTimeout(() => location.reload(), 600);
      return;
    }
    refreshing = true;
    const btn = document.getElementById("tcw-refresh-btn");
    if (btn) btn.classList.add("tcw-spin");
    const inst = playerInstance();
    const dur = Number(call(inst, "getDuration"));
    const pos = isFinite(dur) && dur > 0 ? Number(call(inst, "getPosition")) : -1;
    const done = () => {
      refreshing = false;
      setTimeout(() => { const b = document.getElementById("tcw-refresh-btn"); if (b) b.classList.remove("tcw-spin"); }, 800);
    };
    let job;
    try {
      const arg = typeof cloneInto === "function" ? cloneInto({ isNewMediaPlayerInstance: false }, window) : { isNewMediaPlayerInstance: false };
      job = src.setSrc(arg);
    } catch (e) {
      C.debug("player refresh failed", e);
      done();
      C.toast("Reloading the page (Twitch's player didn't refresh)");
      setTimeout(() => location.reload(), 600);
      return;
    }
    try { await job; } catch (e) { C.debug("player refresh: setSrc rejected", e); }
    instCache = null;
    if (pos > 0) setTimeout(() => call(playerInstance(), "seekTo", pos), 250);
    C.toast("Player refreshed");
    done();
  }

  function ensureRefreshButton() {
    const group = S().refreshButton ? document.querySelector(CONTROLS_SEL) : null;
    const old = document.getElementById("tcw-refresh-btn");
    if (!group) { if (old && !S().refreshButton) old.remove(); return; }
    if (old && group.contains(old)) return;
    if (old) old.remove();
    const b = el("button", { id: "tcw-refresh-btn", class: "tcw-player-btn", title: "Refresh player (Side Eye)", "aria-label": "Refresh player (Side Eye)" }, "⟳");
    b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); refreshPlayer(); });
    group.prepend(b);
  }

  // ---------- audio panel (button in the player controls) ----------

  let panel = null;

  function ensureButton() {
    const group = S().audioButton ? document.querySelector(CONTROLS_SEL) : null;
    const old = document.getElementById("tcw-audio-btn");
    if (!group) { if (old && !S().audioButton) old.remove(); return; }
    if (old && group.contains(old)) return;
    if (old) old.remove();
    const b = el("button", { id: "tcw-audio-btn", class: "tcw-player-btn", title: "Audio (Side Eye)", "aria-label": "Audio settings (Side Eye)" }, "🎚");
    b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); togglePanel(b); });
    group.prepend(b);
  }

  function save(patch) {
    browser.runtime.sendMessage({ type: "setSettings", patch }).catch(() => {});
  }

  function togglePanel(btn) {
    if (panel) return closePanel();
    const box = el("div", { class: "tcw-audio", role: "dialog", "aria-label": "Audio" });
    (document.body || document.documentElement).append(box);
    panel = { box, btn, meter: null };
    renderPanel();
  }

  function closePanel() {
    if (!panel) return;
    panel.box.remove();
    panel = null;
  }

  function renderPanel() {
    if (!panel) return;
    const s = S();
    const comp = el("select", { "aria-label": "Compressor" },
      [["off", "Off"], ["light", "Light"], ["medium", "Medium (like 7TV)"], ["strong", "Strong (night mode)"]]
        .map(([v, t]) => el("option", { value: v }, t)));
    comp.value = s.audioComp;
    comp.addEventListener("change", () => save({ audioComp: comp.value }));
    const boost = el("input", { type: "range", min: "100", max: "400", step: "10", value: String(s.audioBoost), "aria-label": "Volume boost" });
    const boostOut = el("output", {}, s.audioBoost + "%");
    boost.addEventListener("input", () => { boostOut.textContent = boost.value + "%"; });
    boost.addEventListener("change", () => save({ audioBoost: Number(boost.value) }));
    const level = el("select", { "aria-label": "Stable volume" },
      [["off", "Off"], ["gentle", "Gentle"], ["normal", "Normal"], ["strong", "Strong"]]
        .map(([v, t]) => el("option", { value: v }, t)));
    level.value = s.audioLevel in TCWChatLib.LEVEL_PRESETS ? s.audioLevel : "off";
    level.addEventListener("change", () => save({ audioLevel: level.value }));
    const mono = el("input", { type: "checkbox", checked: s.audioMono ? "" : null, "aria-label": "Mono" });
    mono.checked = !!s.audioMono;
    mono.addEventListener("change", () => save({ audioMono: mono.checked }));
    const meter = el("div", { class: "tcw-audio-meter" }, el("span"));
    const levelOut = el("output", { class: "tcw-audio-level" }, "");
    const active = !!graphs.get(mainVideo());
    const wakeBtn = el("button", { type: "button", class: "tcw-btn" }, C.watch && C.watch.waking() ? "Stop waiting" : "Wake me when they're back");
    wakeBtn.addEventListener("click", () => { if (C.watch.waking()) C.watch.stopWake(); else C.watch.startWake(); closePanel(); });
    panel.meter = meter;
    panel.levelOut = levelOut;
    panel.box.replaceChildren(
      el("div", { class: "tcw-audio-head" }, el("b", {}, "Audio"), el("button", { class: "tcw-btn tcw-icon", "aria-label": "Close", onclick: closePanel }, "✕")),
      el("label", { class: "tcw-audio-row", title: "Evens out loud and quiet parts so you don't have to keep changing the volume" },
        el("span", {}, "Stable volume"), level, levelOut),
      el("label", { class: "tcw-audio-row" }, el("span", {}, "Compressor"), comp),
      el("label", { class: "tcw-audio-row" }, el("span", {}, "Boost"), boost, boostOut),
      el("label", { class: "tcw-audio-row" }, el("span", {}, "Mono"), mono),
      el("div", { class: "tcw-audio-row" }, el("span", {}, "Compression"), meter),
      ...(C.watch ? [el("div", { class: "tcw-audio-row", title: "For breaks and starting-soon screens: the stream goes quiet, and you hear a sound when they come back" },
        el("span", {}, "On a break?"), wakeBtn)] : []),
      el("div", { class: "tcw-audio-note" }, wantProcessing() && !active
        ? "Click the page once to start (browsers only allow sound processing after a click)."
        : "Scroll over the video to change volume, Shift for fine steps, middle-click to mute."));
    const r = panel.btn.getBoundingClientRect();
    const w = 280;
    panel.box.style.left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)) + "px";
    panel.box.style.bottom = Math.max(8, window.innerHeight - r.top + 8) + "px";
  }

  function updateMeter() {
    if (!panel || !panel.meter) return;
    const g = graphs.get(mainVideo());
    const red = g && PRESETS[S().audioComp] ? Math.max(0, -g.comp.reduction) : 0;
    panel.meter.firstChild.style.width = Math.min(100, red * 4) + "%";
    panel.meter.title = red ? `${red.toFixed(1)} dB of compression right now` : "No compression right now";
    if (panel.levelOut) {
      const lv = g && g.lvl && levelOn() ? g.lvl.gain : null;
      panel.levelOut.textContent = lv == null ? "" : (lv >= 0 ? "+" : "−") + Math.abs(lv).toFixed(1) + " dB";
      panel.levelOut.title = lv == null ? "" : "How much stable volume is turning the stream up (+) or down (−) right now";
    }
  }

  document.addEventListener("mousedown", (e) => {
    if (panel && !e.composedPath().includes(panel.box) && !e.composedPath().includes(panel.btn)) closePanel();
  }, true);

  // ---------- wiring ----------

  C.attach({
    settings: (s, keys) => {
      if (!s.enabled) clearVipBanners();
      if (!keys) return;
      if (["audioComp", "audioBoost", "audioMono", "audioLevel"].some((k) => keys.has(k))) {
        applyAudio();
        if (panel) renderPanel();
      }
      if (keys.has("audioButton")) ensureButton();
      if (keys.has("refreshButton")) ensureRefreshButton();
      if (keys.has("delayBadge")) updateDelayBadge();
      if (["catchupPrompt", "catchupAt", "enabled"].some((k) => keys.has(k))) resetCatchUp();
    },
    nav: () => { clearVipBanners(); resetCatchUp(); }
  });

  C.every(() => {
    const ch = channelNow();
    if (ch !== volChannel) {
      volChannel = ch;
      instCache = null;
      setTimeout(() => restoreVolume(ch), 1500); // after Twitch has set up its player
    }
    trackVideo();
    ensureButton();
    ensureRefreshButton();
    updateDelayBadge();
    checkBehind();
  }, true);
  setInterval(updateMeter, 200);

  // how many dB stable volume is adding (+) or taking away (−) right now; null when it isn't running
  function levelGain() {
    const g = graphs.get(mainVideo());
    return g && g.lvl && levelOn() ? g.lvl.gain : null;
  }

  // The broadcast time (ms) of the picture on screen. It stands still while the video does, so a slow connection or
  // computer can't throw off a countdown.
  // Twitch's player says what time the picture is from, except during an ad, where that number is nonsense. The video's
  // own clock runs straight through ads though, so the last good reading carries on. An ad right at the start has no
  // earlier reading: then the video began with it.
  let posBase = null;
  function playPos(skew = 0, ads = []) {
    const vid = mainVideo();
    if (!vid) return null;
    const at = vid.currentTime * 1000;
    const now = Date.now() + skew;
    const sync = Number(call(playerInstance(), "getSyncTime"));
    if (posBase && posBase.vid !== vid) posBase = null;
    if (posBase && at < posBase.last - 1500) posBase = null; // the player started over
    if (Math.abs(sync - now) < 600000) {
      // rounded down to whole seconds; the video's clock fills in the rest
      const base = sync - at;
      if (!posBase || posBase.guess || Math.abs(base - posBase.v) > 2500) posBase = { vid, v: base };
      else if (base > posBase.v) posBase.v = base;
    } else if (!posBase && ads.length) {
      const first = ads.reduce((a, b) => (b.start < a.start && b.start + b.dur > now - 60000 ? b : a));
      if (Math.abs(first.start + at - now) < 60000) posBase = { vid, v: first.start, guess: true };
    }
    if (posBase) {
      posBase.last = at;
      const p = posBase.v + at;
      if (p > now - 600000 && p < now + 5000) return p;
    }
    const lat = call(playerInstance(), "getLiveLatency");
    return typeof lat === "number" && lat > 0 && lat < 600 ? now - lat * 1000 : null;
  }

  // True when the player's own clock says this is the real stream, whatever a playlist says about ads.
  let proof = { vid: null, sync: null, at: 0 };
  function onStream(skew = 0) {
    const vid = mainVideo();
    if (!vid) return false;
    if (proof.vid !== vid) proof = { vid, sync: null, at: 0 };
    return TCWLive.streamProof(proof, Number(call(playerInstance(), "getSyncTime")), vid.currentTime * 1000, Date.now() + skew);
  }

  // Lets "wake me" hear the stream (its shape, not a recording). null until the page may play sound.
  let ear = null;
  function listen() {
    try {
      const vid = mainVideo();
      if (!vid || vid.muted) return null;
      if (!ctx) newContext();
      if (ctx.state !== "running") { ctx.resume().catch(() => {}); return null; }
      const g = graphFor(vid);
      if (!g) return null;
      if (ear && ear.g === g) return ear.node;
      ear = { g, node: ctx.createAnalyser() };
      ear.node.fftSize = 4096;
      ear.node.smoothingTimeConstant = 0.6;
      g.src.connect(ear.node);
      return ear.node;
    } catch (e) {
      return null;
    }
  }
  function unlisten() {
    if (ear) try { ear.g.src.disconnect(ear.node); } catch (e) { /* already gone */ }
    ear = null;
  }

  C.player = {
    delayInfo, getVolume, setVolume, refreshPlayer, levelGain, showVipBanner, PRESETS, mainVideo, playPos, onStream, listen, unlisten,
    catchingUp: () => !!catching, hideCatchPrompt, touched: () => Date.now() - lastInput
  };
})();
