// @description Extract channel messages and full embeds (such as changelogs) to a local webhook, on demand or live
// @version 0.1.0
// @author Ry0x7
// @permissions discord gateway http

"use strict";

const VERSION = "0.1.0";
const SENT_KEY = "channelExtractor:sent:v1";
const MAX_TRACKED = 1000;
const EXTRACT_LIMIT = 100;
const BATCH_SIZE = 10;
const SEND_GAP_MS = 1000;

const settings = phoenix.settings.define({
  watchedChannels: {
    type: "text",
    multiline: true,
    title: "Watched channel IDs",
    description: "Channel IDs whose new and edited messages are sent automatically, separated by commas or new lines. Leave empty for manual extraction only.",
    default: "",
  },
  webhookUrl: {
    type: "text",
    title: "Webhook URL",
    description: "HTTP/HTTPS endpoint (e.g. a local Chryypt-OS sync endpoint) that receives a JSON POST per batch of messages.",
    default: "",
  },
});

const channelMetaCache = new Map();
const sentState = loadSentState();
const removers = [];
let sendChain = Promise.resolve();
let lastPostAt = 0;
let unloaded = false;

// ---------------------------------------------------------------- helpers

function plog(message) {
  const logger = phoenix.log;
  if (typeof logger === "function") logger(message);
  else if (logger && typeof logger.info === "function") logger.info(message);
  else if (typeof console !== "undefined" && typeof console.log === "function") console.log(message);
}

function toast(message) {
  if (phoenix.ui && typeof phoenix.ui.toast === "function") phoenix.ui.toast(message);
}

function runBackground(fn) {
  Promise.resolve()
    .then(fn)
    .catch((err) => {
      plog("channel-extractor error: " + ((err && err.message) || String(err)));
    });
}

function sleepMs(ms) {
  if (typeof phoenix.sleep === "function") return phoenix.sleep(ms);
  return Promise.resolve();
}

async function safeJson(res) {
  if (!res || typeof res.json !== "function") return null;
  try {
    const value = res.json();
    return value && typeof value.then === "function" ? await value : value;
  } catch (err) {
    return null;
  }
}

