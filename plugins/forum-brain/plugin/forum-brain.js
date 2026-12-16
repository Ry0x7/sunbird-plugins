// @description Export Discord forum threads directly to Chryypt-OS (or optional local Markdown receiver)
// @version 0.1.7
// @author Ry0x7
// @permissions discord http

"use strict";

const PLUGIN_VERSION = "forum-brain 0.1.7";
const LAST_KEY = "lastExport:";
const LAST_CHRYYPT_KEY = "lastChryyptSync:";
const FORUM_TYPES = [15, 16]; // GUILD_FORUM, GUILD_MEDIA
const THREAD_TYPES = [11, 12]; // public thread, private thread
const CHRYYPT_SYNC_PATH = "/api/channels/forum-brain/sync";
const CHRYYPT_SYNC_LIMIT = 50;
const CHRYYPT_SYNC_MAX_BYTES = 900 * 1024;

let ABORT = false;
let RUNNING = false;
const removers = [];

const settings = phoenix.settings.define({
  chryyptUrl: {
    type: "text",
    title: "Chryypt-OS server URL",
    description: "Loopback Chryypt-OS server URL (default http://127.0.0.1:3773). Exported forum threads push directly to /api/channels/forum-brain/sync so Chryypt-OS persists them and trains Freebuff knowledge. Non-loopback hosts are ignored.",
    default: "http://127.0.0.1:3773",
  },
  syncToChryypt: {
    type: "switch",
    title: "Sync exported threads to Chryypt-OS",
    description: "Needs a loopback Chryypt-OS server URL. Pushes a snapshot (last 50 messages, no user IDs or tokens) of each exported forum thread directly to Chryypt-OS. Turn off to stop sending.",
    default: true,
  },
  receiverUrl: {
    type: "text",
    title: "Receiver URL (optional)",
    description: "Optional local brain-receiver.mjs URL (e.g. http://127.0.0.1:8787) if you also want Markdown files written to disk. Leave blank to export directly to Chryypt-OS.",
    default: "",
  },
  includeBots: {
    type: "switch",
    title: "Include bot messages",
    description: "Off skips messages authored by bots and webhooks. Threads whose messages are all bots are still exported with a note.",
    default: true,
  },
  includeReactions: {
    type: "switch",
    title: "Include reactions",
    description: "Adds a compact reactions line under messages that have any.",
    default: true,
  },
  skipUnchanged: {
    type: "switch",
    title: "Skip unchanged threads",
    description: "In bulk exports, skips threads with no new messages since the last export. Re-exporting a thread after changing other settings needs this off once.",
    default: true,
  },
  requestDelayMs: {
    type: "number",
    title: "Delay between API calls (ms)",
    description: "Throttles bulk exports to stay well under Discord rate limits.",
    default: 150,
  },
  testChryypt: {
    type: "button",
    title: "Test Chryypt-OS",
    onPress() {
      runBackground(testChryypt);
    },
  },
  testReceiver: {
    type: "button",
    title: "Test receiver",
    onPress() {
      runBackground(testReceiver);
    },
  },
  layout: {
    type: "notice",
    title: "Output",
  },
});

// ---------------------------------------------------------------- helpers

// Some Sunbird builds have no phoenix.log member; calling it at load time
// killed the install ("not a function", line in the startup log call).
// Route every log line through this guard instead.
function plog(msg) {
  const logger = phoenix.log;
  if (typeof logger === "function") logger(msg);
  else if (logger && typeof logger.info === "function") logger.info(msg);
  else if (typeof console !== "undefined" && typeof console.log === "function") console.log(msg);
}

function toast(msg) {
  if (phoenix.ui && typeof phoenix.ui.toast === "function") phoenix.ui.toast(msg);
}

function contextChannelId(ctx) {
  return String((ctx && (ctx.channelId || ctx.id)) || "");
}

function runBackground(fn) {
  Promise.resolve()
    .then(fn)
    .catch((err) => {
      const msg = (err && err.message) || String(err);
      plog("forum-brain error: " + msg);
      toast("Forum export failed: " + msg);
    });
}

function sleepMs(ms) {
  // Some builds lack phoenix.sleep; pacing is best-effort, never fatal.
  if (typeof phoenix.sleep === "function") return phoenix.sleep(ms);
  return Promise.resolve();
}

function pace() {
  const ms = Math.max(50, Math.min(2000, Math.round(settings.requestDelayMs)));
  return sleepMs(ms);
}

async function safeJson(res) {
  // res.json() may be missing, throw sync, or return a plain value
  // instead of a promise depending on the build. Normalize all of it.
  if (!res || typeof res.json !== "function") return null;
  try {
    const value = res.json();
    return value && typeof value.then === "function" ? await value : value;
  } catch (err) {
    return null;
  }
}

class ApiError extends Error {
  constructor(status, path) {
    super("Discord API " + status + " on " + path);
    this.status = status;
    this.path = path;
  }
}

async function apiGet(path, opts) {
  const tolerate = (opts && opts.tolerate) || [];
  let rateLimited = 0;
  for (;;) {
    if (ABORT) throw new Error("export aborted");
    let res;
    try {
      res = await phoenix.discord.get(path);
    } catch (err) {
      throw new Error("discord.get " + path + ": " + ((err && err.message) || err));
    }
    if (!res) throw new Error("discord.get " + path + ": empty response");
    if (res.status === 429) {
      rateLimited += 1;
      if (rateLimited > 5) throw new ApiError(429, path);
      let waitMs = 1000;
      const body = await safeJson(res);
      if (body && typeof body.retry_after === "number") {
        waitMs = Math.min(60000, Math.max(100, body.retry_after * 1000 + 100));
      }
      plog("rate limited on " + path + ", waiting " + waitMs + " ms");
      await sleepMs(waitMs);
      continue;
    }
    if (res.status >= 200 && res.status < 300) {
      await pace();
      return safeJson(res);
    }
    if (tolerate.indexOf(res.status) !== -1) {
      await pace();
      return null;
    }
    throw new ApiError(res.status, path);
  }
}

