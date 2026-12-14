// @description Favorite channels and see all their threads on one dedicated page
// @version 0.1.3
// @author Ry0x7
// @permissions discord gateway

"use strict";

const VERSION = "0.1.3";
const STORE_KEY = "threadFavorites:v1";
const THREAD_TYPES = [11, 12];
const PAGE_TITLE = "Thread favorites";

const settings = phoenix.settings.define({
  maxThreads: {
    type: "number",
    title: "Threads per channel",
    description: "How many recent threads to list for each favorited channel.",
    default: 25,
  },
  showArchived: {
    type: "switch",
    title: "Include recently archived threads",
    description: "Also list recently archived public threads, not just active ones.",
    default: false,
  },
});

let favorites = loadFavorites();
const threadsByChannel = new Map();
const parentOfThread = new Map();
const removers = [];
let pageHandle = null;
let refreshing = false;
let liveRefreshQueued = false;

class ApiError extends Error {
  constructor(status, path) {
    super("Discord API " + status + " on " + path);
    this.status = status;
    this.path = path;
  }
}

function log(message) {
  const logger = phoenix.log;
  if (typeof logger === "function") {
    logger(message);
    return;
  }
  if (logger && typeof logger.info === "function") logger.info(message);
}

function toast(message) {
  if (phoenix.ui && typeof phoenix.ui.toast === "function") phoenix.ui.toast(message);
}

function loadFavorites() {
  let raw = null;
  try {
    raw = phoenix.storage.get(STORE_KEY);
  } catch (err) {
    raw = null;
  }
  if (!Array.isArray(raw)) return [];
  const result = [];
  for (const item of raw) {
    if (!item || typeof item.id !== "string" || item.id.length === 0) continue;
    result.push({
      id: item.id,
      name: String(item.name || item.id),
      guildId: String(item.guildId || ""),
      guildName: String(item.guildName || ""),
      addedAt: Number(item.addedAt) || 0,
    });
  }
  return result;
}

function saveFavorites() {
  phoenix.storage.set(STORE_KEY, favorites);
}

function isFavorite(id) {
  return favorites.some((fav) => fav.id === id);
}

function findFavorite(id) {
  return favorites.find((fav) => fav.id === id) || null;
}

function contextFavoriteId(ctx) {
  const id = (ctx && (ctx.channelId || ctx.id)) || "";
  if (id && isFavorite(id)) return id;
  const parent = parentOfThread.get(id);
  if (parent && isFavorite(parent)) return parent;
  return null;
}

async function jsonOf(res) {
  if (!res) return null;
  let value;
  try {
    value = res.json();
  } catch (err) {
    return null;
  }
  if (value && typeof value.then === "function") value = await value;
  return value;
}

async function apiGet(path, tolerated) {
  const allowed = tolerated || [];
  let retries = 0;
  for (;;) {
    const res = await phoenix.discord.get(path);
    if (res.status === 429 && retries < 5) {
      retries += 1;
      let waitMs = 1000;
      const body = await jsonOf(res);
      if (body && typeof body.retry_after === "number") {
        waitMs = Math.min(60000, Math.max(100, Math.floor(body.retry_after * 1000) + 100));
      }
      await phoenix.sleep(waitMs);
      continue;
    }
    if (res.status >= 200 && res.status < 300) return await jsonOf(res);
    if (allowed.indexOf(res.status) !== -1) return null;
    throw new ApiError(res.status, path);
  }
}

async function parentChannel(channel) {
  if (channel && THREAD_TYPES.indexOf(channel.type) !== -1 && channel.parent_id) {
    const parent = await apiGet("/channels/" + channel.parent_id, [403, 404]);
    if (parent && parent.id) {
      parentOfThread.set(channel.id, parent.id);
      return parent;
    }
  }
  return channel;
}

