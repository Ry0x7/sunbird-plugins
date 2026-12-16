import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SOURCE = readFileSync(new URL("../plugin/thread-watcher.js", import.meta.url), "utf8");

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function settle(times = 10) {
  for (let i = 0; i < times; i += 1) await tick();
}

function load(overrides = {}) {
  const calls = {
    menuActions: [],
    messageActions: [],
    commands: [],
    events: [],
    paths: [],
    notifications: [],
    toasts: [],
    sounds: [],
    urls: [],
    copied: [],
    fetches: [],
    logs: [],
    removed: [],
    schema: null,
    unload: null,
  };
  const storage = new Map();
  if (overrides.watchedIds) {
    storage.set("threadWatcher:watchedIds:v1", overrides.watchedIds);
  }
  if (overrides.assistWebhookUrlStorage) {
    storage.set("threadWatcher:assistWebhookUrl:v1", overrides.assistWebhookUrlStorage);
  }
  if (overrides.assistTargetChannelIdStorage) {
    storage.set("threadWatcher:assistTargetChannelId:v1", overrides.assistTargetChannelIdStorage);
  }
  if (overrides.assistMentionUserIdStorage) {
    storage.set("threadWatcher:assistMentionUserId:v1", overrides.assistMentionUserIdStorage);
  }
  const settings = {};
  const responses = {
    "/channels/555": {
      id: "555",
      type: 15,
      name: "hardware-help",
      guild_id: "99",
      available_tags: [
        { id: "tag-bug", name: "Bug" },
        { id: "tag-urgent", name: "Urgent" },
      ],
    },
    "/channels/777": {
      id: "777",
      type: 11,
      name: "existing-thread",
      parent_id: "555",
      guild_id: "99",
    },
    "/guilds/99": { id: "99", name: "Nine Labs" },
    "/users/u1": { id: "u1", username: "sika", global_name: "Sika" },
    "/users/@me": { id: "owner-1", username: "owner", global_name: "Owner" },
  };
  if (overrides.omitCurrentUser) delete responses["/users/@me"];
  if (overrides.responses) Object.assign(responses, overrides.responses);

  function reply(status, body) {
    return {
      status,
      ok: status >= 200 && status < 300,
      json: overrides.syncJson ? () => body : async () => body,
    };
  }

  const phoenix = {
    settings: {
      define(schema) {
        calls.schema = schema;
        for (const [k, spec] of Object.entries(schema)) {
          if ("default" in spec) settings[k] = spec.default;
        }
        return settings;
      },
    },
    storage: {
      get: (k) => storage.get(k),
      set: (k, v) => storage.set(k, v),
      delete: (k) => storage.delete(k),
      keys: () => [...storage.keys()],
    },
    log: {
      info: (...args) => calls.logs.push(args.join(" ")),
    },
    sleep: overrides.sleep || (async () => {}),
    onUnload: (fn) => {
      calls.unload = fn;
    },
    on: (signal, handler) => {
      calls.events.push({ signal, handler });
    },
    gateway: {
      threadCreate: { name: "threadCreate" },
      threadUpdate: { name: "threadUpdate" },
      threadListSync: { name: "threadListSync" },
      messageCreate: { name: "messageCreate" },
    },
    stores: overrides.stores,
    commands: {
      register: (cmd) => calls.commands.push(cmd),
    },
    discord: {
      get: async (reqPath) => {
        calls.paths.push(reqPath);
        if (Object.prototype.hasOwnProperty.call(responses, reqPath)) {
          return reply(200, responses[reqPath]);
        }
        return reply(404, null);
      },
    },
    ui: {
      toast: (msg) => calls.toasts.push(msg),
      notify: (opts) => {
        calls.notifications.push(opts);
        return () => {};
      },
      openUrl: (url) => {
        if (overrides.openUrlThrows) throw new Error("unsupported");
        calls.urls.push(url);
      },
      copy: (text) => calls.copied.push(text),
      playSound: (name) => calls.sounds.push(name),
      addMenuAction: (opts) => {
        calls.menuActions.push(opts);
        return () => calls.removed.push(opts.label);
      },
      ...(overrides.withMessageAction
        ? {
            addMessageAction: (opts) => {
              calls.messageActions.push(opts);
              return () => calls.removed.push("message:" + opts.label);
            },
          }
        : {}),
    },
    fetch: async (url, init) => {
      if (overrides.fetchThrows) throw new Error("connect ECONNREFUSED");
      calls.fetches.push({ url, init });
      const status = overrides.fetchStatus ?? 200;
      const body =
        typeof overrides.fetchResponse === "function"
          ? overrides.fetchResponse(url, init)
          : (overrides.fetchBody ?? { ok: true });
      return reply(status, body);
    },
  };

  if (overrides.user) phoenix.user = overrides.user;
  if (overrides.omitOpenUrl) delete phoenix.ui.openUrl;
  if (overrides.omitFetch) delete phoenix.fetch;

  vm.runInNewContext(SOURCE, { phoenix }, { filename: "thread-watcher.js" });

  function emit(eventName, payload) {
    for (const entry of calls.events) {
      if (entry.signal.name === eventName) entry.handler(payload);
    }
  }

  return { calls, settings, storage, phoenix, emit };
}

test("registers settings, menu actions, /watch-channel command, and thread gateway events", () => {
  const app = load();
  for (const key of [
    "watchedChannels",
    "keywordFilters",
    "tagFilters",
    "notifyUnarchived",
    "desktopNotify",
    "showToast",
    "notifySound",
    "webhookUrl",
    "assistWebhookUrl",
    "syncThreads",
    "autoAssistOnReply",
    "assistMentionMe",
    "assistMentionUserId",
    "assistDirectMessage",
    "assistTargetChannelId",
    "testWebhook",
  ]) {
    assert.ok(key in app.calls.schema, "missing setting: " + key);
  }
  assert.equal(app.calls.schema.syncThreads.default, true);
  assert.equal(app.settings.autoAssistOnReply, false);
  assert.equal(app.settings.assistMentionMe, true);
  assert.equal(app.settings.assistMentionUserId, "");
  assert.equal(app.settings.assistDirectMessage, true);
  assert.equal(app.calls.menuActions.length, 3);
  assert.ok(app.calls.menuActions.some((a) => a.target === "channel" && a.label === "Assist with this thread"));
  assert.equal(app.calls.commands.length, 2);
  assert.deepEqual(app.calls.commands.map((c) => c.name), ["watch-channel", "assist-thread"]);
  const listened = app.calls.events.map((e) => e.signal.name).sort();
  assert.deepEqual(listened, ["messageCreate", "threadCreate", "threadListSync", "threadUpdate"]);
});

