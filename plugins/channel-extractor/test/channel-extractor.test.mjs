import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SOURCE = readFileSync(new URL("../plugin/channel-extractor.js", import.meta.url), "utf8");
const HOOK = "http://127.0.0.1:3773/hook";

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function settle(times = 10) {
  for (let i = 0; i < times; i += 1) await tick();
}

function changelogMessage(overrides = {}) {
  return {
    id: "m1",
    channel_id: "555",
    timestamp: "2026-12-15T12:00:00.000Z",
    edited_timestamp: null,
    content: "v2.0 is out",
    author: { id: "u1", username: "updatebot", global_name: "Update Bot", bot: true },
    attachments: [
      { filename: "notes.png", content_type: "image/png", size: 1234, url: "https://cdn.example/notes.png" },
    ],
    embeds: [
      {
        title: "Version 2.0",
        description: "Big release",
        url: "https://example.com/v2",
        timestamp: "2026-12-15T11:59:00.000Z",
        color: 5814783,
        author: { name: "Release Team", url: "https://example.com/team" },
        fields: [
          { name: "Added", value: "Dark mode", inline: true },
          { name: "Fixed", value: "Crash on start" },
        ],
        footer: { text: "Build 200" },
        image: { url: "https://cdn.example/banner.png" },
        thumbnail: { url: "https://cdn.example/thumb.png" },
      },
    ],
    ...overrides,
  };
}

function load(overrides = {}) {
  const calls = {
    menuActions: [],
    commands: [],
    events: [],
    toasts: [],
    fetches: [],
    paths: [],
    sleeps: [],
    removed: [],
    unload: null,
  };
  const storage = new Map();
  if (overrides.sent) storage.set("channelExtractor:sent:v1", overrides.sent);
  const settings = {};
  const responses = {
    "/channels/555": { id: "555", name: "changelogs", guild_id: "99" },
    "/guilds/99": { id: "99", name: "Nine Labs" },
    "/channels/555/messages?limit=100": [],
  };
  if (overrides.responses) Object.assign(responses, overrides.responses);

  function reply(status, body) {
    return { status, ok: status >= 200 && status < 300, json: async () => body };
  }

  const phoenix = {
    settings: {
      define(schema) {
        for (const [k, spec] of Object.entries(schema)) {
          if ("default" in spec) settings[k] = spec.default;
        }
        return settings;
      },
    },
    storage: {
      get: (k) => storage.get(k),
      set: (k, v) => storage.set(k, v),
    },
    log: { info: () => {} },
    sleep: async (ms) => {
      calls.sleeps.push(ms);
    },
    onUnload: (fn) => {
      calls.unload = fn;
    },
    on: (signal, handler) => calls.events.push({ signal, handler }),
    gateway: {
      messageCreate: { name: "messageCreate" },
      messageUpdate: { name: "messageUpdate" },
    },
    commands: { register: (cmd) => calls.commands.push(cmd) },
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
      addMenuAction: (opts) => {
        calls.menuActions.push(opts);
        return () => calls.removed.push(opts.label);
      },
    },
    fetch: async (url, init) => {
      // Round-trip so payloads built inside the vm compare equal in this realm.
      calls.fetches.push({ url, init: { ...init, body: JSON.parse(JSON.stringify(init.body)) } });
      return reply(overrides.fetchStatus ?? 200, { ok: true });
    },
  };

  vm.runInNewContext(SOURCE, { phoenix }, { filename: "channel-extractor.js" });

  function emit(eventName, payload) {
    for (const entry of calls.events) {
      if (entry.signal.name === eventName) entry.handler(payload);
    }
  }

  return { calls, settings, storage, emit };
}

function bodies(app) {
  return app.calls.fetches.map((f) => f.init.body);
}

test("registers settings, channel menu action, /extract-channel and message events", () => {
  const app = load();
  assert.deepEqual(Object.keys(app.settings).sort(), ["watchedChannels", "webhookUrl"]);
  assert.equal(app.calls.menuActions.length, 1);
  assert.equal(app.calls.menuActions[0].target, "channel");
  assert.equal(app.calls.menuActions[0].label, "Extract channel messages");
  assert.deepEqual(app.calls.commands.map((c) => c.name), ["extract-channel"]);
  assert.deepEqual(app.calls.events.map((e) => e.signal.name).sort(), ["messageCreate", "messageUpdate"]);
});

