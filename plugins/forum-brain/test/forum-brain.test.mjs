import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";
import { createServer, sanitizeSegments } from "../receiver/brain-receiver.mjs";

const PLUGIN_PATH = new URL("../plugin/forum-brain.js", import.meta.url);

// ---------------------------------------------------------------- fixtures

const G99 = { id: "99", name: "Nine Labs" };
const G100 = { id: "100", name: "Tiny Guild" };
const CH = {
  id: "555",
  type: 15,
  name: "hardware-help",
  guild_id: "99",
  available_tags: [{ id: "tag-solved", name: "solved" }],
};
const CH_TEXT = { id: "600", type: 0, name: "general", guild_id: "99" };
const CH2 = { id: "666", type: 15, name: "small-talk", guild_id: "100", available_tags: [] };

const T1 = {
  id: "777", type: 11, guild_id: "99", parent_id: "555", owner_id: "u1",
  name: "Fixing the flux capacitor noise", member_count: 3, message_count: 3,
  thread_metadata: {
    archived: false,
    create_timestamp: "2026-12-01T10:00:00.000+00:00",
    archive_timestamp: "2026-12-01T10:00:00.000+00:00",
  },
  applied_tags: ["tag-solved"],
};
const T2 = {
  id: "888", type: 11, guild_id: "99", parent_id: "555", owner_id: "u2",
  name: "Small question", member_count: 1, message_count: 1,
  thread_metadata: {
    archived: true,
    create_timestamp: "2026-12-02T08:00:00.000+00:00",
    archive_timestamp: "2026-12-03T08:00:00.000+00:00",
  },
  applied_tags: [],
};
const T3 = {
  id: "310", type: 11, guild_id: "100", parent_id: "666", owner_id: "u3",
  name: "Active post", member_count: 1, message_count: 1,
  thread_metadata: {
    archived: false,
    create_timestamp: "2026-12-04T08:00:00.000+00:00",
    archive_timestamp: "2026-12-04T08:00:00.000+00:00",
  },
  applied_tags: [],
};
const T4 = {
  id: "320", type: 11, guild_id: "100", parent_id: "666", owner_id: "u4",
  name: "Old post", member_count: 1, message_count: 1,
  thread_metadata: {
    archived: true,
    create_timestamp: "2026-12-05T08:00:00.000+00:00",
    archive_timestamp: "2026-12-06T08:00:00.000+00:00",
  },
  applied_tags: [],
};

const SIKA = { id: "700111", username: "sika", global_name: "Sika" };
const CARL = { id: "700999", username: "carl-bot", bot: true };
const CHR = { id: "700222", username: "chryypt" };
const NYX = { id: "700333", username: "nyx" };

const M1 = {
  id: "700", type: 0, author: SIKA,
  content: "The noise started after the update.",
  timestamp: "2026-12-01T10:00:00.000+00:00",
  edited_timestamp: "2026-12-01T10:30:00.000+00:00",
  attachments: [{ filename: "coil.jpg", content_type: "image/jpeg", size: 209000, url: "https://cdn.example/coil.jpg" }],
  embeds: [], reactions: [],
};
const M2 = {
  id: "800", type: 0, author: CARL, content: "I logged this thread.",
  timestamp: "2026-12-01T10:02:00.000+00:00", edited_timestamp: null,
  attachments: [], embeds: [], reactions: [],
};
const M3 = {
  id: "900", type: 19, author: CHR,
  message_reference: { message_id: "700", channel_id: "777" },
  content: "Ping <@700111> in <#555> for role <@&900001>",
  timestamp: "2026-12-01T11:00:00.000+00:00", edited_timestamp: null,
  attachments: [],
  embeds: [{ type: "link", title: "Coil docs", url: "https://example.com/coil", description: "Read the docs first." }],
  reactions: [
    { count: 2, emoji: { id: null, name: "👍" } },
    { count: 1, emoji: { id: "e5", name: "blobwave" } },
  ],
};
const MN2 = {
  id: "870", type: 0, author: NYX, content: "short q",
  timestamp: "2026-12-02T08:00:00.000+00:00", edited_timestamp: null,
  attachments: [], embeds: [], reactions: [],
};
const MN3 = {
  id: "311", type: 0, author: NYX, content: "active post body",
  timestamp: "2026-12-04T09:00:00.000+00:00", edited_timestamp: null,
  attachments: [], embeds: [], reactions: [],
};
const MN4 = {
  id: "321", type: 0, author: NYX, content: "old post body",
  timestamp: "2026-12-05T09:00:00.000+00:00", edited_timestamp: null,
  attachments: [], embeds: [], reactions: [],
};