test("right-clicking a channel or thread toggles watchedChannels and resolves parent", async () => {
  const app = load();
  const watchAction = app.calls.menuActions.find((a) => a.label === "Watch channel for threads");
  const stopAction = app.calls.menuActions.find((a) => a.label === "Stop watching channel");

  assert.equal(watchAction.visible({ channelId: "777" }), true);
  watchAction.onPress({ channelId: "777" });
  await settle();

  assert.equal(app.settings.watchedChannels, "555");
  assert.equal(stopAction.visible({ channelId: "777" }), true);
  assert.equal(watchAction.visible({ channelId: "555" }), false);

  stopAction.onPress({ channelId: "777" });
  await settle();
  assert.equal(app.settings.watchedChannels, "");
});

test("/watch-channel toggles the current channel", async () => {
  const app = load();
  const replies = [];
  const cmd = app.calls.commands[0];

  await cmd.execute([], { channelId: "555", reply: (t) => replies.push(t) });
  assert.equal(app.settings.watchedChannels, "555");
  assert.ok(replies[0].includes("Watching #hardware-help"));

  await cmd.execute([], { channelId: "555", reply: (t) => replies.push(t) });
  assert.equal(app.settings.watchedChannels, "");
  assert.ok(replies[1].includes("Stopped watching #hardware-help"));
});

test("THREAD_CREATE on a watched channel notifies with click-to-jump and toast", async () => {
  const app = load();
  app.settings.watchedChannels = "<#555>, 999";
  app.settings.notifySound = true;

  app.emit("threadCreate", {
    id: "t100",
    parent_id: "555",
    guild_id: "99",
    name: "Power supply buzzing",
    owner_id: "u1",
    newly_created: true,
    applied_tags: ["tag-bug"],
    thread_metadata: { archived: false, create_timestamp: new Date().toISOString() },
  });
  await settle();

  assert.equal(app.calls.notifications.length, 1);
  const note = app.calls.notifications[0];
  assert.equal(note.title, "New thread in #hardware-help");
  assert.ok(note.body.includes("Power supply buzzing"));
  assert.ok(note.body.includes("Sika"));
  assert.ok(note.body.includes("[Bug]"));

  note.onPress();
  assert.deepEqual(app.calls.urls, ["discord://discord.com/channels/99/t100"]);
  assert.equal(app.calls.toasts.length, 1);
  assert.equal(app.calls.sounds.length, 1);
});

test("click-to-jump falls back to clipboard when openUrl is unavailable", async () => {
  const app = load({ omitOpenUrl: true });
  app.settings.watchedChannels = "555";
  app.settings.showToast = false;

  app.emit("threadCreate", {
    id: "t101",
    parent_id: "555",
    guild_id: "99",
    name: "Clipboard fallback",
    owner_id: "u1",
    newly_created: true,
  });
  await settle();

  app.calls.notifications[0].onPress();
  assert.deepEqual(app.calls.copied, ["discord://discord.com/channels/99/t101"]);
  assert.ok(app.calls.toasts.some((t) => t.includes("Copied thread link")));
});

test("ignores unwatched channels, non-newly-created syncs, stale threads, and duplicates", async () => {
  const app = load();
  app.settings.watchedChannels = "555";

  // Unwatched channel -> zero API calls
  app.emit("threadCreate", {
    id: "t-other",
    parent_id: "888",
    guild_id: "99",
    name: "Unwatched",
    newly_created: true,
  });
  // newly_created: false -> member sync, not creation
  app.emit("threadCreate", {
    id: "t-sync",
    parent_id: "555",
    guild_id: "99",
    name: "Existing private thread",
    newly_created: false,
  });
  // Stale thread without newly_created flag
  app.emit("threadCreate", {
    id: "t-old",
    parent_id: "555",
    guild_id: "99",
    name: "Ancient thread",
    thread_metadata: { create_timestamp: "2020-01-01T00:00:00.000Z" },
  });
  // Valid new thread delivered twice
  const fresh = {
    id: "t-dup",
    parent_id: "555",
    guild_id: "99",
    name: "Fresh once",
    owner_id: "u1",
    newly_created: true,
  };
  app.emit("threadCreate", fresh);
  app.emit("threadCreate", fresh);
  await settle();

  assert.equal(app.calls.notifications.length, 1);
  assert.ok(app.calls.notifications[0].body.includes("Fresh once"));
  assert.ok(!app.calls.paths.includes("/channels/888"), "must not fetch metadata for unwatched channels");
});

test("keyword and forum tag filters restrict alerts (case-insensitive, ANDed)", async () => {
  const app = load();
  app.settings.watchedChannels = "555";
  app.settings.keywordFilters = "capacitor, overheat";
  app.settings.tagFilters = "urgent";

  // Matches keyword only -> skipped
  app.emit("threadCreate", {
    id: "t-k-only",
    parent_id: "555",
    guild_id: "99",
    name: "Capacitor noise",
    owner_id: "u1",
    newly_created: true,
    applied_tags: ["tag-bug"],
  });
  // Matches tag only -> skipped
  app.emit("threadCreate", {
    id: "t-t-only",
    parent_id: "555",
    guild_id: "99",
    name: "Routine question",
    owner_id: "u1",
    newly_created: true,
    applied_tags: ["tag-urgent"],
  });
  // Matches both (keyword via starter message content + tag name) -> alerted
  app.emit("threadCreate", {
    id: "t-both",
    parent_id: "555",
    guild_id: "99",
    name: "Board issue",
    owner_id: "u1",
    newly_created: true,
    applied_tags: ["tag-urgent"],
    message: { content: "Seeing overheat on boot", author: { id: "u1", global_name: "Sika" } },
  });
  await settle();

  assert.equal(app.calls.notifications.length, 1);
  assert.ok(app.calls.notifications[0].body.includes("Board issue"));
});

