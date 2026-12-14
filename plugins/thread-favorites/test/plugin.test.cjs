"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const PLUGIN = path.join(__dirname, "..", "plugin", "thread-favorites.js");
const CODE = fs.readFileSync(PLUGIN, "utf8");

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function settle(times = 15) {
  for (let i = 0; i < times; i += 1) await tick();
}

function load(overrides) {
  const opts = overrides || {};
  const calls = {
    menuActions: [],
    headerButtons: [],
    serverButtons: [],
    pages: [],
    pageHandles: [],
    events: [],
    commands: [],
    paths: [],
    toasts: [],
    logs: [],
    urls: [],
    copied: [],
    removed: [],
  };
  const storage = new Map();
  const settings = { maxThreads: 25, showArchived: true };
  const now = new Date().toISOString();
  const threads = [
    {
      id: "t1",
      name: "ticket-1",
      parent_id: "100",
      guild_id: "g1",
      thread_metadata: { create_timestamp: now },
    },
    {
      id: "t2",
      name: "ticket-2",
      parent_id: "100",
      guild_id: "g1",
      thread_metadata: { create_timestamp: now },
    },
  ];
  const responses = {
    "/channels/100": { id: "100", type: 0, name: "support", guild_id: "g1" },
    "/guilds/g1": { id: "g1", name: "Support Guild" },
    "/channels/100/threads?limit=100": { threads: threads, has_more: false },
    "/guilds/g1/threads/active": { threads: threads },
    "/channels/100/threads/archived/public?limit=25": { threads: [] },
  };
  if (opts.responses) Object.assign(responses, opts.responses);
  for (const key of opts.remove || []) delete responses[key];

  function reply(status, body) {
    return { status, ok: status >= 200 && status < 300, json: () => body };
  }

  const phoenix = {
    settings: { define: () => settings },
    storage: {
      get: (key) => storage.get(key),
      set: (key, value) => storage.set(key, value),
      delete: (key) => storage.delete(key),
      keys: () => Array.from(storage.keys()),
    },
    log: {
      info: (...args) => calls.logs.push(args.join(" ")),
      debug: () => {},
      warn: () => {},
      error: () => {},
    },
    commands: { register: (cmd) => calls.commands.push(cmd) },
    sleep: async () => {},
    onUnload: (fn) => {
      calls.unload = fn;
    },
    on: (signal, handler) => {
      calls.events.push({ signal, handler });
    },
    gateway: {
      threadCreate: { name: "threadCreate" },
      threadDelete: { name: "threadDelete" },
      threadUpdate: { name: "threadUpdate" },
      messageCreate: { name: "messageCreate" },
    },
    discord: {
      get: async (requestPath) => {
        calls.paths.push(requestPath);
        const base = requestPath.split("?")[0];
        if (Object.prototype.hasOwnProperty.call(responses, requestPath)) {
          return reply(200, responses[requestPath]);
        }
        if (Object.prototype.hasOwnProperty.call(responses, base)) {
          return reply(200, responses[base]);
        }
        return reply(404, null);
      },
    },
    ui: {
      toast: (message) => calls.toasts.push(message),
      addMenuAction: (options) => {
        calls.menuActions.push(options);
        return () => calls.removed.push("menu:" + options.label);
      },
      addHeaderButton: (options) => {
        calls.headerButtons.push(options);
        return () => calls.removed.push("header");
      },
      addServerListButton: (options) => {
        calls.serverButtons.push(options);
        return () => calls.removed.push("server");
      },
      openPage: (options) => {
        calls.pages.push(options);
        const handle = {
          closed: false,
          close() {
            this.closed = true;
          },
        };
        calls.pageHandles.push(handle);
        return handle;
      },
      openUrl: (url) => calls.urls.push(url),
      copy: (text) => calls.copied.push(text),
    },
  };

  if (opts.stores) phoenix.stores = { sql: opts.stores };

  vm.runInNewContext(CODE, { phoenix, console });
  return { calls, storage, settings, phoenix, responses };
}

function addAction(app) {
  return app.calls.menuActions.find((action) => action.label === "Add to thread favorites");
}

function removeAction(app) {
  return app.calls.menuActions.find((action) => action.label === "Remove from thread favorites");
}

function favoriteChannel(app) {
  addAction(app).onPress({ channelId: "100", id: "100" });
}

test("registers channel context menu, header button, page entry, and gateway listeners", () => {
  const app = load();
  assert.equal(app.calls.menuActions.length, 2);
  assert.ok(addAction(app));
  assert.ok(removeAction(app));
  assert.equal(addAction(app).target, "channel");
  assert.equal(app.calls.headerButtons.length, 1);
  assert.equal(app.calls.serverButtons.length, 1);
  const listened = app.calls.events.map((event) => event.signal.name);
  assert.ok(listened.includes("threadCreate"));
  assert.ok(listened.includes("threadDelete"));
  assert.ok(listened.includes("threadUpdate"));
});

