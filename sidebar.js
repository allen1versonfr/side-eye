/* Pins for channels in Twitch's followed sidebar. */
(() => {
  "use strict";
  const C = globalThis.TCWChat;
  if (!C || !C.isTop || C.sidebarPins) return;
  C.sidebarPins = true;
  const { el } = C;
  const NAV = "#side-nav, [data-a-target='side-nav-bar'], .side-nav";
  const FOLLOWED = ".side-nav-section[aria-label='Followed Channels' i], .side-nav-section:has(.followed-side-nav-header), .side-nav-section:has([class*='followed-side-nav-header']), [data-a-target='followed-side-nav']";
  const LINKS = "a.side-nav-card__link, .side-nav-card a[href], a[data-a-target='side-nav-card']";
  let pins = [];
  let group;
  let nav;

  function channelOf(link) {
    if (link.origin !== location.origin) return;
    return /^\/([a-z0-9_]{1,25})\/?$/i.exec(link.pathname)?.[1].toLowerCase();
  }

  function pinButton(login, label, pinned) {
    const action = (pinned ? "Unpin " : "Pin ") + label;
    const button = el("button", {
      type: "button", class: "tcw-sidebar-pin", title: action, "aria-label": action
    }, pinned ? "×" : "📌");
    button.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      button.disabled = true;
      try {
        await browser.runtime.sendMessage({ type: "sidebarPin:set", login, label, pinned: !pinned });
      } catch (err) {
        C.debug("sidebar pin could not be saved", err);
      } finally {
        button.disabled = false;
      }
    });
    return button;
  }

  function renderPins(sidebar, followed) {
    if (!pins.length) {
      group?.remove();
      group = null;
      return;
    }
    if (!group) {
      group = el("section", { class: "tcw-sidebar-pins", "aria-label": "Pinned channels" },
        el("h2", {}, "Pinned Channels"),
        ...pins.map(({ login, label }) => el("div", { class: "tcw-sidebar-pin-row" },
          el("a", { href: "/" + login, title: label, "aria-label": label },
            el("span", { class: "tcw-sidebar-initial", "aria-hidden": "true" }, label[0].toUpperCase()),
            el("span", { class: "tcw-sidebar-name" }, label)),
          pinButton(login, label, true))));
    }
    if (followed && group.nextElementSibling !== followed) followed.before(group);
    else if (!followed && group.parentElement !== sidebar) sidebar.prepend(group);
  }

  function refresh() {
    // Twitch can clone the navigation DOM, and extension reloads can leave an old copy behind.
    for (const duplicate of document.querySelectorAll(".tcw-sidebar-pins")) {
      if (duplicate !== group) duplicate.remove();
    }
    const sidebar = document.querySelector(NAV);
    if (sidebar !== nav) {
      observer.disconnect();
      nav = sidebar;
      if (nav) observer.observe(nav, { childList: true, subtree: true, attributes: true, attributeFilter: ["href"] });
    }
    if (!sidebar) return;
    const followed = sidebar.querySelector(FOLLOWED);
    if (!C.settings?.enabled) {
      group?.remove();
      for (const button of sidebar.querySelectorAll(".tcw-sidebar-pin[data-channel]")) button.remove();
      return;
    }
    renderPins(sidebar, followed);
    if (!followed) return;
    const pinned = new Set(pins.map((p) => p.login));
    for (const link of followed.querySelectorAll(LINKS)) {
      const login = channelOf(link);
      const host = link.parentElement;
      const existing = host.querySelector(":scope > .tcw-sidebar-pin");
      if (existing && (existing.dataset.channel !== login || pinned.has(login) || !ownedButtons.has(existing))) existing.remove();
      if (!login || pinned.has(login) || (existing?.isConnected && existing.dataset.channel === login)) continue;
      const label = link.querySelector(".side-nav-card__title")?.textContent.trim() || login;
      const button = pinButton(login, label, false);
      button.dataset.channel = login;
      ownedButtons.add(button);
      host.classList.add("tcw-sidebar-pin-host");
      host.append(button);
    }
  }

  let timer;
  const ownedButtons = new WeakSet();
  const observer = new MutationObserver(() => {
    if (!timer) timer = setTimeout(() => { timer = null; refresh(); }, 100);
  });
  function update(value) {
    pins = Array.isArray(value) ? value : [];
    group?.remove();
    group = null;
    refresh();
  }
  let storageChanged = false;
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.sidebarPins) return;
    storageChanged = true;
    update(changes.sidebarPins.newValue);
  });
  browser.storage.local.get("sidebarPins").then((d) => {
    if (!storageChanged) update(d.sidebarPins);
  }).catch(() => {});
  C.attach({ settings: refresh, nav: refresh });
  setInterval(refresh, 2000); // Twitch can replace the entire sidebar during navigation.
})();
