// @description Watch channels and forums for new or reopened threads with click-to-jump notifications and optional webhook alerts
// @version 0.1.6
// @author Ry0x7
// @permissions discord gateway http

"use strict";

const VERSION = "0.1.6";
const STORE_KEY = "threadWatcher:channels:v1";
const WATCHED_KEY = "threadWatcher:watchedIds:v1";
const ASSIST_WEBHOOK_KEY = "threadWatcher:assistWebhookUrl:v1";
const ASSIST_TARGET_CHANNEL_KEY = "threadWatcher:assistTargetChannelId:v1";
const ASSIST_MENTION_USER_KEY = "threadWatcher:assistMentionUserId:v1";
const THREAD_TYPES = [11, 12];
const MAX_TRACKED = 500;
const STALE_CREATE_MS = 5 * 60 * 1000;
const RECENT_UNARCHIVE_MS = 2 * 60 * 1000;
const POLL_INTERVAL_MS = 15 * 1000;
const ASSIST_SCRAPE_LIMIT = 50;
const SYNC_PATH = "/api/channels/thread-watcher/sync";
const SYNC_LIMIT = 50;
const SYNC_DEBOUNCE_MS = 3 * 1000;
const SYNC_REFRESH_MS = 5 * 60 * 1000;
const SYNC_RESEND_MS = 30 * 60 * 1000;
const SYNC_MAX_BYTES = 900 * 1024;
const JOINED_RECHECK_MS = 30 * 60 * 1000;
const NOT_JOINED_RECHECK_MS = 10 * 60 * 1000;
const MAX_JOIN_CHECKS = 25;

const settings = phoenix.settings.define({
  watchedChannels: {
    type: "text",
    multiline: true,
    title: "Watched channel IDs",
    description: "Channel or forum IDs to watch, separated by commas or new lines. You can also right-click a channel or run /watch-channel.",
    default: "",
  },
  keywordFilters: {
    type: "text",
    title: "Keyword filters (optional)",
    description: "Comma-separated keywords (case-insensitive) matched against the thread title and starter text. Leave empty to match all.",
    default: "",
  },
  tagFilters: {
    type: "text",
    title: "Forum tag filters (optional)",
    description: "Comma-separated forum tag names or IDs (case-insensitive). Leave empty to match all.",
    default: "",
  },
  notifyUnarchived: {
    type: "switch",
    title: "Notify on reopened threads",
    description: "Also alert when an archived thread in a watched channel is unarchived.",
    default: true,
  },
  desktopNotify: {
    type: "switch",
    title: "Desktop / in-app notification",
    description: "Show a clickable notification banner that jumps straight to the thread.",
    default: true,
  },
  showToast: {
    type: "switch",
    title: "Show toast",
    description: "Also show a brief Sunbird toast when a watched thread matches.",
    default: true,
  },
  notifySound: {
    type: "switch",
    title: "Notification sound",
    description: "Play a notification sound when supported by your Sunbird build.",
    default: false,
  },
  webhookUrl: {
    type: "text",
    title: "Webhook URL (optional)",
    description: "Optional HTTP/HTTPS endpoint (e.g. Chryypt-OS local webhook) that receives a JSON POST for each matched thread.",
    default: "",
  },
  assistWebhookUrl: {
    type: "text",
    title: "AI assist webhook URL",
    description: "Optional local webhook (e.g. Chryypt-OS) for Thread Assist via right-click, /assist-thread, or optional auto-assist on reply.",
    default: "",
  },
  syncThreads: {
    type: "switch",
    title: "Sync joined threads to Chryypt-OS",
    description: "Needs the AI assist webhook URL on a loopback host. Sends the last 50 messages of threads you have joined under watched channels to the local server so your agent can read them. Turn off to stop sending.",
    default: true,
  },
  autoAssistOnReply: {
    type: "switch",
    title: "Auto-assist on reply",
    description: "Automatically trigger Thread Assist whenever you reply in a thread under a watched channel.",
    default: false,
  },
  assistMentionMe: {
    type: "switch",
    title: "Mention me on Thread Assist",
    description: "Include a <@userId> ping on every Thread Assist reply (both DMs and target channels), auto-detected from your Discord session.",
    default: true,
  },
  assistMentionUserId: {
    type: "text",
    title: "AI assist mention user ID (optional)",
    description: "Optional Discord user ID (or <@id>) to mention instead of your auto-detected Discord session ID.",
    default: "",
  },
  assistDirectMessage: {
    type: "switch",
    title: "DM me on Thread Assist",
    description: "Deliver Thread Assist replies directly to your DMs instead of the configured target channel.",
    default: true,
  },
  assistTargetChannelId: {
    type: "text",
    title: "AI assist target channel ID (optional)",
    description: "Optional Discord channel ID to receive AI assist drafts when DM me on Thread Assist is turned off.",
    default: "",
  },
  testWebhook: {
    type: "button",
    title: "Test webhook",
    onPress() {
      runBackground(sendTestWebhook);
    },
  },
});

const channelMetaCache = loadChannelCache();
const parentOfThread = new Map();
const userCache = new Map();
const seenCreated = new Set();
const seenAssistMessages = new Set();
const threadArchivedState = new Map();
const lastUnarchiveStamp = new Map();
const baselinedChannels = new Set();
const joinState = new Map();
const syncState = new Map();
const syncQueued = new Set();
const removers = [];
let unloaded = false;
let pollingActive = false;
let currentUserId = "";
let currentUserPromise = null;
let lastSyncRefresh = 0;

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
      plog("thread-watcher error: " + ((err && err.message) || String(err)));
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

function capSet(set, limit) {
  while (set.size > limit) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
}

function loadChannelCache() {
  const map = new Map();
  if (!phoenix.storage || typeof phoenix.storage.get !== "function") return map;
  let raw = null;
  try {
    raw = phoenix.storage.get(STORE_KEY);
  } catch (err) {
    raw = null;
  }
  if (!raw || typeof raw !== "object") return map;
  for (const id of Object.keys(raw)) {
    const entry = raw[id];
    if (!entry || typeof entry !== "object") continue;
    map.set(id, {
      name: String(entry.name || id),
      guildId: String(entry.guildId || ""),
      guildName: String(entry.guildName || ""),
      tags: entry.tags && typeof entry.tags === "object" ? entry.tags : {},
      tagsLoaded: Boolean(entry.tagsLoaded),
    });
  }
  return map;
}

