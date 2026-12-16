import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Regression: the 0.1.0 header read `// @permissions discord,http`. Sunbird's
// parser splits @permissions on whitespace, so `discord,http` arrived as one
// unknown token and the installer refused the plugin with:
//   javascript: @permissions: discord,http is not one of gateway, ...
// Permissions must be space-separated, no commas.

const source = readFileSync(new URL("../plugin/forum-brain.js", import.meta.url), "utf8");
const header = source.split("\n").filter((l) => l.startsWith("// @"));

const ALLOWED = new Set([
  "gateway", "rewrite", "gateway-send", "discord", "discord-read",
  "discord-write", "http", "messages", "hooks", "native",
]);

test("@permissions line is space-separated with no commas", () => {
  const line = header.find((l) => l.startsWith("// @permissions"));
  assert.ok(line, "plugin declares @permissions");
  assert.ok(!line.includes(","), "comma makes Sunbird read one unknown token: " + line);
});

test("every declared permission is in Sunbird's accepted set", () => {
  const line = header.find((l) => l.startsWith("// @permissions"));
  const tokens = line.replace(/^\/\/ @permissions\s*/, "").trim().split(/\s+/);
  for (const token of tokens) {
    assert.ok(ALLOWED.has(token), "unknown permission token: " + token);
  }
  assert.deepEqual(tokens.sort(), ["discord", "http"]);
});

test("header carries description, version and author Sunbird shows at install", () => {
  for (const key of ["description", "version", "author"]) {
    assert.ok(header.some((l) => l.startsWith("// @" + key + " ")), "missing @​" + key);
  }
  const headerVersion = header
    .find((l) => l.startsWith("// @version "))
    ?.replace(/^\/\/ @version\s+/, "")
    .trim();
  const runtimeMatch = source.match(/^const PLUGIN_VERSION = "forum-brain ([^"]+)";$/m);
  assert.ok(runtimeMatch, "const PLUGIN_VERSION must be declared");
  assert.equal(headerVersion, runtimeMatch[1], "@version header must match PLUGIN_VERSION");
});