test("/extract-channel posts full message text, embeds, attachments, author and timestamp", async () => {
  const app = load({
    responses: { "/channels/555/messages?limit=100": [changelogMessage()] },
  });
  app.settings.webhookUrl = HOOK;
  const replies = [];

  await app.calls.commands[0].execute([], { channelId: "555", reply: (t) => replies.push(t) });

  assert.equal(app.calls.fetches.length, 1);
  assert.equal(app.calls.fetches[0].url, HOOK);
  const body = bodies(app)[0];
  assert.equal(body.event, "channel_extract");
  assert.equal(body.plugin, "channel-extractor");
  assert.deepEqual(body.channel, { id: "555", name: "changelogs" });
  assert.deepEqual(body.guild, { id: "99", name: "Nine Labs" });
  const msg = body.messages[0];
  assert.equal(msg.id, "m1");
  assert.equal(msg.url, "https://discord.com/channels/99/555/m1");
  assert.equal(msg.content, "v2.0 is out");
  assert.equal(msg.timestamp, "2026-12-15T12:00:00.000Z");
  assert.deepEqual(msg.author, { id: "u1", name: "Update Bot (bot)", is_bot: true });
  assert.deepEqual(msg.attachments, [
    { filename: "notes.png", content_type: "image/png", size: 1234, url: "https://cdn.example/notes.png" },
  ]);
  const emb = msg.embeds[0];
  assert.equal(emb.title, "Version 2.0");
  assert.equal(emb.description, "Big release");
  assert.equal(emb.url, "https://example.com/v2");
  assert.equal(emb.footer, "Build 200");
  assert.equal(emb.color, 5814783);
  assert.deepEqual(emb.author, { name: "Release Team", url: "https://example.com/team" });
  assert.deepEqual(emb.fields, [
    { name: "Added", value: "Dark mode", inline: true },
    { name: "Fixed", value: "Crash on start", inline: false },
  ]);
  assert.equal(emb.image, "https://cdn.example/banner.png");
  assert.equal(emb.thumbnail, "https://cdn.example/thumb.png");
  assert.equal(replies[0], "Extracted 1 message(s) from #changelogs (0 already sent).");
});

test("long embed descriptions are not truncated", async () => {
  const long = "x".repeat(4000);
  const app = load({
    responses: {
      "/channels/555/messages?limit=100": [changelogMessage({ embeds: [{ description: long }] })],
    },
  });
  app.settings.webhookUrl = HOOK;
  await app.calls.commands[0].execute([], { channelId: "555", reply: () => {} });
  assert.equal(bodies(app)[0].messages[0].embeds[0].description.length, 4000);
});

test("messages are sent oldest first", async () => {
  const app = load({
    responses: {
      "/channels/555/messages?limit=100": [changelogMessage({ id: "m3" }), changelogMessage({ id: "m2" })],
    },
  });
  app.settings.webhookUrl = HOOK;
  await app.calls.commands[0].execute([], { channelId: "555", reply: () => {} });
  assert.deepEqual(bodies(app)[0].messages.map((m) => m.id), ["m2", "m3"]);
});

test("re-running the command skips messages that were already sent", async () => {
  const app = load({
    responses: { "/channels/555/messages?limit=100": [changelogMessage()] },
  });
  app.settings.webhookUrl = HOOK;
  const replies = [];
  const ctx = { channelId: "555", reply: (t) => replies.push(t) };

  await app.calls.commands[0].execute([], ctx);
  await app.calls.commands[0].execute([], ctx);

  assert.equal(app.calls.fetches.length, 1);
  assert.equal(replies[1], "Extracted 0 message(s) from #changelogs (1 already sent).");
});

test("sent state persists across reloads and an edited message is sent again", async () => {
  const first = load({
    responses: { "/channels/555/messages?limit=100": [changelogMessage()] },
  });
  first.settings.webhookUrl = HOOK;
  await first.calls.commands[0].execute([], { channelId: "555", reply: () => {} });
  const saved = first.storage.get("channelExtractor:sent:v1");
  assert.deepEqual(Object.keys(saved), ["m1"]);

  const edited = changelogMessage({ content: "v2.0 is out (updated)", edited_timestamp: "2026-12-15T13:00:00.000Z" });
  const second = load({
    sent: saved,
    responses: { "/channels/555/messages?limit=100": [changelogMessage()] },
  });
  second.settings.webhookUrl = HOOK;
  await second.calls.commands[0].execute([], { channelId: "555", reply: () => {} });
  assert.equal(second.calls.fetches.length, 0, "unchanged message is not resent after reload");

  const third = load({
    sent: saved,
    responses: { "/channels/555/messages?limit=100": [edited] },
  });
  third.settings.webhookUrl = HOOK;
  await third.calls.commands[0].execute([], { channelId: "555", reply: () => {} });
  assert.equal(third.calls.fetches.length, 1);
  assert.equal(bodies(third)[0].messages[0].content, "v2.0 is out (updated)");
});

test("large extracts are batched and rate limited", async () => {
  const many = Array.from({ length: 25 }, (_, i) => changelogMessage({ id: "n" + (100 - i) }));
  const app = load({ responses: { "/channels/555/messages?limit=100": many } });
  app.settings.webhookUrl = HOOK;

  await app.calls.commands[0].execute([], { channelId: "555", reply: () => {} });

  assert.deepEqual(bodies(app).map((b) => b.messages.length), [10, 10, 5]);
  assert.equal(app.calls.sleeps.length, 2, "waits between consecutive posts");
  assert.ok(app.calls.sleeps.every((ms) => ms > 0 && ms <= 1000));
});