function slug(name, max) {
  const limit = max || 60;
  const s = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .replace(/-+$/, "")
    .slice(0, limit)
    .replace(/-+$/, "");
  return s;
}

function yamlString(value) {
  const clean = String(value || "").replace(/[\r\n\t]+/g, " ").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return '"' + clean + '"';
}

function fmtSize(bytes) {
  if (typeof bytes !== "number" || bytes < 0) return "?";
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + " MB";
  if (bytes >= 1024) return (bytes / 1024).toFixed(1) + " KB";
  return bytes + " B";
}

function displayName(author) {
  const name = (author && (author.global_name || author.username)) || "unknown";
  return author && author.bot ? name + " (bot)" : name;
}

function hydrateContent(content, authors, channels, roles) {
  return String(content || "")
    .replace(/<@!?(\d+)>/g, (whole, id) => (authors.has(id) ? "@" + authors.get(id) : whole))
    .replace(/<#(\d+)>/g, (whole, id) => (channels.has(id) ? "#" + channels.get(id) : whole))
    .replace(/<@&(\d+)>/g, (whole, id) => (roles.has(id) ? "@" + roles.get(id) : whole));
}

// ---------------------------------------------------------------- markdown

function isBotMessage(m) {
  return Boolean((m && m.author && m.author.bot) || (m && m.webhook_id));
}

function resolveRequesterId(messages, threadOwnerId) {
  const humans = messages.filter((m) => !isBotMessage(m));
  const owner = String(threadOwnerId || "");
  if (owner && humans.some((m) => m.author && String(m.author.id || "") === owner)) return owner;
  const firstHuman = humans.find((m) => m.author && m.author.id);
  return firstHuman ? String(firstHuman.author.id) : "";
}

function messageRole(m, requesterId) {
  if (isBotMessage(m)) return "bot";
  const authorId = String((m && m.author && m.author.id) || "");
  if (requesterId && authorId === requesterId) return "requester";
  return "staff_or_other";
}

function formatMarkdownMessage(m, msgAuthors, authors, channels, roles) {
  const block = [];
  block.push("**" + displayName(m.author) + "** · " + m.timestamp + (m.edited_timestamp ? " · edited" : ""));
  if (m.type === 19 && m.message_reference && m.message_reference.message_id) {
    const refId = m.message_reference.message_id;
    const refName = msgAuthors.get(refId);
    block.push("> reply to " + (refName ? "@" + refName : "message " + refId));
  }
  const content = hydrateContent(m.content, authors, channels, roles);
  if (content) block.push(content);
  for (const a of m.attachments || []) {
    block.push(
      "- attachment: " + a.filename + " · " + (a.content_type || "file") + " · " +
        fmtSize(a.size) + " · " + a.url
    );
  }
  for (const e of m.embeds || []) {
    const head = (e.title ? e.title : "") + (e.url ? " · " + e.url : "");
    block.push("- embed: " + (head || e.type || "embed") + (e.description ? "\n  " + e.description : ""));
  }
  if (settings.includeReactions && m.reactions && m.reactions.length > 0) {
    const parts = [];
    for (const r of m.reactions) {
      const emoji = r.emoji || {};
      const label = emoji.id ? ":" + (emoji.name || "emoji") + ":" : emoji.name || "?";
      parts.push(label + " ×" + r.count);
    }
    block.push("*reactions: " + parts.join(" · ") + "*");
  }
  return block.join("\n\n");
}

function buildThreadDoc(input) {
  const guild = input.guild;
  const channel = input.channel;
  const thread = input.thread;
  const messages = input.messages; // chronological
  const authors = input.authors; // Map id -> display name
  const channels = input.channels; // Map id -> channel name
  const roles = input.roles; // Map id -> role name

  const rendered = [];
  const msgAuthors = new Map(); // message id -> display name, for reply chains
  for (const m of messages) {
    msgAuthors.set(m.id, displayName(m.author));
    if (isBotMessage(m) && !settings.includeBots) continue;
    const hasContent = m.content && String(m.content).trim() !== "";
    const hasAttachments = m.attachments && m.attachments.length > 0;
    const hasEmbeds = m.embeds && m.embeds.length > 0;
    if (!hasContent && !hasAttachments && !hasEmbeds) continue; // system messages
    rendered.push(m);
  }

  const participants = [];
  for (const m of rendered) {
    const name = displayName(m.author);
    if (participants.indexOf(name) === -1) participants.push(name);
  }

  const humanMessages = rendered.filter((m) => !isBotMessage(m));
  const botMessages = rendered.filter((m) => isBotMessage(m));
  const requesterId = resolveRequesterId(rendered, thread.owner_id);
  const requesterMsg =
    humanMessages.find((m) => m.author && String(m.author.id || "") === requesterId) ||
    humanMessages[0] ||
    null;

  const first = rendered[0];
  const last = rendered[rendered.length - 1];
  const meta = thread.thread_metadata || {};
  const tagMap = {};
  for (const tag of channel.available_tags || []) tagMap[tag.id] = tag.name;
  const tags = (thread.applied_tags || []).map((id) => tagMap[id]).filter(Boolean);

  const createdIso = meta.create_timestamp || first?.timestamp || "";
  const lastIso = last ? last.timestamp : createdIso;
  const date = createdIso ? createdIso.slice(0, 10) : "";
  const title = String(thread.name || "untitled thread");
  const requesterName = requesterMsg ? displayName(requesterMsg.author) : "";

  const lines = [];
  lines.push("---");
  lines.push("title: " + yamlString(title));
  lines.push('source: "discord-forum"');
  lines.push("guild: " + yamlString(guild.name));
  lines.push("channel: " + yamlString(channel.name));
  lines.push("channel_type: " + (channel.type === 16 ? '"media"' : '"forum"'));
  lines.push("thread_id: " + yamlString(thread.id));
  lines.push("thread_author: " + yamlString(requesterName));
  lines.push("created: " + yamlString(createdIso));
  lines.push("last_message: " + yamlString(lastIso));
  lines.push("archived: " + (meta.archived ? "true" : "false"));
  lines.push("message_count: " + rendered.length);
  lines.push("participants: [" + participants.map(yamlString).join(", ") + "]");
  lines.push("tags: [" + tags.map(yamlString).join(", ") + "]");
  lines.push("exported_at: " + yamlString(new Date().toISOString()));
  lines.push("exported_by: " + yamlString(PLUGIN_VERSION));
  lines.push("---");
  lines.push("");
  lines.push("# " + title);
  lines.push("");
  lines.push(
    "> Forum post in **" + guild.name + " #" + channel.name + "** by **" +
      (requesterName || "unknown") + "**. " + rendered.length + " messages."
  );
  lines.push("");

  for (const m of humanMessages) {
    lines.push(formatMarkdownMessage(m, msgAuthors, authors, channels, roles));
    lines.push("");
  }

  if (humanMessages.length === 0 && botMessages.length > 0) {
    lines.push("*No human messages were found in this thread.*");
    lines.push("");
  }

  if (botMessages.length > 0) {
    lines.push("### Bot / Automated Context");
    lines.push("");
    for (const m of botMessages) {
      lines.push(formatMarkdownMessage(m, msgAuthors, authors, channels, roles));
      lines.push("");
    }
  }

  if (rendered.length === 0) {
    const allBots = messages.length > 0;
    lines.push(
      allBots
        ? "*All messages in this thread were authored by bots and were excluded by the include-bots setting.*"
        : "*No readable messages were found in this thread.*"
    );
    lines.push("");
  }

  const filename =
    (date ? date + "_" : "") + (slug(thread.name) || "thread") + "_" + thread.id + ".md";
  const relPath = (slug(guild.name) || guild.id) + "/" + (slug(channel.name) || channel.id) + "/" + filename;

  return {
    path: relPath,
    markdown: lines.join("\n"),
    snapshot: buildChryyptSnapshot(input, rendered, {
      title: title,
      meta: meta,
      tags: tags,
      createdIso: createdIso,
      lastIso: lastIso,
      requesterId: requesterId,
    }),
    meta: {
      guild_id: guild.id,
      channel_id: channel.id,
      thread_id: thread.id,
      thread: thread.name,
      messages: rendered.length,
    },
  };
}

function buildChryyptSnapshot(input, rendered, info) {
  const guild = input.guild;
  const channel = input.channel;
  const thread = input.thread;
  const messages = rendered.slice(-CHRYYPT_SYNC_LIMIT).map((m) => ({
    id: String(m.id || ""),
    author: displayName(m.author),
    author_is_bot: isBotMessage(m),
    role: messageRole(m, info.requesterId),
    is_owner: false,
    timestamp: String(m.timestamp || ""),
    content: hydrateContent(m.content, input.authors, input.channels, input.roles),
    attachments: (m.attachments || []).slice(0, 10).map((a) => ({
      filename: String((a && a.filename) || ""),
      content_type: String((a && a.content_type) || ""),
      url: String((a && a.url) || ""),
    })),
    embeds: (m.embeds || []).slice(0, 5).map((e) => ({
      title: String((e && e.title) || ""),
      description: String((e && e.description) || ""),
    })),
  }));
  const payload = {
    event: "forum_thread_snapshot",
    plugin: "forum-brain",
    version: PLUGIN_VERSION,
    thread: {
      id: String(thread.id),
      name: info.title,
      url: guild && guild.id ? "https://discord.com/channels/" + guild.id + "/" + thread.id : "",
      archived: info.meta.archived === true,
      tags: info.tags,
      applied_tag_ids: Array.isArray(thread.applied_tags) ? thread.applied_tags.map(String) : [],
      created_at: String(info.createdIso || ""),
      last_activity: String(info.lastIso || ""),
    },
    channel: {
      id: String(channel.id),
      name: String(channel.name || channel.id),
      type: channel.type === 16 ? "media" : "forum",
    },
    guild: {
      id: String((guild && guild.id) || ""),
      name: String((guild && guild.name) || ""),
    },
    messages: messages,
    bot_messages: messages.filter((m) => m.author_is_bot),
    timestamp: new Date().toISOString(),
  };
  while (messages.length > 1 && JSON.stringify(payload).length > CHRYYPT_SYNC_MAX_BYTES) {
    messages.shift();
    payload.bot_messages = messages.filter((m) => m.author_is_bot);
  }
  return payload;
}

// ---------------------------------------------------------------- delivery

function receiverUrl() {
  return String(settings.receiverUrl || "").trim().replace(/\/+$/, "");
}

function getChryyptSyncUrl() {
  if (settings.syncToChryypt === false) return "";
  const raw = String(settings.chryyptUrl || "").trim();
  const origin = raw && /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?=[\/?#]|$)/i.exec(raw);
  return origin ? origin[0] + CHRYYPT_SYNC_PATH : "";
}

async function syncToChryyptServer(snapshot, syncUrl) {
  if (typeof phoenix.fetch !== "function") {
    throw new ReceiverError("Chryypt-OS unreachable: phoenix.fetch unavailable on this build");
  }
  let res;
  try {
    res = await phoenix.fetch(syncUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: snapshot,
    });
  } catch (err) {
    throw new ReceiverError("Chryypt-OS unreachable: " + ((err && err.message) || err));
  }
  if (res && res.status >= 200 && res.status < 300) return true;
  throw new ReceiverError("Chryypt-OS answered " + (res ? res.status : "unknown"));
}

async function testChryypt() {
  const syncUrl = getChryyptSyncUrl();
  if (!syncUrl) {
    toast("Chryypt-OS sync is off or URL is not a loopback address.");
    return;
  }
  if (typeof phoenix.fetch !== "function") {
    toast("phoenix.fetch unavailable on this build");
    return;
  }
  let res;
  try {
    res = await phoenix.fetch(syncUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: {
        event: "forum_brain_test",
        plugin: "forum-brain",
        version: PLUGIN_VERSION,
      },
    });
  } catch (err) {
    toast("Chryypt-OS not reachable at " + syncUrl + ".");
    return;
  }
  const body = await safeJson(res);
  if (res && res.status >= 200 && res.status < 300 && body && body.ok) {
    toast(
      "Chryypt-OS is up at " +
        syncUrl +
        (typeof body.count === "number" ? " (" + body.count + " forum threads stored)" : "") +
        "."
    );
  } else if (res && res.status === 400) {
    toast(
      "Chryypt-OS is reachable at " +
        syncUrl +
        " (restart/update Chryypt-OS for persistence & test support)."
    );
  } else {
    toast(
      "Chryypt-OS returned HTTP " +
        (res ? res.status : "unknown") +
        " at " +
        syncUrl +
        "."
    );
  }
}

