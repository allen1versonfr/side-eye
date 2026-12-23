/* Hover a response in chat to read the whole message it answers.
 * - Twitch replies: the original comes with the message (chat connection), or from the reply header on screen.
 * - "@name ..." messages: nothing says which message is meant, so the likeliest recent one is picked
 *   (TCWChatLib.rankReplied) and labeled as a guess.
 * Messages are kept in memory for this page only. */
(() => {
  "use strict";
  const C = globalThis.TCWChat;
  if (!C || C.replies) return;
  C.replies = true;
  const L = TCWChatLib;
  const S = () => C.settings;
  const { el } = C;

  const REPLY_SEL = "[data-test-selector*='reply' i], [data-a-target*='reply' i], [class*='reply-header' i], [class*='replyheader' i]";
  const MENTION_SEL = ".mention-fragment, [data-a-target='chat-message-mention']";
  const MAX = 3000;
  const PAIR_MS = 60000; // a row and its copy from the chat connection show up within this time
  const DELAY = 200;

  // ---------- recent messages ----------
  // entry: { seq, t, live, login, display, color, text, key, id, reply, line (WeakRef), irc, gone, filtered }

  let log = [];
  let byLogin = new Map();
  let byId = new Map();
  let names = new Map(); // display name (any alphabet) -> login
  let byLine = new WeakMap();
  let seq = 0;

  function reset() {
    log = [];
    byLogin = new Map();
    byId = new Map();
    names = new Map();
    byLine = new WeakMap();
  }

  function index(e) {
    const list = byLogin.get(e.login);
    if (list) list.push(e);
    else byLogin.set(e.login, [e]);
    if (e.id) byId.set(e.id, e);
    if (e.display) names.set(TCW.normalize(e.display), e.login);
  }

  function add(e) {
    e.seq = ++seq;
    e.t = Date.now();
    log.push(e);
    index(e);
    if (log.length <= MAX) return;
    log = log.slice(-Math.round(MAX * 0.8));
    byLogin = new Map();
    byId = new Map();
    names = new Map();
    log.forEach(index);
  }

  // The same message seen the other way (row on screen / chat connection), oldest first so repeats pair up in order.
  function twin(login, key, missing) {
    const since = Date.now() - PAIR_MS;
    return (byLogin.get(login) || []).find((e) => !e[missing] && e.t >= since && L.sameKey(e.key, key));
  }

  function onLine(line, d) {
    const text = C.getText(line, d.author.display, 600);
    const key = L.msgKey(text);
    let e = d.live ? twin(d.login, key, "line") : null;
    if (!e) add((e = { login: d.login, display: d.author.display || d.login, text, key, live: d.live }));
    e.line = new WeakRef(line);
    byLine.set(line, e);
    e.filtered = line.classList.contains("tcw-f-hide"); // for when the row has scrolled out of chat
  }

  function onIrc(ev) {
    const key = L.msgKey(ev.text);
    let e = twin(ev.login, key, "irc");
    if (e) { e.text = ev.text; e.id = ev.id; if (ev.id) byId.set(ev.id, e); }
    else add((e = { login: ev.login, display: ev.display || ev.login, text: ev.text, key, id: ev.id, live: true }));
    e.irc = true;
    e.color = ev.color;
    if (ev.reply) e.reply = { login: ev.reply, display: ev.replyName || ev.reply, id: ev.replyId, text: ev.replyText };
  }

  browser.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== "irc:batch" || !Array.isArray(msg.events)) return;
    const ch = C.currentChannel();
    for (const ev of msg.events) {
      if (!ev || ev.ch !== ch) continue;
      if (ev.k === "msg") onIrc(ev);
      else if (ev.k === "del") { const e = byId.get(ev.id); if (e) e.gone = true; }
      else if (ev.k === "ban") for (const e of byLogin.get(ev.login) || []) e.gone = true;
    }
  });

  // ---------- what a message answers ----------

  // Deleted messages stay out of sight if you chose that, and so do messages you filter out.
  function hidden(e) {
    if (e.gone && S().deletedMode !== "show" && S().deletedMode !== "strike") return true;
    const line = e.line && e.line.deref();
    return line ? line.classList.contains("tcw-f-hide") : !!e.filtered;
  }

  // "Replying to @name: text" above a Twitch reply. The reply button matches the same selector, but has no such text.
  function header(line) {
    for (const h of line.querySelectorAll(REPLY_SEL)) {
      let best = null;
      for (const n of [h, ...h.querySelectorAll("[title]")]) {
        for (const s of [n.getAttribute("title"), n.textContent]) {
          const m = /@([^\s:]+)\s*:\s*(.+)/s.exec(s || "");
          if (m && (!best || m[2].length > best.text.length)) best = { display: m[1], text: m[2].replace(/\s+/g, " ").trim() };
        }
      }
      if (best) return best;
    }
    return null;
  }

  function loginFor(name) {
    const n = TCW.normalize(name);
    return byLogin.has(n) ? n : names.get(n) || n;
  }

  function mentioned(line, e) {
    const out = new Set();
    for (const m of line.querySelectorAll(MENTION_SEL)) if (!m.closest(REPLY_SEL)) out.add(loginFor(m.textContent));
    for (const n of L.mentions(e.text)) out.add(loginFor(n));
    out.delete(e.login);
    return [...out];
  }

  // -> [{ sure, login, display, color, text, ago, more[] }]
  function originals(line) {
    const e = byLine.get(line);
    if (!e) return [];
    const show = (m, extra) => ({ login: m.login, display: m.display, color: m.color, text: m.text, ago: m.live ? e.t - m.t : null, more: [], ...extra });

    const r = e.reply || header(line);
    if (r) {
      const login = r.login || loginFor(r.display);
      const key = L.msgKey(r.text);
      const src = (r.id && byId.get(r.id)) ||
        (byLogin.get(login) || []).filter((m) => m.seq < e.seq && L.sameKey(m.key, key)).pop();
      if (src && hidden(src)) return [show(src, { sure: true, text: "", note: src.gone ? "This message was deleted." : "You filter this message out." })];
      if (src) return [show(src, { sure: true })];
      return r.text ? [{ sure: true, login, display: r.display, text: r.text, ago: null, more: [] }] : [];
    }

    const out = [];
    for (const login of mentioned(line, e).slice(0, 2)) {
      const before = (byLogin.get(login) || []).filter((m) => m.seq < e.seq && !hidden(m));
      const ranked = L.rankReplied(before, e);
      if (!ranked.length) continue;
      const best = ranked[0];
      const seen = [best.m.key];
      const more = [];
      for (const x of ranked.slice(1)) {
        if (best.score - x.score > 0.6 || more.length >= 2) break;
        if (seen.some((k) => L.sameKey(k, x.m.key))) continue;
        seen.push(x.m.key);
        more.push(x.m.text);
      }
      out.push(show(best.m, { sure: false, more }));
    }
    return out;
  }

  // ---------- popup ----------

  let box = null;
  let hover = null; // the row the popup is for (or about to be)
  let timer = 0;
  let mouse = "";

  // Emote names as pictures, like in chat.
  function rich(text, login) {
    const em = C.emotes;
    const all = em && em.catalog();
    const srcOf = (w) => {
      const e = em && em.sevenGet(w, login);
      if (e) return Array.isArray(e.s) ? e.s[1] || e.s[0] : `${e.u}/2x.webp`;
      const t = all && all.get(w);
      return t && t.p === "twitch" ? t.src : "";
    };
    return String(text).split(/(\s+)/).map((w) => {
      const src = w.trim() && srcOf(w);
      return src && /^https:\/\//i.test(src) ? el("img", { src, alt: w, referrerpolicy: "no-referrer" }) : w;
    });
  }

  function open(line) {
    if (!line.isConnected) return;
    const found = originals(line);
    if (!found.length) return;
    if (!box || !box.isConnected) {
      box = el("div", { id: "tcw-re", class: "tcw-re", role: "tooltip" });
      (document.body || document.documentElement).append(box);
    }
    box.replaceChildren(...found.map((o) => {
      const name = el("b", {}, o.display || o.login);
      if (o.color) name.style.color = o.color;
      return el("div", { class: "tcw-re-one" },
        el("div", { class: "tcw-re-head" }, o.sure ? "↩ Replying to " : "↩ Probably answering ", name,
          o.ago != null ? el("span", {}, ` · ${L.fmtDuration(o.ago / 1000)} earlier`) : null),
        el("div", { class: "tcw-re-text" }, o.note ? el("i", {}, o.note) : rich(o.text, o.login)),
        o.more.length ? el("div", { class: "tcw-re-more" }, el("span", {}, "Or maybe:"), o.more.map((t) => el("div", {}, rich(t, o.login)))) : null);
    }));
    box.hidden = false;
    const r = line.getBoundingClientRect();
    box.style.width = Math.max(240, Math.min(r.width, 420, window.innerWidth - 12)) + "px";
    const b = box.getBoundingClientRect();
    box.style.left = Math.max(6, Math.min(r.left, window.innerWidth - b.width - 6)) + "px";
    const top = r.top - b.height - 4;
    box.style.top = (top >= 6 ? top : Math.max(6, Math.min(r.bottom + 4, window.innerHeight - b.height - 6))) + "px";
  }

  function close() {
    clearTimeout(timer);
    hover = null;
    if (box) box.hidden = true;
  }

  document.addEventListener("mouseover", (e) => {
    const at = e.clientX + "," + e.clientY;
    // chat moved under a still mouse: leave the popup up so you can finish reading
    if (at === mouse && box && !box.hidden) return;
    mouse = at;
    const t = e.target instanceof Element ? e.target : null;
    const row = t && S().enabled && S().replyHover ? C.findChatRow(t) : null;
    const line = row && byLine.has(row) ? row : null;
    if (line === hover) return;
    close();
    if (!line) return;
    hover = line;
    timer = setTimeout(() => open(line), DELAY);
  }, true);
  document.addEventListener("mouseleave", close);
  window.addEventListener("blur", close);
  window.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); }, true);

  C.attach({
    line: onLine,
    nav: () => { close(); reset(); },
    settings: (s, keys) => { if (keys && (keys.has("replyHover") || keys.has("enabled"))) close(); }
  });
})();