function route(pathname, params) {
  switch (pathname) {
    case "/users/@me/guilds": return [G99, G100];
    case "/channels/555": return CH;
    case "/channels/600": return CH_TEXT;
    case "/channels/666": return CH2;
    case "/channels/777": return T1;
    case "/channels/888": return T2;
    case "/guilds/99": return G99;
    case "/guilds/100": return G100;
    case "/guilds/99/roles": return [{ id: "900001", name: "mod" }];
    case "/guilds/100/roles": return [];
    case "/guilds/99/channels": return [CH, CH_TEXT];
    case "/guilds/100/channels": return [CH2];
    case "/channels/555/threads": return { threads: [T1, T2], has_more: false, members: [] };
    case "/channels/666/threads": return { __status: 404 };
    case "/guilds/100/threads/active": return { threads: [T3], members: [] };
    case "/channels/666/threads/archived/public": return { threads: [T3, T4], has_more: false };
    case "/channels/777/messages": return params.get("limit") === "1" ? [M3] : [M3, M2, M1];
    case "/channels/888/messages": return [MN2];
    case "/channels/310/messages": return [MN3];
    case "/channels/320/messages": return [MN4];
    default: return undefined;
  }
}

// ---------------------------------------------------------------- harness

function parseRoute(full) {
  const raw = String(full);
  const q = raw.indexOf("?");
  const pathname = q === -1 ? raw : raw.slice(0, q);
  const params = new Map();
  if (q !== -1) {
    for (const kv of raw.slice(q + 1).split("&")) {
      const eq = kv.indexOf("=");
      if (eq !== -1) params.set(kv.slice(0, eq), decodeURIComponent(kv.slice(eq + 1)));
    }
  }
  return { pathname, params };
}

function makeRes(status, body, sync) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: sync ? () => body : async () => body,
    async text() { return JSON.stringify(body); },
  };
}

function loadPlugin(overrides = {}) {
  const source = readFileSync(PLUGIN_PATH, "utf8");
  const storageMap = new Map();
  const posts = [];
  const replies = [];
  const toasts = [];
  const copies = [];
  const sleeps = [];
  const registered = [];
  const actions = [];
  const menuActions = [];
  const state = { rateLimitOnce: new Map(), fetchThrows: false, syncJson: false, schema: null, routeOverride: overrides.route || null };
  const removed = [];
  let unloadHandler = null;
  const settingsValues = {};

  const mockPhoenix = {
    settings: {
      define(schema) {
        state.schema = schema;
        for (const [key, spec] of Object.entries(schema)) {
          if ("default" in spec) settingsValues[key] = spec.default;
        }
        return settingsValues;
      },
    },
    storage: {
      get: (k) => (storageMap.has(k) ? storageMap.get(k) : undefined),
      set: (k, v) => { storageMap.set(k, v); },
      delete: (k) => { storageMap.delete(k); },
      keys: () => [...storageMap.keys()],
    },
    commands: { register: (o) => registered.push(o) },
    ui: {
      addMessageAction: (o) => { actions.push(o); return () => removed.push("message:" + o.label); },
      addMenuAction: (o) => { menuActions.push(o); return () => removed.push("menu:" + o.label); },
      toast: (t) => toasts.push(t),
      copy: (t) => copies.push(t),
      notify: () => {},
    },
    discord: {
      async get(fullPath) {
        const { pathname, params } = parseRoute(fullPath);
        if (state.rateLimitOnce.has(pathname)) {
          const retryAfter = state.rateLimitOnce.get(pathname);
          state.rateLimitOnce.delete(pathname);
          return makeRes(429, { retry_after: retryAfter, global: false }, state.syncJson);
        }
        const custom = state.routeOverride ? state.routeOverride(pathname, params) : undefined;
        const out = custom !== undefined ? custom : route(pathname, params);
        if (out && out.__status !== undefined) return makeRes(out.__status, out.body ?? {}, state.syncJson);
        if (out === undefined) return makeRes(404, {}, state.syncJson);
        return makeRes(200, out, state.syncJson);
      },
    },
    async fetch(url, init) {
      if (state.fetchThrows) throw new Error("connect ECONNREFUSED");
      if (typeof overrides.fetch === "function") {
        const custom = await overrides.fetch(url, init);
        if (custom !== undefined) return custom;
      }
      posts.push({ url, body: init && init.body });
      return makeRes(200, { ok: true, wrote: "x" }, state.syncJson);
    },
    async sleep(ms) { sleeps.push(ms); },
    log: () => {},
    onUnload: (fn) => { unloadHandler = fn; },
  };

  if (overrides.stores) mockPhoenix.stores = overrides.stores;
  if (overrides.omitSleep) delete mockPhoenix.sleep;
  if (overrides.omitFetch) delete mockPhoenix.fetch;
  if (overrides.syncJson) state.syncJson = true;

  vm.runInNewContext(source, { phoenix: mockPhoenix }, { filename: "forum-brain.js" });
  return { mockPhoenix, storageMap, posts, replies, toasts, copies, sleeps, registered, actions, menuActions, removed, state, settingsValues, unload: () => unloadHandler && unloadHandler() };
}

