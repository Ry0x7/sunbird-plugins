import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const INDEX_URL =
  "https://raw.githubusercontent.com/Ry0x7/sunbird-plugins/main/index.json";

const index = JSON.parse(readFileSync(path.join(ROOT, "index.json"), "utf8"));

const EXPECTED = {
  "channel-extractor": {
    url: "plugins/channel-extractor/plugin/channel-extractor.js",
    permissions: "discord gateway http",
  },
  "forum-brain": {
    url: "plugins/forum-brain/plugin/forum-brain.js",
    permissions: "discord http",
  },
  "thread-favorites": {
    url: "plugins/thread-favorites/plugin/thread-favorites.js",
    permissions: "discord gateway",
  },
  "thread-watcher": {
    url: "plugins/thread-watcher/plugin/thread-watcher.js",
    permissions: "discord gateway http",
  },
};

test("library index is a JSON array listing all plugins", () => {
  assert.ok(Array.isArray(index));
  const names = index.map((e) => e.name).sort();
  assert.deepEqual(names, Object.keys(EXPECTED).sort());
  for (const entry of index) {
    assert.match(entry.name, /^[a-zA-Z0-9_-]{1,64}$/);
    assert.equal(typeof entry.description, "string");
    assert.ok(entry.description.length > 0);
    assert.equal(entry.format, undefined, "a JS bundle needs no format field");
    assert.equal(entry.warning, undefined);
  }
});

test("a README or repo page is not a valid index (the original failure)", () => {
  assert.throws(() => JSON.parse(readFileSync(path.join(ROOT, "README.md"), "utf8")));
  assert.doesNotThrow(() => JSON.parse(readFileSync(path.join(ROOT, "index.json"), "utf8")));
});

test("every entry URL resolves against the index to a real plugin file", () => {
  for (const entry of index) {
    assert.equal(entry.url, EXPECTED[entry.name].url);
    const resolved = new URL(entry.url, INDEX_URL).href;
    assert.equal(
      resolved,
      "https://raw.githubusercontent.com/Ry0x7/sunbird-plugins/main/" + entry.url
    );
    assert.ok(existsSync(path.join(ROOT, entry.url)), entry.url + " must exist beside the index");
  }
});

test("indexed files are the JS plugins with space-separated permission headers", () => {
  for (const entry of index) {
    const source = readFileSync(path.join(ROOT, entry.url), "utf8");
    assert.match(source, /^\/\/ @description /m, entry.name + " description header");
    assert.match(
      source,
      new RegExp("^// @permissions " + EXPECTED[entry.name].permissions + "$", "m"),
      entry.name + " must declare permissions space-separated (a comma reads as one unknown token)"
    );
  }
});
