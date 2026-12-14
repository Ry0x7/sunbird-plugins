import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// Regression: on the owner's Sunbird build there is no `phoenix.log` member.
// v0.1.1 called it unguarded at load time (startup line), so install failed:
//   Install failed: forum-brain: the new code failed to start and was not
//   saved: TypeError: not a function (line 754, column 40)
// The mock below mirrors that build: every surface the plugin touches except
// `log`, and no global `console` either (QuickJS sandbox here has none).

const source = readFileSync(new URL("../plugin/forum-brain.js", import.meta.url), "utf8");

function loadWithoutLog() {
  const registered = [];
  const actions = [];
  const values = {};
  const store = new Map();
  const phoenix = {
    settings: {
      define(schema) {
        for (const [k, spec] of Object.entries(schema)) {
          if ("default" in spec) values[k] = spec.default;
        }
        return values;
      },
    },
    storage: {
      get: (k) => (store.has(k) ? store.get(k) : undefined),
      set: (k, v) => store.set(k, v),
      delete: (k) => store.delete(k),
      keys: () => [...store.keys()],
    },
    commands: { register: (o) => registered.push(o) },
    ui: {
      addMessageAction: (o) => actions.push(o),
      toast: () => {},
      copy: () => {},
      notify: () => {},
    },
    discord: { get: async () => ({ status: 404, ok: false, json: async () => ({}), text: async () => "{}" }) },
    fetch: async () => ({ status: 200, ok: true, json: async () => ({ ok: true }), text: async () => "{}" }),
    sleep: async () => {},
    onUnload: () => {},
    // deliberately NO log member, matching the failing build
  };
  vm.runInNewContext(source, { phoenix }, { filename: "forum-brain.js" });
  return { registered, actions };
}

test("plugin loads and registers when phoenix.log is missing (the install failure)", () => {
  const { registered, actions } = loadWithoutLog();
  const names = registered.map((c) => c.name).sort();
  assert.deepEqual(names, ["export-all", "export-forum", "export-guild"]);
  assert.equal(actions.length, 1, "message action registered");
});

test("plugin source only calls phoenix.log inside the guarded plog helper", () => {
  const withoutHelper = source.replace(/function plog[\s\S]*?\n\}/, "");
  assert.ok(
    !/phoenix\.log\s*\(/.test(withoutHelper),
    "all logging must go through the guarded plog helper"
  );
});