test("THREAD_UPDATE alerts on reopened threads and ignores routine edits", async () => {
  const app = load();
  app.settings.watchedChannels = "555";

  // Initial thread creation
  app.emit("threadCreate", {
    id: "t-reopen",
    parent_id: "555",
    guild_id: "99",
    name: "Ticket 42",
    owner_id: "u1",
    newly_created: true,
    thread_metadata: { archived: false, create_timestamp: new Date().toISOString() },
  });
  await settle();
  assert.equal(app.calls.notifications.length, 1);

  // Rename while still active -> no alert
  app.emit("threadUpdate", {
    id: "t-reopen",
    parent_id: "555",
    guild_id: "99",
    name: "Ticket 42 (edited)",
    owner_id: "u1",
    thread_metadata: { archived: false },
  });
  // Archive -> no alert
  app.emit("threadUpdate", {
    id: "t-reopen",
    parent_id: "555",
    guild_id: "99",
    name: "Ticket 42 (edited)",
    owner_id: "u1",
    thread_metadata: { archived: true },
  });
  // Unarchive -> alert!
  app.emit("threadUpdate", {
    id: "t-reopen",
    parent_id: "555",
    guild_id: "99",
    name: "Ticket 42 (edited)",
    owner_id: "u1",
    thread_metadata: { archived: false, archive_timestamp: new Date().toISOString() },
  });
  await settle();

  assert.equal(app.calls.notifications.length, 2);
  assert.equal(app.calls.notifications[1].title, "Thread reopened in #hardware-help");

  // Unarchiving a thread that was already archived before plugin start
  const created = new Date(Date.now() - 3600_000).toISOString();
  const reopenedNow = new Date().toISOString();
  app.emit("threadUpdate", {
    id: "t-prearchived",
    parent_id: "555",
    guild_id: "99",
    name: "Old ticket revived",
    owner_id: "u1",
    thread_metadata: { archived: false, create_timestamp: created, archive_timestamp: reopenedNow },
  });
  await settle();

  assert.equal(app.calls.notifications.length, 3);
  assert.ok(app.calls.notifications[2].body.includes("Old ticket revived"));

  // Disabling notifyUnarchived suppresses reopen alerts
  app.settings.notifyUnarchived = false;
  app.emit("threadUpdate", {
    id: "t-reopen",
    parent_id: "555",
    guild_id: "99",
    name: "Ticket 42",
    thread_metadata: { archived: true },
  });
  app.emit("threadUpdate", {
    id: "t-reopen",
    parent_id: "555",
    guild_id: "99",
    name: "Ticket 42",
    thread_metadata: { archived: false },
  });
  await settle();
  assert.equal(app.calls.notifications.length, 3);
});

test("posts compact JSON payload to configured webhook and supports test button", async () => {
  const app = load();
  app.settings.watchedChannels = "555";
  app.settings.webhookUrl = "http://127.0.0.1:8790/chryypt/thread-event";

  app.emit("threadCreate", {
    id: "t200",
    parent_id: "555",
    guild_id: "99",
    name: "Chryypt alert",
    owner_id: "u1",
    newly_created: true,
    applied_tags: ["tag-bug"],
    thread_metadata: { create_timestamp: "2026-12-15T12:00:00.000Z" },
  });
  await settle();

  assert.equal(app.calls.fetches.length, 1);
  const req = app.calls.fetches[0];
  assert.equal(req.url, "http://127.0.0.1:8790/chryypt/thread-event");
  assert.equal(req.init.method, "POST");
  assert.equal(req.init.body.event, "thread_create");
  assert.equal(req.init.body.thread.id, "t200");
  assert.equal(req.init.body.thread.url, "https://discord.com/channels/99/t200");
  assert.equal(req.init.body.thread.deep_link, "discord://discord.com/channels/99/t200");
  assert.deepEqual(req.init.body.thread.tags, ["Bug"]);
  assert.equal(req.init.body.channel.name, "hardware-help");
  assert.equal(req.init.body.guild.name, "Nine Labs");
  assert.equal(req.init.body.author.name, "Sika");

  app.calls.schema.testWebhook.onPress();
  await settle();
  assert.equal(app.calls.fetches.length, 2);
  assert.equal(app.calls.fetches[1].init.body.event, "thread_watcher_test");
  assert.ok(app.calls.toasts.some((t) => t.includes("Webhook test succeeded")));
});

test("rejects non-http(s) webhook URLs and survives unreachable webhook", async () => {
  const badUrlApp = load();
  badUrlApp.settings.watchedChannels = "555";
  badUrlApp.settings.webhookUrl = "file:///etc/passwd";
  badUrlApp.emit("threadCreate", {
    id: "t300",
    parent_id: "555",
    guild_id: "99",
    name: "Bad webhook test",
    owner_id: "u1",
    newly_created: true,
  });
  await settle();
  assert.equal(badUrlApp.calls.fetches.length, 0);
  assert.equal(badUrlApp.calls.notifications.length, 1);

  const downApp = load({ fetchThrows: true });
  downApp.settings.watchedChannels = "555";
  downApp.settings.webhookUrl = "http://127.0.0.1:8790/hook";
  downApp.emit("threadCreate", {
    id: "t301",
    parent_id: "555",
    guild_id: "99",
    name: "Webhook down test",
    owner_id: "u1",
    newly_created: true,
  });
  await settle();
  assert.equal(downApp.calls.notifications.length, 1);
  assert.ok(downApp.calls.logs.some((l) => l.includes("webhook failed")));
});

test("unload removes menu actions and suppresses subsequent gateway alerts", async () => {
  const app = load();
  app.settings.watchedChannels = "555";
  app.calls.unload();

  assert.equal(app.calls.removed.length, 3);
  app.emit("threadCreate", {
    id: "t400",
    parent_id: "555",
    guild_id: "99",
    name: "After unload",
    newly_created: true,
  });
  await settle();
  assert.equal(app.calls.notifications.length, 0);
});

test("THREAD_LIST_SYNC alerts on recent unjoined threads and ignores stale ones", async () => {
  const app = load();
  app.settings.watchedChannels = "555";
  const nowIso = new Date().toISOString();
  const oldIso = new Date(Date.now() - 20 * 60 * 1000).toISOString();

  app.emit("threadListSync", {
    d: {
      guild_id: "99",
      channel_ids: ["555"],
      threads: [
        {
          id: "t500",
          type: 12,
          parent_id: "555",
          guild_id: "99",
          name: "ticket-001",
          owner_id: "u1",
          thread_metadata: { archived: false, create_timestamp: nowIso },
        },
        {
          id: "t501",
          type: 12,
          parent_id: "555",
          guild_id: "99",
          name: "old-ticket",
          owner_id: "u1",
          thread_metadata: { archived: false, create_timestamp: oldIso },
        },
      ],
    },
  });
  await settle();

  assert.equal(app.calls.notifications.length, 1);
  assert.ok(app.calls.notifications[0].body.includes("ticket-001"));
});

test("MESSAGE_CREATE with embedded thread alerts on unjoined thread", async () => {
  const app = load();
  app.settings.watchedChannels = "555";
  const nowIso = new Date().toISOString();

  app.emit("messageCreate", {
    d: {
      id: "m1",
      channel_id: "555",
      content: "Need help with billing",
      author: { id: "u1", username: "sika", global_name: "Sika" },
      thread: {
        id: "t502",
        type: 12,
        parent_id: "555",
        guild_id: "99",
        name: "ticket-002",
        owner_id: "u1",
        thread_metadata: { archived: false, create_timestamp: nowIso },
      },
    },
  });
  await settle();

  assert.equal(app.calls.notifications.length, 1);
  assert.ok(app.calls.notifications[0].body.includes("ticket-002"));
});

