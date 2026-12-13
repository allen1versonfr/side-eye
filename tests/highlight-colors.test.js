"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const TCW = runInNewContext(readFileSync(require.resolve("../shared.js"), "utf8") + "\nTCW");

test("highlight colors stay unique beyond the built-in palette", () => {
  const users = [];
  for (let i = 0; i < 150; i++) users.push(TCW.newUser("viewer" + i, users));
  assert.equal(new Set(users.map((user) => user.color)).size, users.length);
  assert.ok(users.every((user) => /^#[0-9a-f]{6}$/.test(user.color)));
});

test("repairing duplicate colors keeps the first occurrence and all unique colors", () => {
  const colors = ["#FFCC00", "#ffcc00", "#00e0ff", "#123456", "#00E0FF"];
  const users = colors.map((color) => ({ color }));
  assert.equal(TCW.fixDuplicateColors(users), 2);
  assert.equal(users[0].color, colors[0]);
  assert.equal(users[2].color, colors[2]);
  assert.equal(users[3].color, colors[3]);
  assert.equal(new Set(users.map((user) => user.color.toLowerCase())).size, users.length);
  assert.equal(TCW.fixDuplicateColors(users), 0);
});
