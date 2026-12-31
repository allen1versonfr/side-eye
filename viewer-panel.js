/* Viewer Metrics' panel under the stream: start the viewer tracker, and check whether someone is watching without leaving Twitch.
 * The background answers (here:get and vm:open in bg-chat.js). */
(() => {
  "use strict";
  const C = globalThis.TCWChat;
  if (!C || !C.isTop || C.viewerPanel) return;
  C.viewerPanel = true;
  const { el } = C;
  const EVERY = 3000;
  const ID = "tcw-viewer-panel";
  let ui = null; // the parts of the panel on screen
  let data = null;
  let problem = "";

  const wanted = () => C.settings && C.settings.enabled && C.settings.viewerPanel !== false;
  const num = (n) => n.toLocaleString();

  function build(channel) {
    const button = el("button", { type: "button", class: "tcw-vp-btn" }, "Start tracking");
    const name = el("input", { type: "search", class: "tcw-vp-name", placeholder: "Is someone watching? Type their name", "aria-label": "Check if someone is watching this stream", autocomplete: "off", spellcheck: "false" });
    const result = el("span", { class: "tcw-vp-result", role: "status" });
    const note = el("div", { class: "tcw-vp-note" });
    const box = el("section", { id: ID, class: "tcw-viewer-panel", "aria-label": "Viewer tracker (Side Eye)" },
      el("div", { class: "tcw-vp-row" }, el("b", { class: "tcw-vp-title" }, "Viewer Metrics"), name, button),
      result, note);
    // Twitch has shortcuts on plain letters
    for (const type of ["keydown", "keyup", "keypress"]) name.addEventListener(type, (e) => e.stopPropagation());
    name.addEventListener("input", refresh);
    button.addEventListener("click", async () => {
      button.disabled = true;
      const r = await browser.runtime.sendMessage({ type: "vm:open", channel }).catch(() => null);
      button.disabled = false;
      problem = r && r.success ? "" : "Couldn't open the viewer tracker. Reload this page and try again.";
      paint();
    });
    return { box, button, name, result, note, channel };
  }

  function answer(p, t) {
    if (!p) return "";
    if (p.s === "here") return "Yes, watching now";
    if (p.s === "chatted") return "Wrote in chat a little while ago";
    if (p.s === "away") return "No, not in this chat";
    return t ? "Not found yet" : "Can't tell yet. Press Start tracking to look for them.";
  }

  function paint() {
    if (!ui) return;
    const d = data && data.channel === ui.channel ? data : null;
    const t = d && d.tracked;
    const login = TCW.normalize(ui.name.value);
    const p = d && login ? d.people[login] : null;
    ui.button.textContent = t ? "Open tracker" : "Start tracking";
    ui.result.textContent = login ? (p ? `${login}: ${answer(p, t)}` : d && !d.on ? answer({}, t) : "Checking…") : "";
    ui.result.classList.toggle("tcw-yes", !!p && p.s === "here");
    ui.note.textContent = problem || (t ? `${num(t.found)}${t.total > t.found ? ` of ${num(t.total)}` : ""} logged-in viewers found` : "");
  }

  async function refresh() {
    if (!ui || document.hidden) return;
    const { channel, name } = ui;
    const login = TCW.normalize(name.value);
    try {
      const d = await browser.runtime.sendMessage({ type: "here:get", logins: login ? [login] : [], channel });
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
    refresh();
  }

  setInterval(() => { place(); refresh(); }, EVERY);
  C.attach({
    settings: (s, keys) => { if (!keys || keys.has("viewerPanel") || keys.has("enabled")) place(); },
    nav: place
  });
})();
