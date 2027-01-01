/* Pure logic for the "better watching" tools (no page or browser access, so it can be tested on its own):
 * reading Twitch's live playlist, ad timing, how busy chat was, noticing the end of a break, and turning
 * Twitch's video pieces (MPEG-TS) into an ordinary MP4. */
(function (root) {
  "use strict";

  // ---------- live playlist ----------

  function attrs(s) {
    const out = {};
    for (const m of s.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) out[m[1]] = m[2].replace(/^"|"$/g, "");
    return out;
  }

  // Which channel a master playlist address is for ("" when it isn't one).
  function masterChannel(url) {
    const m = /\/api\/(?:v\d+\/)?channel\/hls\/([a-z0-9_]{1,25})\.m3u8/i.exec(url);
    return m ? m[1].toLowerCase() : "";
  }

  // Returns { segs: [{ t, d, url, map }], ads: [{ id, start, dur }], end }, times in ms; end is where the newest piece stops. Ad pieces aren't in segs.
  function parseLive(text, base) {
    const segs = [];
    const ads = [];
    let t = NaN;
    let d = 0;
    let title = "";
    let map = "";
    let end = 0;
    const abs = (u) => { try { return new URL(u, base).href; } catch (e) { return ""; } };
    for (const raw of String(text).split("\n")) {
      const line = raw.trim();
      if (line.startsWith("#EXT-X-DATERANGE:")) {
        const a = attrs(line.slice(17));
        if (a.CLASS === "twitch-stitched-ad" || /^stitched-ad/.test(a.ID || "")) {
          const start = Date.parse(a["START-DATE"]);
          const dur = Number(a.DURATION) * 1000;
          // The next ad of a break is only announced when it starts, but each one says how many there are, and the first
          // how long they all take.
          const nth = Number(a["X-TV-TWITCH-AD-POD-POSITION"]) || 0;
          const count = Math.min(20, Number(a["X-TV-TWITCH-AD-POD-LENGTH"]) || 1);
          const all = Number(a["X-TV-TWITCH-AD-POD-FILLED-DURATION"]) * 1000;
          const rest = nth === 0 && all > 0 && all < 1200000 ? Math.max(all, dur) : Math.max(1, count - nth) * dur;
          if (start && dur > 0 && dur < 600000) ads.push({ id: a.ID, start, dur, till: start + rest });
        }
      } else if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:")) {
        t = Date.parse(line.slice(25));
      } else if (line.startsWith("#EXT-X-MAP:")) {
        map = abs(attrs(line.slice(11)).URI);
      } else if (line.startsWith("#EXTINF:")) {
        const m = /^#EXTINF:([\d.]+),?(.*)$/.exec(line);
        d = m ? Number(m[1]) * 1000 : 0;
        title = m ? m[2].trim() : "";
      } else if (line && line[0] !== "#") {
        if (t && d) {
          if (!title || title === "live") segs.push({ t, d, url: abs(line), map });
          t += d;
          end = t;
        }
        d = 0;
      }
    }
    return { segs, ads, end };
  }

  // Ads that follow each other are one break. Returns the break that covers time `at`: { start, end } or null.
  function adBreak(ads, at) {
    const list = [...ads].sort((a, b) => a.start - b.start);
    let cur = null;
    for (const a of list) {
      if (cur && a.start <= cur.end + 1500) cur.end = Math.max(cur.end, a.start + a.dur);
      else {
        if (cur && at < cur.end && at >= cur.start) return cur;
        cur = { start: a.start, end: Math.max(a.till || 0, a.start + a.dur) };
      }
    }
    return cur && at >= cur.start && at < cur.end ? cur : null;
  }

  // Is the picture the real stream right now? The player's stream clock (`sync`, ms) ticks along with the broadcast on the
  // real stream, and during an ad reads the ad's own, old clock or stands still. `at` is the video's time (ms).
  function streamProof(p, sync, at, now) {
    if (!(Math.abs(sync - now) < 600000)) { p.sync = null; return false; }
    if (p.sync == null || sync !== p.sync || at < p.at) { p.sync = sync; p.at = at; }
    return at - p.at < 3000;
  }

  const clock = (s) => { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };

  // After an ad: how many seconds of delay can safely be won back with one jump? 0 = don't offer it. `usual` and
  // `usualBuffer` are from before the ad, so a set-up that always runs behind goes back to its own normal and keeps the
  // spare video it needs. Nothing is offered while the stream has been stalling or dropping frames.
  // m: { behind, buffer, usual, usualBuffer, stalledAgo (s), dropped (share of frames lately) }
  const RECOVER = { worth: 2.5, calm: 8, maxDropped: 0.05, keep: 1.5 };
  function recoverGain(m) {
    if (m.behind == null || m.usual == null || m.buffer == null) return 0;
    if (m.stalledAgo < RECOVER.calm || m.dropped > RECOVER.maxDropped) return 0;
    const gain = Math.min(m.behind - m.usual, m.buffer - Math.max(RECOVER.keep, m.usualBuffer || 0));
    return gain >= RECOVER.worth ? gain : 0;
  }

  // ---------- how busy chat is ----------

  const PULSE = { step: 2000, keep: 330000, lead: 6000 };

  // Counts messages in 2-second steps. One person counts once per step, so a single spammer isn't a moment.
  function newPulse() { return { counts: new Map(), who: new Set(), at: 0 }; }

  function pulseAdd(p, time, login) {
    const k = Math.floor(time / PULSE.step);
    if (k !== p.at) { p.who.clear(); p.at = k; for (const old of p.counts.keys()) if (old * PULSE.step < time - PULSE.keep) p.counts.delete(old); }
    if (login && p.who.has(login)) return;
    p.who.add(login);
    p.counts.set(k, (p.counts.get(k) || 0) + 1);
  }

  // A smoothed line from `from` to `to` (ms): [{ t, v }]
  function pulseLine(p, from, to) {
    const a = Math.floor(from / PULSE.step);
    const b = Math.floor(to / PULSE.step);
    const n = (k) => p.counts.get(k) || 0;
    const out = [];
    for (let k = a; k <= b; k++) out.push({ t: k * PULSE.step, v: (n(k - 1) + 2 * n(k) + n(k + 1)) / 4 });
    return out;
  }

  // The moments chat jumped: well above this chat's own normal, and at least a handful of people. Loudest first.
  function pulsePeaks(line, max = 5) {
    if (line.length < 10) return [];
    const sorted = line.map((x) => x.v).sort((a, b) => a - b);
    const mid = sorted[Math.floor(sorted.length / 2)];
    const spread = sorted.map((v) => Math.abs(v - mid)).sort((a, b) => a - b)[Math.floor(sorted.length / 2)];
    const need = Math.max(mid * 1.7, mid + 3.5 * spread, mid + 2.5);
    const out = [];
    const tops = line.filter((x, i) => x.v >= need && x.v >= (line[i - 1] || x).v && x.v >= (line[i + 1] || x).v).sort((a, b) => b.v - a.v);
    for (const x of tops) {
      if (out.some((o) => Math.abs(o.t - x.t) < 16000)) continue;
      // where the jump began: chat reacts a few seconds after the moment itself
      let i = line.indexOf(x);
      while (i > 0 && line[i - 1].v > mid + (x.v - mid) * 0.35 && x.t - line[i - 1].t < 12000) i--;
      out.push({ t: x.t, v: x.v, start: line[i].t, times: x.v / Math.max(1, mid) });
      if (out.length >= max) break;
    }
    return out;
  }

  // The part of the video to play for a click at `at`: starts before chat reacted, ends when the reaction is over.
  function replayRange(at, peaks) {
    const p = peaks.find((x) => at >= x.start - 6000 && at <= x.t + 6000);
    const s = p ? p.start - PULSE.lead - 6000 : at - 10000;
    return { from: s, to: p ? Math.max(s + 20000, p.t + 6000) : s + 20000, peak: p || null };
  }

  // The longest unbroken run of pieces covering [from, to].
  function pickSegs(segs, from, to) {
    const list = segs.filter((s) => s.t + s.d > from && s.t < to).sort((a, b) => a.t - b.t);
    let best = [];
    let run = [];
    for (const s of list) {
      const last = run[run.length - 1];
      if (last && Math.abs(s.t - (last.t + last.d)) > 400) run = [];
      run.push(s);
      if (run.length > best.length) best = run;
    }
    return [...best];
  }

  // ---------- "wake me when they're back" ----------
  // Fed one sample a second: a tiny picture (Uint8 RGB), the sound's shape and level, and chat's pace. It learns what
  // the break looks and sounds like, then waits for the picture to become something else and stay that way.

  const WAKE = { learn: 12, hold: 5, holdAlone: 10, holdLoop: 24, holdPart: 12, settle: 30, talk: 15 };

  function hist(px) {
    const h = new Float32Array(64);
    const n = px.length / 3;
    for (let i = 0; i < px.length; i += 3) h[(px[i] >> 6) * 16 + (px[i + 1] >> 6) * 4 + (px[i + 2] >> 6)] += 1 / n;
    return h;
  }
  function pictureGap(a, b) {
    let place = 0;
    for (let i = 0; i < a.px.length; i++) place += Math.abs(a.px[i] - b.px[i]);
    place /= a.px.length * 255;
    let color = 0;
    for (let i = 0; i < 64; i++) color += Math.abs(a.h[i] - b.h[i]);
    return place * 2 + color / 2;
  }
  // Light and dark in the same places? 1 = same scene, even if its colors changed (a sunset behind the same drawing).
  function sameShape(a, b) {
    const n = a.px.length / 3;
    let ma = 0; let mb = 0;
    const la = (x, i) => x.px[i * 3] * 0.3 + x.px[i * 3 + 1] * 0.59 + x.px[i * 3 + 2] * 0.11;
    for (let i = 0; i < n; i++) { ma += la(a, i) / n; mb += la(b, i) / n; }
    let ab = 0; let aa = 0; let bb = 0;
    for (let i = 0; i < n; i++) { const x = la(a, i) - ma; const y = la(b, i) - mb; ab += x * y; aa += x * x; bb += y * y; }
    return aa && bb ? ab / Math.sqrt(aa * bb) : aa === bb ? 1 : 0;
  }
  // How much of the picture is different (a small camera appearing in a corner hardly moves the numbers above).
  function partGap(a, b) {
    let n = 0;
    for (let i = 0; i < a.px.length; i += 3) if (Math.abs(a.px[i] - b.px[i]) + Math.abs(a.px[i + 1] - b.px[i + 1]) + Math.abs(a.px[i + 2] - b.px[i + 2]) > 90) n++;
    return n / (a.px.length / 3);
  }
  // How much the changed part moves from one second to the next (0-255).
  function stir(looks, a, b) {
    let sum = 0;
    let n = 0;
    for (let i = 0; i < b.px.length; i += 3) {
      const d = (x, y) => Math.abs(x.px[i] - y.px[i]) + Math.abs(x.px[i + 1] - y.px[i + 1]) + Math.abs(x.px[i + 2] - y.px[i + 2]);
      if (looks.slice(-12).some((l) => d(l, b) <= 90)) continue;
      sum += d(a, b) / 3;
      n++;
    }
    return n ? sum / n : 0;
  }
  function soundGap(a, b) {
    let x = 0;
    for (let i = 0; i < a.length; i++) x += Math.abs(a[i] - b[i]);
    return x / 2;
  }

  function newWake() { return { n: 0, looks: [], sounds: [], own: 0, ownSound: 0, chat: [], away: 0, sound: 0, maybe: [], loops: 0, first: [], ownPart: 0, part: 0, alive: 0, calm: 0, loud: 0, last: null, known: null }; }

  // s: { px, bands (sums to 1, or null when silent), chat }. Returns "" or why it thinks they're back.
  function wakeStep(w, s) {
    w.n++;
    w.chat.push(s.chat || 0);
    if (w.chat.length > 40) w.chat.shift();
    const look = s.px ? { px: s.px, h: hist(s.px) } : null;
    const near = look && w.looks.length ? Math.min(...w.looks.map((l) => pictureGap(l, look))) : null;
    const snear = s.bands && w.sounds.length ? Math.min(...w.sounds.map((b) => soundGap(b, s.bands))) : null;
    if (w.n <= WAKE.learn) {
      if (look) { if (w.first.length) w.ownPart = Math.max(w.ownPart, Math.min(...w.first.map((l) => partGap(l, look)))); w.first.push(look); if (near != null && w.looks.length > 1) w.own = Math.max(w.own, near); w.looks.push(look); }
      if (s.bands) { if (snear != null && w.sounds.length > 3) w.ownSound = Math.max(w.ownSound, snear); w.sounds.push(s.bands); }
      return "";
    }
    const limit = Math.max(0.3, Math.min(0.55, w.own * 1.8 + 0.1));
    // a slow pan or a sky changing color gets far from where it began without ever jumping: that's still the break
    const drift = look && w.known && pictureGap(w.known, look) < 0.15 && partGap(w.known, look) < 0.04;
    const other = near != null && near > limit && !drift && !w.looks.some((l) => sameShape(l, look) > 0.8);
    if (other) { w.away++; if (w.maybe.length < 30) w.maybe.push(look); } else {
      w.away = Math.max(0, w.away - 2);
      // it went somewhere else and came back to the break: that other picture is part of the break too
      if (!w.away && w.maybe.length) { if (w.maybe.length > 7) w.loops++; w.looks.push(...w.maybe.slice(0, Math.max(0, 50 - w.looks.length))); w.maybe = []; }
    }
    const slimit = Math.max(0.22, w.ownSound * 1.5);
    if (look) {
      // a piece of the picture that changed and stays changed (alerts come and go within seconds)
      const piece = Math.min(...w.looks.map((l) => partGap(l, look)));
      // ... and has someone moving in it, unlike a banner
      // it pops in; a sky that slowly changes color doesn't count
      const on = w.ownPart < 0.02 && piece > 0.025 && !drift && (w.part > 0 || (!!w.last && partGap(w.last, look) > 0.02));
      w.part = on ? w.part + 1 : Math.max(0, w.part - 3);
      w.alive = w.part ? w.alive + (on && w.last && stir(w.looks, w.last, look) > 3 ? 1 : 0) : 0;
      if (!other && !on) { w.known = look; if (drift && near > limit * 0.45) { w.looks.push(look); if (w.looks.length > 60) w.looks.splice(6, 1); } }
      // one steady scene that isn't what was on when you pressed the button
      const moved = w.first.length && Math.min(...w.first.map((l) => pictureGap(l, look))) > limit && !w.first.some((l) => sameShape(l, look) > 0.8);
      w.calm = moved && w.last && pictureGap(w.last, look) < 0.25 ? w.calm + 1 : 0;
      w.last = look;
    }
    // sound started or changed; a break that was silent and now isn't counts too
    const newSound = s.bands && (snear == null || snear > slimit);
    w.sound = newSound ? Math.min(12, w.sound + 1) : Math.max(0, w.sound - 0.5);
    // the break was silent for a minute or more and now there's sound that doesn't stop
    w.loud = !w.sounds.length && s.bands ? w.loud + 1 : 0;
    // the break's own picture drifting (a countdown, a slow animation) becomes part of what it knows
    if (look && !other && !w.part && near > limit * 0.45 && w.looks.length < 60) w.looks.push(look);
    if (s.bands && !newSound && !other && snear > slimit * 0.5 && w.sounds.length < 60) w.sounds.push(s.bands);
    const recent = avg(w.chat.slice(-6));
    const before = avg(w.chat.slice(0, -6));
    const lively = w.chat.length > 16 && recent > before * 1.6 + 1;
    if (w.away >= WAKE.hold && (w.sound >= 2 || lively)) return w.sound >= 2 ? "picture and sound" : "picture and chat";
    if (w.part >= WAKE.holdPart && w.alive >= w.part * 0.5 && (w.sound >= 2 || lively)) return "part of the picture and sound";
    if (w.part >= WAKE.settle && w.alive >= w.part * 0.5) return "part of the picture";
    if (w.loud >= WAKE.talk && w.n - w.loud > 60) return "sound";
    if (w.calm >= WAKE.settle) return "a new scene";
    // a break that's a video of its own keeps changing: on the picture alone, give it longer
    if (w.away >= (w.loops || w.own > 0.3 ? WAKE.holdLoop : WAKE.holdAlone)) return "picture";
    return "";
  }
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);

  // ---------- MPEG-TS -> MP4 (H.264 + AAC, repackaged without re-encoding) ----------

  function demuxTs(bytes) {
    let pmt = -1;
    let vpid = -1;
    let apid = -1;
    let vtype = 0;
    const pes = {};
    const out = { video: [], audio: [], vtype: 0 };
    const flush = (pid) => {
      const p = pes[pid];
      if (!p || !p.len) return;
      const b = new Uint8Array(p.len);
      let o = 0;
      for (const c of p.parts) { b.set(c, o); o += c.length; }
      pes[pid] = null;
      if (b.length < 9 || b[0] || b[1] || b[2] !== 1) return;
      const ts = (i) => ((b[i] >> 1) & 7) * 0x40000000 + (((b[i + 1] << 22) | ((b[i + 2] >> 1) << 15) | (b[i + 3] << 7) | (b[i + 4] >> 1)) >>> 0);
      const has = b[7] >> 6;
      if (!(has & 2)) return;
      const pts = ts(9);
      const dts = has === 3 ? ts(14) : pts;
      (pid === vpid ? out.video : out.audio).push({ pts, dts, data: b.subarray(9 + b[8]) });
    };
    let i = 0;
    while (i < bytes.length && bytes[i] !== 0x47) i++;
    for (; i + 188 <= bytes.length; i += 188) {
      if (bytes[i] !== 0x47) continue;
      const start = bytes[i + 1] & 0x40;
      const pid = ((bytes[i + 1] & 0x1f) << 8) | bytes[i + 2];
      const afc = (bytes[i + 3] >> 4) & 3;
      let o = i + 4;
      if (afc & 2) o += 1 + bytes[o];
      if (!(afc & 1) || o >= i + 188) continue;
      if (pid === 0 && start) {
        o += 1 + bytes[o];
        pmt = ((bytes[o + 10] & 0x1f) << 8) | bytes[o + 11];
      } else if (pid === pmt && start) {
        o += 1 + bytes[o];
        const end = o + 3 + (((bytes[o + 1] & 0xf) << 8) | bytes[o + 2]) - 4;
        let q = o + 12 + (((bytes[o + 10] & 0xf) << 8) | bytes[o + 11]);
        while (q + 5 <= end) {
          const type = bytes[q];
          const epid = ((bytes[q + 1] & 0x1f) << 8) | bytes[q + 2];
          if ((type === 0x1b || type === 0x24) && vpid < 0) { vpid = epid; vtype = type; }
          if (type === 0x0f && apid < 0) apid = epid;
          q += 5 + (((bytes[q + 3] & 0xf) << 8) | bytes[q + 4]);
        }
      } else if (pid === vpid || pid === apid) {
        if (start) { flush(pid); pes[pid] = { parts: [], len: 0 }; }
        const p = pes[pid];
        if (p) { const c = bytes.subarray(o, i + 188); p.parts.push(c); p.len += c.length; }
      }
    }
    flush(vpid);
    flush(apid);
    out.vtype = vtype;
    return out;
  }

  // Splits an H.264 frame at its start codes.
  function nals(b) {
    const out = [];
    let from = -1;
    for (let i = 0; i + 2 < b.length; i++) {
      if (b[i + 2] > 1) { i += 2; continue; }
      if (b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 1) {
        if (from >= 0) out.push(b.subarray(from, i > from && b[i - 1] === 0 ? i - 1 : i));
        from = i + 3;
        i += 2;
      }
    }
    if (from >= 0) out.push(b.subarray(from));
    return out;
  }

  function spsSize(sps) {
    const r = [];
    for (let i = 0; i < sps.length; i++) if (!(i > 2 && sps[i] === 3 && !sps[i - 1] && !sps[i - 2])) r.push(sps[i]);
    let pos = 8;
    const bit = () => { const v = (r[pos >> 3] >> (7 - (pos & 7))) & 1; pos++; return v; };
    const bits = (n) => { let v = 0; while (n--) v = v * 2 + bit(); return v; };
    const ue = () => { let z = 0; while (!bit() && z < 32) z++; return 2 ** z - 1 + bits(z); };
    const se = () => { const k = ue(); return k & 1 ? (k + 1) / 2 : -k / 2; };
    const profile = bits(8);
    bits(16);
    ue();
    let chroma = 1;
    if ([100, 110, 122, 244, 44, 83, 86, 118, 128].includes(profile)) {
      chroma = ue();
      if (chroma === 3) bit();
      ue(); ue(); bit();
      if (bit()) {
        for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) {
          if (!bit()) continue;
          let last = 8;
          let next = 8;
          for (let j = 0; j < (i < 6 ? 16 : 64); j++) { if (next) next = (last + se() + 256) % 256; last = next || last; }
        }
      }
    }
    ue();
    const poc = ue();
    if (poc === 0) ue();
    else if (poc === 1) { bit(); se(); se(); for (let n = ue(); n > 0; n--) se(); }
    ue(); bit();
    const w = (ue() + 1) * 16;
    const hu = ue() + 1;
    const frame = bit();
    let h = (2 - frame) * hu * 16;
    if (!frame) bit();
    bit();
    let width = w;
    if (bit()) {
      const cx = chroma === 1 || chroma === 2 ? 2 : 1;
      const cy = (chroma === 1 ? 2 : 1) * (2 - frame);
      const l = ue(); const rr = ue(); const t = ue(); const b = ue();
      width -= (l + rr) * cx;
      h -= (t + b) * cy;
    }
    return { width, height: h };
  }

  const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

  // One stream out of a list of packets, and which packet a byte came from.
  function whole(packets) {
    const starts = [];
    let n = 0;
    for (const p of packets) { starts.push(n); n += p.data.length; }
    const data = join(packets.map((p) => p.data));
    let i = 0;
    return { data, at: (o) => { while (i > 0 && starts[i] > o) i--; while (i + 1 < starts.length && starts[i + 1] <= o) i++; return i; } };
  }

  // Pieces (Uint8Array, in order) -> { width, height, codec, video: [frames], audio: [frames], ... } or null if it can't be read.
  function readPieces(pieces) {
    const V = [];
    const A = [];
    let sps = null;
    let pps = null;
    let aac = null;
    let shift = null; // keeps the clock running over a wrap or a jump between pieces
    let wrap = 0;
    let lastDts = null;
    for (const piece of pieces) {
      const ts = demuxTs(piece);
      if (ts.vtype === 0x24 || !ts.video.length) return null;
      const first = ts.video[0].dts;
      if (lastDts != null && first + wrap < lastDts - 90000 * 3600) wrap += 2 ** 33;
      // Twitch's packets don't line up with the frames (a frame's last bytes can sit in the next packet), so the whole
      // piece is read as one stream and each frame gets the time of the packet it starts in.
      const vs = whole(ts.video);
      let f = null;
      const add = () => {
        if (f && f.units.length) { f.size = f.units.reduce((s, n) => s + 4 + n.length, 0); V.push(f); lastDts = f.dts; }
      };
      const cut = nals(vs.data);
      const marked = cut.some((n) => (n[0] & 31) === 9);
      let used = -1;
      for (const n of cut) {
        const type = n[0] & 31;
        const slice = type >= 1 && type <= 5;
        if (type === 9 || !f || (!marked && slice && (n[1] & 0x80) && f.units.some((u) => (u[0] & 31) <= 5))) {
          add();
          // the start code (3 or 4 bytes) can be the end of the packet before
          let p = vs.at(n.byteOffset - vs.data.byteOffset);
          if (p === used && p + 1 < ts.video.length) p++;
          used = p;
          f = { dts: ts.video[p].dts + wrap, pts: ts.video[p].pts + wrap, key: false, units: [], size: 0 };
        }
        if (type === 7) { if (sps && !same(sps, n)) return { broken: true }; sps = sps || n; } else if (type === 8) { if (pps && !same(pps, n)) f.units.push(n); pps = pps || n; }
        else if (type !== 9 && type !== 12) { if (type === 5) f.key = true; f.units.push(n); }
      }
      add();
      const as = whole(ts.audio);
      const b = as.data;
      let o = 0;
      let last = -1;
      let k = 0;
      while (o + 7 <= b.length) {
        if (b[o] !== 0xff || (b[o + 1] & 0xf0) !== 0xf0) { o++; continue; }
        const len = ((b[o + 3] & 3) << 11) | (b[o + 4] << 3) | (b[o + 5] >> 5);
        const head = b[o + 1] & 1 ? 7 : 9;
        if (len < head || o + len > b.length) break;
        if (!aac) aac = { obj: (b[o + 2] >> 6) + 1, rate: (b[o + 2] >> 2) & 15, ch: ((b[o + 2] & 1) << 2) | (b[o + 3] >> 6) };
        const p = as.at(o);
        if (p !== last) { last = p; k = 0; }
        A.push({ pts: ts.audio[p].pts + wrap + (k++ * 1024 * 90000) / RATES[aac.rate], data: b.subarray(o + head, o + len) });
        o += len;
      }
    }
    while (V.length && !V[0].key) V.shift();
    if (!V.length || !sps || !pps) return null;
    const t0 = V[0].dts;
    return { V, A: A.filter((a) => a.pts >= V[0].pts - 900), sps, pps, aac, t0, ...spsSize(sps) };
  }
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

  // ---------- MP4 boxes ----------

  const u32 = (...v) => { const b = new Uint8Array(v.length * 4); const d = new DataView(b.buffer); v.forEach((x, i) => d.setUint32(i * 4, x >>> 0)); return b; };
  const u16 = (...v) => { const b = new Uint8Array(v.length * 2); const d = new DataView(b.buffer); v.forEach((x, i) => d.setUint16(i * 2, x)); return b; };
  const u8 = (...v) => new Uint8Array(v);
  const str = (s) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));
  function join(parts) {
    const b = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { b.set(p, o); o += p.length; }
    return b;
  }
  function box(type, ...parts) {
    const body = join(parts);
    return join([u32(body.length + 8), str(type), body]);
  }
  const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

  function table(values) { // run-length pairs, as MP4 stores durations
    const runs = [];
    for (const v of values) { const l = runs[runs.length - 1]; if (l && l[1] === v) l[0]++; else runs.push([1, v]); }
    return join([u32(0, runs.length), u32(...runs.flat())]);
  }

  // Everything as one ordinary MP4 with its index in front, so it plays, seeks and opens anywhere. Returns Uint8Array parts for a Blob.
  function buildMp4(r) {
    const vs = 90000;
    const as = r.aac ? RATES[r.aac.rate] : 0;
    const vd = r.V.map((f, i) => (i + 1 < r.V.length ? Math.max(1, r.V[i + 1].dts - f.dts) : i ? Math.max(1, f.dts - r.V[i - 1].dts) : 1500));
    const vdur = vd.reduce((a, b) => a + b, 0);
    const hasA = r.aac && r.A.length;
    // sound pieces are 1024 samples each; a hole between them is made up for by stretching the one before it
    const ad = [];
    if (hasA) {
      let at = 0;
      for (let i = 0; i < r.A.length; i++) {
        const next = i + 1 < r.A.length ? Math.round(((r.A[i + 1].pts - r.A[0].pts) * as) / 90000) : at + 1024;
        const d = Math.abs(next - at - 1024) > 400 ? Math.max(1, next - at) : 1024;
        ad.push(d);
        at += d;
      }
    }
    const adur = ad.reduce((a, b) => a + b, 0);
    const vsize = r.V.reduce((n, f) => n + f.size, 0);
    const ms = Math.round((vdur / vs) * 1000);
    const vstart = r.V[0].pts - r.t0;
    const astart = hasA ? r.A[0].pts - r.t0 : 0;
    const base = Math.min(vstart, hasA ? astart : vstart);

    const trak = (id, isV, head, scale, dur, stsd, sizes, times, extra, delay, skip, offset) => box("trak",
      box("tkhd", u32(3, 0, 0, id, 0, ms, 0, 0), u16(0, 0, isV ? 0 : 0x100, 0), MATRIX, u32(isV ? r.width * 65536 : 0, isV ? r.height * 65536 : 0)),
      box("edts", box("elst", delay > 0 ? u32(0, 2, delay, 0xffffffff, 0x10000, ms, skip, 0x10000) : u32(0, 1, ms, skip, 0x10000))),
      box("mdia",
        box("mdhd", u32(0, 0, 0, scale, dur), u16(0x55c4, 0)),
        box("hdlr", u32(0, 0), str(isV ? "vide" : "soun"), u32(0, 0, 0), str("Side Eye\0")),
        box("minf", head, box("dinf", box("dref", u32(0, 1), box("url ", u32(1)))),
          box("stbl", box("stsd", u32(0, 1), stsd), box("stts", table(times)), ...extra,
            box("stsc", u32(0, 1, 1, sizes.length, 1)), box("stsz", u32(0, 0, sizes.length), u32(...sizes)), box("stco", u32(0, 1, offset))))));

    const avcC = box("avcC", u8(1, r.sps[1], r.sps[2], r.sps[3], 0xff, 0xe1), u16(r.sps.length), r.sps, u8(1), u16(r.pps.length), r.pps);
    const avc1 = box("avc1", u32(0), u16(0, 1), u32(0, 0, 0, 0), u16(r.width, r.height), u32(0x480000, 0x480000, 0), u16(1), new Uint8Array(32), u16(24, 0xffff), avcC);
    let mp4a = null;
    if (hasA) {
      const asc = u8((r.aac.obj << 3) | (r.aac.rate >> 1), ((r.aac.rate & 1) << 7) | (r.aac.ch << 3));
      mp4a = box("mp4a", u32(0), u16(0, 1), u32(0, 0), u16(r.aac.ch, 16, 0, 0), u32(as * 65536),
        box("esds", u32(0), u8(3, 25, 0, 2, 0, 4, 17, 0x40, 0x15, 0, 0, 0), u32(0, 0), u8(5, 2), asc, u8(6, 1, 2)));
    }
    const keys = [];
    r.V.forEach((f, i) => { if (f.key) keys.push(i + 1); });
    const moov = (at) => box("moov",
      box("mvhd", u32(0, 0, 0, 1000, ms, 0x10000), u16(0x100, 0), u32(0, 0), MATRIX, u32(0, 0, 0, 0, 0, 0, 3)),
      trak(1, true, box("vmhd", u32(1, 0, 0)), vs, vdur, avc1, r.V.map((f) => f.size), vd,
        [box("ctts", table(r.V.map((f) => f.pts - f.dts))), box("stss", u32(0, keys.length), u32(...keys))],
        Math.round((vstart - base) / 90), vstart, at),
      ...(hasA ? [trak(2, false, box("smhd", u32(0, 0)), as, adur, mp4a, r.A.map((a) => a.data.length), ad, [], Math.round((astart - base) / 90), 0, at + vsize)] : []));
    const ftyp = box("ftyp", str("isom"), u32(512), str("isomiso2avc1mp41"));
    const asize = hasA ? r.A.reduce((n, a) => n + a.data.length, 0) : 0;
    const at = ftyp.length + moov(0).length + 8;
    const parts = [ftyp, moov(at), u32(vsize + asize + 8), str("mdat")];
    for (const f of r.V) for (const n of f.units) parts.push(u32(n.length), n);
    if (hasA) for (const a of r.A) parts.push(a.data);
    return parts;
  }

  function toMp4(pieces) {
    const r = readPieces(pieces);
    return r && !r.broken ? { parts: buildMp4(r), width: r.width, height: r.height, seconds: (r.V[r.V.length - 1].dts - r.V[0].dts) / 90000, frames: r.V.length } : null;
  }

  const API = {
    masterChannel, parseLive, adBreak, streamProof, clock, RECOVER, recoverGain, PULSE, newPulse, pulseAdd, pulseLine, pulsePeaks, replayRange, pickSegs,
    WAKE, newWake, wakeStep, toMp4
  };
  if (typeof module !== "undefined" && module.exports) module.exports = API;
  else root.TCWLive = API;
})(typeof globalThis !== "undefined" ? globalThis : this);