async function addFavorite(ctx) {
  const id = (ctx && (ctx.channelId || ctx.id)) || "";
  if (!id) {
    toast("Right-click a channel in the channel list first.");
    return;
  }
  try {
    let channel = await apiGet("/channels/" + id);
    if (!channel || !channel.id) {
      toast("Could not read that channel.");
      return;
    }
    channel = await parentChannel(channel);
    if (isFavorite(channel.id)) {
      toast("Already favorited #" + (channel.name || channel.id));
      return;
    }
    let guildName = "";
    if (channel.guild_id) {
      const guild = await apiGet("/guilds/" + channel.guild_id, [403, 404]);
      if (guild && guild.name) guildName = guild.name;
    }
    favorites.push({
      id: channel.id,
      name: String(channel.name || channel.id),
      guildId: String(channel.guild_id || ""),
      guildName: guildName,
      addedAt: Date.now(),
    });
    saveFavorites();
    threadsByChannel.delete(channel.id);
    toast("Favorited #" + (channel.name || channel.id) + ". Open Thread favorites to see its threads.");
    await refreshIfOpen();
  } catch (err) {
    log("addFavorite: " + ((err && err.message) || err));
    toast("Could not favorite that channel.");
  }
}

function removeFavorite(id) {
  const before = favorites.length;
  favorites = favorites.filter((fav) => fav.id !== id);
  if (favorites.length === before) return;
  saveFavorites();
  threadsByChannel.delete(id);
  toast("Removed from thread favorites.");
  refreshIfOpen();
}

function clearFavorites() {
  favorites = [];
  saveFavorites();
  threadsByChannel.clear();
  toast("Cleared thread favorites.");
  renderPage(false);
}

function maxThreads() {
  return Math.max(1, Math.min(100, Math.round(settings.maxThreads || 25)));
}

function activityTime(thread) {
  const meta = thread.thread_metadata || {};
  const stamp = meta.create_timestamp || meta.archive_timestamp || thread.last_message_id || "";
  const parsed = Date.parse(stamp);
  return isNaN(parsed) ? 0 : parsed;
}

function threadName(thread) {
  return String((thread && thread.name) || "untitled thread");
}

function relativeAge(thread) {
  const time = activityTime(thread);
  if (!time) return "";
  const seconds = Math.max(0, Math.floor((Date.now() - time) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return Math.floor(seconds / 60) + "m ago";
  if (seconds < 86400) return Math.floor(seconds / 3600) + "h ago";
  return Math.floor(seconds / 86400) + "d ago";
}

async function listChannelThreads(fav) {
  const collected = [];
  let before = "";
  for (let page = 0; page < 20; page += 1) {
    const path =
      "/channels/" + fav.id + "/threads?limit=100" +
      (before ? "&before=" + encodeURIComponent(before) : "");
    let body;
    try {
      body = await apiGet(path, [403, 404, 405]);
    } catch (err) {
      return null;
    }
    if (!body) return null;
    const batch = Array.isArray(body) ? body : body.threads || [];
    if (!Array.isArray(batch)) return null;
    for (const thread of batch) {
      if (thread && thread.id) collected.push(thread);
    }
    if (batch.length === 0 || body.has_more === false) break;
    if (batch.length < 100 && body.has_more !== true) break;
    const last = batch[batch.length - 1];
    if (!last || !last.id || last.id === before) break;
    before = last.id;
  }
  return collected;
}

async function listGuildActiveThreads(fav) {
  if (!fav.guildId) return null;
  let body;
  try {
    body = await apiGet("/guilds/" + fav.guildId + "/threads/active", [403, 404]);
  } catch (err) {
    return null;
  }
  if (!body) return null;
  const matched = [];
  for (const thread of body.threads || []) {
    if (thread && thread.id && thread.parent_id === fav.id) matched.push(thread);
  }
  return matched;
}

// Phoenix GPUI feeds its Threads panel from the local cache and appears not
// to implement the REST thread-list routes at all: /channels/{id}/threads and
// /guilds/{id}/threads/active both come back refused there, while singleton
// channel/guild GETs work. When REST is refused, read the same local cache
// through phoenix.stores. The cache schema is not documented, so discover it
// at runtime (sqlite_master), scan thread/channel-like tables, and normalize
// rows defensively. Any failure degrades to the previous denied behavior.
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
    name: String(row.name || "untitled thread"),
    parent_id: parent !== undefined && parent !== null ? String(parent) : "",
    guild_id:
      row.guild_id !== undefined ? String(row.guild_id)
      : row.guildId !== undefined ? String(row.guildId)
      : "",
    thread_metadata: {
      create_timestamp: row.create_timestamp || row.created_at || row.createdAt || "",
      archive_timestamp: row.archive_timestamp || "",
    },
    last_message_id: row.last_message_id || row.lastMessageId || "",
  };
}