test("a failed post stops delivery and leaves messages unsent so they retry", async () => {
  const app = load({
    fetchStatus: 500,
    responses: { "/channels/555/messages?limit=100": [changelogMessage()] },
  });
  app.settings.webhookUrl = HOOK;
  const replies = [];

  await app.calls.commands[0].execute([], { channelId: "555", reply: (t) => replies.push(t) });

  assert.ok(replies[0].startsWith("Extract failed"));
  assert.equal(app.storage.get("channelExtractor:sent:v1"), undefined);
});

test("reports missing channel, missing webhook, invalid webhook and unreadable channel", async () => {
  const app = load();
  const replies = [];
  const cmd = app.calls.commands[0];
  const ctx = { channelId: "555", reply: (t) => replies.push(t) };

  await cmd.execute([], { reply: (t) => replies.push(t) });
  await cmd.execute([], ctx);
  app.settings.webhookUrl = "ftp://nope";
  await cmd.execute([], ctx);
  app.settings.webhookUrl = HOOK;
  await cmd.execute([], { channelId: "404", reply: (t) => replies.push(t) });

  assert.deepEqual(replies, [
    "Select or right-click a channel first.",
    "Set a Webhook URL first.",
    "Webhook URL must start with http:// or https://",
    "Could not read messages from that channel.",
  ]);
  assert.equal(app.calls.fetches.length, 0);
});

test("right-click action extracts the channel and falls back to a toast", async () => {
  const app = load({
    responses: { "/channels/555/messages?limit=100": [changelogMessage()] },
  });
  app.settings.webhookUrl = HOOK;
  const action = app.calls.menuActions[0];

  assert.equal(action.visible({ channelId: "555" }), true);
  assert.equal(action.visible({}), false);
  action.onPress({ channelId: "555" });
  await settle();

  assert.equal(app.calls.fetches.length, 1);
  assert.ok(app.calls.toasts[0].startsWith("Extracted 1 message(s) from #changelogs"));
});

test("live watch sends new messages from watched channels only", async () => {
  const app = load();
  app.settings.webhookUrl = HOOK;
  app.settings.watchedChannels = "<#555>, 777";

  app.emit("messageCreate", changelogMessage({ id: "live1" }));
  app.emit("messageCreate", changelogMessage({ id: "other", channel_id: "888" }));
  await settle();

  assert.equal(app.calls.fetches.length, 1);
  const body = bodies(app)[0];
  assert.equal(body.event, "channel_message");
  assert.equal(body.messages[0].id, "live1");
  assert.equal(body.messages[0].embeds[0].title, "Version 2.0");
});

test("live watch does nothing when no channels are watched", async () => {
  const app = load();
  app.settings.webhookUrl = HOOK;
  app.emit("messageCreate", changelogMessage());
  await settle();
  assert.equal(app.calls.fetches.length, 0);
  assert.equal(app.calls.paths.length, 0);
});

test("live watch dedupes duplicate events and resends edits that add embeds", async () => {
  const app = load();
  app.settings.webhookUrl = HOOK;
  app.settings.watchedChannels = "555";
  const bare = changelogMessage({ embeds: [] });
  const unfurled = changelogMessage({ edited_timestamp: "2026-12-15T12:00:05.000Z" });

  app.emit("messageCreate", bare);
  app.emit("messageCreate", bare);
  await settle();
  assert.equal(app.calls.fetches.length, 1);

  app.emit("messageUpdate", bare);
  app.emit("messageUpdate", unfurled);
  app.emit("messageUpdate", unfurled);
  await settle();
  assert.equal(app.calls.fetches.length, 2);
  assert.equal(bodies(app)[1].messages[0].embeds.length, 1);
});

test("partial message updates without an author are ignored", async () => {
  const app = load();
  app.settings.webhookUrl = HOOK;
  app.settings.watchedChannels = "555";
  app.emit("messageUpdate", { id: "m1", channel_id: "555", embeds: [{ title: "x" }] });
  await settle();
  assert.equal(app.calls.fetches.length, 0);
});

test("live delivery waits between consecutive posts", async () => {
  const app = load();
  app.settings.webhookUrl = HOOK;
  app.settings.watchedChannels = "555";

  app.emit("messageCreate", changelogMessage({ id: "a" }));
  app.emit("messageCreate", changelogMessage({ id: "b" }));
  await settle();

  assert.equal(app.calls.fetches.length, 2);
  assert.equal(app.calls.sleeps.length, 1);
});

test("unload removes the menu action and stops live delivery", async () => {
  const app = load();
  app.settings.webhookUrl = HOOK;
  app.settings.watchedChannels = "555";

  app.calls.unload();
  assert.deepEqual(app.calls.removed, ["Extract channel messages"]);

  app.emit("messageCreate", changelogMessage());
  await settle();
  assert.equal(app.calls.fetches.length, 0);
});
