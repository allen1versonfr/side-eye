/* Inline image and social link previews for regular Twitch chat rows, and a preview of the image you're about to send. */
(() => {
  "use strict";
  const C = globalThis.TCWChat;
  if (!C) return;
  const { el } = C;
  const cards = new WeakMap();
  const waiting = new Map();
  const metadata = new Map();
  const deleted = "[data-a-target='chat-deleted-message-placeholder'], [data-test-selector='chat-deleted-message-placeholder'], .chat-line__message--deleted-notice";

  function showImage(card, src, alt = "") {
    const image = el("img", { class: "tcw-chat-preview-image", alt, decoding: "async", referrerpolicy: "no-referrer" });
    image.hidden = true;
    image.addEventListener("load", () => { image.hidden = false; }, { once: true });
    image.addEventListener("error", () => image.remove(), { once: true });
    card.querySelector("a").prepend(image);
    image.src = src;
  }

  function showEmbed(card, src, label) {
    if (!src || card.querySelector("iframe, .tcw-chat-preview-play")) return;
    const frame = () => el("iframe", {
      class: "tcw-chat-preview-frame", src, title: label + " preview", referrerpolicy: "no-referrer",
      sandbox: "allow-scripts allow-same-origin", allow: "autoplay 'none'"
    });
    if (label === "TikTok post") {
      // TikTok slides can start their soundtrack even with autoplay disabled.
      const play = el("button", {
        type: "button", class: "tcw-chat-preview-play"
      }, "Load TikTok player");
      play.addEventListener("click", () => {
        const player = frame();
        play.replaceWith(player);
        player.focus();
      }, { once: true });
      card.append(play);
    } else {
      card.append(frame());
    }
  }

  function fetchMetadata(url) {
    const cached = metadata.get(url);
    if (cached && Date.now() < cached.expires) return cached.result;
    const result = fetch(url, {
      credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal: AbortSignal.timeout(4000)
    }).then((response) => response.ok ? response.json() : null).catch(() => null);
    metadata.delete(url);
    metadata.set(url, { result, expires: Date.now() + 5 * 60000 });
    if (metadata.size > 100) metadata.delete(metadata.keys().next().value);
    return result;
  }

  async function enrich(card, preview) {
    const data = await fetchMetadata(preview.metadata);
    if (!data || !card.isConnected) return;
    let description = typeof data.title === "string" ? data.title : "";
    if (!description && preview.label === "X post" && typeof data.html === "string") {
      const paragraph = /<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/i.exec(data.html)?.[1] || "";
      const plain = paragraph.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, "").replace(/</g, "&lt;");
      description = new DOMParser().parseFromString(plain, "text/html").body.textContent;
    }
    if (description.trim()) {
      card.append(el("span", { class: "tcw-chat-preview-description" }, description.trim().slice(0, 250)));
    }
    const embed = preview.embed ||
      (preview.label === "TikTok post" ? TCWChatLib.tiktokEmbed(data.embed_product_id) : null) ||
      (preview.label === "Reddit" ? TCWChatLib.redditEmbed(data.html) : null);
    if (embed) {
      showEmbed(card, embed, preview.label);
    } else {
      const thumbnail = TCWChatLib.previewUrl(data.thumbnail_url);
      if (!preview.image && thumbnail) showImage(card, thumbnail.href);
    }
  }

  const observer = new IntersectionObserver((entries) => {
    for (const { target: card, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      const { line, preview } = waiting.get(card) || {};
      observer.unobserve(card);
      waiting.delete(card);
      if (!card.isConnected || !line || line.matches(".tcw-del") || line.querySelector(deleted)) continue;
      if (preview.image) {
        const alt = preview.label === "Image" || preview.label === "Discord image" ? "Image shared in chat" : "";
        showImage(card, preview.image, alt);
      }
      if (preview.embed) showEmbed(card, preview.embed, preview.label);
      if (preview.metadata) enrich(card, preview);
    }
  });

  function remove(line) {
    const card = cards.get(line);
    if (!card) return;
    observer.unobserve(card);
    waiting.delete(card);
    cards.delete(line);
    card.remove();
  }

  function render(line, info) {
    if (!C.settings.enabled || line.matches(".tcw-del") || line.querySelector(deleted)) return remove(line);
    const links = [...line.querySelectorAll("a[href]")].filter((anchor) =>
      anchor.closest(C.BODY_SEL) || anchor.matches("a.link-fragment, a[data-a-target='chat-message-link']")
    ).map((anchor) => anchor.href).join(" ");
    const text = info?.text ?? C.getText(line, C.getAuthor(line).display);
    const preview = TCWChatLib.chatLinkPreview(links) || TCWChatLib.chatLinkPreview(text);
    const existing = cards.get(line);
    if (existing?.isConnected && existing.dataset.href === preview?.href) return;
    remove(line);
    if (!preview) return;

    const card = el("div", { class: "tcw-chat-preview", "data-href": preview.href },
      el("a", {
        class: "tcw-chat-preview-label", href: preview.href, target: "_blank", rel: "noopener noreferrer",
        referrerpolicy: "no-referrer"
      }, preview.label));
    cards.set(line, card);
    line.append(card);
    if (preview.image || preview.embed || preview.metadata) {
      waiting.set(card, { line, preview });
      observer.observe(card);
    }
  }

  // ---------- image in the message you're typing ----------

  let draft = null; // { box, href }
  let draftHidden = ""; // link whose preview was closed with ✕
  let draftTimer = 0;

  function closeDraft() {
    if (draft) draft.box.remove();
    draft = null;
  }

  function draftBox(preview) {
    const note = el("small", {}, "Loading image…");
    const image = el("img", { class: "tcw-draft-image", alt: "The image you're about to send", decoding: "async", referrerpolicy: "no-referrer" });
    image.hidden = true;
    image.addEventListener("load", () => {
      image.hidden = false;
      note.textContent = "Not sent yet. People without Chat Watcher may only see the link.";
    }, { once: true });
    image.addEventListener("error", () => {
      image.remove();
      note.textContent = "This image didn't load. Check the link before you send it.";
    }, { once: true });
    const close = el("button", { type: "button", class: "tcw-btn tcw-icon", title: "Hide preview (keeps the link)", "aria-label": "Hide image preview" }, "✕");
    close.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      draftHidden = preview.href;
      closeDraft();
    });
    const box = el("div", { id: "tcw-draft", class: "tcw-draft", role: "group", "aria-label": "Image preview" }, image, note, close);
    box.addEventListener("mousedown", (event) => event.preventDefault()); // keeps the cursor in the chat box
    image.src = preview.image;
    return box;
  }

  function updateDraft() {
    const input = C.settings.enabled && C.settings.draftPreview ? C.input.box() : null;
    const preview = input && TCWChatLib.draftImage(C.input.value(input));
    if (!preview) {
      draftHidden = "";
      return closeDraft();
    }
    if (preview.href === draftHidden) return closeDraft();
    if (draft?.href !== preview.href) {
      closeDraft();
      draft = { box: draftBox(preview), href: preview.href };
    }
    if (draft.box.isConnected) return;
    // between the emote bar (if it's there) and the chat box
    const chat = input.closest(".chat-input");
    const bar = document.getElementById("tcw-emote-bar");
    if (chat && bar?.parentElement === chat) bar.after(draft.box);
    else if (chat) chat.prepend(draft.box);
    else (input.closest(".chat-wysiwyg-input__box") || input).before(draft.box);
  }

  // Twitch's editor handles pasting itself, so "input" alone would miss it. Waits until you stop typing.
  for (const type of ["input", "paste", "drop", "keyup"]) {
    document.addEventListener(type, (event) => {
      if (!C.input?.isBox(event.target)) return;
      clearTimeout(draftTimer);
      draftTimer = setTimeout(updateDraft, 300);
    }, true);
  }
  // sending empties the box without any of those events
  setInterval(() => { if (draft || draftHidden) updateDraft(); }, 500);

  // Twitch retires chat rows as new messages arrive. Release pending work for detached cards.
  setInterval(() => {
    for (const [card, { line }] of waiting) if (!card.isConnected) remove(line);
  }, 15000);
  C.attach({
    line: render,
    changed: render,
    nav: () => { for (const line of C.lines()) remove(line); draftHidden = ""; closeDraft(); },
    settings: (settings, keys) => {
      if (keys?.has("enabled") || keys?.has("draftPreview")) updateDraft();
      if (!keys?.has("enabled")) return;
      for (const line of C.lines()) if (line.isConnected) render(line);
    }
  });
})();