function loadLocalPlugin(overrides = {}) {
  const env = loadPlugin(overrides);
  env.settingsValues.receiverUrl = "http://127.0.0.1:8787";
  env.settingsValues.chryyptUrl = "";
  return env;
}

function makeCtx(env, channelId) {
  return { channelId, currentUserId: "u2", reply: (t) => env.replies.push(t) };
}

async function pollUntil(fn, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(fn(), "condition not met before timeout");
}

function command(env, name) {
  const cmd = env.registered.find((c) => c.name === name);
  assert.ok(cmd, "command " + name + " is registered");
  return cmd;
}

// ---------------------------------------------------------------- plugin tests

test("export-forum exports every thread with hydrated, AI-readable markdown", async () => {
  const env = loadLocalPlugin();
  await command(env, "export-forum").execute("", makeCtx(env, "555"));

  assert.equal(env.posts.length, 2, "both threads are posted to the receiver");
  const t1 = env.posts.find((p) => p.body.path.endsWith("_777.md"));
  const t2 = env.posts.find((p) => p.body.path.endsWith("_888.md"));
  assert.ok(t1 && t2, "one post per thread");

  assert.equal(t1.body.path, "nine-labs/hardware-help/2026-12-01_fixing-the-flux-capacitor-noise_777.md");
  const md = t1.body.content;
  assert.match(md, /^title: "Fixing the flux capacitor noise"$/m);
  assert.match(md, /^source: "discord-forum"$/m);
  assert.match(md, /^guild: "Nine Labs"$/m);
  assert.match(md, /^channel: "hardware-help"$/m);
  assert.match(md, /^channel_type: "forum"$/m);
  assert.match(md, /^thread_id: "777"$/m);
  assert.match(md, /^thread_author: "Sika"$/m);
  assert.match(md, /^archived: false$/m);
  assert.match(md, /^message_count: 3$/m);
  assert.match(md, /^participants: \["Sika", "carl-bot \(bot\)", "chryypt"\]$/m);
  assert.match(md, /^tags: \["solved"\]$/m);
  assert.match(md, /^exported_by: "forum-brain 0\.1\.7"$/m);
  assert.match(md, /^# Fixing the flux capacitor noise$/m);
  assert.match(md, /\*\*Sika\*\* · 2026-12-01T10:00:00\.000\+00:00 · edited/);
  assert.match(md, /Ping @Sika in #hardware-help for role @mod/);
  assert.match(md, /^> reply to @Sika$/m);
  assert.match(md, /- attachment: coil\.jpg · image\/jpeg · 204\.1 KB · https:\/\/cdn\.example\/coil\.jpg/);
  assert.match(md, /- embed: Coil docs · https:\/\/example\.com\/coil/);
  assert.match(md, /\*reactions: 👍 ×2 · :blobwave: ×1\*/);
  assert.ok(
    md.indexOf("The noise started") < md.indexOf("Ping @Sika"),
    "human messages render in chronological order"
  );
  assert.ok(
    md.indexOf("### Bot / Automated Context") > md.indexOf("Ping @Sika") &&
      md.indexOf("I logged this thread.") > md.indexOf("### Bot / Automated Context"),
    "bot messages render in a separate Bot / Automated Context section"
  );

  assert.equal(env.storageMap.get("lastExport:777"), "900");
  assert.equal(env.storageMap.get("lastExport:888"), "870");
  assert.ok(env.replies.some((r) => r.includes("Exported 2, skipped 0, failed 0")), env.replies.join(" | "));
});

test("export-forum run inside a thread resolves the parent forum channel", async () => {
  const env = loadLocalPlugin();
  await command(env, "export-forum").execute("", makeCtx(env, "777"));
  assert.equal(env.posts.length, 2);
  assert.ok(env.replies.some((r) => r.includes("#hardware-help")));
});

test("skipUnchanged skips threads with no new messages since the last export", async () => {
  const env = loadLocalPlugin();
  env.storageMap.set("lastExport:888", "870");
  await command(env, "export-forum").execute("", makeCtx(env, "555"));
  assert.equal(env.posts.length, 1);
  assert.ok(env.posts[0].body.path.endsWith("_777.md"));
  assert.ok(env.replies.some((r) => r.includes("skipped 1")));
});

test("thread listing falls back to active + archived endpoints and dedupes", async () => {
  const env = loadLocalPlugin();
  await command(env, "export-guild").execute("", makeCtx(env, "666"));
  const paths = env.posts.map((p) => p.body.path);
  assert.equal(paths.length, 2, "active and archived threads each export once");
  assert.equal(paths.filter((p) => p.endsWith("_310.md")).length, 1);
  assert.ok(paths.some((p) => p.endsWith("_320.md")));
  assert.ok(paths.every((p) => p.startsWith("tiny-guild/small-talk/")));
});

test("export-all walks every guild and reports a summary", async () => {
  const env = loadLocalPlugin();
  await command(env, "export-all").execute("", makeCtx(env, "555"));
  assert.equal(env.posts.length, 4, "both guilds export all their threads");
  assert.ok(env.replies.some((r) => r.includes("Backfill finished") && r.includes("Exported 4, skipped 0, failed 0")), env.replies.join(" | "));
});

test("a 429 from Discord is retried after waiting", async () => {
  const env = loadLocalPlugin();
  env.state.rateLimitOnce.set("/guilds/99/roles", 0.001);
  await command(env, "export-forum").execute("", makeCtx(env, "555"));
  assert.ok(env.sleeps.includes(101), "retry waited 101 ms, got: " + env.sleeps.join(","));
  assert.equal(env.posts.length, 2);
});

test("a dead receiver stops bulk exports without clipboard spam", async () => {
  const env = loadLocalPlugin();
  env.state.fetchThrows = true;
  await command(env, "export-forum").execute("", makeCtx(env, "555"));
  assert.equal(env.posts.length, 0);
  assert.equal(env.copies.length, 0);
  assert.ok(env.replies.some((r) => r.includes("Stopped: receiver unreachable")), env.replies.join(" | "));
  assert.equal(env.storageMap.size, 0, "nothing is marked exported when delivery fails");
});

test("a dead receiver falls back to the clipboard for a single-thread export", async () => {
  const env = loadLocalPlugin();
  env.state.fetchThrows = true;
  const action = env.actions[0];
  assert.ok(action, "message action is registered");
  action.onPress({ channelId: "777", messageId: "900", currentUserId: "u2", reply: (t) => env.replies.push(t) });
  await pollUntil(() => env.copies.length === 1, 2000);
  assert.match(env.copies[0], /# Fixing the flux capacitor noise/);
  assert.match(env.copies[0], /title: "Fixing the flux capacitor noise"/);
  assert.equal(env.storageMap.get("lastExport:777"), "900");
});

test("the message action rejects non-forum threads politely", async () => {
  const env = loadLocalPlugin();
  const action = env.actions[0];
  action.onPress({ channelId: "555", messageId: "1", currentUserId: "u2", reply: () => {} });
  await pollUntil(() => env.toasts.length > 0, 2000);
  assert.match(env.toasts.join(" | "), /not in a thread|does not live in a forum/i);
});

// ---------------------------------------------------------------- receiver tests

test("receiver saves files, blocks traversal, and reports health", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "brain-recv-"));
  const srv = createServer({ root: dir });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const health = await (await fetch(base + "/health")).json();
    assert.equal(health.ok, true);
    assert.equal(health.root, path.resolve(dir));

    const content = "---\ntitle: hi\n---\n\nhello";
    const save = await (
      await fetch(base + "/thread", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: "nine-labs/hardware-help/2026-12-01_thread_777.md", content, meta: { thread_id: "777" } }),
      })
    ).json();
    assert.equal(save.ok, true);
    assert.equal(readFileSync(save.wrote, "utf8"), content);
    assert.ok(save.wrote.startsWith(path.resolve(dir)));

    const escape = await fetch(base + "/thread", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "../escape.md", content: "x" }),
    });
    assert.equal(escape.status, 400);

    const badContent = await fetch(base + "/thread", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "a/b.md", content: 42 }),
    });
    assert.equal(badContent.status, 400);
  } finally {
    srv.close();
  }

  assert.equal(sanitizeSegments("../x"), null);
  assert.equal(sanitizeSegments("a/..\\/b"), null);
  assert.deepEqual(sanitizeSegments("g/c/f.md"), ["g", "c", "f.md"]);
});