class ReceiverError extends Error {
  constructor(message) {
    super(message);
    this.isReceiver = true;
  }
}

async function deliverDoc(doc) {
  if (typeof phoenix.fetch !== "function") {
    throw new ReceiverError("receiver unreachable: phoenix.fetch unavailable on this build");
  }
  let res;
  try {
    res = await phoenix.fetch(receiverUrl() + "/thread", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: { path: doc.path, content: doc.markdown, meta: doc.meta },
    });
  } catch (err) {
    throw new ReceiverError("receiver unreachable: " + ((err && err.message) || err));
  }
  if (res.status >= 200 && res.status < 300) return "receiver";
  throw new ReceiverError("receiver answered " + res.status);
}

async function testReceiver() {
  const url = receiverUrl();
  if (!url) {
    toast("Local receiver URL is blank (using Chryypt-OS direct sync).");
    return;
  }
  if (typeof phoenix.fetch !== "function") {
    toast("phoenix.fetch unavailable on this build");
    return;
  }
  let res;
  try {
    res = await phoenix.fetch(url + "/health");
  } catch (err) {
    toast("Receiver not reachable at " + url);
    return;
  }
  const body = await safeJson(res);
  if (res.status >= 200 && res.status < 300 && body && body.ok) {
    toast("Receiver is up at " + url);
  } else {
    toast("Receiver not reachable at " + url);
  }
}

