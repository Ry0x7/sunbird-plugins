"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SOURCE = fs.readFileSync(
  path.join(__dirname, "..", "plugin", "thread-favorites.js"),
  "utf8"
);
const HEADER = SOURCE.match(/^\/\/ @permissions (.*)$/m);

// Mirrors crates/runtime/src/permissions.rs: the value is split on whitespace,
// never commas. `discord` and `gateway` are aliases that expand to read/write
// and gateway/rewrite.
const ALLOWED = [
  "gateway",
  "rewrite",
  "discord",
  "discord-read",
  "discord-write",
  "http",
  "messages",
  "hooks",
  "native",
];

function parsePermissions(value) {
  const granted = new Set();
  for (const name of value.split(/\s+/).filter(Boolean)) {
    if (!ALLOWED.includes(name)) {
      throw new Error(`@permissions: ${name} is not one of ${ALLOWED.join(", ")}`);
    }
    if (name === "gateway") granted.add("gateway").add("rewrite");
    else if (name === "discord") granted.add("discord-read").add("discord-write");
    else granted.add(name);
  }
  return granted;
}

test("header declares permissions with whitespace, not commas", () => {
  assert.ok(HEADER, "plugin needs a @permissions header");
  assert.ok(!HEADER[1].includes(","), "comma-separated permissions are unknown tokens");
});

test("the shipped header parses and grants what the plugin uses", () => {
  const granted = parsePermissions(HEADER[1]);
  assert.ok(granted.has("gateway"));
  assert.ok(granted.has("rewrite"));
  assert.ok(granted.has("discord-read"));
  assert.ok(granted.has("discord-write"));
  assert.ok(!granted.has("native"));
});

test("reproduces the failure shape from the install dialog", () => {
  assert.throws(
    () => parsePermissions("discord,gateway"),
    /@permissions: discord,gateway is not one of/
  );
  assert.doesNotThrow(() => parsePermissions("discord gateway"));
});