function menuAction(env) {
  const a = env.menuActions.find((o) => o.label === "Export forum to brain");
  assert.ok(a, "channel menu action is registered");
  return a;
}

test("right-clicking a forum channel exports every thread in it", async () => {
  const env = loadLocalPlugin();
  const action = menuAction(env);
  assert.equal(action.target, "channel");
  const replies = [];
  action.onPress({ channelId: "555", reply: (t) => replies.push(t) });
  await pollUntil(() => env.posts.length === 2, 2000);
  assert.ok(
    replies.some((r) => r.includes("2 threads") && r.includes("Exported 2")),
    replies.join(" | ")
  );
});

test("right-clicking a thread exports its parent forum", async () => {
  const env = loadLocalPlugin();
  menuAction(env).onPress({ channelId: "777", reply: () => {} });
  await pollUntil(() => env.posts.length === 2, 2000);
});

test("right-clicking a text channel explains it is not a forum", async () => {
  const env = loadLocalPlugin();
  const replies = [];
  menuAction(env).onPress({ channelId: "600", reply: (t) => replies.push(t) });
  await pollUntil(() => replies.length > 0, 2000);
  assert.match(replies.join(" | "), /forum/);
  assert.equal(env.posts.length, 0);
});

// ------------------------------------------------------- GPUI build guards
// The GPUI build lacks some phoenix members (phoenix.log already bit us).
// These pin the degraded-but-working behavior for each missing member.

