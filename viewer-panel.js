/* The panel under the stream: which people on your watchlist are watching right now, a box to check or add anyone,
 * and a way into the viewer tracker. The background does the looking (bg-finder.js, here:get and vm:open in bg-chat.js). */
(() => {
  "use strict";
  const C = globalThis.TCWChat;
  if (!C || !C.isTop || C.viewerPanel) return;
  C.viewerPanel = true;
  const { el } = C;
  const EVERY = 3000;
  const SHOWN = 40;
  const ID = "tcw-viewer-panel";
  let ui = null; // the parts of the panel on screen
  let data = null;
  let problem = "";

  const wanted = () => C.settings && C.settings.enabled && C.settings.viewerPanel !== false;
  const num = (n) => n.toLocaleString();
  const send = (msg) => browser.runtime.sendMessage(msg);
  const watchlist = () => [...C.users.values()].filter((u) => u.enabled);
  const isHere = (p) => p.s === "here" || (p.s === "chatted" && Date.now() - p.t < 10 * 60000);
  const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };

  function build(channel) {
    const name = el("input", { type: "search", class: "tcw-vp-name", placeholder: "Is someone watching? Type their name", "aria-label": "Check if someone is watching this stream", autocomplete: "off", spellcheck: "false" });
    const add = el("button", { type: "button", class: "tcw-vp-btn", hidden: true }, "Add to watchlist");
    const open = el("button", { type: "button", class: "tcw-vp-btn tcw-vp-quiet", title: "Every viewer it can find, graphs and a bot estimate" }, "All viewers");
    const result = el("div", { class: "tcw-vp-result", role: "status" });
    const people = el("div", { class: "tcw-vp-people" });
    const text = el("span", {});
    const find = el("button", { type: "button", class: "tcw-vp-btn", hidden: true });
    const box = el("section", { id: ID, class: "tcw-viewer-panel", "aria-label": "Who's watching (Side Eye)" },
      el("div", { class: "tcw-vp-row" }, el("b", { class: "tcw-vp-title" }, "Who's watching"), name, add, open),
      result, people, el("div", { class: "tcw-vp-note" }, text, find));
    // Twitch has shortcuts on plain letters
    for (const type of ["keydown", "keyup", "keypress"]) name.addEventListener(type, (e) => e.stopPropagation());
    name.addEventListener("input", () => { paint(); refresh(); });
    add.addEventListener("click", async () => {
      add.disabled = true;
      const r = await send({ type: "addUsers", names: [name.value] }).catch(() => null);
      add.disabled = false;
      problem = r ? "" : "Couldn't add them. Reload this page and try again.";
      if (r) name.value = "";
      paint();
      refresh();
    });
    find.addEventListener("click", async () => {
      await send({ type: "setSettings", patch: { findPeople: !C.settings.findPeople } }).catch(() => {});
      refresh();
    });
    open.addEventListener("click", async () => {
      const r = await send({ type: "vm:open", channel }).catch(() => null);
      problem = r && r.success ? "" : "Couldn't open the viewer tracker. Reload this page and try again.";
      paint();
    });
    return { box, name, add, result, people, text, find, channel, drawn: "" };
  }

  function answer(p) {
    if (p.s === "here") return "watching now";
    if (p.s === "chatted") return `wrote in chat ${TCW.ago(p.t)}`;
    if (p.s === "away") return p.left ? `left about ${TCW.ago(p.left)}` : "not watching";
    if (p.sure !== undefined) return `still looking, ${Math.floor(p.sure * 100)}% checked`;
    return "can't tell yet";
  }

  function paint() {
    if (!ui) return;
    const d = data && data.channel === ui.channel ? data : null;
    const login = TCW.normalize(ui.name.value);
    const p = d && login ? d.people[login] : null;
    setText(ui.result, login ? `${login}: ${p ? answer(p) : "checking…"}` : "");
    ui.result.classList.toggle("tcw-yes", !!p && isHere(p));
    ui.add.hidden = !login || C.users.has(login);

    // the watchlist: people who are here first
    const list = d ? watchlist().map((u) => ({ u, p: d.people[u.login] })).filter((x) => x.p) : [];
    const order = (x) => (isHere(x.p) ? 0 : x.p.left ? 1 : x.p.s === "unknown" ? 2 : 3);
    list.sort((a, b) => order(a) - order(b) || a.u.name.localeCompare(b.u.name));
    const rows = list.slice(0, SHOWN).map((x) => [x.u.name, answer(x.p), isHere(x.p)]);
    const drawn = JSON.stringify([rows, list.length]);
    if (drawn !== ui.drawn) {
      ui.drawn = drawn;
      ui.people.replaceChildren(
        ...rows.map(([name, status, yes]) => el("span", { class: "tcw-vp-person" + (yes ? " tcw-yes" : "") }, el("b", {}, name), " " + status)),
        ...(list.length > SHOWN ? [el("span", { class: "tcw-vp-person" }, `and ${list.length - SHOWN} more in the People tab`)] : []));
    }

    const f = d && d.finder;
    const big = !!d && !d.whole && d.big;
    const on = !!C.settings.findPeople;
    ui.find.hidden = !big;
    setText(ui.find, on ? "Stop looking" : "Look for my people");
    ui.find.classList.toggle("tcw-vp-quiet", on);
    setText(ui.text, problem || (!d ? ""
      : !watchlist().length && !login ? "Type a name and add them to your watchlist. Side Eye then tells you when they're watching."
      : big && !on ? "This chat is too big for Twitch to list everyone."
      : big && f && f.blocked ? "Twitch isn't answering right now. Trying again in a minute."
      : big && f && f.total ? `Checking ${num(f.total)} logged-in viewers for your people.`
      : big ? "Looking for your people…"
      : ""));
  }

  async function refresh() {
    if (!ui) return;
    const { channel, name } = ui;
    const login = TCW.normalize(name.value);
    const logins = watchlist().map((u) => u.login);
    if (login) logins.unshift(login);
    try {
      const d = await send({ type: "here:get", logins, channel, watching: true, asking: !!login });
      if (!ui || ui.channel !== channel || TCW.normalize(ui.name.value) !== login) return; // moved on meanwhile
      data = d;
    } catch (e) {
      return; // background restarting
    }
    paint();
  }

  function remove() {
    if (ui) ui.box.remove();
    ui = data = null;
    problem = "";
  }

  function place() {
    const channel = wanted() ? C.currentChannel() : "";
    if (ui && ui.channel !== channel) remove();
    const info = channel && document.querySelector(".channel-info-content");
    if (!info) return;
    if (!ui) {
      document.getElementById(ID)?.remove(); // left by an older copy of the add-on
      ui = build(channel);
    }
    if (info.contains(ui.box)) return;
    const stream = info.querySelector("#live-channel-stream-information");
    if (stream) stream.after(ui.box);
    else info.append(ui.box);
  }

  // keeps going in a background tab, so it can say when someone turns up
  setInterval(() => { place(); refresh(); }, EVERY);
  C.attach({
    settings: (s, keys) => { if (!keys || keys.has("viewerPanel") || keys.has("enabled")) place(); paint(); },
    nav: place
  });
})();