test("favoriting persists the channel and the page lists its active threads", async () => {
  const app = load();
  assert.equal(addAction(app).visible({ channelId: "100", id: "100" }), true);
  favoriteChannel(app);
  await settle();

  const saved = app.storage.get("threadFavorites:v1");
  assert.equal(saved.length, 1);
  assert.equal(saved[0].id, "100");
  assert.equal(saved[0].name, "support");

  await app.calls.headerButtons[0].onPress();
  await settle();

  assert.ok(app.calls.paths.includes("/channels/100/threads?limit=100"));
  assert.ok(!app.calls.paths.includes("/channels/100/threads/active"));
  const page = app.calls.pages[app.calls.pages.length - 1];
  assert.equal(page.title, "Thread favorites");
  const section = page.sections.find((entry) => String(entry.title).includes("support"));
  assert.ok(section, "expected a section for the favorited channel");
  const button = section.buttons.find((entry) => entry.label.includes("ticket-1"));
  assert.ok(button, "expected ticket-1 to be listed");
  button.onPress();
  assert.equal(app.calls.urls[app.calls.urls.length - 1], "discord://discord.com/channels/g1/t1");
});

test("archived threads are included by default and can be turned off", async () => {
  const archivedThread = {
    id: "t3",
    name: "closed-ticket",
    parent_id: "100",
    guild_id: "g1",
    thread_metadata: { create_timestamp: new Date().toISOString() },
  };
  const app = load({
    responses: {
      "/channels/100/threads/archived/public?limit=25": { threads: [archivedThread] },
    },
  });
  favoriteChannel(app);
  await settle();
  await app.calls.headerButtons[0].onPress();
  await settle();

  assert.ok(app.calls.paths.some((entry) => entry.includes("archived")), "archived fetched by default");
  assert.ok(JSON.stringify(app.calls.pages[app.calls.pages.length - 1].sections).includes("closed-ticket"));

  app.settings.showArchived = false;
  await app.calls.headerButtons[0].onPress();
  await settle();

  const rendered = JSON.stringify(app.calls.pages[app.calls.pages.length - 1].sections);
  assert.ok(!rendered.includes("closed-ticket"), "turning the setting off hides archived threads");
});

