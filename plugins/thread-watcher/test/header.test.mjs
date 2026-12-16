import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SOURCE = readFileSync(new URL("../plugin/thread-watcher.js", import.meta.url), "utf8");
const HEADER = SOURCE.split("\n").filter((l) => l.startsWith("// @"));

const ALLOWED = new Set([
  "gateway", "rewrite", "gateway-send", "discord", "discord-read",
  "discord-write", "http", "messages", "hooks", "native",
]);

test("@permissions line is space-separated with no commas", () => {
  const line = HEADER.find((l) => l.startsWith("// @permissions"));
  assert.ok(line, "plugin declares @permissions");
  assert.ok(!line.includes(","), "comma makes Sunbird read one unknown token: " + line);
});

test("every declared permission is in Sunbird's accepted set", () => {
  const line = HEADER.find((l) => l.startsWith("// @permissions"));
  const tokens = line.replace(/^\/\/ @permissions\s*/, "").trim().split(/\s+/);
  for (const token of tokens) {
    assert.ok(ALLOWED.has(token), "unknown permission token: " + token);
  }
  assert.deepEqual(tokens.sort(), ["discord", "gateway", "http"]);
});

test("header carries description, version and author Sunbird shows at install", () => {
  for (const key of ["description", "version", "author"]) {
    assert.ok(HEADER.some((l) => l.startsWith("// @" + key + " ")), "missing @" + key);
  }
  const headerVersion = HEADER.find((l) => l.startsWith("// @version "))
    ?.replace(/^\/\/ @version\s+/, "")
    .trim();
  const runtimeMatch = SOURCE.match(/^const VERSION = "([^"]+)";$/m);
  assert.ok(runtimeMatch, "const VERSION must be declared");
  assert.equal(headerVersion, runtimeMatch[1], "@version header must match runtime VERSION");
});

test("plugin loads cleanly on minimal builds missing log, sleep, fetch, and optional UI APIs", () => {
  const values = {};
  const phoenix = {
    settings: {
      define(schema) {
        for (const [k, spec] of Object.entries(schema)) {
          if ("default" in spec) values[k] = spec.default;
        }
        return values;
      },
    },
    ui: { toast: () => {} },
    // Deliberately omit log, sleep, fetch, storage, commands, gateway, onUnload, addMenuAction, notify
  };
  assert.doesNotThrow(() => {
    vm.runInNewContext(SOURCE, { phoenix }, { filename: "thread-watcher.js" });
  });
});

test("plugin source only calls phoenix.log inside the guarded plog helper", () => {
  const withoutHelper = SOURCE.replace(/function plog[\s\S]*?\n\}/, "");
  assert.ok(
    !/phoenix\.log\s*\(/.test(withoutHelper),
    "all logging must go through the guarded plog helper"
  );
});