test("polling discovers new unjoined private threads after baseline without spamming old ones", async () => {
  const oldIso = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const nowIso = new Date().toISOString();
  const guildThreads = [
    {
      id: "t600",
      type: 12,
      parent_id: "555",
      guild_id: "99",
      name: "existing-ticket",
      owner_id: "u1",
      thread_metadata: { archived: false, create_timestamp: oldIso },
    },
  ];

  let releaseSleep;
  let sleepCount = 0;
  const realNow = Date.now;
  let fakeNow = 1_700_000_000_000;
  Date.now = () => fakeNow;

  try {
    const app = load({
      watchedIds: ["555"],
      responses: {
        "/guilds/99/threads/active": { threads: guildThreads },
      },
      sleep: async (ms) => {
        sleepCount += 1;
        fakeNow += ms;
        if (sleepCount === 1) {
          await new Promise((resolve) => {
            releaseSleep = resolve;
          });
        }
      },
    });
    await settle();

    // Baseline pass must not notify for existing-ticket.
    assert.equal(app.calls.notifications.length, 0);

    // Simulate a new private ticket thread created without adding the user.
    guildThreads.push({
      id: "t601",
      type: 12,
      parent_id: "555",
      guild_id: "99",
      name: "new-unjoined-ticket",
      owner_id: "u1",
      thread_metadata: { archived: false, create_timestamp: nowIso },
    });

    releaseSleep();
    await settle();
    app.calls.unload();
    await settle();

    assert.equal(app.calls.notifications.length, 1);
    assert.ok(app.calls.notifications[0].body.includes("new-unjoined-ticket"));
  } finally {
    Date.now = realNow;
  }
});

test("assistWebhookUrl fires ONLY when owner replies in a watched thread, scraping chronological messages", async () => {
  const app = load({
    responses: {
      "/channels/777": {
        id: "777",
        type: 12,
        name: "ticket-freebuff-login",
        parent_id: "555",
        guild_id: "99",
        owner_id: "u1",
        applied_tags: ["tag-bug"],
        thread_metadata: { archived: false, create_timestamp: "2026-12-15T12:00:00.000Z" },
      },
      "/channels/777/messages?limit=50": [
        {
          id: "m-owner-1",
          channel_id: "777",
          author: { id: "owner-1", username: "owner", global_name: "Owner" },
          timestamp: "2026-12-15T12:05:00.000Z",
          content: "Looking into this now",
          attachments: [],
          embeds: [],
        },
        {
          id: "m-user-1",
          channel_id: "777",
          author: { id: "u1", username: "sika", global_name: "Sika" },
          timestamp: "2026-12-15T12:01:00.000Z",
          content: "Freebuff says auth expired",
          attachments: [{ filename: "error.png", content_type: "image/png", url: "https://cdn.example/error.png" }],
          embeds: [{ title: "Log", description: "401 Unauthorized", url: "https://docs.example/auth", fields: [{ name: "Issue", value: "Login loop" }] }],
        },
      ],
      "/channels/888-thread": {
        id: "888-thread",
        type: 11,
        name: "unwatched-thread",
        parent_id: "888",
        guild_id: "99",
      },
    },
  });
  app.settings.watchedChannels = "555";
  app.settings.assistWebhookUrl = "http://127.0.0.1:3773/api/channels/thread-watcher/assist";

  // 0. By default (autoAssistOnReply = false), owner reply must NOT auto-fire assistWebhookUrl.
  app.emit("messageCreate", {
    d: {
      id: "m-owner-default-off",
      channel_id: "777",
      guild_id: "99",
      author: { id: "owner-1", username: "owner", global_name: "Owner" },
      content: "Should not auto-assist",
      timestamp: "2026-12-15T12:04:00.000Z",
    },
  });
  await settle();
  assert.equal(app.calls.fetches.length, 0);

  app.settings.autoAssistOnReply = true;

  // 1. New thread creation notifies desktop/toast, but must NOT trigger assistWebhookUrl.
  app.emit("threadCreate", {
    id: "777",
    type: 12,
    parent_id: "555",
    guild_id: "99",
    name: "ticket-freebuff-login",
    owner_id: "u1",
    newly_created: true,
    applied_tags: ["tag-bug"],
  });
  await settle();
  assert.equal(app.calls.notifications.length, 1);
  assert.equal(app.calls.fetches.length, 0);

  // 2. Non-owner reply in the watched thread must NOT trigger assistWebhookUrl.
  app.emit("messageCreate", {
    d: {
      id: "m-user-2",
      channel_id: "777",
      author: { id: "u1", username: "sika", global_name: "Sika" },
      content: "Still broken",
      timestamp: "2026-12-15T12:02:00.000Z",
    },
  });
  await settle();
  assert.equal(app.calls.fetches.length, 0);

  // 3. Owner reply in an unwatched thread must NOT trigger assistWebhookUrl.
  app.emit("messageCreate", {
    d: {
      id: "m-unwatched-1",
      channel_id: "888-thread",
      author: { id: "owner-1", username: "owner", global_name: "Owner" },
      content: "Hello",
      timestamp: "2026-12-15T12:03:00.000Z",
    },
  });
  await settle();
  assert.equal(app.calls.fetches.length, 0);

  // 4. Owner reply in watched thread triggers scrape + POST once (and caches /users/@me).
  const ownerReply = {
    d: {
      id: "m-owner-1",
      channel_id: "777",
      guild_id: "99",
      author: { id: "owner-1", username: "owner", global_name: "Owner" },
      content: "Looking into this now",
      timestamp: "2026-12-15T12:05:00.000Z",
    },
  };
  app.emit("messageCreate", ownerReply);
  app.emit("messageCreate", ownerReply);
  await settle();

  assert.equal(app.calls.fetches.length, 1);
  assert.equal(app.calls.paths.filter((p) => p === "/users/@me").length, 1);
  const req = app.calls.fetches[0];
  assert.equal(req.url, "http://127.0.0.1:3773/api/channels/thread-watcher/assist");
  assert.equal(req.init.body.event, "thread_owner_reply");
  assert.equal(req.init.body.mention, true);
  assert.equal(req.init.body.mention_user_id, "owner-1");
  assert.equal(req.init.body.dm_user_id, "owner-1");
  assert.equal("target_channel_id" in req.init.body, false);
  assert.equal(req.init.body.thread.id, "777");
  assert.equal(req.init.body.thread.name, "ticket-freebuff-login");
  assert.equal(req.init.body.thread.url, "https://discord.com/channels/99/777\n<@owner-1>");
  assert.deepEqual(req.init.body.thread.tags, ["Bug"]);
  assert.equal(req.init.body.channel.id, "555");
  assert.equal(req.init.body.channel.name, "hardware-help");
  assert.equal(req.init.body.messages.length, 2);
  // Chronological order: user message first, owner reply second.
  assert.equal(req.init.body.messages[0].id, "m-user-1");
  assert.equal(req.init.body.messages[0].is_owner, false);
  assert.equal(req.init.body.messages[0].attachments[0].filename, "error.png");
  assert.equal(req.init.body.messages[0].embeds[0].title, "Log");
  assert.equal(req.init.body.messages[0].content, "Freebuff says auth expired | Log | 401 Unauthorized | Issue: Login loop");
  assert.equal(req.init.body.messages[1].id, "m-owner-1");
  assert.equal(req.init.body.messages[1].is_owner, true);
});

