/* Pure helpers for the chat tools, shared by the background page and the content scripts (and the tests).
 * Nothing here touches the DOM or the browser APIs. */
(function (root) {
  "use strict";

  // ---------- Twitch IRC ----------

  const TAG_ESC = { ":": ";", s: " ", "\\": "\\", r: "\r", n: "\n" };

  function unescapeTag(v) {
    return String(v).replace(/\\(.?)/g, (m, c) => (c in TAG_ESC ? TAG_ESC[c] : c));
  }

  // "@a=1;b=2 :nick!user@host CMD #chan :trailing" -> { tags, prefix, nick, command, params[] }
  function parseIrc(line) {
    let s = String(line || "").replace(/[\r\n]+$/, "");
    if (!s) return null;
    const msg = { tags: {}, prefix: "", nick: "", command: "", params: [] };
    if (s[0] === "@") {
      const sp = s.indexOf(" ");
      if (sp < 0) return null;
      for (const part of s.slice(1, sp).split(";")) {
        if (!part) continue;
        const eq = part.indexOf("=");
        if (eq < 0) msg.tags[part] = "";
        else msg.tags[part.slice(0, eq)] = unescapeTag(part.slice(eq + 1));
      }
      s = s.slice(sp + 1).replace(/^ +/, "");
    }
    if (s[0] === ":") {
      const sp = s.indexOf(" ");
      if (sp < 0) return null;
      msg.prefix = s.slice(1, sp);
      msg.nick = msg.prefix.split("!")[0].toLowerCase();
      s = s.slice(sp + 1).replace(/^ +/, "");
    }
    const trail = s.indexOf(" :");
    let head = s;
    let tail = null;
    if (trail >= 0) {
      head = s.slice(0, trail);
      tail = s.slice(trail + 2);
    }
    const parts = head.split(" ").filter(Boolean);
    msg.command = (parts.shift() || "").toUpperCase();
    msg.params = parts;
    if (tail !== null) msg.params.push(tail);
    return msg.command ? msg : null;
  }

  // "moderator/1,subscriber/12" -> { moderator: "1", subscriber: "12" }
  function parseBadges(v) {
    const out = {};
    for (const b of String(v || "").split(",")) {
      const i = b.indexOf("/");
      if (i > 0) out[b.slice(0, i)] = b.slice(i + 1);
    }
    return out;
  }

  // Turns a parsed IRC line into the small event the content script needs, or null.
  function ircEvent(m) {
    if (!m) return null;
    const chan = String(m.params[0] || "").replace(/^#/, "").toLowerCase();
    const t = m.tags;
    const time = Number(t["tmi-sent-ts"]) || Date.now();
    if (m.command === "PRIVMSG") {
      let text = m.params[1] || "";
      let action = false;
      const me = /^\x01ACTION (.*)\x01?$/.exec(text);
      if (me) { text = me[1].replace(/\x01$/, ""); action = true; }
      const ev = {
        k: "msg", ch: chan, id: t.id || "", login: (t.login || m.nick || "").toLowerCase(),
        display: t["display-name"] || m.nick, text, action, time,
        badges: parseBadges(t.badges), color: /^#[0-9a-f]{6}$/i.test(t.color || "") ? t.color : "",
        first: t["first-msg"] === "1", returning: t["returning-chatter"] === "1",
        room: t["room-id"] || "", source: t["source-room-id"] || "",
        reply: t["reply-parent-user-login"] || ""
      };
      if (ev.reply) {
        ev.replyId = t["reply-parent-msg-id"] || "";
        ev.replyName = t["reply-parent-display-name"] || ev.reply;
        ev.replyText = t["reply-parent-msg-body"] || "";
      }
      // a Hype Chat: a paid message Twitch pins to the top of chat
      if (t["pinned-chat-paid-amount"] && t["pinned-chat-paid-is-system-message"] !== "1") ev.paidPin = true;
      return ev;
    }
    if (m.command === "CLEARMSG") {
      return { k: "del", ch: chan, id: t["target-msg-id"] || "", login: (t.login || "").toLowerCase(), text: m.params[1] || "", time };
    }
    if (m.command === "CLEARCHAT") {
      const target = (m.params[1] || "").toLowerCase();
      if (!target) return { k: "clear", ch: chan, time };
      const d = t["ban-duration"];
      return { k: "ban", ch: chan, login: target, duration: d ? Number(d) || 0 : 0, permanent: !d, time };
    }
    if (m.command === "ROOMSTATE" && t["room-id"]) {
      const ev = { k: "room", ch: chan, room: t["room-id"] };
      if ("emote-only" in t) ev.emoteOnly = t["emote-only"] === "1";
      return ev;
    }
    return null;
  }

  // ---------- 7TV ----------

  // One 7TV emote-set entry -> { n, id, u (base url), a (animated), z (zero-width), w, h } or null.
  function sevenTvEmote(e) {
    if (!e || typeof e !== "object") return null;
    const name = String(e.name || (e.data && e.data.name) || "");
    const data = e.data || {};
    const id = String(data.id || e.id || "");
    if (!name || name.length > 100 || /\s/.test(name) || !/^[0-9a-z]{1,40}$/i.test(id)) return null;
    let base = String((data.host && data.host.url) || "");
    if (base.startsWith("//")) base = "https:" + base;
    if (!/^https:\/\/cdn\.7tv\.app\/emote\/[0-9a-z]{1,40}$/i.test(base)) base = "https://cdn.7tv.app/emote/" + id;
    const files = (data.host && Array.isArray(data.host.files) ? data.host.files : []);
    const one = files.find((f) => f && f.name === "1x.webp") || files[0] || {};
    const w = Number(one.width) > 0 && Number(one.width) < 1000 ? Number(one.width) : 28;
    const h = Number(one.height) > 0 && Number(one.height) < 1000 ? Number(one.height) : 28;
    const zero = ((Number(e.flags) || 0) & 1) !== 0 || ((Number(data.flags) || 0) & 256) !== 0;
    return { n: name, id, p: "7tv", u: base, s: [base + "/1x.webp", base + "/2x.webp", base + "/4x.webp"], a: !!data.animated, z: zero, w, h };
  }

  function sevenTvSet(list) {
    const out = [];
    const seen = new Set();
    for (const e of Array.isArray(list) ? list : []) {
      const x = sevenTvEmote(e);
      if (x && !seen.has(x.n)) { seen.add(x.n); out.push(x); }
    }
    return out;
  }

  // 7TV's newer API (v4) lists emotes as { alias, flags, emote: { id, flags, aspectRatio } }: same result as sevenTvSet.
  // It gives a shape instead of a size; 7TV's smallest images are 32 px tall.
  function sevenTvV4Set(items) {
    return sevenTvSet((Array.isArray(items) ? items : []).map((x) => {
      const em = x && x.emote;
      if (!em) return null;
      const ratio = Number(em.aspectRatio) > 0 ? Number(em.aspectRatio) : 1;
      return {
        name: x.alias || em.defaultName,
        flags: x.flags && x.flags.zeroWidth ? 1 : 0,
        data: { id: em.id, animated: !!(em.flags && em.flags.animated), host: { files: [{ name: "1x.webp", width: Math.round(32 * ratio), height: 32 }] } }
      };
    }));
  }

  // ---------- BTTV ----------

  // BTTV's global overlay emotes (drawn on top of the emote before them)
  const BTTV_ZERO_WIDTH = new Set(["SoSnowy", "IceCold", "SantaHat", "TopHat", "ReinDeer", "CandyCane", "cvMask", "cvHazmat"]);

  function bttvEmote(e) {
    if (!e || typeof e !== "object") return null;
    const id = String(e.id || "");
    const name = String(e.code || "");
    if (!/^[0-9a-f]{24}$/i.test(id) || !name || name.length > 100 || /\s/.test(name)) return null;
    const base = "https://cdn.betterttv.net/emote/" + id;
    const num = (v) => (Number(v) > 0 && Number(v) < 1000 ? Number(v) : 0);
    return {
      n: name, id, p: "bttv", s: [base + "/1x.webp", base + "/2x.webp", base + "/3x.webp"],
      a: !!e.animated || e.imageType === "gif", z: BTTV_ZERO_WIDTH.has(name), w: num(e.width) || 28, h: num(e.height) || 28
    };
  }

  // ---------- FFZ ----------

  function ffzEmote(e) {
    if (!e || typeof e !== "object" || e.modifier) return null; // modifiers change other emotes; not shown on their own
    const id = String(e.id == null ? "" : e.id);
    const name = String(e.name || "");
    if (!/^\d{1,12}$/.test(id) || !name || name.length > 100 || /\s/.test(name)) return null;
    const urls = e.urls && typeof e.urls === "object" ? e.urls : {};
    const base = "https://cdn.frankerfacez.com/emote/" + id + "/";
    const size = (n) => base + (urls[n] ? n : urls["2"] ? "2" : "1");
    const num = (v) => (Number(v) > 0 && Number(v) < 1000 ? Number(v) : 0);
    return { n: name, id, p: "ffz", s: [base + "1", size("2"), urls["4"] ? base + "4" : size("2")], a: false, z: false, w: num(e.width) || 28, h: num(e.height) || 28 };
  }

  // FFZ answers with { sets: { id: { emoticons: [...] } } }; only the given set ids are used when listed.
  function ffzSets(data, onlyIds) {
    const out = [];
    const sets = data && data.sets && typeof data.sets === "object" ? data.sets : {};
    for (const [id, set] of Object.entries(sets)) {
      if (onlyIds && !onlyIds.map(String).includes(String(id))) continue;
      for (const e of (set && Array.isArray(set.emoticons) ? set.emoticons : [])) {
        const x = ffzEmote(e);
        if (x) out.push(x);
      }
    }
    return out;
  }

  // ---------- merging and live updates ----------

  // Lists in priority order -> one list, first one wins on a name clash.
  function mergeEmotes(...lists) {
    const seen = new Set();
    const out = [];
    for (const list of lists) {
      for (const e of list || []) {
        if (e && !seen.has(e.n)) { seen.add(e.n); out.push(e); }
      }
    }
    return out;
  }

  // Applies a 7TV EventAPI "emote_set.update" body to a list -> { list, added: [names], removed: [names] }.
  function apply7tvChange(list, body) {
    let next = (list || []).slice();
    const added = [];
    const removed = [];
    const items = (k) => (Array.isArray(body && body[k]) ? body[k] : []).filter((x) => x && x.key === "emotes");
    for (const x of items("pulled")) {
      const old = x.old_value;
      if (!old) continue;
      const before = next.length;
      next = next.filter((e) => e.id !== String((old.data && old.data.id) || old.id) && e.n !== old.name);
      if (next.length < before) removed.push(old.name);
    }
    for (const x of items("updated")) {
      const e = sevenTvEmote(x.value);
      const old = x.old_value || {};
      if (!e) continue;
      next = next.filter((y) => y.n !== old.name && y.id !== e.id);
      next.push(e);
      if (old.name && old.name !== e.n) { removed.push(old.name); added.push(e.n); }
    }
    for (const x of items("pushed")) {
      const e = sevenTvEmote(x.value);
      if (!e) continue;
      next = next.filter((y) => y.n !== e.n);
      next.push(e);
      added.push(e.n);
    }
    return { list: next, added, removed };
  }

  // 7TV entitlement event -> { kind, ref, login } (who owns which personal emote set), or null.
  function sevenEntitlement(body) {
    const o = body && (body.object || body);
    if (!o || typeof o !== "object") return null;
    const user = o.user || {};
    const conn = (Array.isArray(user.connections) ? user.connections : []).find((c) => c && String(c.platform).toUpperCase() === "TWITCH");
    const login = conn ? String(conn.username || "").toLowerCase() : "";
    const ref = String(o.ref_id || "");
    if (!/^[a-z0-9_]{1,25}$/.test(login) || !/^[0-9a-z]{1,40}$/i.test(ref)) return null;
    return { kind: String(o.kind || "").toUpperCase(), ref, login };
  }

  // ---------- text matching ----------

  function splitList(v) {
    return String(v || "").split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
  }

  // Lines of "word", "two words" or "/regex/flags" -> [{ label, re }]. Invalid regexes are skipped.
  function compileTerms(v) {
    const out = [];
    for (const raw of splitList(v).slice(0, 200)) {
      const rx = /^\/(.+)\/([a-z]*)$/i.exec(raw);
      try {
        if (rx) {
          const flags = [...new Set((rx[2] + "i").replace(/[^imsu]/g, ""))].join("");
          out.push({ label: raw, re: new RegExp(rx[1], flags) });
        } else {
          const esc = raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          out.push({ label: raw, re: new RegExp(`(^|[^\\p{L}\\p{N}_])${esc}(?![\\p{L}\\p{N}_])`, "iu") });
        }
      } catch (e) { /* bad regex: ignore */ }
    }
    return out;
  }

  function matchTerms(terms, text) {
    for (const t of terms) if (t.re.test(text)) return t.label;
    return null;
  }

  function loginSet(v) {
    return new Set(splitList(v).map((s) => s.replace(/^@/, "").toLowerCase()).filter((s) => /^[a-z0-9_]{1,25}$/.test(s)));
  }

  // Comparable form of a chat message, used to pair a chat row on screen with its IRC message.
  function msgKey(text) {
    return String(text || "")
      .replace(/[​-‍﻿\u{E0000}]/gu, "")
      .replace(/^@[a-z0-9_]{1,25}\s+/i, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase()
      .slice(0, 120);
  }

  // Whether two msgKeys are the same message (one side may have been cut short).
  function sameKey(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    return Math.min(a.length, b.length) >= 24 && (a.startsWith(b) || b.startsWith(a));
  }

  // ---------- which message is being answered ----------

  // "@Bob, no way @amy" -> ["bob", "amy"]
  function mentions(text) {
    const out = new Set();
    for (const m of String(text || "").matchAll(/(?<![a-z0-9_.])@([a-z0-9_]{1,25})(?![a-z0-9_])/gi)) out.add(m[1].toLowerCase());
    return [...out];
  }

  const COMMON = new Set(("the and you your for are was were that this with have has had but not what who why how when where they them " +
    "his her him she its just like dont don't can cant can't will would get got one all out about from there their then than been lol yes yeah").split(" "));

  function replyWords(text) {
    const plain = String(text || "").toLowerCase().replace(/@[a-z0-9_]+/g, " ");
    return new Set((plain.match(/[\p{L}\p{N}'_]{3,}/gu) || []).filter((w) => !COMMON.has(w)));
  }

  // One person's earlier messages (oldest first), likeliest to be what `answer` is about first: { m, score }.
  // Messages and answer: { t (ms), text, login, live }. Not live = loaded with the channel, so its real time is unknown.
  function rankReplied(msgs, answer, maxAge = 15 * 60000) {
    const words = replyWords(answer.text);
    // nobody reads and answers a message instantly: about a second and a half plus typing time
    const typing = 1.5 + Math.min(6, String(answer.text || "").length / 15);
    return msgs.map((m, i) => {
      const age = m.live ? (answer.t - m.t) / 1000 : (msgs.length - 1 - i) * 20 + 10;
      let score = 1.5 * Math.pow(0.5, age / 60);
      if (m.live && age < typing) score -= 1.2 * (1 - age / typing);
      let shared = 0;
      for (const w of replyWords(m.text)) if (words.has(w)) shared++;
      score += Math.min(1.6, shared * 0.8);
      const to = mentions(m.text);
      if (to.includes(answer.login)) score += 0.9; // they were already talking to each other
      else if (to.length) score -= 0.3;
      return { m, score, age, i };
    }).filter((x) => x.age * 1000 <= maxAge).sort((a, b) => b.score - a.score || b.i - a.i)
      .map(({ m, score }) => ({ m, score }));
  }

  // ---------- emote spam detection ----------

  // Tracks rolling activity per emote. "add" returns newly-triggered suggestions;
  // "active" returns all emotes still meeting the live threshold for UI refreshes.
  function spamDetector(opts) {
    const o = { windowMs: 10000, minMessages: 6, minUsers: 4, cooldownMs: 60000, ...opts };
    const hits = new Map();
    const prompted = new Map();

    function trim(t) {
      for (const [name, arr] of hits) {
        while (arr.length && t - arr[0].t > o.windowMs) arr.shift();
        if (!arr.length) hits.delete(name);
      }
      for (const [name, at] of prompted) if (t - at >= o.cooldownMs) prompted.delete(name);
    }

    function snapshot(t = Date.now()) {
      trim(t);
      const out = [];
      for (const [name, arr] of hits) {
        if (arr.length < o.minMessages) continue;
        const users = new Set(arr.map((x) => x.login).filter(Boolean)).size;
        if (users < o.minUsers) continue;
        const last = arr[arr.length - 1].t;
        const score = arr.length * (1 + Math.min(users, 12) / 12);
        out.push({ name, count: arr.length, users, last, expiresAt: arr[0].t + o.windowMs + 1, score });
      }
      return out.sort((a, b) => b.score - a.score || b.last - a.last || a.name.localeCompare(b.name));
    }

    return {
      opts: o,
      add(emotes, login, t = Date.now()) {
        trim(t);
        const user = String(login || "").toLowerCase();
        for (const name of new Set(emotes)) {
          if (!name) continue;
          let arr = hits.get(name);
          if (!arr) hits.set(name, (arr = []));
          arr.push({ t, login: user });
          if (arr.length > 500) arr.splice(0, arr.length - 500);
        }
        const fired = snapshot(t).find((x) => !prompted.has(x.name));
        if (fired) prompted.set(fired.name, t);
        if (hits.size > 500) {
          for (const [name, arr] of hits) if (!arr.length || t - arr[arr.length - 1].t > o.windowMs) hits.delete(name);
        }
        // Preserve the original public return shape; richer fields are available via active().
        return fired ? { name: fired.name, count: fired.count, users: fired.users } : null;
      },
      active(t = Date.now()) { return snapshot(t); },
      reset() { hits.clear(); prompted.clear(); }
    };
  }

  // ---------- emote usage stats ----------

  // stats: { name: { n, last, src, p } } -> top names by count (ties: most recent first)
  function topEmotes(stats, limit = 24) {
    return Object.entries(stats || {})
      .filter(([, s]) => s && s.n > 0)
      .sort((a, b) => b[1].n - a[1].n || (b[1].last || 0) - (a[1].last || 0))
      .slice(0, limit)
      .map(([name, s]) => ({ name, ...s }));
  }

  // ---------- learning emote suggestions ----------
  // Suggestions get better the more you chat: what you send (recent use counts more than old use), what you send
  // in this channel, which suggestion you picked for what you typed, and what chat is using right now.
  // learn = { ch: { channel: { name: { n, last } } }, picks: { typed: { name: { n, last } } } }

  const HALF_LIFE = 14 * 86400000;
  const LEARN_CAPS = { channels: 60, perChannel: 250, picks: 600, perPick: 8 };

  function recency(last, now) {
    return last ? Math.pow(0.5, Math.max(0, now - last) / HALF_LIFE) : 0;
  }

  // log-scaled count, faded by how long ago it was last used (never below a third, so old favorites still count)
  function useScore(s, now) {
    const n = s && Number(s.n);
    return n > 0 ? Math.log2(1 + n) * (0.35 + 0.65 * recency(Number(s.last) || 0, now)) : 0;
  }

  function bump(map, key, now) {
    const s = map[key] || (map[key] = { n: 0, last: 0 });
    s.n++;
    s.last = now;
  }

  function trim(map, cap) {
    const keys = Object.keys(map);
    if (keys.length <= cap) return;
    const lastOf = (k) => { const v = map[k]; return v && typeof v.last === "number" ? v.last : Math.max(0, ...Object.values(v || {}).map((x) => (x && x.last) || 0)); };
    keys.sort((a, b) => lastOf(a) - lastOf(b));
    for (const k of keys.slice(0, keys.length - cap)) delete map[k];
  }

  // Records emotes you sent in `channel` and/or a suggestion you picked (`pick: { typed, name }`). Returns `learn`.
  function learnRecord(learn, ev, now = Date.now()) {
    learn = learn && typeof learn === "object" ? learn : {};
    learn.ch = learn.ch && typeof learn.ch === "object" ? learn.ch : {};
    learn.picks = learn.picks && typeof learn.picks === "object" ? learn.picks : {};
    const ch = String(ev.channel || "").toLowerCase();
    if (ch && Array.isArray(ev.used) && ev.used.length) {
      const m = learn.ch[ch] || (learn.ch[ch] = {});
      for (const name of ev.used) if (name) bump(m, name, now);
      trim(m, LEARN_CAPS.perChannel);
      trim(learn.ch, LEARN_CAPS.channels);
    }
    const typed = ev.pick && String(ev.pick.typed || "").toLowerCase().slice(0, 16);
    if (typed && ev.pick.name) {
      const m = learn.picks[typed] || (learn.picks[typed] = {});
      bump(m, ev.pick.name, now);
      trim(m, LEARN_CAPS.perPick);
      trim(learn.picks, LEARN_CAPS.picks);
    }
    return learn;
  }

  // Orders emote candidates ({ name, p, ... }) for what's being typed (`q`; "" = no filter).
  // ctx: { stats, learn, channel, popular: Map|object name -> { n, last }, favs: Set, now, emoteOnly }
  // emoteOnly: chat only takes Twitch emotes from you, so those go first. Returns [{ e, score, why }] best first.
  function rankEmotes(cands, q, ctx = {}) {
    const now = ctx.now || Date.now();
    const lq = String(q || "").toLowerCase();
    const stats = ctx.stats || {};
    const learn = ctx.learn || {};
    const here = (learn.ch && learn.ch[String(ctx.channel || "").toLowerCase()]) || {};
    const picks = learn.picks || {};
    const pop = ctx.popular instanceof Map ? ctx.popular : new Map(Object.entries(ctx.popular || {}));
    const favs = ctx.favs || new Set();
    // picks for exactly this text count most, then for shorter or longer versions of it
    const pickSets = [];
    if (lq) {
      for (const [typed, m] of Object.entries(picks)) {
        if (typed === lq) pickSets.push([m, 3]);
        else if (lq.startsWith(typed)) pickSets.push([m, 1.2 * typed.length / lq.length]);
        else if (typed.startsWith(lq)) pickSets.push([m, 0.8]);
      }
    }
    const out = [];
    for (const e of cands) {
      if (!e || !e.name) continue;
      const ln = e.name.toLowerCase();
      let tier = 0;
      if (lq) {
        if (e.name.startsWith(q)) tier = 0;
        else if (ln.startsWith(lq)) tier = 0.4;
        else if (ln.includes(lq)) tier = 3;
        else continue;
      }
      const mine = useScore(stats[e.name], now);
      const chan = useScore(here[e.name], now);
      let picked = 0;
      for (const [m, w] of pickSets) picked += w * useScore(m[e.name], now);
      const p = pop.get(e.name);
      const chat = p && p.n > 0 ? 0.5 * Math.log2(1 + p.n) * (p.last && now - p.last < 120000 ? 1.5 : 1) : 0;
      let score = 1.2 * mine + 2 * chan + 2.5 * picked + chat + (favs.has(e.name) ? 1 : 0) - tier - 0.03 * e.name.length;
      if (ctx.emoteOnly) score += e.p === "twitch" ? 4 : -4;
      const why = picked > 0 ? "your pick"
        : chan > 0 ? `used ${here[e.name].n}× here`
          : mine > 0 ? `used ${stats[e.name].n}×`
            : chat > 0 ? "popular in chat" : "";
      out.push({ e, score, why });
    }
    out.sort((a, b) => b.score - a.score || a.e.name.localeCompare(b.e.name));
    return out;
  }

  // Emotes for the bar above the chat box: yours for this channel first, then favorites, then `filler`.
  // `usable(name, p)` returns the emote to show ({ name, src, p }) or null when it wouldn't work in this channel.
  // Chat's own popularity isn't scored, so buttons don't jump around while chat is busy.
  function barEmotes({ favs = [], filler = [], usable, limit = 12, ...ctx }) {
    const stats = ctx.stats || {};
    const here = (ctx.learn && ctx.learn.ch && ctx.learn.ch[String(ctx.channel || "").toLowerCase()]) || {};
    const out = new Map();
    const add = (name, p) => {
      if (!name || out.has(name)) return;
      const e = usable(name, p);
      if (e && !(ctx.emoteOnly && e.p !== "twitch")) out.set(name, e);
    };
    for (const n of new Set([...Object.keys(stats), ...Object.keys(here)])) add(n, (stats[n] || {}).p);
    for (const f of favs) add(f.name, f.p);
    const ranked = rankEmotes([...out.values()], "", { ...ctx, popular: null, favs: new Set(favs.map((f) => f.name)) })
      .slice(0, limit).map((r) => ({ ...r.e, tag: r.why }));
    if (ranked.length >= limit) return ranked;
    out.clear();
    for (const f of filler) add(f.name, f.p);
    for (const r of ranked) out.delete(r.name);
    return [...ranked, ...out.values()].slice(0, limit);
  }

  // ---------- catching up to live ----------
  // Playing faster can only use up video that's already buffered, so some is always kept to avoid stalling.

  const CATCHUP = { rate: 1.1, keep: 2.5, goal: 3, minGain: 1.5 };

  // d: { latency, buffer } in seconds (null = unknown); at: delay from which to offer it.
  // Returns { delay, gain, offer, done }: gain = seconds that can be won, done = nothing (more) to win.
  function catchUpPlan(d, at) {
    const buffer = d && d.buffer != null ? d.buffer : 0;
    const delay = d && d.latency != null ? d.latency : buffer;
    const gain = Math.max(0, Math.min(buffer - CATCHUP.keep, delay - CATCHUP.goal));
    return { delay, gain, offer: delay >= at && gain >= CATCHUP.minGain, done: gain <= 0 };
  }

  // ---------- joined late ----------

  // Twitch's answer about a channel -> what the popup shows. Clips are from this stream only, best first.
  function lateSummary(u) {
    const st = u && u.stream;
    if (!st) return { live: false, clips: [], chapters: [], vod: null };
    const start = Date.parse(st.createdAt);
    const edges = (x) => ((x && x.edges) || []).map((e) => e && e.node).filter(Boolean);
    const video = edges(u.videos)[0];
    const vstart = video ? Date.parse(video.createdAt) : 0;
    const vod = video && Math.abs(vstart - start) < 15 * 60000 ? { id: video.id, start: vstart } : null;
    const clips = edges(u.clips)
      .filter((c) => (c.broadcast ? c.broadcast.id === st.id : Date.parse(c.createdAt) >= start) && c.slug && c.title)
      .map((c) => ({
        slug: c.slug, title: String(c.title).trim(), views: c.viewCount || 0, secs: Math.round(c.durationSeconds || 0),
        thumb: /^https:\/\/[a-z0-9.-]+\.(jtvnw\.net|twitchcdn\.net|twitch\.tv)\//.test(c.thumbnailURL || "") ? c.thumbnailURL : "",
        at: c.videoOffsetSeconds != null && vod ? c.videoOffsetSeconds * 1000 : Math.max(0, Date.parse(c.createdAt) - start)
      }));
    // several people often clip the same moment: keep the most watched one
    const best = [];
    for (const c of clips.sort((a, b) => b.views - a.views)) if (!best.some((b) => Math.abs(b.at - c.at) < 20000)) best.push(c);
    const chapters = vod ? edges(video.moments).filter((m) => m.type === "GAME_CHANGE" && m.description)
      .map((m) => ({ name: m.description, at: m.positionMilliseconds || 0 })).sort((a, b) => a.at - b.at) : [];
    return {
      live: true, name: u.displayName || "", title: String(st.title || "").trim(), game: (st.game && st.game.displayName) || "",
      start, vod, clips: best.slice(0, 6), chapters: chapters.filter((c, i) => !i || c.name !== chapters[i - 1].name)
    };
  }

  // ---------- stable volume (auto-leveling) ----------
  // Keeps the stream near one loudness so quiet talk and loud moments don't need the volume slider.
  // Loud jumps are pulled down within a fraction of a second; quiet parts are raised slowly and only after a
  // short hold, so a single loud moment doesn't make the next quiet line blast out. Silence is never boosted.

  const LEVEL_PRESETS = {
    //        max boost, max cut (dB), raise dB/s, lower dB/s
    gentle: { up: 6, down: 9, upRate: 1.5, downRate: 20 },
    normal: { up: 12, down: 15, upRate: 3, downRate: 40 },
    strong: { up: 18, down: 20, upRate: 5, downRate: 60 }
  };
  const LEVEL_TARGET = -20; // dBFS RMS of the (high-passed) sound before your own volume
  const LEVEL_GATE = -52;   // quieter than this is treated as silence

  // One step: `inDb` is the loudness measured over the last `dt` seconds. Returns the new { gain, loud, hold }.
  function levelerStep(st, inDb, dt, preset, peakDb = -Infinity) {
    const p = LEVEL_PRESETS[preset] || LEVEL_PRESETS.normal;
    st = st || { gain: 0, loud: LEVEL_TARGET, hold: 0 };
    const x = Number.isFinite(inDb) ? Math.max(-100, inDb) : -100;
    if (x < LEVEL_GATE) return { ...st, hold: Math.max(0, st.hold - dt) };
    // follow loudness up fast and down slowly, so speech pauses don't count as "quiet"
    const tau = x > st.loud ? 0.15 : 0.9;
    const loud = st.loud + (x - st.loud) * (1 - Math.exp(-dt / tau));
    let { gain, hold } = st;
    // blast guard: a sudden very loud moment (jump scare, alert sound) is pulled down at once instead of
    // waiting for the smoothed loudness to catch up; the limiter only has to catch the first few milliseconds
    if (x + gain > LEVEL_TARGET + 12 && x >= LEVEL_GATE) {
      gain = Math.max(-p.down, Math.min(gain, LEVEL_TARGET + 6 - x));
      hold = 2;
      return { gain, loud: Math.max(loud, x - 3), hold };
    }
    if (loud >= LEVEL_GATE) {
      const peakCeiling = Math.max(0, -3 - peakDb);
      const want = Math.max(-p.down, Math.min(p.up, LEVEL_TARGET - loud, peakCeiling));
      if (Math.abs(want - gain) < 0.4 && gain <= peakCeiling) {
        return { gain, loud, hold: Math.max(0, hold - dt) };
      }
      if (want < gain) {
        // far too loud: come down three times as fast
        const rate = loud + gain > LEVEL_TARGET + 8 ? p.downRate * 3 : p.downRate;
        gain = Math.max(want, gain - rate * dt);
        hold = 1.5;
      } else if (hold > 0) {
        hold = Math.max(0, hold - dt);
      } else {
        gain = Math.min(want, gain + p.upRate * dt);
      }
    }
    return { gain, loud, hold };
  }

  // ---------- chat link previews ----------

  function previewUrl(value) {
    if (typeof value !== "string" || value.length > 2048) return null;
    try {
      const url = new URL(value);
      const publicHost = /\.[a-z]{2,}$/i.test(url.hostname) && !/\.(?:localhost|local|internal|lan|home|test|invalid|onion)$/i.test(url.hostname);
      return url.protocol === "https:" && !url.username && !url.password && !url.port && publicHost ? url : null;
    } catch (err) {
      return null;
    }
  }

  function chatLinkPreview(text) {
    for (const match of text.matchAll(/https:\/\/[^\s<>"']+/gi)) {
      const url = previewUrl(match[0].replace(/[.,!?;:)\]}]+$/, ""));
      if (!url) continue;
      const host = url.hostname.replace(/^(?:www|m)\./, "");
      const path = url.pathname;
      const href = url.href;
      const imageFile = /\.(?:avif|gif|jpe?g|png|webp|bmp)$/i.test(path);
      const discordAttachment = (url.hostname === "cdn.discordapp.com" || url.hostname === "media.discordapp.net") &&
        /^\/attachments\/\d+\/\d+\/[^/]+$/.test(path);
      if (discordAttachment && (imageFile || !path.split("/").at(-1).includes(".") ||
          /^(?:avif|gif|jpe?g|png|webp)$/i.test(url.searchParams.get("format") || ""))) {
        // Discord attachment URLs can be signed. Keep the original path and query intact.
        return { href, image: href, label: "Discord image" };
      }
      if (imageFile) return { href, image: href, label: "Image" };

      let label, endpoint, canonical, image, embed;
      if (host === "youtube.com" || host === "youtu.be") {
        const id = host === "youtu.be" ? path.slice(1) : url.searchParams.get("v") || /^\/(?:shorts|live)\/([\w-]+)\/?$/.exec(path)?.[1];
        if (!/^[\w-]{11}$/.test(id ?? "")) continue;
        label = "YouTube video";
        canonical = "https://www.youtube.com/watch?v=" + id;
        endpoint = "https://www.youtube.com/oembed";
        image = "https://i.ytimg.com/vi/" + id + "/mqdefault.jpg";
      } else if (host === "x.com" || host === "twitter.com") {
        const post = /^\/(?:\w+|i\/web)\/status\/\d+(?=\/|$)/.exec(path)?.[0];
        if (!post) continue;
        label = "X post";
        canonical = "https://x.com" + post;
        endpoint = "https://publish.x.com/oembed";
      } else if (host === "tiktok.com" || host === "vm.tiktok.com" || host === "vt.tiktok.com") {
        if (host === "tiktok.com" && !/^\/(?:@[^/]+\/(?:video|photo)\/\d+|t\/[\w-]+)/.test(path)) continue;
        label = "TikTok post";
        canonical = host === "tiktok.com" ? "https://www.tiktok.com" + path : url.origin + path;
        endpoint = "https://www.tiktok.com/oembed";
        embed = tiktokEmbed(/^\/@[^/]+\/(?:video|photo)\/(\d+)(?=\/|$)/.exec(path)?.[1]);
      } else if (host === "instagram.com") {
        label = "Instagram";
        const post = /^\/(?:p|reel|reels|tv)\/[\w-]+(?=\/|$)/.exec(path)?.[0];
        if (post) embed = "https://www.instagram.com" + post.replace(/^\/reels\//, "/reel/") + "/embed/";
      } else if (host === "reddit.com" || host === "old.reddit.com" || host === "sh.reddit.com" || host === "redd.it") {
        label = "Reddit";
        const post = redditPostPath(url);
        const share = /^\/r\/[\w]+\/s\/[\w]+\/?$/.test(path) ? path : "";
        if (post || share) {
          canonical = "https://www.reddit.com" + (post || share);
          endpoint = "https://www.reddit.com/oembed";
        }
      } else {
        label = {
          "bsky.app": "Bluesky", "threads.net": "Threads", "threads.com": "Threads",
          "facebook.com": "Facebook", "fb.watch": "Facebook", "twitch.tv": "Twitch", "clips.twitch.tv": "Twitch clip"
        }[host];
        if (typeof label !== "string") continue;
      }
      const metadata = endpoint ? endpoint + "?omit_script=true&url=" + encodeURIComponent(canonical) : null;
      return { href, label, metadata, image, embed };
    }
    return null;
  }

  // The picture a message you're still typing would show once sent, or null.
  function draftImage(text) {
    const preview = chatLinkPreview(String(text || ""));
    return preview && preview.image === preview.href ? preview : null;
  }

  function tiktokEmbed(id) {
    return typeof id === "string" && /^\d{10,24}$/.test(id)
      ? "https://www.tiktok.com/player/v1/" + id + "?autoplay=0&music_info=0"
      : null;
  }

  function redditPostPath(url) {
    const path = url.pathname;
    if (url.hostname === "redd.it" || /^\/comments\//.test(path)) {
      const id = /^(?:\/comments)?\/([a-z0-9]+)\/?$/i.exec(path)?.[1];
      return id ? "/r/all/comments/" + id + "/" : "";
    }
    return /^\/r\/\w+\/comments\/[a-z0-9]+(?:\/[\w-]+){0,2}\/?$/i.test(path) ? path : "";
  }

  function redditEmbed(html) {
    if (typeof html !== "string") return null;
    const url = previewUrl(/\bhref=["']([^"']+)/i.exec(html)?.[1]);
    if (url?.hostname !== "www.reddit.com") return null;
    const post = redditPostPath(url);
    return post ? "https://embed.reddit.com" + post + "?embed=true" : null;
  }

  // ---------- reading messages aloud ----------

  // What text-to-speech says for a chat message: links shortened, emote spam collapsed, kept short.
  // opts: a max length, or { max, names } (names: false = don't say who wrote it)
  function ttsText(display, channel, text, opts = {}) {
    const { max = 200, names = true } = typeof opts === "number" ? { max: opts } : opts || {};
    let t = String(text || "")
      .replace(/[\u200B-\u200D\uFEFF\u{E0000}]/gu, "")
      .replace(/https?:\/\/\S+|www\.\S+/gi, "link")
      .replace(/\s+/g, " ")
      .trim();
    // "KEKW KEKW KEKW KEKW" -> "KEKW"
    const words = t.split(" ");
    t = words.filter((w, i) => i === 0 || w !== words[i - 1]).join(" ");
    if (t.length > max) t = t.slice(0, max).replace(/\s+\S*$/, "") + "…";
    const body = t || "sent a message";
    if (!names) return channel ? `In ${channel}: ${body}` : body;
    const who = String(display || "Someone").trim();
    return `${who}${channel ? " in " + channel : ""}: ${body}`;
  }

  // ---------- pinned messages ----------
  // pins: [{ id, ch, login, display, text, time, by: "you"|"twitch", pinnedAt, tabId?, frameId?, msgId? }] newest first

  function pinKey(p) {
    return [p.ch || "", (p.login || "").toLowerCase(), String(p.text || "").replace(/\s+/g, " ").trim()].join("|");
  }

  // Adds a pin (or moves an existing identical one to the top). Returns { pins, added }.
  function addPin(pins, p, cap = 500) {
    pins = Array.isArray(pins) ? pins : [];
    const text = String(p.text || "").replace(/\s+/g, " ").trim().slice(0, 500);
    if (!text) return { pins, added: false };
    const entry = {
      id: p.id || (Date.now().toString(36) + Math.random().toString(36).slice(2, 7)),
      ch: String(p.ch || "").toLowerCase().slice(0, 25),
      login: String(p.login || "").toLowerCase().slice(0, 25),
      display: String(p.display || p.login || "").slice(0, 40),
      text,
      time: Number(p.time) || Date.now(),
      pinnedAt: Number(p.pinnedAt) || Date.now(),
      by: p.by === "twitch" ? "twitch" : "you"
    };
    if (p.pinner) entry.pinner = String(p.pinner).slice(0, 40);
    if (p.pinId) entry.pinId = String(p.pinId).slice(0, 80);
    if (entry.by === "twitch") entry.seenAt = Date.now();
    if (p.paid) entry.paid = true;
    for (const k of ["tabId", "frameId"]) if (Number.isInteger(p[k])) entry[k] = p[k];
    if (p.msgId) entry.msgId = String(p.msgId).slice(0, 80);
    const key = pinKey(entry);
    const same = (x) => (entry.pinId && x.pinId === entry.pinId) || pinKey(x) === key;
    const old = pins.find(same);
    // seen again (Twitch keeps a pin up for a while, and it's read from more than one place): keep the first copy,
    // fill in anything it was missing, and clear "ended" if it's back up
    if (old && old.by === "twitch" && entry.by === "twitch") {
      const merged = { ...old };
      for (const k of ["pinId", "pinner", "paid", "msgId", "tabId", "frameId"]) if (merged[k] == null && entry[k] != null) merged[k] = entry[k];
      if (!old.pinner && entry.pinner) merged.pinner = entry.pinner;
      delete merged.endedAt;
      merged.seenAt = entry.seenAt; // still up (content scripts report a visible pin every 10 minutes)
      const changed = JSON.stringify(merged) !== JSON.stringify(old);
      return { pins: changed ? pins.map((x) => (x === old ? merged : x)) : pins, added: false };
    }
    const rest = pins.filter((x) => !same(x));
    if (old) { entry.id = old.id; if (old.by === "you") entry.by = "you"; }
    return { pins: [entry, ...rest].slice(0, cap), added: !old };
  }

  // A pin Twitch took down (or that expired): remember when, so the history can say how long it was up.
  function endPin(pins, p, now = Date.now()) {
    pins = Array.isArray(pins) ? pins : [];
    const key = pinKey({ ch: p.ch, login: p.login, text: String(p.text || "").replace(/\s+/g, " ").trim() });
    let hit = false;
    const out = pins.map((x) => {
      if (hit || x.by !== "twitch" || x.endedAt || !((p.pinId && x.pinId === p.pinId) || pinKey(x) === key)) return x;
      hit = true;
      return { ...x, endedAt: now };
    });
    return { pins: out, ended: hit };
  }

  // ---------- VOD unmute ----------
  // Twitch mutes parts of a VOD by pointing its playlist at "123-muted.ts" (or "123-muted.mp4" and an
  // "init-0-muted.mp4" map for newer VODs) instead of the original file, which often stays on the CDN for a while.
  // "-unmuted" files are left alone: they're Twitch's own restored copies (or don't exist).

  const MUTED_RE = /-muted(?=\.(?:ts|mp4)(?:[?#]|$))/;

  // Swaps every muted segment (and fMP4 init map) for its original.
  // Returns { text, swaps: [[originalUri, mutedUri]] } (uris as written in the playlist, often relative).
  function unmutePlaylist(text) {
    const swaps = [];
    text = String(text || "");
    // a master playlist only lists variants; its segments live in the media playlists
    if (!text.startsWith("#EXTM3U") || text.includes("#EXT-X-STREAM-INF")) return { text, swaps };
    const out = text.split("\n").map((raw) => {
      const line = raw.replace(/\r$/, "");
      const cr = raw.length > line.length ? "\r" : "";
      if (line.startsWith("#EXT-X-MAP")) {
        return line.replace(/URI="([^"]+)"/, (m, uri) => {
          if (!MUTED_RE.test(uri)) return m;
          const orig = uri.replace(MUTED_RE, "");
          swaps.push([orig, uri]);
          return `URI="${orig}"`;
        }) + cr;
      }
      const t = line.trim();
      if (!t || t.startsWith("#") || !MUTED_RE.test(t)) return raw;
      const orig = t.replace(MUTED_RE, "");
      swaps.push([orig, t]);
      return orig + cr;
    });
    return { text: out.join("\n"), swaps };
  }

  // After a refresh: a provider whose lookup failed keeps the emotes it had (and its 7TV set/user ids for live
  // updates) instead of coming back empty, which would turn every one of its emotes back into plain text.
  function keepWorking(prev, fresh) {
    const failed = (fresh && fresh.failed) || {};
    if (!prev) return fresh;
    if (failed.room) return { ...prev, failed, have: { ...prev.have } };
    const out = { ...fresh };
    for (const k of ["seven", "bttv", "ffz"]) {
      if (!failed[k] || !prev.have || !prev.have[k]) continue;
      out[k] = prev[k];
      if (k === "seven") { out.sevenSet = out.sevenSet || prev.sevenSet; out.sevenUser = out.sevenUser || prev.sevenUser; }
    }
    return out;
  }

  function fmtDuration(sec) {
    sec = Math.max(0, Math.round(Number(sec) || 0));
    if (sec < 60) return sec + "s";
    if (sec < 3600) return Math.round(sec / 60) + "m";
    if (sec < 86400) return Math.round(sec / 3600) + "h";
    return Math.round(sec / 86400) + "d";
  }

  // ---------- who's in chat ----------
  // Twitch's chat server lists everyone connected to a chat (353), then who joins and leaves, but only for chats of
  // up to about 1,000 people. In bigger ones it lists nobody, so all we can go by is who has written something.

  const ROSTER = { chatters: 20000, lagMs: 60000, strays: 5 };

  function newRoster() {
    return { members: new Set(), chatted: new Map() }; // login; login -> time of last message
  }

  // Applies one parsed IRC line. `self` is our own anonymous nick, which isn't a viewer.
  function rosterApply(r, m, self, now = Date.now()) {
    if (m.command === "353") {
      for (const n of String(m.params[m.params.length - 1] || "").toLowerCase().split(/\s+/)) if (n && n !== self) r.members.add(n);
    } else if (m.command === "JOIN") {
      if (m.nick && m.nick !== self) r.members.add(m.nick);
    } else if (m.command === "PART") {
      r.members.delete(m.nick);
      r.chatted.delete(m.nick);
    } else if (m.command === "PRIVMSG" && m.nick) {
      const src = m.tags["source-room-id"];
      if (src && src !== m.tags["room-id"]) return; // shared chat: written in another channel
      r.chatted.delete(m.nick);
      r.chatted.set(m.nick, now); // newest last
      if (r.chatted.size > ROSTER.chatters) r.chatted.delete(r.chatted.keys().next().value);
    }
  }

  // Do we have the full list? Not if Twitch sent none, or if several people wrote a while ago without ever being
  // listed (the chat outgrew the limit, and Twitch stopped sending updates).
  function rosterWhole(r, now = Date.now()) {
    if (!r.members.size) return false;
    let strays = 0;
    for (const [login, t] of r.chatted) if (now - t > ROSTER.lagMs && !r.members.has(login) && ++strays >= ROSTER.strays) return false;
    return true;
  }

  // -> { s: "here" | "chatted" | "away" | "unknown", t: time of their last message or 0 }
  function rosterFind(r, login, now = Date.now(), whole = rosterWhole(r, now)) {
    const t = r.chatted.get(login) || 0;
    if (whole && r.members.has(login)) return { s: "here", t };
    if (t) return { s: "chatted", t };
    return { s: whole ? "away" : "unknown", t: 0 };
  }

  // Finding particular people in a chat too big for Twitch to list. Twitch hands out 100 random names per call, so after enough
  // calls without someone we can say how likely it is that they aren't there.
  const FINDER = { per: 100, gone: 0.005, keep: 60000 };

  function newFinder() {
    return { calls: 0, total: 0, seen: new Map() }; // login -> { n: call it was last in, t: when }
  }

  function finderAdd(f, logins, total, now = Date.now()) {
    f.calls++;
    f.total = total;
    for (const l of logins) {
      f.seen.delete(l);
      f.seen.set(l, { n: f.calls, t: now }); // newest last
    }
    while (f.seen.size > FINDER.keep) f.seen.delete(f.seen.keys().next().value);
  }

  // The chance that someone who is there wasn't in any of the last `calls` lists.
  function finderMiss(f, calls) {
    if (!calls) return 1;
    return f.total <= FINDER.per ? 0 : (1 - FINDER.per / f.total) ** calls;
  }

  // -> { s: "here" | "away" | "unknown", t: when last seen or 0, sure: 0-1, how much of the search is done }
  function finderFind(f, login) {
    const e = f.seen.get(login);
    const miss = finderMiss(f, f.calls - (e ? e.n : 0));
    if (e && (miss >= FINDER.gone || e.n === f.calls)) return { s: "here", t: e.t, sure: 1 };
    return { s: miss < FINDER.gone ? "away" : "unknown", t: e ? e.t : 0, sure: 1 - miss };
  }

  // Calls to make in each round so that a full search takes about `rounds` rounds.
  function finderPace(f, rounds, max) {
    if (!f.total) return 2;
    if (f.total <= FINDER.per) return 1;
    const need = Math.log(FINDER.gone) / Math.log(1 - FINDER.per / f.total);
    return Math.max(1, Math.min(max, Math.ceil(need / rounds)));
  }

  // ---------- staying connected ----------

  // How long to wait before reconnecting. A connection that lasted a minute was fine; one that dropped sooner counts
  // as another failure, even if the server said hello first.
  function retryDelay(fails, upMs) {
    const n = upMs >= 60000 ? 0 : fails;
    return { fails: n + 1, wait: Math.min(120000, 2000 * 2 ** Math.min(n, 6)) };
  }

  // ---------- Firefox Sync ----------
  // "base" is what this computer last had in common with sync, so a person or setting that differs can be told apart:
  // changed here and not sent yet (keep it) or changed on another computer (take it).

  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // here, there, base: { key: value }. Returns what this computer should have now.
  function syncMerge(here, there, base) {
    const out = {};
    for (const k of new Set([...Object.keys(here), ...Object.keys(there)])) {
      const sentHere = k in here === k in base && same(here[k], base[k]);
      const from = sentHere ? there : here;
      if (k in from) out[k] = from[k];
    }
    return out;
  }

  // Firefox Sync takes at most 8 KB per item, so the longest texts stay out when everything together is too big.
  function syncFit(settings, max = 8000) {
    const out = { ...settings };
    const left = [];
    const size = (v) => new TextEncoder().encode(JSON.stringify(v)).length;
    while (size(out) > max) {
      const k = Object.keys(out).filter((x) => typeof out[x] === "string").sort((a, b) => size(out[b]) - size(out[a]))[0];
      if (!k) break;
      delete out[k];
      left.push(k);
    }
    return { settings: out, left };
  }

  const API = {
    newFinder, finderAdd, finderFind, finderPace,
    newRoster, rosterApply, rosterWhole, rosterFind,
    parseIrc, parseBadges, ircEvent, unescapeTag, sevenTvEmote, sevenTvSet, sevenTvV4Set, retryDelay, syncMerge, syncFit,
    bttvEmote, ffzEmote, ffzSets, mergeEmotes, apply7tvChange, sevenEntitlement,
    splitList, compileTerms, matchTerms, loginSet, msgKey, sameKey, mentions, rankReplied, spamDetector, topEmotes, fmtDuration,
    unmutePlaylist, lateSummary, learnRecord, barEmotes, CATCHUP, catchUpPlan, rankEmotes, LEVEL_PRESETS, LEVEL_TARGET, levelerStep, keepWorking, ttsText, pinKey, addPin, endPin,
    chatLinkPreview, draftImage, previewUrl, tiktokEmbed, redditEmbed
  };

  if (typeof module !== "undefined" && module.exports) module.exports = API;
  else root.TCWChatLib = API;
})(typeof globalThis !== "undefined" ? globalThis : this);