test("export works when phoenix.sleep is missing (GPUI build)", async () => {
  const env = loadLocalPlugin({ omitSleep: true });
  const cmd = env.registered.find((c) => c.name === "export-forum");
  await cmd.execute({}, makeCtx(env, "555"));
  await pollUntil(() => env.posts.length >= 2, 3000);
  assert.equal(env.posts.length, 2);
  assert.equal(env.sleeps.length, 0);
});

test("bulk export names phoenix.fetch when it is missing", async () => {
  const env = loadLocalPlugin({ omitFetch: true });
  const cmd = env.registered.find((c) => c.name === "export-forum");
  await cmd.execute({}, makeCtx(env, "555"));
  await pollUntil(() => env.replies.some((r) => r.includes("Stopped")), 3000);
  assert.equal(env.posts.length, 0);
  assert.ok(env.replies.some((r) => r.includes("phoenix.fetch unavailable")));
});

test("test receiver button works when res.json() returns a sync value", async () => {
  const env = loadLocalPlugin({ syncJson: true });
  env.state.schema.testReceiver.onPress();
  await pollUntil(() => env.toasts.length >= 1, 3000);
  assert.ok(env.toasts.some((t) => t.includes("Receiver is up")));
});

// ------------------------------------------------------- Chryypt-OS loopback sync

test("zero-config default export posts directly to Chryypt-OS without touching local receiver", async () => {
  const env = loadPlugin();
  assert.equal(env.settingsValues.chryyptUrl, "http://127.0.0.1:3773");
  assert.equal(env.settingsValues.receiverUrl, "");
  assert.equal(env.settingsValues.syncToChryypt, true);

  await command(env, "export-forum").execute("", makeCtx(env, "555"));

  assert.equal(env.posts.length, 2);
  assert.ok(env.posts.every((p) => p.url === "http://127.0.0.1:3773/api/channels/forum-brain/sync"));
  assert.equal(env.storageMap.get("lastChryyptSync:777"), "900");
  assert.equal(env.storageMap.get("lastChryyptSync:888"), "870");
  assert.equal(env.storageMap.has("lastExport:777"), false);
  assert.ok(
    env.replies.some((r) => r.includes("Exported 2, skipped 0, failed 0. (Chryypt-OS synced 2).")),
    env.replies.join(" | ")
  );
});

test("threads previously exported only locally (lastExport) still sync to Chryypt-OS once, then skip", async () => {
  const env = loadPlugin();
  env.storageMap.set("lastExport:777", "900");
  env.storageMap.set("lastExport:888", "870");

  await command(env, "export-forum").execute("", makeCtx(env, "555"));
  assert.equal(env.posts.length, 2, "must not skip when lastChryyptSync is missing");
  assert.equal(env.storageMap.get("lastChryyptSync:777"), "900");
  assert.equal(env.storageMap.get("lastChryyptSync:888"), "870");

  env.replies.length = 0;
  await command(env, "export-forum").execute("", makeCtx(env, "555"));
  assert.equal(env.posts.length, 2, "second run skips already-synced threads");
  assert.ok(env.replies.some((r) => r.includes("Exported 0, skipped 2, failed 0.")));
});