function saveChannelCache() {
  if (!phoenix.storage || typeof phoenix.storage.set !== "function") return;
  const out = {};
  channelMetaCache.forEach((value, key) => {
    out[key] = value;
  });
  try {
    phoenix.storage.set(STORE_KEY, out);
  } catch (err) {
    plog("thread-watcher save cache failed: " + ((err && err.message) || err));
  }
}

function parseChannelIds(raw) {
  const tokens = String(raw || "")
    .split(/[\s,;]+/)
    .map((token) => token.trim().replace(/^<#(\d+)>$/, "$1"))
    .filter(Boolean);
  const out = [];
  const seen = new Set();
  for (const id of tokens) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function parseFilterTerms(raw) {
  return String(raw || "")
    .split(/[,\n]+/)
    .map((term) => term.trim().toLowerCase())
    .filter(Boolean);
}

let storedWatchedIds = loadStoredWatchedIds();

function loadStoredWatchedIds() {
  if (!phoenix.storage || typeof phoenix.storage.get !== "function") return [];
  try {
    const raw = phoenix.storage.get(WATCHED_KEY);
    return Array.isArray(raw) ? raw.map((id) => String(id)).filter(Boolean) : [];
  } catch (err) {
    return [];
  }
}

function saveStoredWatchedIds(ids) {
  storedWatchedIds = ids.slice();
  if (!phoenix.storage || typeof phoenix.storage.set !== "function") return;
  try {
    phoenix.storage.set(WATCHED_KEY, storedWatchedIds);
  } catch (err) {
    plog("thread-watcher save watched IDs failed: " + ((err && err.message) || err));
  }
}

function getAllWatchedIds() {
  const combined = new Set(storedWatchedIds);
  for (const id of parseChannelIds(settings.watchedChannels)) {
    combined.add(id);
  }
  return Array.from(combined);
}

function watchedChannelSet() {
  return new Set(getAllWatchedIds());
}

function setWatchedChannelIds(ids) {
  saveStoredWatchedIds(ids);
  try {
    settings.watchedChannels = ids.join(", ");
  } catch (err) {
    // Sunbird settings proxies may be read-only; phoenix.storage holds the canonical list.
  }
}

function isWatchedId(id) {
  return Boolean(id) && watchedChannelSet().has(String(id));
}

function contextWatchedId(ctx) {
  const id = String((ctx && (ctx.channelId || ctx.id)) || "");
  if (id && isWatchedId(id)) return id;
  const parent = parentOfThread.get(id);
  if (parent && isWatchedId(parent)) return parent;
  return null;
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

function getAssistWebhookUrl() {
  const fromSetting = String(settings.assistWebhookUrl || "").trim();
  if (fromSetting) return normalizeWebhookUrl(fromSetting);
  if (phoenix.storage && typeof phoenix.storage.get === "function") {
    try {
      const stored = phoenix.storage.get(ASSIST_WEBHOOK_KEY);
      if (typeof stored === "string" && stored.trim()) return normalizeWebhookUrl(stored);
    } catch (err) {
      // Ignore storage read errors.
    }
  }
  return "";
}

function getAssistTargetChannelId() {
  const fromSetting = String(settings.assistTargetChannelId || "").trim();
  if (fromSetting) return fromSetting.replace(/^<#(\d+)>$/, "$1");
  if (phoenix.storage && typeof phoenix.storage.get === "function") {
    try {
      const stored = phoenix.storage.get(ASSIST_TARGET_CHANNEL_KEY);
      if (typeof stored === "string" && stored.trim()) {
        return stored.trim().replace(/^<#(\d+)>$/, "$1");
      }
    } catch (err) {
      // Ignore storage read errors.
    }
  }
  return "";
}

function parseDiscordUserId(raw) {
  const trimmed = (raw == null ? "" : String(raw)).trim();
  if (!trimmed) return "";
  const stripped = trimmed.replace(/^<@!?(\d+)>$/, "$1");
  return /^\d+$/.test(stripped) ? stripped : null;
}

function getAssistMentionUserOverride() {
  const fromSetting = parseDiscordUserId(settings.assistMentionUserId);
  if (fromSetting) return fromSetting;
  if (fromSetting === null) {
    plog("thread-watcher ignored invalid assistMentionUserId (expected numeric Discord user ID or <@id>)");
  }
  if (phoenix.storage && typeof phoenix.storage.get === "function") {
    try {
      const stored = phoenix.storage.get(ASSIST_MENTION_USER_KEY);
      if (typeof stored === "string" || typeof stored === "number") {
        const fromStorage = parseDiscordUserId(stored);
        if (fromStorage) return fromStorage;
        if (fromStorage === null) {
          plog("thread-watcher ignored invalid stored assistMentionUserId");
        }
      }
    } catch (err) {
      // Ignore storage read errors.
    }
  }
  return "";
}

function resolveAssistMentionUserId(meId) {
  const override = getAssistMentionUserOverride();
  if (override) return override;
  const auto = (meId == null ? "" : String(meId)).trim();
  if (auto && !/[\s<>]/.test(auto)) return auto;
  return "";
}

async function resolveCurrentUserId() {
  if (currentUserId) return currentUserId;
  if (phoenix.user && phoenix.user.id) {
    currentUserId = String(phoenix.user.id);
    return currentUserId;
  }
  if (!currentUserPromise) {
    currentUserPromise = apiGet("/users/@me", [401, 403])
      .then((me) => {
        if (me && me.id) currentUserId = String(me.id);
        return currentUserId;
      })
      .finally(() => {
        currentUserPromise = null;
      });
  }
  return await currentUserPromise;
}

// ---------------------------------------------------------------- discord API

async function apiGet(path, tolerated) {
  if (!phoenix.discord || typeof phoenix.discord.get !== "function") return null;
  const allowed = tolerated || [];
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
    if (allowed.indexOf(res.status) !== -1) return null;
    return null;
  }
}

function extractTagsMap(channel) {
  const tags = {};
  for (const tag of (channel && channel.available_tags) || []) {
    if (tag && tag.id && tag.name) tags[String(tag.id)] = String(tag.name);
  }
  return tags;
}

async function resolveParentChannel(channelId) {
  const ch = await apiGet("/channels/" + channelId, [403, 404]);
  if (!ch || !ch.id) return null;
  if (THREAD_TYPES.indexOf(ch.type) !== -1 && ch.parent_id) {
    parentOfThread.set(String(ch.id), String(ch.parent_id));
    const parent = await apiGet("/channels/" + ch.parent_id, [403, 404]);
    if (parent && parent.id) return parent;
  }
  return ch;
}

async function getChannelMeta(channelId, needTags, fallbackGuildId) {
  const id = String(channelId);
  let meta = channelMetaCache.get(id);
  if (!meta || (needTags && !meta.tagsLoaded)) {
    const channel = await apiGet("/channels/" + id, [403, 404]);
    if (channel && channel.id) {
      meta = {
        name: String(channel.name || (meta && meta.name) || id),
        guildId: String(channel.guild_id || (meta && meta.guildId) || fallbackGuildId || ""),
        guildName: (meta && meta.guildName) || "",
        tags: extractTagsMap(channel),
        tagsLoaded: true,
      };
      channelMetaCache.set(id, meta);
      saveChannelCache();
    } else if (!meta) {
      meta = { name: id, guildId: String(fallbackGuildId || ""), guildName: "", tags: {}, tagsLoaded: false };
    }
  }
  const guildId = meta.guildId || String(fallbackGuildId || "");
  if (guildId && !meta.guildName) {
    const guild = await apiGet("/guilds/" + guildId, [403, 404]);
    if (guild && guild.name) {
      meta.guildId = guildId;
      meta.guildName = String(guild.name);
      channelMetaCache.set(id, meta);
      saveChannelCache();
    }
  }
  return meta;
}

async function resolveAuthorName(inlineAuthor, ownerId) {
  const direct = displayName(inlineAuthor);
  if (direct) {
    if (inlineAuthor && inlineAuthor.id) {
      userCache.set(String(inlineAuthor.id), direct);
      capMap(userCache, MAX_TRACKED);
    }
    return direct;
  }
  if (!ownerId) return "unknown";
  if (userCache.has(ownerId)) return userCache.get(ownerId);
  const user = await apiGet("/users/" + ownerId, [403, 404]);
  const resolved = displayName(user);
  if (resolved) {
    userCache.set(ownerId, resolved);
    capMap(userCache, MAX_TRACKED);
    return resolved;
  }
  return "user " + ownerId;
}

// ---------------------------------------------------------------- watch actions

async function setChannelWatched(channelId, shouldWatch, replyFn) {
  const say = replyFn || toast;
  if (!channelId) {
    say("Select or right-click a channel first.");
    return;
  }
  const channel = await resolveParentChannel(channelId);
  const targetId = channel ? String(channel.id) : String(channelId);
  const targetName = channel && channel.name ? String(channel.name) : targetId;

  if (channel && channel.id) {
    const existing = channelMetaCache.get(targetId);
    let guildName = (existing && existing.guildName) || "";
    if (channel.guild_id && !guildName) {
      const guild = await apiGet("/guilds/" + channel.guild_id, [403, 404]);
      if (guild && guild.name) guildName = String(guild.name);
    }
    channelMetaCache.set(targetId, {
      name: targetName,
      guildId: String(channel.guild_id || (existing && existing.guildId) || ""),
      guildName: guildName,
      tags: extractTagsMap(channel),
      tagsLoaded: true,
    });
    saveChannelCache();
  }

  const ids = getAllWatchedIds();
  const already = ids.indexOf(targetId) !== -1;

  if (shouldWatch === null) shouldWatch = !already;

  if (shouldWatch) {
    if (already) {
      say("Already watching #" + targetName + " for threads.");
      return;
    }
    ids.push(targetId);
    setWatchedChannelIds(ids);
    say("Watching #" + targetName + " for new threads.");
    runBackground(() => pollChannelThreads(targetId, true));
  } else {
    if (!already) {
      say("Not watching #" + targetName + ".");
      return;
    }
    baselinedChannels.delete(targetId);
    setWatchedChannelIds(ids.filter((entry) => entry !== targetId));
    say("Stopped watching #" + targetName + ".");
  }
}

// ---------------------------------------------------------------- filtering

function matchesKeywords(title, starterText, keywords) {
  if (keywords.length === 0) return true;
  const haystack = (String(title || "") + " " + String(starterText || "")).toLowerCase();
  return keywords.some((kw) => haystack.indexOf(kw) !== -1);
}

function matchesTags(appliedTagIds, resolvedTagNames, tagFilters) {
  if (tagFilters.length === 0) return true;
  const candidates = [];
  for (const id of appliedTagIds) candidates.push(String(id).toLowerCase());
  for (const name of resolvedTagNames) candidates.push(String(name).toLowerCase());
  return tagFilters.some((filter) => candidates.indexOf(filter) !== -1);
}

// ---------------------------------------------------------------- notifications & webhook

function threadDeepLink(guildId, threadId) {
  if (!threadId) return "";
  return "discord://discord.com/channels/" + (guildId || "@me") + "/" + threadId;
}

function threadWebUrl(guildId, threadId) {
  if (!threadId) return "";
  return "https://discord.com/channels/" + (guildId || "@me") + "/" + threadId;
}

function openThread(guildId, threadId) {
  const url = threadDeepLink(guildId, threadId);
  if (!url) return;
  if (phoenix.ui && typeof phoenix.ui.openUrl === "function") {
    try {
      phoenix.ui.openUrl(url);
      return;
    } catch (err) {
      // Fall through to copying the link.
    }
  }
  if (phoenix.ui && typeof phoenix.ui.copy === "function") {
    phoenix.ui.copy(url);
    toast("Copied thread link: " + url);
  }
}

function playNotificationSound() {
  // shortcut: Sunbird's phoenix.d.ts does not expose a built-in sound API yet;
  // upgrade to the native call once Phoenix exposes audio playback to plugins.
  try {
    if (phoenix.ui && typeof phoenix.ui.playSound === "function") {
      phoenix.ui.playSound("message1");
    } else if (phoenix.audio && typeof phoenix.audio.play === "function") {
      phoenix.audio.play("message1");
    }
  } catch (err) {
    // Sound playback is best-effort.
  }
}

async function postJson(url, payload) {
  if (typeof phoenix.fetch !== "function") {
    plog("thread-watcher webhook skipped: phoenix.fetch unavailable");
    return { ok: false, status: 0, body: null };
  }
  try {
    const res = await phoenix.fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: payload,
    });
    const status = res && typeof res.status === "number" ? res.status : 0;
    const body = await safeJson(res);
    if (status >= 200 && status < 300) {
      return { ok: true, status: status, body: body };
    }
    plog("thread-watcher webhook returned HTTP " + (status || "unknown"));
    return { ok: false, status: status, body: body };
  } catch (err) {
    plog("thread-watcher webhook failed: " + ((err && err.message) || err));
    return { ok: false, status: 0, body: null };
  }
}

async function postWebhook(url, payload) {
  const res = await postJson(url, payload);
  return res.ok;
}

async function sendTestWebhook() {
  const url = normalizeWebhookUrl(settings.webhookUrl);
  if (url === "") {
    toast("Set a Webhook URL first.");
    return;
  }
  if (url === null) {
    toast("Webhook URL must start with http:// or https://");
    return;
  }
  const ok = await postWebhook(url, {
    event: "thread_watcher_test",
    plugin: "thread-watcher",
    version: VERSION,
    watched_channels: parseChannelIds(settings.watchedChannels),
    timestamp: new Date().toISOString(),
  });
  toast(ok ? "Webhook test succeeded." : "Webhook test failed. Check URL and receiver logs.");
}

// ---------------------------------------------------------------- gateway events

function normalizeThreadPayload(payload) {
  if (!payload || typeof payload !== "object") return null;
  const root = payload.d && typeof payload.d === "object" ? payload.d : payload;
  const ch =
    root.channel && typeof root.channel === "object"
      ? root.channel
      : root.thread && typeof root.thread === "object"
        ? root.thread
        : root;
  const id = String(ch.id || root.id || "");
  const parentId = String(ch.parent_id || root.parent_id || root.channel_id || root.channelId || "");
  if (!id || !parentId) return null;
  const meta = ch.thread_metadata || root.thread_metadata || {};
  const appliedRaw = Array.isArray(ch.applied_tags)
    ? ch.applied_tags
    : Array.isArray(root.applied_tags)
      ? root.applied_tags
      : [];
  const message = root.message && typeof root.message === "object" ? root.message : null;
  const inlineAuthor = root.author || root.owner || (message && message.author) || null;
  return {
    id: id,
    parentId: parentId,
    type: typeof ch.type === "number" ? ch.type : typeof root.type === "number" ? root.type : 11,
    guildId: String(ch.guild_id || root.guild_id || ""),
    name: String(ch.name || root.name || "untitled thread"),
    ownerId: String(ch.owner_id || root.owner_id || (inlineAuthor && inlineAuthor.id) || ""),
    appliedTags: appliedRaw.map((tag) => String(tag)),
    meta: meta,
    newlyCreated: root.newly_created !== undefined ? root.newly_created : ch.newly_created,
    beforeArchived: root.before_archived === true || root.previous_archived === true,
    starterText: message && typeof message.content === "string" ? message.content : "",
    inlineAuthor: inlineAuthor,
  };
}

function isStaleCreate(info) {
  if (info.newlyCreated === true) return false;
  const createdStr = info.meta && info.meta.create_timestamp;
  const createdMs = createdStr ? Date.parse(createdStr) : NaN;
  // Private ticket threads often fire THREAD_CREATE with newly_created=false when staff are added right after creation.
  if (info.newlyCreated === false) {
    if (info.type === 12 && !isNaN(createdMs) && Date.now() - createdMs <= STALE_CREATE_MS) {
      return false;
    }
    return true;
  }
  if (isNaN(createdMs)) return false;
  return Date.now() - createdMs > STALE_CREATE_MS;
}

function isReopenedTransition(info, prevArchived) {
  if (!settings.notifyUnarchived) return false;
  const archivedNow = info.meta && typeof info.meta.archived === "boolean" ? info.meta.archived : null;
  if (archivedNow !== false) return false;

  const stamp = String((info.meta && info.meta.archive_timestamp) || "");
  if (prevArchived === true || info.beforeArchived) {
    if (stamp && lastUnarchiveStamp.get(info.id) === stamp) return false;
    lastUnarchiveStamp.set(info.id, stamp || String(Date.now()));
    capMap(lastUnarchiveStamp, MAX_TRACKED);
    return true;
  }

  // Fallback when the thread was already archived before the plugin loaded:
  // Discord bumps archive_timestamp past create_timestamp on unarchive.
  if (prevArchived === undefined && !seenCreated.has(info.id) && stamp) {
    const archiveMs = Date.parse(stamp);
    const createMs = Date.parse((info.meta && info.meta.create_timestamp) || "");
    if (
      !isNaN(archiveMs) &&
      !isNaN(createMs) &&
      archiveMs > createMs &&
      Math.abs(Date.now() - archiveMs) < RECENT_UNARCHIVE_MS &&
      lastUnarchiveStamp.get(info.id) !== stamp
    ) {
      lastUnarchiveStamp.set(info.id, stamp);
      capMap(lastUnarchiveStamp, MAX_TRACKED);
      return true;
    }
  }
  return false;
}

async function handleMatchedThread(info, eventType) {
  if (unloaded) return;
  const keywords = parseFilterTerms(settings.keywordFilters);
  const tagFilters = parseFilterTerms(settings.tagFilters);
  const needTags = tagFilters.length > 0 || info.appliedTags.length > 0;
  const channelMeta = await getChannelMeta(info.parentId, needTags, info.guildId);
  const guildId = info.guildId || channelMeta.guildId || "";
  const channelName = channelMeta.name || info.parentId;
  const guildName = channelMeta.guildName || "";
  const resolvedTags = info.appliedTags
    .map((tagId) => channelMeta.tags[tagId])
    .filter(Boolean);

  if (!matchesKeywords(info.name, info.starterText, keywords)) return;
  if (!matchesTags(info.appliedTags, resolvedTags, tagFilters)) return;

  const authorName = await resolveAuthorName(info.inlineAuthor, info.ownerId);
  if (unloaded) return;

  const heading =
    (eventType === "thread_reopened" ? "Thread reopened" : "New thread") + " in #" + channelName;
  const tagSuffix = resolvedTags.length > 0 ? " [" + resolvedTags.join(", ") + "]" : "";
  const body = '"' + info.name + '" by ' + authorName + tagSuffix;

  let notifiedDesktop = false;
  if (settings.desktopNotify && phoenix.ui && typeof phoenix.ui.notify === "function") {
    try {
      phoenix.ui.notify({
        title: heading,
        body: body,
        durationMs: 8000,
        onPress: () => openThread(guildId, info.id),
      });
      notifiedDesktop = true;
    } catch (err) {
      plog("thread-watcher notify failed: " + ((err && err.message) || err));
    }
  }

  if (settings.showToast || (settings.desktopNotify && !notifiedDesktop)) {
    toast(heading + ": " + body);
  }

  if (settings.notifySound) {
    playNotificationSound();
  }

  const webhookUrl = normalizeWebhookUrl(settings.webhookUrl);
  if (webhookUrl) {
    await postWebhook(webhookUrl, {
      event: eventType,
      thread: {
        id: info.id,
        name: info.name,
        url: threadWebUrl(guildId, info.id),
        deep_link: threadDeepLink(guildId, info.id),
        tags: resolvedTags,
        applied_tag_ids: info.appliedTags,
        created_at: (info.meta && info.meta.create_timestamp) || "",
      },
      channel: {
        id: info.parentId,
        name: channelName,
      },
      guild: {
        id: guildId,
        name: guildName,
      },
      author: {
        id: info.ownerId,
        name: authorName,
      },
      timestamp: new Date().toISOString(),
    });
  } else if (webhookUrl === null) {
    plog("thread-watcher ignored invalid webhook URL (must start with http:// or https://)");
  }
}

function onThreadCreate(payload) {
  if (unloaded) return;
  const info = normalizeThreadPayload(payload);
  if (!info) return;
  parentOfThread.set(info.id, info.parentId);
  capMap(parentOfThread, MAX_TRACKED);

  const archivedNow = info.meta && typeof info.meta.archived === "boolean" ? info.meta.archived : false;
  threadArchivedState.set(info.id, archivedNow);
  capMap(threadArchivedState, MAX_TRACKED);

  if (!isWatchedId(info.parentId)) return;
  trackThreadForSync(payload, info.id);
  if (isStaleCreate(info)) return;
  if (seenCreated.has(info.id)) return;
  seenCreated.add(info.id);
  capSet(seenCreated, MAX_TRACKED);

  runBackground(() => handleMatchedThread(info, "thread_create"));
}

function onThreadUpdate(payload) {
  if (unloaded) return;
  const info = normalizeThreadPayload(payload);
  if (!info) return;
  parentOfThread.set(info.id, info.parentId);
  capMap(parentOfThread, MAX_TRACKED);

  const prevArchived = threadArchivedState.get(info.id);
  const archivedNow = info.meta && typeof info.meta.archived === "boolean" ? info.meta.archived : null;
  if (archivedNow !== null) {
    threadArchivedState.set(info.id, archivedNow);
    capMap(threadArchivedState, MAX_TRACKED);
    if (archivedNow === true) lastUnarchiveStamp.delete(info.id);
  }

  if (!isWatchedId(info.parentId)) return;
  trackThreadForSync(payload, info.id);
  if (!isReopenedTransition(info, prevArchived)) return;

  runBackground(() => handleMatchedThread(info, "thread_reopened"));
}

function processDiscoveredThread(rawThread, fromBaseline) {
  if (unloaded) return;
  const info = normalizeThreadPayload(rawThread);
  if (!info) return;
  parentOfThread.set(info.id, info.parentId);
  capMap(parentOfThread, MAX_TRACKED);

  const archivedNow = info.meta && typeof info.meta.archived === "boolean" ? info.meta.archived : false;
  threadArchivedState.set(info.id, archivedNow);
  capMap(threadArchivedState, MAX_TRACKED);

  if (!isWatchedId(info.parentId)) return;
  if (seenCreated.has(info.id)) return;
  if (archivedNow) return;

  if (fromBaseline || isStaleCreate(info)) {
    seenCreated.add(info.id);
    capSet(seenCreated, MAX_TRACKED);
    return;
  }

  seenCreated.add(info.id);
  capSet(seenCreated, MAX_TRACKED);
  runBackground(() => handleMatchedThread(info, "thread_create"));
}

function onThreadListSync(payload) {
  if (unloaded || !payload || typeof payload !== "object") return;
  const root = payload.d && typeof payload.d === "object" ? payload.d : payload;
  const threads = Array.isArray(root.threads) ? root.threads : [];
  for (const thread of threads) {
    processDiscoveredThread(thread, false);
  }
  noteJoinedHints(root);
  if (getSyncUrl() !== "") runBackground(() => syncThreads(threads));
}

function isBotMessage(msg) {
  return Boolean((msg && msg.author && msg.author.bot) || (msg && msg.webhook_id));
}

function resolveRequesterId(rawMessages, threadOwnerId, meId) {
  const humans = (Array.isArray(rawMessages) ? rawMessages : []).filter((m) => m && !isBotMessage(m));
  const owner = String(threadOwnerId || "");
  if (owner && humans.some((m) => m.author && String(m.author.id || "") === owner)) return owner;
  const me = String(meId || "");
  const firstOther = humans.find((m) => m.author && m.author.id && (!me || String(m.author.id) !== me));
  if (firstOther) return String(firstOther.author.id);
  const firstHuman = humans.find((m) => m.author && m.author.id);
  return firstHuman ? String(firstHuman.author.id) : "";
}

function messageRole(msg, requesterId) {
  if (isBotMessage(msg)) return "bot";
  const authorId = String((msg && msg.author && msg.author.id) || "");
  if (requesterId && authorId === requesterId) return "requester";
  return "staff_or_other";
}

// Ticket bots keep the form answers in embeds, and Chryypt-OS only reads a short title/description
// from `embeds`, so the full embed text travels in `content`.
function embedText(emb) {
  const fields = Array.isArray(emb && emb.fields) ? emb.fields : [];
  return [emb && emb.title, emb && emb.description]
    .concat(fields.map((f) => [f && f.name, f && f.value].filter(Boolean).join(": ")))
    .filter(Boolean)
    .join(" | ");
}

function formatScrapedMessage(msg, ownerUserId, requesterId) {
  const authorId = String((msg && msg.author && msg.author.id) || "");
  const isBot = isBotMessage(msg);
  const attachments = Array.isArray(msg && msg.attachments)
    ? msg.attachments.map((att) => ({
        filename: String((att && att.filename) || ""),
        content_type: String((att && att.content_type) || ""),
        url: String((att && att.url) || ""),
      }))
    : [];
  const embeds = Array.isArray(msg && msg.embeds)
    ? msg.embeds.map((emb) => ({
        title: String((emb && emb.title) || ""),
        description: String((emb && emb.description) || "").slice(0, 500),
        url: String((emb && emb.url) || ""),
      }))
    : [];
  return {
    id: String((msg && msg.id) || ""),
    author_id: authorId,
    author: displayName(msg && msg.author) || (authorId ? "user " + authorId : "unknown"),
    author_is_bot: isBot,
    role: messageRole(msg, requesterId),
    is_owner: Boolean(!isBot && ownerUserId && authorId === ownerUserId),
    timestamp: String((msg && msg.timestamp) || ""),
    content: [msg && msg.content]
      .concat(((msg && msg.embeds) || []).map(embedText))
      .filter(Boolean)
      .join(" | "),
    attachments: attachments,
    embeds: embeds,
  };
}

async function postThreadAssist(ch, options) {
  const channelId = String(ch.id);
  const parentId = String(ch.parent_id);
  const appliedTags = Array.isArray(ch.applied_tags) ? ch.applied_tags.map((t) => String(t)) : [];
  const guildId = String(ch.guild_id || options.fallbackGuildId || "");
  const channelMeta = await getChannelMeta(parentId, appliedTags.length > 0, guildId);
  if (unloaded) return false;

  const rawMessages = await apiGet(
    "/channels/" + channelId + "/messages?limit=" + ASSIST_SCRAPE_LIMIT,
    [403, 404]
  );
  if (unloaded) return false;

  const list = Array.isArray(rawMessages) ? rawMessages.slice().reverse() : [];
  if (options.triggerRoot && options.triggerMessageId && !list.some((m) => m && String(m.id) === options.triggerMessageId)) {
    list.push(options.triggerRoot);
  }
  const requesterId = resolveRequesterId(list, ch.owner_id, options.meId);
  const messages = list.map((m) => formatScrapedMessage(m, options.meId, requesterId));
  const resolvedTags = appliedTags.map((tagId) => channelMeta.tags[tagId]).filter(Boolean);
  const resolvedGuildId = guildId || channelMeta.guildId || "";

  const directMessage = settings.assistDirectMessage !== false;
  const targetChannelId = directMessage ? "" : getAssistTargetChannelId();
  const mentionUserId = resolveAssistMentionUserId(options.meId);
  const shouldMention = settings.assistMentionMe !== false && Boolean(mentionUserId);
  const rawThreadUrl = threadWebUrl(resolvedGuildId, channelId);
  const assistThreadUrl = shouldMention
    ? rawThreadUrl
      ? rawThreadUrl + "\n<@" + mentionUserId + ">"
      : "<@" + mentionUserId + ">"
    : rawThreadUrl;
  const assistPayload = {
    event: options.event,
    plugin: "thread-watcher",
    version: VERSION,
    mention: shouldMention,
    thread: {
      id: channelId,
      name: String(ch.name || "untitled thread"),
      url: assistThreadUrl,
      deep_link: threadDeepLink(resolvedGuildId, channelId),
      owner_id: String(ch.owner_id || ""),
      tags: resolvedTags,
      applied_tag_ids: appliedTags,
      created_at: String((ch.thread_metadata && ch.thread_metadata.create_timestamp) || ""),
    },
    channel: {
      id: parentId,
      name: channelMeta.name || parentId,
    },
    guild: {
      id: resolvedGuildId,
      name: channelMeta.guildName || "",
    },
    messages: messages,
    bot_messages: messages.filter((m) => m.author_is_bot),
    timestamp: new Date().toISOString(),
  };
  if (shouldMention) assistPayload.mention_user_id = mentionUserId;
  if (directMessage && mentionUserId) assistPayload.dm_user_id = mentionUserId;
  if (options.triggerRoot) {
    assistPayload.trigger_message = formatScrapedMessage(options.triggerRoot, options.meId, requesterId);
  }
  if (targetChannelId) assistPayload.target_channel_id = targetChannelId;
  return await postJson(options.assistUrl, assistPayload);
}

async function assistThread(channelId, replyFn) {
  const say = replyFn || toast;
  if (unloaded) return;
  if (!channelId) {
    say("Select or right-click a thread first.");
    return;
  }
  const assistUrl = getAssistWebhookUrl();
  if (assistUrl === "") {
    say("Set an AI assist webhook URL first.");
    return;
  }
  if (assistUrl === null) {
    say("AI assist webhook URL must start with http:// or https://");
    return;
  }

  const ch = await apiGet("/channels/" + channelId, [403, 404]);
  if (unloaded) return;
  if (!ch || !ch.id || THREAD_TYPES.indexOf(ch.type) === -1 || !ch.parent_id) {
    say("Select or right-click a thread to run Thread Assist.");
    return;
  }

  parentOfThread.set(String(ch.id), String(ch.parent_id));
  capMap(parentOfThread, MAX_TRACKED);

  const meId = await resolveCurrentUserId();
  if (unloaded) return;

  const res = await postThreadAssist(ch, {
    event: "thread_manual_assist",
    assistUrl: assistUrl,
    meId: meId,
    fallbackGuildId: "",
    triggerRoot: null,
    triggerMessageId: "",
  });
  if (!unloaded) {
    if (!res.ok) {
      const detail =
        (res.body && (res.body.error || res.body.message)) ||
        (res.status ? "HTTP " + res.status : "");
      say(
        "Thread Assist failed" +
          (detail ? " (" + detail + ")" : "") +
          (detail === "draft_generation_unavailable"
            ? ". Check the text generation model in Chryypt-OS settings."
            : ". Check webhook URL and receiver logs.")
      );
    } else if (res.body && res.body.ignored) {
      say(
        "Thread Assist was ignored by server (" +
          (res.body.reason || "unsupported") +
          "). Update or restart Chryypt-OS."
      );
    } else if (res.body && res.body.skipped) {
      say("Thread Assist skipped (" + (res.body.reason || "duplicate") + ").");
    } else if (res.body && res.body.target) {
      say("Sent thread to Thread Assist (" + res.body.target + ").");
    } else {
      say("Sent thread to Thread Assist.");
    }
  }
}

async function handleOwnerThreadReply(root) {
  if (unloaded || settings.autoAssistOnReply !== true) return;
  const assistUrl = getAssistWebhookUrl();
  if (!assistUrl) {
    if (assistUrl === null) {
      plog("thread-watcher ignored invalid assistWebhookUrl (must start with http:// or https://)");
    }
    return;
  }

  const channelId = String(root.channel_id || "");
  const authorId = String((root.author && root.author.id) || "");
  const messageId = String(root.id || "");
  if (!channelId || !authorId) return;

  const meId = await resolveCurrentUserId();
  if (unloaded || !meId || authorId !== meId) return;

  const knownParent = parentOfThread.get(channelId);
  if (knownParent && !isWatchedId(knownParent)) return;

  const ch = await apiGet("/channels/" + channelId, [403, 404]);
  if (unloaded || !ch || !ch.id) return;
  if (THREAD_TYPES.indexOf(ch.type) === -1 || !ch.parent_id) return;

  const parentId = String(ch.parent_id);
  parentOfThread.set(String(ch.id), parentId);
  capMap(parentOfThread, MAX_TRACKED);
  if (!isWatchedId(parentId)) return;

  if (messageId) {
    if (seenAssistMessages.has(messageId)) return;
    seenAssistMessages.add(messageId);
    capSet(seenAssistMessages, MAX_TRACKED);
  }

  await postThreadAssist(ch, {
    event: "thread_owner_reply",
    assistUrl: assistUrl,
    meId: meId,
    fallbackGuildId: root.guild_id || "",
    triggerRoot: root,
    triggerMessageId: messageId,
  });
}

// ---------------------------------------------------------------- thread sync

function getSyncUrl() {
  if (settings.syncThreads === false) return "";
  const assistUrl = getAssistWebhookUrl();
  const origin = assistUrl && /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?=[\/?#]|$)/i.exec(assistUrl);
  return origin ? origin[0] + SYNC_PATH : "";
}

function noteJoined(threadId, joined) {
  joinState.set(threadId, { joined: joined, at: Date.now() });
  capMap(joinState, MAX_TRACKED);
}

function noteJoinedHints(root) {
  const members = root && Array.isArray(root.members) ? root.members : [];
  for (const member of members) {
    if (member && member.id) noteJoined(String(member.id), true);
  }
}

function knownNotJoined(threadId) {
  const known = joinState.get(threadId);
  return Boolean(known && !known.joined && Date.now() - known.at < NOT_JOINED_RECHECK_MS);
}

async function isJoined(threadId, budget) {
  const known = joinState.get(threadId);
  const ttl = known && known.joined ? JOINED_RECHECK_MS : NOT_JOINED_RECHECK_MS;
  if (known && Date.now() - known.at < ttl) return known.joined;
  if (budget) {
    if (budget.left <= 0) return Boolean(known && known.joined);
    budget.left -= 1;
  }
  const member = await apiGet("/channels/" + threadId + "/thread-members/@me", [403, 404]);
  noteJoined(threadId, Boolean(member));
  return Boolean(member);
}

// Only threads the owner has joined are sent; the Discord token never leaves this plugin.
async function syncThreadObject(ch, budget) {
  if (unloaded || !ch || !ch.id || THREAD_TYPES.indexOf(ch.type) === -1 || !ch.parent_id) return;
  const url = getSyncUrl();
  if (!url) return;
  const threadId = String(ch.id);
  const parentId = String(ch.parent_id);
  parentOfThread.set(threadId, parentId);
  capMap(parentOfThread, MAX_TRACKED);
  if (!isWatchedId(parentId)) return;
  if (ch.member) noteJoined(threadId, true);
  if (!(await isJoined(threadId, budget)) || unloaded) return;

  const raw = await apiGet("/channels/" + threadId + "/messages?limit=" + SYNC_LIMIT, [403, 404]);
  if (unloaded || !Array.isArray(raw)) return;
  const list = raw.slice().reverse();
  const meta = ch.thread_metadata || {};
  const archived = meta.archived === true;
  const name = String(ch.name || "untitled thread");
  const appliedTags = Array.isArray(ch.applied_tags) ? ch.applied_tags.map((tag) => String(tag)) : [];
  const newest = list.length > 0 ? String(list[list.length - 1].id || "") : "";
  const key = [newest, archived, name, appliedTags.join(",")].join("|");
  const prev = syncState.get(threadId);
  if (prev && prev.key === key && (archived || Date.now() - prev.at < SYNC_RESEND_MS)) return;

  const meId = await resolveCurrentUserId();
  const guildId = String(ch.guild_id || "");
  const channelMeta = await getChannelMeta(parentId, appliedTags.length > 0, guildId);
  if (unloaded) return;
  const resolvedGuildId = guildId || channelMeta.guildId || "";
  const requesterId = resolveRequesterId(list, ch.owner_id, meId);
  const messages = list.map((msg) => {
    const out = formatScrapedMessage(msg, meId, requesterId);
    delete out.author_id;
    return out;
  });
  const payload = {
    event: "thread_snapshot",
    plugin: "thread-watcher",
    version: VERSION,
    thread: {
      id: threadId,
      name: name,
      url: threadWebUrl(resolvedGuildId, threadId),
      archived: archived,
      tags: appliedTags.map((tagId) => channelMeta.tags[tagId]).filter(Boolean),
      applied_tag_ids: appliedTags,
      created_at: String(meta.create_timestamp || ""),
      last_activity: messages.length > 0 ? messages[messages.length - 1].timestamp : String(meta.create_timestamp || ""),
    },
    channel: { id: parentId, name: channelMeta.name || parentId },
    guild: { id: resolvedGuildId, name: channelMeta.guildName || "" },
    messages: messages,
    bot_messages: messages.filter((m) => m.author_is_bot),
    timestamp: new Date().toISOString(),
  };
  while (messages.length > 1 && JSON.stringify(payload).length > SYNC_MAX_BYTES) {
    messages.shift();
    payload.bot_messages = messages.filter((m) => m.author_is_bot);
  }

  if (await postWebhook(url, payload)) {
    syncState.set(threadId, { key: key, at: Date.now() });
    capMap(syncState, MAX_TRACKED);
  }
}

function queueThreadSync(threadId) {
  if (syncQueued.has(threadId) || knownNotJoined(threadId) || getSyncUrl() === "") return;
  syncQueued.add(threadId);
  runBackground(async () => {
    try {
      await sleepMs(SYNC_DEBOUNCE_MS);
    } finally {
      syncQueued.delete(threadId);
    }
    if (unloaded) return;
    await syncThreadObject(await apiGet("/channels/" + threadId, [403, 404]));
  });
}

function trackThreadForSync(payload, threadId) {
  const root = payload && payload.d && typeof payload.d === "object" ? payload.d : payload;
  const ch = root && (root.channel || root.thread || root);
  if (ch && ch.member) noteJoined(threadId, true);
  queueThreadSync(threadId);
}

async function syncThreads(threads) {
  const budget = { left: MAX_JOIN_CHECKS };
  for (const thread of threads) {
    if (unloaded) return;
    await syncThreadObject(thread, budget);
  }
}

function onMessageCreate(payload) {
  if (unloaded || !payload || typeof payload !== "object") return;
  const root = payload.d && typeof payload.d === "object" ? payload.d : payload;
  if (root.thread && typeof root.thread === "object") {
    processDiscoveredThread(Object.assign({}, root.thread, { message: root }), false);
    return;
  }
  if (
    root.type === 18 &&
    isWatchedId(root.channel_id) &&
    root.message_reference &&
    root.message_reference.channel_id
  ) {
    const threadId = String(root.message_reference.channel_id);
    if (!seenCreated.has(threadId)) {
      runBackground(async () => {
        const ch = await apiGet("/channels/" + threadId, [403, 404]);
        if (ch && ch.id) processDiscoveredThread(ch, false);
      });
    }
    return;
  }
  const threadParent = parentOfThread.get(String(root.channel_id || ""));
  if (threadParent && isWatchedId(threadParent)) queueThreadSync(String(root.channel_id));
  if (
    settings.autoAssistOnReply === true &&
    root.channel_id &&
    root.author &&
    root.author.id &&
    !isWatchedId(root.channel_id) &&
    getAssistWebhookUrl() !== ""
  ) {
    runBackground(() => handleOwnerThreadReply(root));
  }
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
    owner_id:
      row.owner_id !== undefined ? String(row.owner_id)
      : row.ownerId !== undefined ? String(row.ownerId)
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

async function fetchActiveThreadsForChannel(channelId, guildId) {
  const byId = new Map();
  const remember = (list) => {
    for (const thread of list || []) {
      if (thread && thread.id && String(thread.parent_id) === String(channelId)) {
        byId.set(String(thread.id), thread);
      }
    }
  };

  const channelBody = await apiGet("/channels/" + channelId + "/threads?limit=100", [403, 404, 405]);
  if (channelBody) {
    const batch = Array.isArray(channelBody) ? channelBody : channelBody.threads || [];
    remember(batch);
  } else if (guildId) {
    const guildBody = await apiGet("/guilds/" + guildId + "/threads/active", [403, 404, 405]);
    if (guildBody && Array.isArray(guildBody.threads)) {
      remember(guildBody.threads);
      noteJoinedHints(guildBody);
    }
  }

  const cached = await listCachedThreads(channelId);
  remember(cached);
  return Array.from(byId.values());
}

async function pollChannelThreads(channelId, syncDue) {
  if (unloaded || !channelId) return;
  const meta = await getChannelMeta(channelId, false, "");
  if (unloaded) return;
  const threads = await fetchActiveThreadsForChannel(channelId, meta.guildId);
  if (unloaded) return;
  const isBaseline = !baselinedChannels.has(channelId);
  baselinedChannels.add(channelId);
  for (const thread of threads) {
    processDiscoveredThread(thread, isBaseline);
  }
  if (syncDue) await syncThreads(threads);
}

async function pollWatchedChannels() {
  const watched = getAllWatchedIds();
  const syncDue = Date.now() - lastSyncRefresh >= SYNC_REFRESH_MS;
  if (syncDue) lastSyncRefresh = Date.now();
  for (const channelId of watched) {
    if (unloaded) return;
    await pollChannelThreads(channelId, syncDue);
  }
}

function startPollingLoop() {
  if (pollingActive || typeof phoenix.sleep !== "function") return;
  pollingActive = true;
  runBackground(async () => {
    while (!unloaded) {
      if (getAllWatchedIds().length > 0) {
        await pollWatchedChannels();
      }
      if (unloaded) break;
      const before = Date.now();
      await sleepMs(POLL_INTERVAL_MS);
      if (unloaded) break;
      if (Date.now() - before < 100) break;
    }
    pollingActive = false;
  });
}

if (phoenix.gateway && typeof phoenix.on === "function") {
  if (phoenix.gateway.threadCreate) {
    phoenix.on(phoenix.gateway.threadCreate, onThreadCreate);
  }
  if (phoenix.gateway.threadUpdate) {
    phoenix.on(phoenix.gateway.threadUpdate, onThreadUpdate);
  }
  if (phoenix.gateway.threadListSync) {
    phoenix.on(phoenix.gateway.threadListSync, onThreadListSync);
  }
  if (phoenix.gateway.messageCreate) {
    phoenix.on(phoenix.gateway.messageCreate, onMessageCreate);
  }
}

startPollingLoop();

// ---------------------------------------------------------------- UI triggers

if (phoenix.ui && typeof phoenix.ui.addMenuAction === "function") {
  removers.push(
    phoenix.ui.addMenuAction({
      target: "channel",
      label: "Watch channel for threads",
      visible: (ctx) => !contextWatchedId(ctx),
      onPress: (ctx) => {
        const id = (ctx && (ctx.channelId || ctx.id)) || "";
        runBackground(() => setChannelWatched(id, true, null));
      },
    })
  );
  removers.push(
    phoenix.ui.addMenuAction({
      target: "channel",
      label: "Stop watching channel",
      danger: true,
      visible: (ctx) => !!contextWatchedId(ctx),
      onPress: (ctx) => {
        const id = contextWatchedId(ctx) || (ctx && (ctx.channelId || ctx.id)) || "";
        runBackground(() => setChannelWatched(id, false, null));
      },
    })
  );
  removers.push(
    phoenix.ui.addMenuAction({
      target: "channel",
      label: "Assist with this thread",
      visible: (ctx) => Boolean(ctx && (ctx.channelId || ctx.id)),
      onPress: (ctx) => {
        const id = (ctx && (ctx.channelId || ctx.id)) || "";
        runBackground(() => assistThread(id, null));
      },
    })
  );
}

if (phoenix.ui && typeof phoenix.ui.addMessageAction === "function") {
  removers.push(
    phoenix.ui.addMessageAction({
      label: "Assist with this thread",
      onPress: (ctx) => {
        const id = (ctx && (ctx.channelId || ctx.id)) || "";
        runBackground(() => assistThread(id, null));
      },
    })
  );
}

if (phoenix.commands && typeof phoenix.commands.register === "function") {
  phoenix.commands.register({
    name: "watch-channel",
    description: "Toggle thread-watcher alerts for the current channel (or parent channel of a thread)",
    async execute(args, ctx) {
      const reply = ctx && typeof ctx.reply === "function" ? (text) => ctx.reply(text) : toast;
      await setChannelWatched(ctx && ctx.channelId, null, reply);
    },
  });
  phoenix.commands.register({
    name: "assist-thread",
    description: "Scrape the current thread's last 50 messages and send to Thread Assist",
    async execute(args, ctx) {
      const reply = ctx && typeof ctx.reply === "function" ? (text) => ctx.reply(text) : toast;
      await assistThread(ctx && ctx.channelId, reply);
    },
  });
}

// ---------------------------------------------------------------- lifecycle

if (typeof phoenix.onUnload === "function") {
  phoenix.onUnload(() => {
    unloaded = true;
    pollingActive = false;
    for (const remove of removers) {
      try {
        if (typeof remove === "function") remove();
      } catch (err) {
        // One bad remover must not block the rest.
      }
    }
    parentOfThread.clear();
    userCache.clear();
    seenCreated.clear();
    seenAssistMessages.clear();
    threadArchivedState.clear();
    lastUnarchiveStamp.clear();
    baselinedChannels.clear();
    joinState.clear();
    syncState.clear();
    syncQueued.clear();
    lastSyncRefresh = 0;
    currentUserId = "";
    currentUserPromise = null;
  });
}

plog("thread-watcher " + VERSION + " loaded");