function capMap(map, limit) {
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function loadSentState() {
  const map = new Map();
  if (!phoenix.storage || typeof phoenix.storage.get !== "function") return map;
  let raw = null;
  try {
    raw = phoenix.storage.get(SENT_KEY);
  } catch (err) {
    raw = null;
  }
  if (!raw || typeof raw !== "object") return map;
  for (const id of Object.keys(raw)) map.set(id, String(raw[id]));
  return map;
}

function saveSentState() {
  if (!phoenix.storage || typeof phoenix.storage.set !== "function") return;
  const out = {};
  sentState.forEach((value, key) => {
    out[key] = value;
  });
  try {
    phoenix.storage.set(SENT_KEY, out);
  } catch (err) {
    plog("channel-extractor save sent state failed: " + ((err && err.message) || err));
  }
}

function parseChannelIds(raw) {
  const tokens = String(raw || "")
    .split(/[\s,;]+/)
    .map((token) => token.trim().replace(/^<#(\d+)>$/, "$1"))
    .filter(Boolean);
  return Array.from(new Set(tokens));
}

function isWatchedId(id) {
  return Boolean(id) && parseChannelIds(settings.watchedChannels).indexOf(String(id)) !== -1;
}

function displayName(user) {
  if (!user || typeof user !== "object") return "";
  const name = user.global_name || user.username || "";
  if (!name) return "";
  return user.bot ? name + " (bot)" : String(name);
}

function normalizeWebhookUrl(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  if (!/^https?:\/\/\S+$/i.test(trimmed)) return null;
  return trimmed;
}

// ---------------------------------------------------------------- discord API

async function apiGet(path) {
  if (!phoenix.discord || typeof phoenix.discord.get !== "function") return null;
  let retries = 0;
  for (;;) {
    let res;
    try {
      res = await phoenix.discord.get(path);
    } catch (err) {
      return null;
    }
    if (!res) return null;
    if (res.status === 429 && retries < 3) {
      retries += 1;
      let waitMs = 1000;
      const body = await safeJson(res);
      if (body && typeof body.retry_after === "number") {
        waitMs = Math.min(30000, Math.max(100, Math.floor(body.retry_after * 1000) + 100));
      }
      await sleepMs(waitMs);
      continue;
    }
    if (res.status >= 200 && res.status < 300) return await safeJson(res);
    return null;
  }
}

async function getChannelMeta(channelId) {
  const id = String(channelId);
  let meta = channelMetaCache.get(id);
  if (meta) return meta;
  const channel = await apiGet("/channels/" + id);
  meta = { name: String((channel && channel.name) || id), guildId: String((channel && channel.guild_id) || ""), guildName: "" };
  if (meta.guildId) {
    const guild = await apiGet("/guilds/" + meta.guildId);
    if (guild && guild.name) meta.guildName = String(guild.name);
  }
  if (channel && channel.id) {
    channelMetaCache.set(id, meta);
    capMap(channelMetaCache, MAX_TRACKED);
  }
  return meta;
}

// ---------------------------------------------------------------- formatting

function formatEmbed(emb) {
  const e = emb || {};
  const fields = Array.isArray(e.fields) ? e.fields : [];
  return {
    title: String(e.title || ""),
    description: String(e.description || ""),
    url: String(e.url || ""),
    timestamp: String(e.timestamp || ""),
    color: typeof e.color === "number" ? e.color : null,
    author: e.author ? { name: String(e.author.name || ""), url: String(e.author.url || "") } : null,
    fields: fields.map((f) => ({
      name: String((f && f.name) || ""),
      value: String((f && f.value) || ""),
      inline: Boolean(f && f.inline),
    })),
    footer: e.footer ? String(e.footer.text || "") : "",
    image: String((e.image && e.image.url) || ""),
    thumbnail: String((e.thumbnail && e.thumbnail.url) || ""),
  };
}

function formatMessage(msg, guildId) {
  const author = (msg && msg.author) || {};
  const attachments = Array.isArray(msg && msg.attachments) ? msg.attachments : [];
  const embeds = Array.isArray(msg && msg.embeds) ? msg.embeds : [];
  return {
    id: String((msg && msg.id) || ""),
    url: "https://discord.com/channels/" + (guildId || "@me") + "/" + String((msg && msg.channel_id) || "") + "/" + String((msg && msg.id) || ""),
    author: {
      id: String(author.id || ""),
      name: displayName(author) || (author.id ? "user " + author.id : "unknown"),
      is_bot: Boolean(author.bot || (msg && msg.webhook_id)),
    },
    timestamp: String((msg && msg.timestamp) || ""),
    edited_timestamp: String((msg && msg.edited_timestamp) || ""),
    content: String((msg && msg.content) || ""),
    embeds: embeds.map(formatEmbed),
    attachments: attachments.map((att) => ({
      filename: String((att && att.filename) || ""),
      content_type: String((att && att.content_type) || ""),
      size: Number((att && att.size) || 0),
      url: String((att && att.url) || ""),
    })),
  };
}

// Small non-cryptographic hash: enough to tell whether an edited message changed.
function fingerprint(formatted) {
  const text = JSON.stringify(formatted);
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  return hash.toString(36) + ":" + text.length;
}

// ---------------------------------------------------------------- delivery

async function postJson(url, payload) {
  if (typeof phoenix.fetch !== "function") {
    plog("channel-extractor webhook skipped: phoenix.fetch unavailable");
    return false;
  }
  try {
    const res = await phoenix.fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: payload,
    });
    const status = res && typeof res.status === "number" ? res.status : 0;
    if (status >= 200 && status < 300) return true;
    plog("channel-extractor webhook returned HTTP " + (status || "unknown"));
    return false;
  } catch (err) {
    plog("channel-extractor webhook failed: " + ((err && err.message) || err));
    return false;
  }
}

// Sends only messages that are new or edited since the last successful send, in
// ordered batches at most one per SEND_GAP_MS. Deliveries are serialized so a message
// and its follow-up edit event never race past the dedupe check.
function deliver(channelId, rawMessages, event) {
  const run = sendChain.then(async () => {
    const url = normalizeWebhookUrl(settings.webhookUrl);
    if (!url) {
      if (url === null) plog("channel-extractor ignored invalid webhook URL (must start with http:// or https://)");
      return { ok: false, sent: 0, skipped: 0 };
    }
    const meta = await getChannelMeta(channelId);
    const fresh = [];
    for (const raw of rawMessages) {
      const formatted = formatMessage(Object.assign({ channel_id: channelId }, raw), meta.guildId);
      if (!formatted.id) continue;
      const print = fingerprint(formatted);
      if (sentState.get(formatted.id) !== print) fresh.push({ formatted, print });
    }
    const skipped = rawMessages.length - fresh.length;
    let sent = 0;
    for (let i = 0; i < fresh.length; i += BATCH_SIZE) {
      if (unloaded) return { ok: false, sent, skipped };
      const batch = fresh.slice(i, i + BATCH_SIZE);
      const wait = lastPostAt + SEND_GAP_MS - Date.now();
      if (wait > 0) await sleepMs(wait);
      lastPostAt = Date.now();
      const ok = await postJson(url, {
        event: event,
        plugin: "channel-extractor",
        version: VERSION,
        channel: { id: String(channelId), name: meta.name },
        guild: { id: meta.guildId, name: meta.guildName },
        messages: batch.map((entry) => entry.formatted),
        timestamp: new Date().toISOString(),
      });
      if (!ok) return { ok: false, sent, skipped };
      for (const entry of batch) sentState.set(entry.formatted.id, entry.print);
      capMap(sentState, MAX_TRACKED);
      saveSentState();
      sent += batch.length;
    }
    return { ok: true, sent, skipped };
  });
  sendChain = run.catch(() => {});
  return run;
}

async function extractChannel(channelId, replyFn) {
  const say = replyFn || toast;
  if (!channelId) {
    say("Select or right-click a channel first.");
    return;
  }
  const url = normalizeWebhookUrl(settings.webhookUrl);
  if (url === "") {
    say("Set a Webhook URL first.");
    return;
  }
  if (url === null) {
    say("Webhook URL must start with http:// or https://");
    return;
  }
  const raw = await apiGet("/channels/" + channelId + "/messages?limit=" + EXTRACT_LIMIT);
  if (unloaded) return;
  if (!Array.isArray(raw)) {
    say("Could not read messages from that channel.");
    return;
  }
  const result = await deliver(String(channelId), raw.slice().reverse(), "channel_extract");
  if (unloaded) return;
  const meta = await getChannelMeta(channelId);
  say(
    result.ok
      ? "Extracted " + result.sent + " message(s) from #" + meta.name + " (" + result.skipped + " already sent)."
      : "Extract failed after " + result.sent + " message(s). Check webhook URL and receiver logs."
  );
}

// ---------------------------------------------------------------- gateway events

function onChannelMessage(payload) {
  if (unloaded || !payload || typeof payload !== "object") return;
  const root = payload.d && typeof payload.d === "object" ? payload.d : payload;
  const channelId = String(root.channel_id || "");
  // Partial updates (no author) cannot be extracted; the full message arrives on create.
  if (!root.id || !root.author || !isWatchedId(channelId)) return;
  runBackground(() => deliver(channelId, [root], "channel_message"));
}

if (phoenix.gateway && typeof phoenix.on === "function") {
  if (phoenix.gateway.messageCreate) phoenix.on(phoenix.gateway.messageCreate, onChannelMessage);
  // Embeds are often attached by an edit shortly after creation.
  if (phoenix.gateway.messageUpdate) phoenix.on(phoenix.gateway.messageUpdate, onChannelMessage);
}

// ---------------------------------------------------------------- UI triggers

if (phoenix.ui && typeof phoenix.ui.addMenuAction === "function") {
  removers.push(
    phoenix.ui.addMenuAction({
      target: "channel",
      label: "Extract channel messages",
      visible: (ctx) => Boolean(ctx && (ctx.channelId || ctx.id)),
      onPress: (ctx) => {
        const id = (ctx && (ctx.channelId || ctx.id)) || "";
        runBackground(() => extractChannel(id, null));
      },
    })
  );
}

if (phoenix.commands && typeof phoenix.commands.register === "function") {
  phoenix.commands.register({
    name: "extract-channel",
    description: "Send the current channel's recent messages and full embeds to the configured webhook",
    async execute(args, ctx) {
      const reply = ctx && typeof ctx.reply === "function" ? (text) => ctx.reply(text) : toast;
      await extractChannel(ctx && ctx.channelId, reply);
    },
  });
}

// ---------------------------------------------------------------- lifecycle

if (typeof phoenix.onUnload === "function") {
  phoenix.onUnload(() => {
    unloaded = true;
    for (const remove of removers) {
      try {
        if (typeof remove === "function") remove();
      } catch (err) {
        // One bad remover must not block the rest.
      }
    }
    channelMetaCache.clear();
    sentState.clear();
  });
}

plog("channel-extractor " + VERSION + " loaded");