test("export-forum pushes loopback snapshots to Chryypt-OS alongside local export without user ids", async () => {
  const env = loadPlugin();
  env.settingsValues.receiverUrl = "http://127.0.0.1:8787";
  env.settingsValues.chryyptUrl = "http://127.0.0.1:3773/api/channels/thread-watcher/assist";
  await command(env, "export-forum").execute("", makeCtx(env, "555"));

  const receiverPosts = env.posts.filter((p) => p.url === "http://127.0.0.1:8787/thread");
  const syncPosts = env.posts.filter((p) => p.url === "http://127.0.0.1:3773/api/channels/forum-brain/sync");
  assert.equal(receiverPosts.length, 2, "local receiver still gets both threads");
  assert.equal(syncPosts.length, 2, "Chryypt-OS gets both thread snapshots");

  const snap = syncPosts.find((p) => p.body.thread.id === "777").body;
  assert.equal(snap.event, "forum_thread_snapshot");
  assert.equal(snap.plugin, "forum-brain");
  assert.equal(snap.thread.name, "Fixing the flux capacitor noise");
  assert.equal(snap.thread.url, "https://discord.com/channels/99/777");
  assert.deepEqual(snap.thread.tags, ["solved"]);
  assert.equal(snap.channel.id, "555");
  assert.equal(snap.channel.name, "hardware-help");
  assert.equal(snap.channel.type, "forum");
  assert.equal(snap.guild.name, "Nine Labs");
  assert.equal(snap.messages.length, 3);
  assert.match(snap.messages[2].content, /Ping @Sika in #hardware-help for role @mod/);
  assert.equal(snap.messages[0].attachments[0].filename, "coil.jpg");
  assert.equal(snap.messages[2].embeds[0].title, "Coil docs");
  assert.ok(!/author_id|owner_id|"700111"|"700222"|"700999"/.test(JSON.stringify(snap)), "no user ids in snapshot");
});

test("export-forum supports Chryypt-OS-only mode when receiverUrl is blank", async () => {
  const env = loadPlugin();
  env.settingsValues.receiverUrl = "";
  env.settingsValues.chryyptUrl = "http://localhost:3773";
  await command(env, "export-forum").execute("", makeCtx(env, "555"));

  assert.equal(env.posts.length, 2);
  assert.ok(env.posts.every((p) => p.url === "http://localhost:3773/api/channels/forum-brain/sync"));
  assert.equal(env.storageMap.get("lastChryyptSync:777"), "900");
  assert.equal(env.storageMap.get("lastChryyptSync:888"), "870");
});

test("Chryypt-OS sync honors the off switch and ignores non-loopback hosts", async () => {
  const off = loadPlugin();
  off.settingsValues.receiverUrl = "http://127.0.0.1:8787";
  off.settingsValues.chryyptUrl = "http://127.0.0.1:3773";
  off.settingsValues.syncToChryypt = false;
  await command(off, "export-forum").execute("", makeCtx(off, "555"));
  assert.equal(off.posts.filter((p) => p.url.includes("forum-brain/sync")).length, 0);
  assert.equal(off.posts.filter((p) => p.url.endsWith("/thread")).length, 2);

  const remote = loadPlugin();
  remote.settingsValues.receiverUrl = "http://127.0.0.1:8787";
  remote.settingsValues.chryyptUrl = "https://example.com:3773";
  await command(remote, "export-forum").execute("", makeCtx(remote, "555"));
  assert.equal(remote.posts.filter((p) => p.url.includes("example.com")).length, 0);
  assert.equal(remote.posts.filter((p) => p.url.endsWith("/thread")).length, 2);
});

test("Chryypt-OS sync failure does not abort local receiver export and reports sync failed", async () => {
  const env = loadPlugin();
  env.settingsValues.receiverUrl = "http://127.0.0.1:8787";
  env.settingsValues.chryyptUrl = "http://127.0.0.1:3773";
  const origFetch = env.mockPhoenix.fetch;
  env.mockPhoenix.fetch = async (url, init) => {
    if (url.includes("forum-brain/sync")) throw new Error("connect ECONNREFUSED");
    return origFetch(url, init);
  };
  await command(env, "export-forum").execute("", makeCtx(env, "555"));
  assert.equal(env.posts.filter((p) => p.url.endsWith("/thread")).length, 2);
  assert.ok(env.replies.some((r) => r.includes("Exported 2, skipped 0, failed 0. (Chryypt-OS synced 0, sync failed 2).")));
});

test("dual mode retries failed Chryypt-OS sync without re-posting unchanged local receiver files", async () => {
  const env = loadPlugin();
  env.settingsValues.receiverUrl = "http://127.0.0.1:8787";
  env.settingsValues.chryyptUrl = "http://127.0.0.1:3773";
  env.storageMap.set("lastExport:777", "900");
  env.storageMap.set("lastExport:888", "870");
  env.settingsValues.skipUnchanged = false;
  const origFetch = env.mockPhoenix.fetch;
  let down = true;
  env.mockPhoenix.fetch = async (url, init) => {
    if (down && url.includes("forum-brain/sync")) throw new Error("connect ECONNREFUSED");
    return origFetch(url, init);
  };
  await command(env, "export-forum").execute("", makeCtx(env, "555"));
  assert.equal(env.posts.filter((p) => p.url.endsWith("/thread")).length, 2);
  assert.equal(env.posts.filter((p) => p.url.endsWith("forum-brain/sync")).length, 0);

  down = false;
  env.settingsValues.skipUnchanged = true;
  env.replies.length = 0;
  await command(env, "export-forum").execute("", makeCtx(env, "555"));
  assert.equal(env.posts.filter((p) => p.url.endsWith("/thread")).length, 2, "unchanged local receiver files are not re-posted");
  assert.equal(env.posts.filter((p) => p.url.endsWith("forum-brain/sync")).length, 2, "both threads reach Chryypt-OS");
  assert.ok(env.replies.some((r) => r.includes("Exported 2, skipped 0, failed 0. (Chryypt-OS synced 2).")), env.replies.join(" | "));

  env.replies.length = 0;
  await command(env, "export-forum").execute("", makeCtx(env, "555"));
  assert.ok(env.replies.some((r) => r.includes("Exported 0, skipped 2, failed 0.")), env.replies.join(" | "));
});

test("testChryypt button reports 200 with count, 400 legacy server, unreachable, and invalid URLs", async () => {
  let mode = "ok";
  const env = loadPlugin({
    fetch: async (url, init) => {
      env.posts.push({ url, body: init && init.body });
      if (mode === "ok") return makeRes(200, { ok: true, count: 41 });
      if (mode === "legacy") return makeRes(400, "Bad Request");
      throw new Error("connect ECONNREFUSED");
    },
  });

  env.state.schema.testChryypt.onPress();
  await pollUntil(() => env.toasts.length >= 1, 2000);
  assert.ok(env.toasts[0].includes("Chryypt-OS is up") && env.toasts[0].includes("41 forum threads stored"), env.toasts[0]);
  assert.equal(env.posts[0].body.event, "forum_brain_test");

  mode = "legacy";
  env.state.schema.testChryypt.onPress();
  await pollUntil(() => env.toasts.length >= 2, 2000);
  assert.ok(env.toasts[1].includes("restart/update Chryypt-OS"), env.toasts[1]);

  mode = "down";
  env.state.schema.testChryypt.onPress();
  await pollUntil(() => env.toasts.length >= 3, 2000);
  assert.ok(env.toasts[2].includes("Chryypt-OS not reachable"), env.toasts[2]);

  env.settingsValues.chryyptUrl = "https://example.com:3773";
  env.state.schema.testChryypt.onPress();
  await pollUntil(() => env.toasts.length >= 4, 2000);
  assert.ok(env.toasts[3].includes("not a loopback address"), env.toasts[3]);

  env.state.schema.testReceiver.onPress();
  await pollUntil(() => env.toasts.length >= 5, 2000);
  assert.ok(env.toasts[4].includes("Local receiver URL is blank"), env.toasts[4]);
});

test("single-thread message action reports synced, skipped, and offline clipboard without marking lastChryyptSync", async () => {
  const env = loadPlugin();
  const action = env.actions[0];
  const replies = [];
  action.onPress({ channelId: "777", messageId: "900", currentUserId: "u2", reply: (t) => replies.push(t) });
  await pollUntil(() => replies.length === 1, 2000);
  assert.equal(replies[0], "Synced to Chryypt-OS.");
  assert.ok(env.toasts.some((t) => t.includes('Synced "Fixing the flux capacitor noise" to Chryypt-OS.')));
  assert.equal(env.storageMap.get("lastChryyptSync:777"), "900");

  // Second press skips cleanly and does not say "Exported"
  action.onPress({ channelId: "777", messageId: "900", currentUserId: "u2", reply: (t) => replies.push(t) });
  await pollUntil(() => replies.length === 2, 2000);
  assert.ok(replies[1].includes("Skipped"));
  assert.ok(env.toasts.some((t) => t.includes('Skipped "Fixing the flux capacitor noise"')));

  // Offline fallback copies to clipboard without writing lastChryyptSync
  const offlineEnv = loadPlugin();
  offlineEnv.state.fetchThrows = true;
  const offlineReplies = [];
  offlineEnv.actions[0].onPress({ channelId: "777", messageId: "900", currentUserId: "u2", reply: (t) => offlineReplies.push(t) });
  await pollUntil(() => offlineEnv.copies.length === 1, 2000);
  assert.equal(offlineEnv.storageMap.has("lastChryyptSync:777"), false);
  assert.ok(offlineEnv.toasts.some((t) => t.includes("Chryypt-OS offline")));
});

// -------------------------------------------------- forum discovery & menu regressions

test("forum export uses /threads/search for active and archived threads when /threads and /threads/active are refused", async () => {
  const env = loadLocalPlugin({
    route(pathname, params) {
      if (pathname === "/channels/555/threads") return { __status: 405 };
      if (pathname === "/guilds/99/threads/active") return { __status: 403 };
      if (pathname === "/channels/555/threads/archived/public") return { __status: 405 };
      if (pathname === "/channels/555/threads/search") {
        if (params.get("archived") === "false") {
          return { threads: [T1], has_more: false };
        }
        if (params.get("archived") === "true") {
          return { threads: [T2], has_more: false };
        }
      }
      return undefined;
    },
  });
  await command(env, "export-forum").execute("", makeCtx(env, "555"));
  assert.equal(env.posts.length, 2, "both active and archived threads exported via /threads/search");
  assert.ok(env.posts.some((p) => p.body.path.endsWith("_777.md")));
  assert.ok(env.posts.some((p) => p.body.path.endsWith("_888.md")));
});

test("forum export falls back to phoenix.stores cache when all REST thread-list routes return 405", async () => {
  const env = loadLocalPlugin({
    route(pathname) {
      if (pathname === "/channels/555/threads") return { __status: 405 };
      if (pathname === "/channels/555/threads/search") return { __status: 405 };
      if (pathname === "/guilds/99/threads/active") return { __status: 405 };
      if (pathname === "/channels/555/threads/archived/public") return { __status: 405 };
      return undefined;
    },
    stores: {
      async sql(query) {
        if (query.includes("sqlite_master")) return [{ name: "threads" }];
        return [
          {
            id: "777",
            type: 11,
            name: T1.name,
            parent_id: "555",
            guild_id: "99",
            archived: 0,
            create_timestamp: T1.thread_metadata.create_timestamp,
          },
        ];
      },
    },
  });
  await command(env, "export-forum").execute("", makeCtx(env, "555"));
  assert.equal(env.posts.length, 1, "active thread recovered from local phoenix.stores cache");
  assert.ok(env.posts[0].body.path.endsWith("_777.md"));
});

test("empty /channels/{id}/threads response does not skip fallback discovery", async () => {
  const env = loadLocalPlugin({
    route(pathname, params) {
      if (pathname === "/channels/555/threads") return { threads: [], has_more: false };
      if (pathname === "/channels/555/threads/search" && params.get("archived") === "false") {
        return { threads: [T1], has_more: false };
      }
      if (pathname === "/channels/555/threads/search" && params.get("archived") === "true") {
        return { threads: [], has_more: false };
      }
      return undefined;
    },
  });
  await command(env, "export-forum").execute("", makeCtx(env, "555"));
  assert.equal(env.posts.length, 1);
  assert.ok(env.posts[0].body.path.endsWith("_777.md"));
});

test("bot-opened forum thread attributes thread_author to human requester and separates bot context", async () => {
  const BOT_STARTER = {
    id: "701",
    type: 0,
    author: CARL,
    content: "Ticket #42 opened. Project: https://example.com/proj",
    timestamp: "2026-12-01T09:59:00.000+00:00",
    edited_timestamp: null,
    attachments: [],
    embeds: [{ type: "rich", title: "Ticket Meta", description: "Error code: E_AUTH_401" }],
    reactions: [],
  };
  const env = loadPlugin({
    route(pathname, params) {
      if (pathname === "/channels/555/threads") return { threads: [{ ...T1, owner_id: CARL.id }], has_more: false, members: [] };
      if (pathname === "/channels/777/messages") {
        return params.get("limit") === "1" ? [M3] : [M3, M1, BOT_STARTER];
      }
      return undefined;
    },
  });
  env.settingsValues.receiverUrl = "http://127.0.0.1:8787";
  env.settingsValues.chryyptUrl = "http://127.0.0.1:3773";
  await command(env, "export-forum").execute("", makeCtx(env, "555"));

  const receiverPost = env.posts.find((p) => p.url === "http://127.0.0.1:8787/thread");
  const md = receiverPost.body.content;
  assert.match(md, /^thread_author: "Sika"$/m, "bot starter must never be attributed as thread_author");
  assert.match(md, /by \*\*Sika\*\*\./);
  assert.ok(md.includes("### Bot / Automated Context"));
  assert.ok(md.indexOf("The noise started") < md.indexOf("### Bot / Automated Context"));
  assert.ok(md.indexOf("Ticket #42 opened") > md.indexOf("### Bot / Automated Context"));

  const snap = env.posts.find((p) => p.url === "http://127.0.0.1:3773/api/channels/forum-brain/sync").body;
  assert.deepEqual(
    Array.from(snap.messages, (m) => [m.id, m.author_is_bot, m.role]),
    [
      ["701", true, "bot"],
      ["700", false, "requester"],
      ["900", false, "staff_or_other"],
    ]
  );
  assert.deepEqual(Array.from(snap.bot_messages, (m) => m.id), ["701"]);
  assert.ok(!/author_id|owner_id|"700111"|"700222"|"700999"/.test(JSON.stringify(snap)));
});

test("channel menu action accepts ctx.id when ctx.channelId is absent and unload cleans up UI actions", async () => {
  const env = loadLocalPlugin();
  const replies = [];
  menuAction(env).onPress({ id: "555", reply: (t) => replies.push(t) });
  await pollUntil(() => env.posts.length === 2, 2000);
  env.unload();
  assert.ok(env.removed.includes("menu:Export forum to brain"));
  assert.ok(env.removed.includes("message:Export thread to brain"));
});
