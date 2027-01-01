// Runs the real background.js with a pretend Firefox. Used by the *.test.js files.
"use strict";
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

const clone = (v) => JSON.parse(JSON.stringify(v));
function area(data, limit) {
  return {
    get: async (k) => clone(k == null ? data : Object.fromEntries([].concat(k).filter((x) => x in data).map((x) => [x, data[x]]))),
    set: async (o) => {
      for (const [k, v] of Object.entries(o)) if (limit && (limit.down || Buffer.byteLength(k + JSON.stringify(v)) > 8192)) throw new Error("QuotaExceededError");
      Object.assign(data, clone(o));
    },
    remove: async (k) => { if (limit && limit.down) throw new Error("offline"); for (const x of [].concat(k)) delete data[x]; },
    clear: async () => { for (const k of Object.keys(data)) delete data[k]; }
  };
}

function computer(cloud, link = {}, local = {}, more = {}) {
  const ev = { addListener() {} };
  const any = () => new Proxy(function () {}, { get: (t, k) => (k === "then" ? undefined : any()), apply: () => Promise.resolve() });
  const handlers = [];
  const browser = new Proxy({
    storage: { local: area(local), sync: area(cloud, { get down() { return link.down; } }), onChanged: ev },
    runtime: { onMessage: { addListener: (f) => handlers.push(f) }, getURL: (p) => p, onInstalled: ev, onStartup: ev }
  }, { get: (t, k) => t[k] || any() });
  const ctx = vm.createContext({ browser, console, URL, TextEncoder, TextDecoder, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, structuredClone, ...more, fetch: async () => { throw new Error("no"); } });
  ctx.window = ctx.self = ctx;
  ctx.globalThis = ctx;
  for (const f of ["config.js", "shared.js", "paints.js", "chatlib.js", "background.js"]) vm.runInContext(read(f), ctx, { filename: f });
  const say = async (m) => { for (const h of handlers) { const r = h(m, {}); if (r !== undefined) return r; } };
  return {
    local, link, say, run: (code) => vm.runInContext(code, ctx),
    add: (n) => say({ type: "addUsers", names: [n] }),
    remove: (login) => say({ type: "removeUser", login }),
    set: (patch) => say({ type: "setSettings", patch }),
    note: (login, note) => say({ type: "updateUser", login, patch: { note } }),
    sync: () => say({ type: "syncNow" }),
    erase: () => say({ type: "resetAll" }),
    restart: () => vm.runInContext("startSync()", ctx),
    people: () => local.users.map((u) => u.login).sort().join(),
    settle: () => new Promise((r) => setTimeout(r, 20))
  };
}

module.exports = { computer };