test("assistWebhookUrl supports phoenix.user shortcut and storage fallback", async () => {
  const app = load({
    user: { id: "owner-direct" },
    watchedIds: ["555"],
    assistWebhookUrlStorage: "http://127.0.0.1:3773/api/channels/thread-watcher/assist",
    responses: {
      "/channels/777/messages?limit=50": [],
    },
  });
  app.settings.autoAssistOnReply = true;

  app.emit("messageCreate", {
    id: "m-owner-direct",
    channel_id: "777",
    author: { id: "owner-direct", global_name: "Owner" },
    content: "Checking",
    timestamp: "2026-12-15T12:10:00.000Z",
  });
  await settle();

  assert.equal(app.calls.fetches.length, 1);
  assert.equal(app.calls.paths.filter((p) => p === "/users/@me").length, 0);
  assert.equal(app.calls.fetches[0].init.body.messages.length, 1);
  assert.equal(app.calls.fetches[0].init.body.messages[0].id, "m-owner-direct");
  assert.equal("target_channel_id" in app.calls.fetches[0].init.body, false);
});

test("assistTargetChannelId routes to DM by default and includes target_channel_id when assistDirectMessage is off", async () => {
  const fromStorage = load({
    user: { id: "owner-direct" },
    watchedIds: ["555"],
    assistWebhookUrlStorage: "http://127.0.0.1:3773/api/channels/thread-watcher/assist",
    assistTargetChannelIdStorage: "1582496400409759884",
    responses: {
      "/channels/777/messages?limit=50": [],
    },
  });
  fromStorage.settings.autoAssistOnReply = true;

  fromStorage.emit("messageCreate", {
    id: "m-target-dm-default",
    channel_id: "777",
    author: { id: "owner-direct", global_name: "Owner" },
    content: "Checking DM default",
    timestamp: "2026-12-15T12:10:30.000Z",
  });
  await settle();
  assert.equal(fromStorage.calls.fetches.length, 1);
  assert.equal("target_channel_id" in fromStorage.calls.fetches[0].init.body, false);
  assert.equal(fromStorage.calls.fetches[0].init.body.dm_user_id, "owner-direct");
  assert.equal(fromStorage.calls.fetches[0].init.body.mention, true);
  assert.equal(fromStorage.calls.fetches[0].init.body.mention_user_id, "owner-direct");
  assert.equal(fromStorage.calls.fetches[0].init.body.thread.url, "https://discord.com/channels/99/777\n<@owner-direct>");

  fromStorage.settings.assistDirectMessage = false;
  fromStorage.emit("messageCreate", {
    id: "m-target-storage",
    channel_id: "777",
    author: { id: "owner-direct", global_name: "Owner" },
    content: "Checking",
    timestamp: "2026-12-15T12:11:00.000Z",
  });
  await settle();
  assert.equal(fromStorage.calls.fetches.length, 2);
  assert.equal(fromStorage.calls.fetches[1].init.body.target_channel_id, "1582496400409759884");
  assert.equal("dm_user_id" in fromStorage.calls.fetches[1].init.body, false);
  assert.equal(fromStorage.calls.fetches[1].init.body.mention, true);
  assert.equal(fromStorage.calls.fetches[1].init.body.mention_user_id, "owner-direct");
  assert.equal(fromStorage.calls.fetches[1].init.body.thread.url, "https://discord.com/channels/99/777\n<@owner-direct>");

  fromStorage.settings.assistTargetChannelId = "<#1582496400409759999>";
  fromStorage.emit("messageCreate", {
    id: "m-target-setting",
    channel_id: "777",
    author: { id: "owner-direct", global_name: "Owner" },
    content: "Checking again",
    timestamp: "2026-12-15T12:12:00.000Z",
  });
  await settle();
  assert.equal(fromStorage.calls.fetches.length, 3);
  assert.equal(fromStorage.calls.fetches[2].init.body.target_channel_id, "1582496400409759999");
  assert.equal(fromStorage.calls.fetches[2].init.body.mention_user_id, "owner-direct");
});

const ASSIST_URL = "http://127.0.0.1:3773/api/channels/thread-watcher/assist";
const SYNC_URL = "http://127.0.0.1:3773/api/channels/thread-watcher/sync";

function syncFixture({ hinted = true, assistUrl = ASSIST_URL, ...rest } = {}) {
  const thread = {
    id: "777",
    type: 12,
    name: "ticket-freebuff-login",
    parent_id: "555",
    guild_id: "99",
    owner_id: "u1",
    applied_tags: ["tag-bug"],
    thread_metadata: { archived: false, create_timestamp: "2026-12-15T12:00:00.000Z" },
  };
  const messages = [
    {
      id: "m2",
      author: { id: "owner-1", username: "owner", global_name: "Owner" },
      timestamp: "2026-12-15T12:05:00.000Z",
      content: "Looking into this now",
    },
    {
      id: "m1",
      author: { id: "u1", username: "sika", global_name: "Sika" },
      timestamp: "2026-12-15T12:01:00.000Z",
      content: "Freebuff says auth expired",
      attachments: [{ filename: "error.png", content_type: "image/png", url: "https://cdn.example/error.png" }],
    },
  ];
  const app = load({
    user: { id: "owner-1" },
    watchedIds: ["555"],
    ...(assistUrl ? { assistWebhookUrlStorage: assistUrl } : {}),
    responses: {
      "/channels/777": thread,
      "/channels/777/messages?limit=50": messages,
      "/guilds/99/threads/active": { threads: [thread], members: hinted ? [{ id: "777", user_id: "owner-1" }] : [] },
    },
    ...rest,
  });
  const posts = () => app.calls.fetches.filter((f) => f.url === SYNC_URL);
  return { app, thread, messages, posts };
}

const burst = { d: { id: "m3", channel_id: "777", author: { id: "u1", global_name: "Sika" }, content: "ping" } };

