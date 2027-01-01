/* Tells the background which stream this tab has open, so it can look for your watchlist there (bg-finder.js). Adds nothing to the page. */
(() => {
  "use strict";
  const C = globalThis.TCWChat;
  if (!C || !C.isTop || C.presence) return;
  C.presence = true;

  document.querySelector(".tcw-viewer-panel")?.remove(); // left on open tabs by version 3.22.0

  function beat() {
    if (!C.settings || !C.settings.enabled) return;
    const channel = C.currentChannel();
    if (!channel || !document.querySelector(".channel-info-content")) return; // not a stream
    browser.runtime.sendMessage({ type: "here:beat", channel }).catch(() => {}); // background restarting
  }

  setInterval(beat, 5000);
  C.attach({ nav: beat });
})();