// ---------------------------------------------------------------- discord data

const roleCache = new Map(); // guildId -> Map roleId -> name

async function getRoles(guildId) {
  if (roleCache.has(guildId)) return roleCache.get(guildId);
  const list = await apiGet("/guilds/" + guildId + "/roles", { tolerate: [403] });
  const map = new Map();
  for (const r of list || []) map.set(r.id, r.name);
  roleCache.set(guildId, map);
  return map;
}

async function listGuilds() {
  const out = [];
  let after = "";
  for (let i = 0; i < 50; i++) {
    const batch = await apiGet("/users/@me/guilds?limit=200" + (after ? "&after=" + after : ""));
    if (!Array.isArray(batch) || batch.length === 0) break;
    out.push.apply(out, batch);
    if (batch.length < 200) break;
    after = batch[batch.length - 1].id;
  }
  return out;
}

async function listGuildChannels(guildId) {
  const list = await apiGet("/guilds/" + guildId + "/channels", { tolerate: [403] });
  return Array.isArray(list) ? list : [];
}

async function fetchMessages(threadId) {
  const out = [];
  let before = "";
  for (let i = 0; i < 500; i++) {
    const batch = await apiGet(
      "/channels/" + threadId + "/messages?limit=100" + (before ? "&before=" + before : ""),
      { tolerate: [403] }
    );
    if (!Array.isArray(batch) || batch.length === 0) break;
    out.push.apply(out, batch);
    if (batch.length < 100) break;
    before = batch[batch.length - 1].id;
  }
  const newestId = out.length > 0 ? out[0].id : null;
  out.reverse(); // chronological
  return { messages: out, newestId: newestId };
}

async function newestMessageId(threadId) {
  const batch = await apiGet("/channels/" + threadId + "/messages?limit=1", { tolerate: [403] });
  return Array.isArray(batch) && batch.length > 0 ? batch[0].id : null;
}

