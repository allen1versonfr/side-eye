"use strict";
/* "Who's here" in the People tab: is someone in the chat of the stream you have open? Uses h(), $, $$, send(), ago(), state from ui.js.
 * The background answers from the chat connection it already has (whosHere in bg-chat.js). */

const HERE_EVERY = 3000;
const hereUI = { data: null, pick: "" };

function hereLogin() {
  return TCW.normalize($("#hereName").value);
}

function hereText(p) {
  if (p.s === "here") return p.t ? `Here now · wrote ${ago(p.t)}` : "Here now";
  if (p.s === "chatted") return `Wrote in chat ${ago(p.t)}`;
  if (p.s === "away") return p.left ? `Left about ${ago(p.left)}` : "Not in this chat";
  if (p.sure !== undefined) return `Still looking (${Math.floor(p.sure * 100)}% checked)`;
  const t = hereUI.data && hereUI.data.tracked;
  return t ? `Not found yet (${hereFound(t)})` : "Can't tell: hasn't written anything yet";
}

function hereFound(t) {
  return t.total > t.found ? `${t.found.toLocaleString()} of ${t.total.toLocaleString()} names checked` : `${t.found.toLocaleString()} names checked`;
}

const hereYes = (p) => p.s === "here" || (p.s === "chatted" && Date.now() - p.t < 10 * 60000);

function paintHere() {
  const d = hereUI.data;
  if (!d) return;

  // the dots on the watchlist
  for (const el of $$("[data-here]")) {
    const p = d.people[el.dataset.here];
    el.hidden = !p || (p.s !== "here" && p.s !== "chatted");
    if (el.hidden) continue;
    el.classList.toggle("yes", hereYes(p));
    el.textContent = hereText(p);
  }

  // the box
  const many = d.channels.length > 1;
  const pick = $("#herePick");
  pick.hidden = !many;
  $("#hereChannel").hidden = many;
  $("#hereChannel").textContent = d.channel ? "#" + d.channel : "";
  if (many) {
    if ([...pick.options].map((o) => o.value).join() !== d.channels.join()) {
      pick.replaceChildren(...d.channels.map((c) => h("option", { value: c }, "#" + c)));
    }
    pick.value = d.channel;
  }
  $("#hereName").disabled = !d.ready;
  $("#hereCount").textContent = d.ready && d.whole ? `${d.size.toLocaleString()} in chat` : "";
  const track = $("#hereTrack");
  track.hidden = !d.channel;
  track.textContent = d.tracked ? "Show viewer tracker" : "Track viewers";
  $("#hereNote").textContent = d.tracked && !d.whole ? `The viewer tracker is collecting names: ${hereFound(d.tracked)}. Keep its tab open.`
    : !d.on ? "Turn on Settings → Chat → Connect to chat directly to use this."
    : !d.channel ? "Open a Twitch stream to see who's in its chat."
    : !d.ready ? "Connecting to chat…"
    : !d.whole ? "Twitch isn't sharing the full list for this chat (it doesn't above about 1,000 people), so only people who have written something show up. "
      + (d.finder && d.finder.on ? "Side Eye is looking for everyone on your watchlist." : "Turn on Look for my people below to find the rest.")
    : "";

  const login = hereLogin();
  const p = d.ready && login ? d.people[login] : null;
  const res = $("#hereResult");
  res.textContent = p ? `${login}: ${hereText(p)}` : "";
  res.classList.toggle("yes", !!p && hereYes(p));
}

async function refreshHere() {
  if (document.hidden || $("[data-panel='people']").hidden) return;
  const typed = hereLogin();
  const logins = state.users.map((u) => u.login);
  if (typed) logins.unshift(typed);
  try {
    hereUI.data = await send("here:get", { logins, channel: hereUI.pick, asking: !!typed });
  } catch (e) {
    return;
  }
  paintHere();
}

$("#hereName").addEventListener("input", refreshHere);
$("#herePick").addEventListener("change", (e) => { hereUI.pick = e.target.value; refreshHere(); });
$("#hereTrack").addEventListener("click", async () => {
  const channel = hereUI.data && hereUI.data.channel;
  if (!channel) return;
  const r = await send("OPEN_TRACKING_PAGE", { channelName: channel }).catch(() => null);
  if (!r || !r.success) $("#hereNote").textContent = "Couldn't open the viewer tracker. Try again.";
  else if (isPopup) window.close();
});
for (const b of $$("[data-tab='people']")) b.addEventListener("click", () => setTimeout(refreshHere, 0));
setInterval(refreshHere, HERE_EVERY);
setTimeout(refreshHere, 100);