test("thread sync posts a joined thread snapshot without author or owner ids", async () => {
  const { app, posts } = syncFixture();
  await settle(20);

  assert.equal(posts().length, 1);
  const body = posts()[0].init.body;
  assert.equal(body.event, "thread_snapshot");
  assert.equal(body.thread.id, "777");
  assert.equal(body.thread.name, "ticket-freebuff-login");
  assert.equal(body.thread.archived, false);
  assert.deepEqual(body.thread.tags, ["Bug"]);
  assert.equal(body.thread.last_activity, "2026-12-15T12:05:00.000Z");
  assert.equal(body.channel.name, "hardware-help");
  assert.equal(body.guild.name, "Nine Labs");
  assert.deepEqual(body.messages.map((m) => m.id), ["m1", "m2"]);
  assert.equal(body.messages[0].attachments[0].filename, "error.png");
  assert.equal(body.messages[1].is_owner, true);
  assert.ok(!/author_id|owner_id|owner-1|"u1"/.test(JSON.stringify(body)));
  assert.ok(!app.calls.paths.includes("/channels/777/thread-members/@me"));
});

test("thread sync skips threads the owner has not joined and does not re-check them", async () => {
  const { app, posts } = syncFixture({ hinted: false });
  await settle(20);
  assert.equal(posts().length, 0);
  assert.equal(app.calls.paths.filter((p) => p === "/channels/777/thread-members/@me").length, 1);

  app.emit("messageCreate", burst);
  await settle(20);
  assert.equal(posts().length, 0);
  assert.equal(app.calls.paths.filter((p) => p === "/channels/777/thread-members/@me").length, 1);
  assert.ok(!app.calls.paths.some((p) => p.includes("/messages")));
});

test("thread sync falls back to the thread-members check and dedupes by newest message id", async () => {
  const { app, messages, posts } = syncFixture({ hinted: false });
  app.phoenix.discord.get = ((get) => async (path) =>
    path === "/channels/777/thread-members/@me" ? { status: 200, json: async () => ({ id: "777" }) } : get(path))(
    app.phoenix.discord.get
  );
  await settle(20);
  assert.equal(posts().length, 1);

  app.emit("messageCreate", burst);
  await settle(20);
  assert.equal(posts().length, 1, "same newest message id must not be re-sent");

  messages.unshift({ id: "m3", author: { id: "u1", global_name: "Sika" }, timestamp: "2026-12-15T12:09:00.000Z", content: "ping" });
  app.emit("messageCreate", burst);
  await settle(20);
  assert.equal(posts().length, 2);
  assert.deepEqual(posts()[1].init.body.messages.map((m) => m.id), ["m1", "m2", "m3"]);
});

test("thread sync debounces bursts of messages per thread", async () => {
  const gates = [];
  const { app, messages, posts } = syncFixture({ sleep: () => new Promise((resolve) => gates.push(resolve)) });
  await settle(20);
  assert.equal(posts().length, 1);

  messages.unshift({ id: "m3", author: { id: "u1", global_name: "Sika" }, timestamp: "2026-12-15T12:09:00.000Z", content: "ping" });
  for (let i = 0; i < 3; i += 1) app.emit("messageCreate", burst);
  await settle(20);
  assert.equal(posts().length, 1, "nothing is sent while the debounce window is open");

  gates.splice(0).forEach((release) => release());
  await settle(20);
  assert.equal(posts().length, 2);
});

test("thread sync sends one final archived snapshot and then stops refreshing it", async () => {
  const { app, thread, posts } = syncFixture();
  await settle(20);
  thread.thread_metadata.archived = true;
  const update = { id: "777", type: 12, parent_id: "555", guild_id: "99", name: thread.name, thread_metadata: { archived: true } };

  app.emit("threadUpdate", update);
  await settle(20);
  assert.equal(posts().length, 2);
  assert.equal(posts()[1].init.body.thread.archived, true);

  app.emit("threadUpdate", update);
  await settle(20);
  assert.equal(posts().length, 2);
});

test("thread sync marks THREAD_LIST_SYNC members as joined", async () => {
  const { app, thread, posts } = syncFixture({ hinted: false });
  await settle(20);
  assert.equal(posts().length, 0);

  app.emit("threadListSync", { d: { threads: [thread], members: [{ id: "777", user_id: "owner-1" }] } });
  await settle(20);
  assert.equal(posts().length, 1);
  assert.equal(app.calls.paths.filter((p) => p === "/channels/777/thread-members/@me").length, 1);
});

test("thread sync honors the off switch and only targets loopback hosts", async () => {
  const off = syncFixture();
  off.app.settings.syncThreads = false;
  await settle(20);
  off.app.emit("messageCreate", burst);
  await settle(20);
  assert.equal(off.posts().length, 0);
  assert.ok(!off.app.calls.paths.some((p) => p.includes("/messages")));

  for (const assistUrl of ["https://example.com/api/channels/thread-watcher/assist", ""]) {
    const other = syncFixture({ assistUrl });
    await settle(20);
    assert.equal(other.app.calls.fetches.length, 0);
    assert.ok(!other.app.calls.paths.some((p) => p.includes("/messages")));
  }
});

test("thread sync retries a failed POST and caps the snapshot size", async () => {
  const failing = syncFixture({ fetchStatus: 500 });
  await settle(20);
  failing.app.emit("messageCreate", burst);
  await settle(20);
  assert.equal(failing.posts().length, 2, "a failed POST is not recorded as sent");

  const big = syncFixture();
  big.messages.splice(
    0,
    big.messages.length,
    ...Array.from({ length: 50 }, (_, i) => ({ id: "m" + (50 - i), author: { id: "u1", global_name: "Sika" }, content: "x".repeat(30000) }))
  );
  await settle(20);
  const body = big.posts()[0].init.body;
  assert.ok(JSON.stringify(body).length <= 900 * 1024);
  assert.ok(body.messages.length < 50);
  assert.equal(body.messages[body.messages.length - 1].id, "m50");
});

test("bot-opened ticket thread tags requester vs bot vs staff and surfaces bot_messages without leaking ids", async () => {
  const { app, thread, messages, posts } = syncFixture();
  thread.owner_id = "bot-1";
  messages.splice(
    0,
    messages.length,
    {
      id: "m3",
      author: { id: "owner-1", username: "owner", global_name: "Owner" },
      timestamp: "2026-12-15T12:05:00.000Z",
      content: "Looking into this now",
    },
    {
      id: "m2",
      author: { id: "u1", username: "sika", global_name: "Sika" },
      timestamp: "2026-12-15T12:02:00.000Z",
      content: "Freebuff says auth expired",
    },
    {
      id: "m1",
      author: { id: "bot-1", username: "TicketBot", bot: true },
      timestamp: "2026-12-15T12:00:00.000Z",
      content: "Ticket #99 created. Error: E_TOKEN_401",
    }
  );
  await settle(20);

  assert.equal(posts().length, 1);
  const body = posts()[0].init.body;
  assert.deepEqual(
    body.messages.map((m) => [m.id, m.author_is_bot, m.role, m.is_owner]),
    [
      ["m1", true, "bot", false],
      ["m2", false, "requester", false],
      ["m3", false, "staff_or_other", true],
    ]
  );
  assert.deepEqual(body.bot_messages.map((m) => m.id), ["m1"]);
  assert.ok(!/author_id|owner_id|owner-1|"u1"|"bot-1"/.test(JSON.stringify(body)));
});