async function listThreadsViaSearch(channelId, archived) {
  const threads = [];
  let offset = 0;
  for (let i = 0; i < 100; i++) {
    const body = await apiGet(
      "/channels/" +
        channelId +
        "/threads/search?archived=" +
        (archived ? "true" : "false") +
        "&sort_by=last_message_time&sort_order=desc&limit=25&offset=" +
        offset,
      { tolerate: [400, 403, 404, 405] }
    );
    if (!body) return i === 0 ? null : threads;
    const batch = Array.isArray(body.threads) ? body.threads : [];
    if (batch.length === 0) break;
    threads.push.apply(threads, batch);
    if (body.has_more === false) break;
    if (batch.length < 25 && body.has_more !== true) break;
    offset += batch.length;
  }
  return threads;
}

function threadFromCacheRow(row) {
  if (!row || row.id === undefined || row.id === null || row.id === "") return null;
  const type = row.type;
  if (type !== undefined && type !== null && THREAD_TYPES.indexOf(Number(type)) === -1) return null;
  const parent =
    row.parent_id !== undefined ? row.parent_id
    : row.parentId !== undefined ? row.parentId
    : row.parent !== undefined ? row.parent
    : row.channel_id !== undefined ? row.channel_id
    : row.channelId;
  return {
    id: String(row.id),
    type: type !== undefined && type !== null ? Number(type) : 11,
    name: String(row.name || "untitled thread"),
    parent_id: parent !== undefined && parent !== null ? String(parent) : "",
    guild_id:
      row.guild_id !== undefined ? String(row.guild_id)
      : row.guildId !== undefined ? String(row.guildId)
      : "",
    thread_metadata: {
      archived: Boolean(row.archived),
      create_timestamp: row.create_timestamp || row.created_at || row.createdAt || "",
      archive_timestamp: row.archive_timestamp || "",
    },
  };
}

async function listCachedThreads(channelId) {
  const stores = phoenix.stores;
  if (!stores || typeof stores.sql !== "function") return [];
  let tables;
  try {
    tables = await stores.sql(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND (lower(name) LIKE ? OR lower(name) LIKE ?)",
      "%thread%",
      "%channel%"
    );
  } catch (err) {
    return [];
  }
  if (!Array.isArray(tables)) return [];
  const names = [];
  for (const entry of tables) {
    const name = entry && entry.name;
    if (typeof name === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) names.push(name);
  }
  names.sort((a, b) => {
    const at = a.toLowerCase().indexOf("thread") !== -1 ? 0 : 1;
    const bt = b.toLowerCase().indexOf("thread") !== -1 ? 0 : 1;
    return at - bt;
  });
  for (const table of names) {
    let rows;
    try {
      rows = await stores.sql("SELECT * FROM " + table + " LIMIT 500");
    } catch (err) {
      continue;
    }
    if (!Array.isArray(rows)) continue;
    const matched = [];
    for (const row of rows) {
      const thread = threadFromCacheRow(row);
      if (thread && thread.parent_id === String(channelId)) matched.push(thread);
    }
    if (matched.length > 0) return matched;
  }
  return [];
}

async function listForumThreads(channel) {
  const seen = new Map();
  const add = (list, overwrite) => {
    for (const t of list || []) {
      if (!t || !t.id) continue;
      const id = String(t.id);
      if (overwrite || !seen.has(id)) seen.set(id, t);
    }
  };

  const primary = await tryListThreadsEndpoint(channel.id);
  if (primary && primary.length > 0) {
    add(primary, true);
    add(await listCachedThreads(channel.id), false);
    return Array.from(seen.values());
  }

  const searchActive = await listThreadsViaSearch(channel.id, false);
  const searchArchived = await listThreadsViaSearch(channel.id, true);
  if (searchActive) add(searchActive, true);
  if (searchArchived) add(searchArchived, true);

  if (!searchActive) {
    const active = await apiGet("/guilds/" + channel.guild_id + "/threads/active", {
      tolerate: [403, 404, 405],
    });
    for (const t of (active && active.threads) || []) {
      if (String(t.parent_id) === String(channel.id)) add([t], true);
    }
  }
  if (!searchArchived) {
    let before = "";
    for (let i = 0; i < 100; i++) {
      const body = await apiGet(
        "/channels/" +
          channel.id +
          "/threads/archived/public?limit=100" +
          (before ? "&before=" + encodeURIComponent(before) : ""),
        { tolerate: [403, 404, 405] }
      );
      const batch = (body && body.threads) || [];
      if (batch.length === 0) break;
      add(batch, true);
      if (!body.has_more) break;
      const meta = batch[batch.length - 1].thread_metadata || {};
      before = meta.archive_timestamp || "";
      if (!before) break;
    }
  }

  add(await listCachedThreads(channel.id), false);
  return Array.from(seen.values());
}

async function tryListThreadsEndpoint(channelId) {
  const threads = [];
  let before = "";
  for (let i = 0; i < 100; i++) {
    let body;
    try {
      body = await apiGet(
        "/channels/" + channelId + "/threads?limit=100" + (before ? "&before=" + before : ""),
        { tolerate: [403, 404, 405] }
      );
    } catch (err) {
      return null;
    }
    if (!body) return null;
    const batch = Array.isArray(body) ? body : body.threads || [];
    if (!Array.isArray(batch) || batch.length === 0) break;
    threads.push.apply(threads, batch);
    if (body.has_more === false) break;
    if (batch.length < 100 && body.has_more !== true) break;
    before = batch[batch.length - 1].id;
  }
  return threads;
}