test("showArchived defaults to on in the plugin settings", () => {
  assert.match(CODE, /showArchived: \{[\s\S]*?default: true/);
});

test("remove action unfavorites the channel", async () => {
  const app = load();
  favoriteChannel(app);
  await settle();
  assert.equal(removeAction(app).visible({ channelId: "100", id: "100" }), true);

  removeAction(app).onPress({ channelId: "100", id: "100" });
  await settle();

  assert.equal(app.storage.get("threadFavorites:v1").length, 0);
});

test("a new thread on a favorite channel refreshes the open page", async () => {
  const app = load();
  favoriteChannel(app);
  await settle();
  await app.calls.headerButtons[0].onPress();
  await settle();

  app.responses["/channels/100/threads?limit=100"].threads.push({
    id: "t9",
    name: "brand-new-ticket",
    parent_id: "100",
    guild_id: "g1",
    thread_metadata: { create_timestamp: new Date().toISOString() },
  });
  const created = app.calls.events.find((event) => event.signal.name === "threadCreate");
  created.handler({ id: "t9", parent_id: "100", name: "brand-new-ticket" });
  await settle(30);

  assert.ok(
    JSON.stringify(app.calls.pages[app.calls.pages.length - 1].sections).includes("brand-new-ticket")
  );
});

test("unload removes every UI registration", () => {
  const app = load();
  app.calls.unload();
  assert.equal(app.calls.removed.length, 4);
  assert.ok(app.calls.pageHandles.every((handle) => handle.closed));
});

test("falls back to guild active threads when the channel list is refused", async () => {
  const app = load({ remove: ["/channels/100/threads?limit=100"] });
  favoriteChannel(app);
  await settle();
  await app.calls.headerButtons[0].onPress();
  await settle();

  assert.ok(app.calls.paths.includes("/guilds/g1/threads/active"));
  const page = app.calls.pages[app.calls.pages.length - 1];
  const rendered = JSON.stringify(page.sections);
  assert.ok(rendered.includes("ticket-1"), "guild active threads should be listed");
  assert.ok(!rendered.includes("No access"), "a working fallback is not a permission failure");
});

test("channel thread list takes precedence over guild active threads", async () => {
  const app = load({
    responses: {
      "/guilds/g1/threads/active": {
        threads: [
          {
            id: "guild-only",
            name: "guild-only-thread",
            parent_id: "100",
            guild_id: "g1",
            thread_metadata: { create_timestamp: new Date().toISOString() },
          },
        ],
      },
    },
  });
  favoriteChannel(app);
  await settle();
  await app.calls.headerButtons[0].onPress();
  await settle();

  const rendered = JSON.stringify(app.calls.pages[app.calls.pages.length - 1].sections);
  assert.ok(rendered.includes("ticket-1"));
  assert.ok(!rendered.includes("guild-only-thread"));
});

test("server-list entry uses a short label that does not clip", () => {
  const app = load();
  assert.equal(app.calls.serverButtons[0].label, "Threads");
});

// Phoenix GPUI appears not to implement the REST thread-list routes: both
// /channels/{id}/threads and /guilds/{id}/threads/active are refused there
// while singleton channel/guild GETs work, so the page showed "No access"
// for a channel whose native Threads panel lists dozens of threads. The
// cache fallback reads the same local store the panel uses.
function fakeStores(rowsByTable) {
  const sql = async (query) => {
    if (query.indexOf("sqlite_master") !== -1) {
      return Object.keys(rowsByTable).map((name) => ({ name }));
    }
    const match = query.match(/FROM\s+([A-Za-z0-9_]+)/);
    if (match && Object.prototype.hasOwnProperty.call(rowsByTable, match[1])) {
      return rowsByTable[match[1]];
    }
    throw new Error("no such table");
  };
  return sql;
}

const REST_REFUSED = ["/channels/100/threads?limit=100", "/guilds/g1/threads/active"];

test("falls back to the local cache when both REST thread lists are refused", async () => {
  const now = new Date().toISOString();
  const app = load({
    remove: REST_REFUSED,
    stores: fakeStores({
      threads: [
        { id: "t1", name: "ticket-1", parent_id: "100", type: 11, guild_id: "g1", create_timestamp: now },
        { id: "t2", name: "ticket-2", parent_id: "100", type: 12, guild_id: "g1", create_timestamp: now },
        { id: "t9", name: "elsewhere", parent_id: "999", type: 11, guild_id: "g1" },
        { id: "c5", name: "support", parent_id: "100", type: 0, guild_id: "g1" },
      ],
    }),
  });
  favoriteChannel(app);
  await settle();
  await app.calls.headerButtons[0].onPress();
  await settle();

  const page = app.calls.pages[app.calls.pages.length - 1];
  const rendered = JSON.stringify(page.sections);
  assert.ok(rendered.includes("ticket-1"), "cached thread t1 should be listed");
  assert.ok(rendered.includes("ticket-2"), "cached thread t2 should be listed");
  assert.ok(!rendered.includes("elsewhere"), "threads of other parents are excluded");
  assert.ok(!rendered.includes("No access"), "cache fallback is not a permission failure");
  const section = page.sections.find((entry) => String(entry.title).includes("support"));
  assert.ok(section.title.includes("(2)"), "non-thread rows are filtered out, got: " + section.title);
  const button = section.buttons.find((entry) => entry.label.includes("ticket-1"));
  button.onPress();
  assert.equal(app.calls.urls[app.calls.urls.length - 1], "discord://discord.com/channels/g1/t1");
});

test("a readable cache with no matching threads is empty, not denied", async () => {
  const app = load({
    remove: REST_REFUSED,
    stores: fakeStores({
      threads: [{ id: "t9", name: "elsewhere", parent_id: "999", type: 11, guild_id: "g1" }],
    }),
  });
  favoriteChannel(app);
  await settle();
  await app.calls.headerButtons[0].onPress();
  await settle();

  const rendered = JSON.stringify(app.calls.pages[app.calls.pages.length - 1].sections);
  assert.ok(rendered.includes("No active threads"));
  assert.ok(!rendered.includes("No access"));
});

test("cache threads merge in when REST lists are readable but empty", async () => {
  const now = new Date().toISOString();
  const app = load({
    responses: {
      "/channels/100/threads?limit=100": { threads: [], has_more: false },
    },
    remove: ["/guilds/g1/threads/active"],
    stores: fakeStores({
      threads: [
        { id: "t1", name: "ticket-1", parent_id: "100", type: 11, guild_id: "g1", create_timestamp: now },
      ],
    }),
  });
  favoriteChannel(app);
  await settle();
  await app.calls.headerButtons[0].onPress();
  await settle();

  const rendered = JSON.stringify(app.calls.pages[app.calls.pages.length - 1].sections);
  assert.ok(rendered.includes("ticket-1"), "cached thread listed despite empty REST result");
  assert.ok(!rendered.includes("No access"));
});

test("without a stores surface the denied state is unchanged", async () => {
  const app = load({ remove: REST_REFUSED });
  app.settings.showArchived = false;
  favoriteChannel(app);
  await settle();
  await app.calls.headerButtons[0].onPress();
  await settle();

  const rendered = JSON.stringify(app.calls.pages[app.calls.pages.length - 1].sections);
  assert.ok(rendered.includes("No access to this channel's threads"));
});