test("manual right-click menu action and /assist-thread scrape 50 messages and POST thread_manual_assist", async () => {
  const app = load({
    user: { id: "owner-1" },
    assistWebhookUrlStorage: "http://127.0.0.1:3773/api/channels/thread-watcher/assist",
    assistTargetChannelIdStorage: "1582496400409759884",
    responses: {
      "/channels/777/messages?limit=50": [
        {
          id: "m-2",
          channel_id: "777",
          author: { id: "owner-1", global_name: "Owner" },
          timestamp: "2026-12-15T12:05:00.000Z",
          content: "Can you share the error?",
        },
        {
          id: "m-1",
          channel_id: "777",
          author: { id: "u1", global_name: "Sika" },
          timestamp: "2026-12-15T12:01:00.000Z",
          content: "Login fails with 401",
        },
      ],
    },
  });

  const assistAction = app.calls.menuActions.find((a) => a.label === "Assist with this thread");
  assert.ok(assistAction);
  assert.equal(assistAction.visible({ channelId: "777" }), true);

  assistAction.onPress({ channelId: "777" });
  await settle();

  assert.equal(app.calls.fetches.length, 1);
  const req = app.calls.fetches[0];
  assert.equal(req.url, "http://127.0.0.1:3773/api/channels/thread-watcher/assist");
  assert.equal(req.init.body.event, "thread_manual_assist");
  assert.equal("target_channel_id" in req.init.body, false);
  assert.equal(req.init.body.dm_user_id, "owner-1");
  assert.equal(req.init.body.mention, true);
  assert.equal(req.init.body.mention_user_id, "owner-1");
  assert.equal(req.init.body.thread.id, "777");
  assert.equal(req.init.body.thread.url, "https://discord.com/channels/99/777\n<@owner-1>");
  assert.equal(req.init.body.channel.id, "555");
  assert.deepEqual(req.init.body.messages.map((m) => m.id), ["m-1", "m-2"]);
  assert.ok(app.calls.toasts.some((t) => t.includes("Sent thread to Thread Assist")));

  // /assist-thread rejects non-thread channels cleanly and succeeds on threads.
  const assistCmd = app.calls.commands.find((c) => c.name === "assist-thread");
  const replies = [];
  await assistCmd.execute([], { channelId: "555", reply: (t) => replies.push(t) });
  assert.equal(app.calls.fetches.length, 1);
  assert.ok(replies[0].includes("Select or right-click a thread"));

  app.settings.assistDirectMessage = false;
  await assistCmd.execute([], { channelId: "777", reply: (t) => replies.push(t) });
  assert.equal(app.calls.fetches.length, 2);
  assert.equal(app.calls.fetches[1].init.body.event, "thread_manual_assist");
  assert.equal(app.calls.fetches[1].init.body.target_channel_id, "1582496400409759884");
  assert.equal(app.calls.fetches[1].init.body.mention, true);
  assert.equal(app.calls.fetches[1].init.body.mention_user_id, "owner-1");
  assert.equal(app.calls.fetches[1].init.body.thread.url, "https://discord.com/channels/99/777\n<@owner-1>");
  assert.ok(replies[1].includes("Sent thread to Thread Assist"));
});

test("assistThread surfaces 202 ignored/skipped responses and delivery targets instead of silent success", async () => {
  const ignoredApp = load({
    user: { id: "owner-1" },
    assistWebhookUrlStorage: "http://127.0.0.1:3773/api/channels/thread-watcher/assist",
    fetchBody: { ok: true, ignored: true, reason: "reply_only" },
  });
  const ignoredCmd = ignoredApp.calls.commands.find((c) => c.name === "assist-thread");
  const ignoredReplies = [];
  await ignoredCmd.execute([], { channelId: "777", reply: (t) => ignoredReplies.push(t) });
  assert.ok(ignoredReplies[0].includes("ignored by server (reply_only)"));
  assert.ok(ignoredReplies[0].includes("Update or restart Chryypt-OS"));

  const targetedApp = load({
    user: { id: "owner-1" },
    assistWebhookUrlStorage: "http://127.0.0.1:3773/api/channels/thread-watcher/assist",
    assistTargetChannelIdStorage: "1582496400409759884",
    fetchBody: { ok: true, delivered: true, target: "1582496400409759884" },
  });
  const targetedCmd = targetedApp.calls.commands.find((c) => c.name === "assist-thread");
  const targetedReplies = [];
  await targetedCmd.execute([], { channelId: "777", reply: (t) => targetedReplies.push(t) });
  assert.equal(targetedReplies[0], "Sent thread to Thread Assist (1582496400409759884).");
});

test("assistThread points a draft_generation_unavailable failure at the text generation model", async () => {
  const app = load({
    user: { id: "owner-1" },
    assistWebhookUrlStorage: "http://127.0.0.1:3773/api/channels/thread-watcher/assist",
    fetchOk: false,
    fetchStatus: 503,
    fetchBody: { ok: false, error: "draft_generation_unavailable" },
  });
  const cmd = app.calls.commands.find((c) => c.name === "assist-thread");
  const replies = [];
  await cmd.execute([], { channelId: "777", reply: (t) => replies.push(t) });
  assert.match(replies[0], /text generation model/);
  assert.doesNotMatch(replies[0], /webhook URL/);
});

test("addMessageAction registers Assist with this thread, triggers manual assist, and cleans up on unload", async () => {
  const app = load({
    withMessageAction: true,
    user: { id: "owner-1" },
    assistWebhookUrlStorage: "http://127.0.0.1:3773/api/channels/thread-watcher/assist",
    assistTargetChannelIdStorage: "1582496400409759884",
  });
  assert.equal(app.calls.messageActions.length, 1);
  const msgAction = app.calls.messageActions[0];
  assert.equal(msgAction.label, "Assist with this thread");

  msgAction.onPress({ channelId: "777" });
  await settle();

  assert.equal(app.calls.fetches.length, 1);
  assert.equal(app.calls.fetches[0].init.body.event, "thread_manual_assist");
  assert.equal("target_channel_id" in app.calls.fetches[0].init.body, false);
  assert.equal(app.calls.fetches[0].init.body.dm_user_id, "owner-1");
  assert.equal(app.calls.fetches[0].init.body.mention, true);
  assert.equal(app.calls.fetches[0].init.body.thread.url, "https://discord.com/channels/99/777\n<@owner-1>");

  app.settings.assistDirectMessage = false;
  msgAction.onPress({ channelId: "777" });
  await settle();

  assert.equal(app.calls.fetches.length, 2);
  assert.equal(app.calls.fetches[1].init.body.target_channel_id, "1582496400409759884");
  assert.equal(app.calls.fetches[1].init.body.mention, true);
  assert.equal(app.calls.fetches[1].init.body.thread.url, "https://discord.com/channels/99/777\n<@owner-1>");

  app.calls.unload();
  assert.ok(app.calls.removed.includes("message:Assist with this thread"));
});