// ---------------------------------------------------------------- export core

function authorMapFrom(messages) {
  const map = new Map();
  for (const m of messages) {
    if (m.author && !map.has(m.author.id)) map.set(m.author.id, displayName(m.author));
  }
  return map;
}

async function exportThread(ctx) {
  // ctx: { guild, channel, thread, stats, allowClipboard }
  const guild = ctx.guild;
  const channel = ctx.channel;
  const thread = ctx.thread;
  const stats = ctx.stats;

  const hasReceiver = receiverUrl() !== "";
  const syncUrl = getChryyptSyncUrl();
  if (!hasReceiver && !syncUrl) {
    throw new ReceiverError(
      "no export destination configured (set Chryypt-OS server URL or Receiver URL)"
    );
  }

  const newest = await newestMessageId(thread.id);
  const needLocal =
    hasReceiver &&
    (!settings.skipUnchanged || !newest || phoenix.storage.get(LAST_KEY + thread.id) !== newest);
  const needChryypt =
    Boolean(syncUrl) &&
    (!settings.skipUnchanged ||
      !newest ||
      phoenix.storage.get(LAST_CHRYYPT_KEY + thread.id) !== newest);

  if (!needLocal && !needChryypt) {
    stats.skipped += 1;
    return;
  }

  const fetched = await fetchMessages(thread.id);
  const channels = ctx.channelNames || new Map();
  const doc = buildThreadDoc({
    guild: guild,
    channel: channel,
    thread: thread,
    messages: fetched.messages,
    authors: authorMapFrom(fetched.messages),
    channels: channels,
    roles: await getRoles(guild.id),
  });

  const marker = fetched.newestId || newest || thread.id;
  let localDone = false;
  let chryyptDone = false;
  let clipboardUsed = false;

  if (needLocal) {
    try {
      await deliverDoc(doc);
      phoenix.storage.set(LAST_KEY + thread.id, marker);
      localDone = true;
    } catch (err) {
      if (ctx.allowClipboard && !needChryypt) {
        phoenix.ui.copy(doc.markdown);
        toast("Receiver offline. Copied \"" + thread.name + "\" to the clipboard.");
        phoenix.storage.set(LAST_KEY + thread.id, marker);
        clipboardUsed = true;
      } else {
        throw err;
      }
    }
  }

  if (needChryypt) {
    try {
      await syncToChryyptServer(doc.snapshot, syncUrl);
      phoenix.storage.set(LAST_CHRYYPT_KEY + thread.id, marker);
      stats.synced += 1;
      chryyptDone = true;
    } catch (err) {
      if (hasReceiver) {
        // "" matches no message id, so a failed Chryypt-OS sync is retried on the next run.
        phoenix.storage.set(LAST_CHRYYPT_KEY + thread.id, "");
        stats.syncFailed += 1;
        plog("Chryypt-OS sync failed for " + thread.id + ": " + ((err && err.message) || err));
      } else if (ctx.allowClipboard) {
        phoenix.ui.copy(doc.markdown);
        toast("Chryypt-OS offline. Copied \"" + thread.name + "\" to the clipboard.");
        clipboardUsed = true;
      } else {
        throw err;
      }
    }
  }

  if (clipboardUsed) {
    stats.clipboard += 1;
  }
  if (localDone || chryyptDone || clipboardUsed) {
    stats.exported += 1;
    plog("exported " + doc.path);
  }
}

async function exportForumChannel(guild, channel, channelNames, stats, progress) {
  const threads = await listForumThreads(channel);
  for (const thread of threads) {
    if (ABORT) break;
    try {
      await exportThread({
        guild: guild,
        channel: channel,
        thread: thread,
        stats: stats,
        allowClipboard: false,
        channelNames: channelNames,
      });
    } catch (err) {
      if (err && err.isReceiver) throw err; // stop the run; nothing else can be delivered
      stats.failed += 1;
      stats.errors.push(thread.name + ": " + ((err && err.message) || err));
    }
    if (progress) progress(threads.length);
  }
  return threads.length;
}

async function exportGuild(guild, stats, toastProgress) {
  const channels = await listGuildChannels(guild.id);
  const channelNames = new Map();
  for (const c of channels) channelNames.set(c.id, c.name);
  const forums = channels.filter((c) => FORUM_TYPES.indexOf(c.type) !== -1);
  for (const channel of forums) {
    if (ABORT) break;
    if (toastProgress) phoenix.ui.toast(guild.name + ": #" + channel.name);
    try {
      await exportForumChannel(guild, channel, channelNames, stats, null);
    } catch (err) {
      if (err && err.isReceiver) throw err;
      stats.failed += 1;
      stats.errors.push("#" + channel.name + ": " + ((err && err.message) || err));
    }
  }
  return forums.length;
}

// ---------------------------------------------------------------- run control

function newStats() {
  return { exported: 0, skipped: 0, failed: 0, synced: 0, syncFailed: 0, clipboard: 0, errors: [] };
}

async function acquireRun() {
  if (RUNNING) {
    phoenix.ui.toast("An export is already running.");
    return false;
  }
  ABORT = false;
  RUNNING = true;
  return true;
}

function releaseRun() {
  RUNNING = false;
}

function statsLine(stats) {
  let line =
    "Exported " + stats.exported + ", skipped " + stats.skipped + ", failed " + stats.failed + ".";
  if (stats.synced > 0 || stats.syncFailed > 0) {
    line +=
      " (Chryypt-OS synced " +
      stats.synced +
      (stats.syncFailed > 0 ? ", sync failed " + stats.syncFailed : "") +
      ").";
  }
  return line;
}