async function listCachedThreads(fav) {
  const stores = phoenix.stores;
  if (!stores || typeof stores.sql !== "function") return null;
  let tables;
  try {
    tables = await stores.sql(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND (lower(name) LIKE ? OR lower(name) LIKE ?)",
      "%thread%",
      "%channel%"
    );
  } catch (err) {
    return null;
  }
  if (!Array.isArray(tables)) return null;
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
  let readable = false;
  for (const table of names) {
    let rows;
    try {
      rows = await stores.sql("SELECT * FROM " + table + " LIMIT 500");
    } catch (err) {
      continue;
    }
    if (!Array.isArray(rows)) continue;
    readable = true;
    const matched = [];
    for (const row of rows) {
      const thread = threadFromCacheRow(row);
      if (thread && thread.parent_id === String(fav.id)) matched.push(thread);
    }
    if (matched.length > 0) return matched;
  }
  return readable ? [] : null;
}

async function listArchivedThreads(fav) {
  let body;
  try {
    body = await apiGet(
      "/channels/" + fav.id + "/threads/archived/public?limit=" + maxThreads(),
      [403, 404, 405]
    );
  } catch (err) {
    return null;
  }
  if (!body) return null;
  return (body.threads || []).filter((thread) => thread && thread.id);
}

async function loadThreads(fav) {
  const seen = new Map();
  let readable = false;
  const remember = (threads) => {
    for (const thread of threads) {
      seen.set(thread.id, thread);
      if (thread.parent_id) parentOfThread.set(thread.id, thread.parent_id);
    }
  };

  // Forum channels answer /threads; text channels may only appear in the
  // guild's active thread list. Try both before giving up.
  const channelThreads = await listChannelThreads(fav);
  if (channelThreads !== null) {
    readable = true;
    remember(channelThreads);
  }
  if (!readable) {
    const guildActive = await listGuildActiveThreads(fav);
    if (guildActive !== null) {
      readable = true;
      remember(guildActive);
    }
  }
  // Merge the local cache even when REST answered: REST lists can miss
  // threads the user never joined, while the cache (fed by thread sync)
  // holds the broader active set. Deduped by id in `seen`.
  const cached = await listCachedThreads(fav);
  if (cached !== null) {
    readable = true;
    remember(cached);
  }
  if (settings.showArchived) {
    const archived = await listArchivedThreads(fav);
    if (archived !== null) {
      readable = true;
      remember(archived);
    }
  }
  const list = Array.from(seen.values())
    .sort((a, b) => activityTime(b) - activityTime(a))
    .slice(0, maxThreads());
  return { list: list, denied: !readable };
}

function openLink(url) {
  if (phoenix.ui.openUrl) {
    try {
      phoenix.ui.openUrl(url);
      return;
    } catch (err) {
      // Fall through to copying the link.
    }
  }
  if (phoenix.ui.copy) phoenix.ui.copy(url);
  toast("Copied link: " + url);
}

function openThread(fav, thread) {
  const guildId = fav.guildId || thread.guild_id || "";
  openLink("discord://discord.com/channels/" + guildId + "/" + thread.id);
}

function openChannel(fav) {
  openLink("discord://discord.com/channels/" + fav.guildId + "/" + fav.id);
}