test("Thread Assist defaults to DM delivery and embeds <@userId> in thread.url for zero-upgrade Chryypt-OS pings", async () => {
  const app = load({
    user: { id: "123456789012345678" },
    assistWebhookUrlStorage: "http://127.0.0.1:3773/api/channels/thread-watcher/assist",
    assistTargetChannelIdStorage: "1582496400409759884",
    responses: {
      "/channels/777/messages?limit=50": [],
    },
  });
  const assistCmd = app.calls.commands.find((c) => c.name === "assist-thread");

  await assistCmd.execute([], { channelId: "777", reply: () => {} });
  assert.equal(app.calls.fetches.length, 1);
  const dmBody = app.calls.fetches[0].init.body;
  assert.equal("target_channel_id" in dmBody, false);
  assert.equal(dmBody.dm_user_id, "123456789012345678");
  assert.equal(dmBody.mention, true);
  assert.equal(dmBody.mention_user_id, "123456789012345678");
  assert.equal(dmBody.thread.url, "https://discord.com/channels/99/777\n<@123456789012345678>");

  app.settings.assistDirectMessage = false;
  await assistCmd.execute([], { channelId: "777", reply: () => {} });
  assert.equal(app.calls.fetches.length, 2);
  const channelBody = app.calls.fetches[1].init.body;
  assert.equal(channelBody.target_channel_id, "1582496400409759884");
  assert.equal("dm_user_id" in channelBody, false);
  assert.equal(channelBody.mention, true);
  assert.equal(channelBody.mention_user_id, "123456789012345678");
  assert.equal(channelBody.thread.url, "https://discord.com/channels/99/777\n<@123456789012345678>");
});

test("assistMentionMe switch, assistMentionUserId override (<@id>, storage, invalid fallback), and missing user ID handling", async () => {
  // 1. Setting override with <@!id> normalizes and overrides auto-detected phoenix.user.id.
  const settingApp = load({
    user: { id: "111222333444555666" },
    assistWebhookUrlStorage: "http://127.0.0.1:3773/api/channels/thread-watcher/assist",
    responses: {
      "/channels/777/messages?limit=50": [],
    },
  });
  settingApp.settings.assistMentionUserId = " <@!987654321098765432> ";
  const settingCmd = settingApp.calls.commands.find((c) => c.name === "assist-thread");
  await settingCmd.execute([], { channelId: "777", reply: () => {} });
  assert.equal(settingApp.calls.fetches.length, 1);
  assert.equal(settingApp.calls.fetches[0].init.body.mention, true);
  assert.equal(settingApp.calls.fetches[0].init.body.mention_user_id, "987654321098765432");
  assert.equal(settingApp.calls.fetches[0].init.body.dm_user_id, "987654321098765432");
  assert.equal(
    settingApp.calls.fetches[0].init.body.thread.url,
    "https://discord.com/channels/99/777\n<@987654321098765432>"
  );

  // 2. Storage fallback works when setting is empty.
  const storageApp = load({
    user: { id: "111222333444555666" },
    assistWebhookUrlStorage: "http://127.0.0.1:3773/api/channels/thread-watcher/assist",
    assistMentionUserIdStorage: "<@555666777888999000>",
    responses: {
      "/channels/777/messages?limit=50": [],
    },
  });
  const storageCmd = storageApp.calls.commands.find((c) => c.name === "assist-thread");
  await storageCmd.execute([], { channelId: "777", reply: () => {} });
  assert.equal(storageApp.calls.fetches.length, 1);
  assert.equal(storageApp.calls.fetches[0].init.body.mention_user_id, "555666777888999000");
  assert.equal(
    storageApp.calls.fetches[0].init.body.thread.url,
    "https://discord.com/channels/99/777\n<@555666777888999000>"
  );

  // 3. Invalid setting logs via plog and falls back to auto-detected meId; assistMentionMe=false suppresses mention only.
  const fallbackApp = load({
    user: { id: "111222333444555666" },
    assistWebhookUrlStorage: "http://127.0.0.1:3773/api/channels/thread-watcher/assist",
    responses: {
      "/channels/777/messages?limit=50": [],
    },
  });
  fallbackApp.settings.assistMentionUserId = "not-an-id";
  const fallbackCmd = fallbackApp.calls.commands.find((c) => c.name === "assist-thread");
  await fallbackCmd.execute([], { channelId: "777", reply: () => {} });
  assert.equal(fallbackApp.calls.fetches.length, 1);
  assert.ok(fallbackApp.calls.logs.some((line) => line.includes("ignored invalid assistMentionUserId")));
  assert.equal(fallbackApp.calls.fetches[0].init.body.mention, true);
  assert.equal(fallbackApp.calls.fetches[0].init.body.mention_user_id, "111222333444555666");
  assert.equal(
    fallbackApp.calls.fetches[0].init.body.thread.url,
    "https://discord.com/channels/99/777\n<@111222333444555666>"
  );

  fallbackApp.settings.assistMentionMe = false;
  await fallbackCmd.execute([], { channelId: "777", reply: () => {} });
  assert.equal(fallbackApp.calls.fetches.length, 2);
  assert.equal(fallbackApp.calls.fetches[1].init.body.mention, false);
  assert.equal("mention_user_id" in fallbackApp.calls.fetches[1].init.body, false);
  assert.equal(fallbackApp.calls.fetches[1].init.body.dm_user_id, "111222333444555666");
  assert.equal(fallbackApp.calls.fetches[1].init.body.thread.url, "https://discord.com/channels/99/777");

  // 4. Missing both phoenix.user and /users/@me avoids empty <@> mention and omits dm_user_id.
  const noUserApp = load({
    omitCurrentUser: true,
    assistWebhookUrlStorage: "http://127.0.0.1:3773/api/channels/thread-watcher/assist",
    responses: {
      "/channels/777/messages?limit=50": [],
    },
  });
  const noUserCmd = noUserApp.calls.commands.find((c) => c.name === "assist-thread");
  await noUserCmd.execute([], { channelId: "777", reply: () => {} });
  assert.equal(noUserApp.calls.fetches.length, 1);
  assert.equal(noUserApp.calls.fetches[0].init.body.mention, false);
  assert.equal("mention_user_id" in noUserApp.calls.fetches[0].init.body, false);
  assert.equal("dm_user_id" in noUserApp.calls.fetches[0].init.body, false);
  assert.equal(noUserApp.calls.fetches[0].init.body.thread.url, "https://discord.com/channels/99/777");
});
