"use strict";
{
  // Example chat: pick a name and the cat looks at that person's last message.
  const rows = [...document.querySelectorAll(".row")];
  const pupils = document.querySelector(".pupils");
  const cat = document.querySelector(".cat");
  const tell = document.querySelector("[data-tell]");
  const watched = new Set();

  const look = (row) => {
    if (!row) { pupils.style.transform = ""; return; }
    const c = cat.getBoundingClientRect(), r = row.getBoundingClientRect();
    const dy = r.top + r.height / 2 - (c.top + c.height * 0.44);
    const below = dy > c.height; // on phones the cat sits above the chat
    pupils.style.transform = `translate(${below ? -9 : 3}px,${Math.max(-3, Math.min(6, dy / 25))}px)`;
  };

  const toggle = (who, from) => {
    const on = !watched.has(who);
    on ? watched.add(who) : watched.delete(who);
    for (const row of rows) {
      const b = row.querySelector("button"), w = watched.has(b.dataset.who);
      row.classList.toggle("on", w);
      b.setAttribute("aria-pressed", w);
    }
    const names = [...watched];
    tell.textContent = names.length
      ? `Watching ${names.join(", ")}. In real chat, you'd hear a sound too.`
      : "Click a name to watch them.";
    look(on ? from : rows.findLast((r) => r.classList.contains("on")));
  };

  for (const row of rows) {
    const b = row.querySelector("button");
    b.addEventListener("click", () => toggle(b.dataset.who, row));
  }
  toggle("Vexa", rows[4]);

  // Install button. Without JavaScript, or if GitHub doesn't answer, it opens the releases page.
  const buttons = document.querySelectorAll("[data-install]");
  const notes = document.querySelectorAll("[data-note]");
  const set = (label, href, note) => {
    for (const b of buttons) { b.textContent = label; b.href = href; }
    for (const n of notes) n.textContent = note;
  };
  const ua = navigator.userAgent;
  if (/Mobi|Android|iPhone|iPad/i.test(ua)) {
    set("See it on GitHub", "https://github.com/allen1versonfr/side-eye", "Side Eye is for Firefox on a computer. Open this page there to add it.");
  } else if (!/Firefox\//.test(ua)) {
    set("Get Firefox", "https://www.mozilla.org/firefox/new/", "Side Eye is free, but it only works in Firefox. Open this page there to add it.");
  } else {
    fetch("https://api.github.com/repos/allen1versonfr/side-eye/releases/latest")
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((rel) => {
        const xpi = rel.assets.find((a) => a.name.endsWith(".xpi"));
        if (xpi) set("Add to Firefox", xpi.browser_download_url, `Free. Version ${rel.tag_name.replace(/^v/, "")}, for Firefox 140 or newer on a computer.`);
      })
      .catch(() => {});
  }
}