function renderPage(loading) {
  const sections = [];
  if (loading) {
    sections.push({
      type: "text",
      title: "Loading",
      text: "Fetching threads from your favorite channels...",
    });
  } else if (favorites.length === 0) {
    sections.push({
      type: "text",
      title: "No favorites yet",
      text: "Right-click a channel in the channel list and choose \"Add to thread favorites\". Every thread from that channel will show up here.",
    });
  } else {
    sections.push({
      type: "text",
      title: "Monitoring " + favorites.length + " channel(s)",
      text: "Threads are collected when this page opens. New threads refresh it automatically while it is open.",
    });
    for (const fav of favorites) {
      const result = threadsByChannel.get(fav.id) || { list: [], denied: false };
      const buttons = [];
      for (const thread of result.list) {
        const age = relativeAge(thread);
        buttons.push({
          label: "#" + threadName(thread) + (age ? "  ·  " + age : ""),
          onPress: () => openThread(fav, thread),
        });
      }
      if (result.denied) {
        buttons.push({ label: "No access to this channel's threads", onPress: () => {} });
      } else if (result.list.length === 0) {
        buttons.push({ label: "No active threads", onPress: () => {} });
      }
      buttons.push({ label: "Open #" + fav.name, onPress: () => openChannel(fav) });
      buttons.push({
        label: "Remove from favorites",
        danger: true,
        onPress: () => removeFavorite(fav.id),
      });
      const scope = fav.guildName ? fav.guildName + " / #" + fav.name : "#" + fav.name;
      sections.push({
        type: "buttons",
        title: scope + "  (" + result.list.length + ")",
        buttons: buttons,
      });
    }
  }
  const actions = [{ label: "Refresh", onPress: () => refreshPage() }];
  if (favorites.length > 0) {
    actions.push({ label: "Clear all favorites", danger: true, onPress: clearFavorites });
  }
  sections.push({ type: "buttons", title: "Actions", buttons: actions });
  if (pageHandle) {
    try {
      pageHandle.close();
    } catch (err) {
      // Closing an already dismissed page is harmless.
    }
  }
  pageHandle = phoenix.ui.openPage({ title: PAGE_TITLE, sections: sections });
}

async function refreshPage() {
  if (refreshing) return;
  refreshing = true;
  renderPage(true);
  try {
    await Promise.all(
      favorites.map(async (fav) => {
        const result = await loadThreads(fav);
        threadsByChannel.set(fav.id, result);
      })
    );
  } catch (err) {
    log("refreshPage: " + ((err && err.message) || err));
  } finally {
    refreshing = false;
    renderPage(false);
  }
}

function openFavorites() {
  refreshPage();
}

async function refreshIfOpen() {
  if (!pageHandle) return;
  await refreshPage();
}

function favoriteForThreadPayload(payload) {
  if (!payload || typeof payload !== "object") return null;
  const parentId =
    payload.parent_id ||
    (payload.channel && (payload.channel.parent_id || payload.channel.id)) ||
    payload.channel_id ||
    payload.channelId;
  if (typeof parentId !== "string") return null;
  return findFavorite(parentId);
}

async function queueLiveRefresh() {
  if (!pageHandle || liveRefreshQueued || refreshing) return;
  liveRefreshQueued = true;
  try {
    await phoenix.sleep(400);
  } catch (err) {
    // Sleep may be unavailable in an older runtime; refresh anyway.
  }
  liveRefreshQueued = false;
  if (pageHandle) await refreshPage();
}

for (const eventName of ["threadCreate", "threadDelete", "threadUpdate"]) {
  const signal = phoenix.gateway && phoenix.gateway[eventName];
  if (!signal) continue;
  phoenix.on(signal, (payload) => {
    if (favoriteForThreadPayload(payload)) queueLiveRefresh();
  });
}

if (phoenix.ui.addMenuAction) {
  removers.push(
    phoenix.ui.addMenuAction({
      target: "channel",
      label: "Add to thread favorites",
      visible: (ctx) => !contextFavoriteId(ctx),
      onPress: (ctx) => {
        addFavorite(ctx);
      },
    })
  );
  removers.push(
    phoenix.ui.addMenuAction({
      target: "channel",
      label: "Remove from thread favorites",
      danger: true,
      visible: (ctx) => !!contextFavoriteId(ctx),
      onPress: (ctx) => {
        removeFavorite(contextFavoriteId(ctx));
      },
    })
  );
}

removers.push(
  phoenix.ui.addHeaderButton({
    icon: "res://ic_mana_panel_open",
    label: "Thread favorites",
    onPress: openFavorites,
  })
);

if (phoenix.ui.addServerListButton) {
  removers.push(
    phoenix.ui.addServerListButton({
      label: "Threads",
      onPress: openFavorites,
    })
  );
}

phoenix.onUnload(() => {
  for (const remove of removers) {
    try {
      remove();
    } catch (err) {
      // One bad remover must not block the rest.
    }
  }
  pageHandle = null;
});

log("thread-favorites " + VERSION + " loaded");