function stoppedMessage(err, stats) {
  const msg = (err && err.message) || String(err);
  const hint =
    msg.indexOf("Chryypt-OS") !== -1
      ? " Start Chryypt-OS and run again; already-exported threads are skipped."
      : msg.indexOf("no export destination") !== -1
        ? " Set Chryypt-OS server URL or Receiver URL in plugin settings."
        : " Start the receiver and run again; already-exported threads are skipped.";
  return "Stopped: " + msg + ". " + statsLine(stats) + hint;
}

async function resolveChannelContext(channelId) {
  // Returns { channel } where channel is the forum channel to export,
  // or { error } explaining why not.
  const ch = await apiGet("/channels/" + channelId);
  if (!ch) return { error: "Could not read that channel (empty response)." };
  if (THREAD_TYPES.indexOf(ch.type) !== -1 && ch.parent_id) {
    const parent = await apiGet("/channels/" + ch.parent_id);
    if (!parent || FORUM_TYPES.indexOf(parent.type) === -1) {
      return { error: "This thread does not live in a forum channel." };
    }
    return { channel: parent };
  }
  if (FORUM_TYPES.indexOf(ch.type) === -1) {
    return { error: "Open a forum or media channel first." };
  }
  return { channel: ch };
}

async function resolveThreadContext(channelId) {
  // Returns { guild, channel, thread } for a forum thread channel id.
  const thread = await apiGet("/channels/" + channelId);
  if (!thread) return { error: "Could not read that channel (empty response)." };
  if (THREAD_TYPES.indexOf(thread.type) === -1) {
    return { error: "This message is not in a thread." };
  }
  const parent = await apiGet("/channels/" + thread.parent_id);
  if (!parent || FORUM_TYPES.indexOf(parent.type) === -1) {
    return { error: "This thread does not live in a forum channel." };
  }
  const guild = await apiGet("/guilds/" + thread.guild_id);
  return { guild: guild, channel: parent, thread: thread };
}

// ---------------------------------------------------------------- commands

phoenix.commands.register({
  name: "export-forum",
  description: "Export every thread in this forum channel as Markdown to the brain receiver",
  async execute(args, ctx) {
    if (!(await acquireRun())) return;
    try {
      const channelId = contextChannelId(ctx);
      if (!channelId) {
        ctx.reply("Open a forum channel first.");
        return;
      }
      const resolved = await resolveChannelContext(channelId);
      if (resolved.error) {
        ctx.reply(resolved.error);
        return;
      }
      const channel = resolved.channel;
      const guild = await apiGet("/guilds/" + channel.guild_id);
      const channels = await listGuildChannels(guild.id);
      const channelNames = new Map();
      for (const c of channels) channelNames.set(c.id, c.name);
      const stats = newStats();
      ctx.reply("Exporting every thread in #" + channel.name + "...");
      try {
        const total = await exportForumChannel(guild, channel, channelNames, stats, null);
        ctx.reply("#" + channel.name + ": " + total + " threads. " + statsLine(stats));
      } catch (err) {
        if (err && err.isReceiver) {
          ctx.reply(stoppedMessage(err, stats));
          return;
        }
        throw err;
      }
      if (stats.errors.length > 0) {
        ctx.reply("Problems:\n- " + stats.errors.slice(0, 10).join("\n- "));
      }
    } finally {
      releaseRun();
    }
  },
});

phoenix.commands.register({
  name: "export-guild",
  description: "Export every forum channel in this guild as Markdown to the brain receiver",
  async execute(args, ctx) {
    if (!(await acquireRun())) return;
    try {
      const channelId = contextChannelId(ctx);
      if (!channelId) {
        ctx.reply("Open a channel in the guild first.");
        return;
      }
      const current = await apiGet("/channels/" + channelId);
      if (!current || !current.guild_id) {
        ctx.reply("Could not read that channel.");
        return;
      }
      const guild = await apiGet("/guilds/" + current.guild_id);
      const stats = newStats();
      ctx.reply("Exporting every forum channel in " + guild.name + "...");
      try {
        const forums = await exportGuild(guild, stats, true);
        ctx.reply(guild.name + ": " + forums + " forum channel(s). " + statsLine(stats));
      } catch (err) {
        if (err && err.isReceiver) {
          ctx.reply(stoppedMessage(err, stats));
          return;
        }
        throw err;
      }
      if (stats.errors.length > 0) {
        ctx.reply("Problems:\n- " + stats.errors.slice(0, 10).join("\n- "));
      }
    } finally {
      releaseRun();
    }
  },
});

phoenix.commands.register({
  name: "export-all",
  description: "Export every forum channel in every guild as Markdown to the brain receiver",
  async execute(args, ctx) {
    if (!(await acquireRun())) return;
    try {
      const guilds = await listGuilds();
      const stats = newStats();
      ctx.reply("Brain backfill starting: " + guilds.length + " guild(s).");
      let stopped = null;
      for (const guild of guilds) {
        if (ABORT) break;
        phoenix.ui.toast(guild.name + ": scanning forums");
        try {
          await exportGuild(guild, stats, true);
        } catch (err) {
          if (err && err.isReceiver) {
            stopped =
              err.message && err.message.indexOf("Chryypt-OS") !== -1
                ? "Chryypt-OS unreachable"
                : err.message && err.message.indexOf("no export destination") !== -1
                  ? "no export destination configured"
                  : "receiver unreachable";
            break;
          }
          stats.failed += 1;
          stats.errors.push(guild.name + ": " + ((err && err.message) || err));
        }
      }
      const summary =
        (stopped ? "Backfill stopped: " + stopped + ". " : "Backfill finished. ") + statsLine(stats);
      ctx.reply ? ctx.reply(summary) : phoenix.ui.toast(summary);
      try {
        phoenix.ui.notify({ title: "Forum brain export", body: summary });
      } catch (err) {
        // notifications are optional
      }
    } finally {
      releaseRun();
    }
  },
});

