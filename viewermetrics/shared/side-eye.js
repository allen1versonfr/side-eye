"use strict";
/* Glue between Viewer Metrics and Side Eye (not part of the original project). */

// Viewer Metrics' saved data, kept apart from Side Eye's: every key gets a "vm_" prefix, and clear() only removes those.
const VMStorage = {
  async get(keys) {
    const list = [].concat(keys);
    const d = await browser.storage.local.get(list.map((k) => "vm_" + k));
    const out = {};
    for (const k of list) if ("vm_" + k in d) out[k] = d["vm_" + k];
    return out;
  },
  set(values) {
    return browser.storage.local.set(Object.fromEntries(Object.entries(values).map(([k, v]) => ["vm_" + k, v])));
  },
  remove(keys) {
    return browser.storage.local.remove([].concat(keys).map((k) => "vm_" + k));
  },
  async clear() {
    const all = Object.keys(await browser.storage.local.get(null));
    await browser.storage.local.remove(all.filter((k) => k.startsWith("vm_")));
  }
};

// Names, bios and picture links come from strangers (or a loaded session file), so they're escaped before going into HTML.
function vmEsc(v) {
  return String(v == null ? "" : v).replace(/[&<>"'`]/g, (c) => "&#" + c.charCodeAt(0) + ";");
}

const VM_CHANNEL_RE = /^[a-z0-9_]{1,25}$/;