// ---------------------------------------------------------------- message action

if (phoenix.ui && typeof phoenix.ui.addMessageAction === "function") {
  removers.push(
    phoenix.ui.addMessageAction({
      label: "Export thread to brain",
      onPress(ctx) {
        runBackground(async () => {
          if (!(await acquireRun())) return;
          try {
            const channelId = contextChannelId(ctx);
            if (!channelId) {
              toast("Open the thread first.");
              return;
            }
            const resolved = await resolveThreadContext(channelId);
            if (resolved.error) {
              toast(resolved.error);
              return;
            }
            toast("Exporting \"" + resolved.thread.name + "\"...");
            const stats = newStats();
            const channels = await listGuildChannels(resolved.guild.id);
            const channelNames = new Map();
            for (const c of channels) channelNames.set(c.id, c.name);
            await exportThread({
              guild: resolved.guild,
              channel: resolved.channel,
              thread: resolved.thread,
              stats: stats,
              allowClipboard: true,
              channelNames: channelNames,
            });
            const hasLocal = receiverUrl() !== "";
            if (stats.skipped > 0) {
              toast("Skipped \"" + resolved.thread.name + "\" (unchanged).");
              if (ctx && typeof ctx.reply === "function") {
                ctx.reply("Skipped \"" + resolved.thread.name + "\" (no new messages).");
              }
            } else if (stats.clipboard > 0) {
              if (ctx && typeof ctx.reply === "function") {
                ctx.reply("Copied \"" + resolved.thread.name + "\" to the clipboard.");
              }
            } else if (stats.synced > 0 && !hasLocal) {
              toast("Synced \"" + resolved.thread.name + "\" to Chryypt-OS.");
              if (ctx && typeof ctx.reply === "function") ctx.reply("Synced to Chryypt-OS.");
            } else if (stats.synced > 0) {
              toast("Exported \"" + resolved.thread.name + "\" (Chryypt-OS synced).");
              if (ctx && typeof ctx.reply === "function") {
                ctx.reply("Saved to the brain receiver and synced to Chryypt-OS.");
              }
            } else if (stats.syncFailed > 0) {
              toast("Saved \"" + resolved.thread.name + "\" to receiver (Chryypt-OS sync failed).");
              if (ctx && typeof ctx.reply === "function") {
                ctx.reply("Saved to the brain receiver (Chryypt-OS sync failed).");
              }
            } else {
              toast("Exported \"" + resolved.thread.name + "\".");
              if (ctx && typeof ctx.reply === "function") ctx.reply("Saved to the brain receiver.");
            }
          } finally {
            releaseRun();
          }
        });
      },
    })
  );
}

// ---------------------------------------------------------------- channel menu

// Forum channels have no message composer, so slash commands cannot run
// from the forum view itself. This channel menu entry is the primary way
// to export a forum: right-click the forum (or a thread inside it, which
// resolves to the parent forum) and pick "Export forum to brain". The
// entry validates the target on press and explains when it is not a forum.
if (phoenix.ui && typeof phoenix.ui.addMenuAction === "function") {
  removers.push(
    phoenix.ui.addMenuAction({
      target: "channel",
      label: "Export forum to brain",
      onPress(ctx) {
        runBackground(async () => {
          if (!(await acquireRun())) return;
          try {
            const say = (text) => {
              if (ctx && typeof ctx.reply === "function") ctx.reply(text);
              else toast(text);
            };
            const channelId = contextChannelId(ctx);
            if (!channelId) {
              say("Right-click a forum channel first.");
              return;
            }
            const resolved = await resolveChannelContext(channelId);
            if (resolved.error) {
              say(resolved.error);
              return;
            }
            const channel = resolved.channel;
            const guild = await apiGet("/guilds/" + channel.guild_id);
            const channels = await listGuildChannels(guild.id);
            const channelNames = new Map();
            for (const c of channels) channelNames.set(c.id, c.name);
            const stats = newStats();
            say("Exporting every thread in #" + channel.name + "...");
            try {
              const total = await exportForumChannel(guild, channel, channelNames, stats, null);
              say("#" + channel.name + ": " + total + " threads. " + statsLine(stats));
            } catch (err) {
              if (err && err.isReceiver) {
                say(stoppedMessage(err, stats));
                return;
              }
              throw err;
            }
            if (stats.errors.length > 0) {
              say("Problems:\n- " + stats.errors.slice(0, 10).join("\n- "));
            }
          } finally {
            releaseRun();
          }
        });
      },
    })
  );
}

// ---------------------------------------------------------------- lifecycle

if (typeof phoenix.onUnload === "function") {
  phoenix.onUnload(() => {
    ABORT = true;
    RUNNING = false;
    for (const remove of removers) {
      try {
        if (typeof remove === "function") remove();
      } catch (err) {
        // One bad remover must not block the rest.
      }
    }
  });
}

plog("forum-brain 0.1.7 loaded");
