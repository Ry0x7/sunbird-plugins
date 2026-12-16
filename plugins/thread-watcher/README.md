# thread-watcher

> Part of the [sunbird-plugins library](../../README.md). Install it from the library index below.

A [Sunbird](https://github.com/sunbird-tools/sunbird) plugin for Discord Phoenix that watches selected channels and forums for newly created or reopened threads, alerts you with a clickable notification to jump straight into the thread, and optionally POSTs a compact JSON event to a webhook (such as a local Chryypt-OS listener).

## What it does

- **Event-driven gateway detection:** listens to `threadCreate` and `threadUpdate` gateway events for your watched channel/forum IDs — no polling loops.
- **Quick watch toggles:** enter channel/forum IDs in Settings (comma- or newline-separated, `<#id>` mentions also accepted), right-click any channel (or thread) to **Watch channel for threads** / **Stop watching channel**, or run `/watch-channel` inside a channel or thread.
- **Optional filters:** filter alerts by case-insensitive keywords (matched against thread title and starter text) and/or forum tag names or IDs.
- **Reopened thread detection:** optionally alerts when an archived thread in a watched channel is unarchived, while ignoring routine renames and edits.
- **Actionable notifications & quick jump:** shows a native Sunbird notification banner (`phoenix.ui.notify`) with thread title, author, channel, and tags — clicking it opens `discord://discord.com/channels/<guild>/<thread>` (falling back to clipboard copy when `openUrl` is unavailable), plus an optional toast.
- **Joined-thread sync (optional):** keeps the local Chryypt-OS server up to date with the threads you have joined under watched channels, so your agent can read them on demand. See [Thread sync](#thread-sync).
- **Thread Assist (optional):** right-click a thread and pick **Assist with this thread**, long-press/click the message action **Assist with this thread**, or run `/assist-thread` inside it to send its last 50 messages to the AI assist webhook for coaching notes. Replies default to DMs and include a `<@userId>` mention auto-detected from your Discord session (with settings to override the user ID, toggle mentions, or route to an **AI assist target channel ID** instead). Automatic assist on reply is off unless you turn it on.
- **Optional webhook notifier:** configure an `http://` or `https://` Webhook URL to POST a compact JSON payload on every matched thread, with a **Test webhook** button in Settings.

## Install

1. Install [Sunbird](https://sunbird.tools/) for your Discord Phoenix client.
2. In Discord, open **Settings -> Sunbird -> Plugins**.

Choose either install path:

- **Repository:** open **Repositories -> + URL** and paste:
  `https://raw.githubusercontent.com/Ry0x7/sunbird-plugins/main/index.json`
  Then install `thread-watcher` from the list.
- **Direct file:** press **+ File** and pick [`plugin/thread-watcher.js`](plugin/thread-watcher.js), or press **+ URL** and paste:
  `https://raw.githubusercontent.com/Ry0x7/sunbird-plugins/main/plugins/thread-watcher/plugin/thread-watcher.js`

## Permissions

| Permission | Why |
| --- | --- |
| `discord` | Resolve channel/guild names, forum tags, thread parent channels, and thread author names. |
| `gateway` | Listen to `threadCreate` and `threadUpdate` gateway events for watched channels. |
| `http` | POST matched thread events to your optional Webhook URL, and joined-thread snapshots to the loopback sync endpoint (unused when both are blank). |

Permissions in the header are space-separated (`discord gateway http`).

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| Watched channel IDs | empty | Channel/forum IDs separated by commas or new lines. Also updated by the channel right-click menu and `/watch-channel`. |
| Keyword filters | empty | Comma-separated keywords (case-insensitive) matched against thread title and starter message text. |
| Forum tag filters | empty | Comma-separated forum tag names or tag IDs (case-insensitive). |
| Notify on reopened threads | on | Alert when an archived thread in a watched channel is unarchived. |
| Desktop / in-app notification | on | Show a clickable notification banner that jumps to the thread. |
| Show toast | on | Also show a brief Sunbird toast. |
| Notification sound | off | Best-effort notification sound when supported by the Sunbird runtime (current Phoenix builds do not expose a JS sound API yet). |
| Webhook URL | empty | Optional `http://` or `https://` endpoint to receive matched thread JSON POSTs. |
| AI assist webhook URL | empty | Local Chryypt-OS assist endpoint, used by manual and auto assist. Also decides where thread sync posts. |
| Auto-assist on reply | off | Also trigger Thread Assist whenever you reply in a thread under a watched channel. |
| Mention me on Thread Assist | on | Include a `<@userId>` ping on every Thread Assist reply (both DMs and target channels), auto-detected from your Discord session. |
| AI assist mention user ID | empty | Optional Discord user ID (or `<@id>`) to mention instead of your auto-detected Discord session ID. |
| DM me on Thread Assist | on | Deliver Thread Assist replies directly to your DMs instead of the configured target channel. |
| AI assist target channel ID | empty | Discord channel that receives assist drafts when **DM me on Thread Assist** is turned off. |
| Sync joined threads to Chryypt-OS | on | Send snapshots of threads you have joined under watched channels to the host of the AI assist webhook URL. Turn off to stop sending. |
| Test webhook | button | Sends a `thread_watcher_test` JSON POST to verify your Webhook URL. |

## Webhook payload

When **Webhook URL** is set, each matched event sends a `POST` with `content-type: application/json`:

```json
{
  "event": "thread_create",
  "thread": {
    "id": "1234567890123456789",
    "name": "Power supply buzzing",
    "url": "https://discord.com/channels/99/1234567890123456789",
    "deep_link": "discord://discord.com/channels/99/1234567890123456789",
    "tags": ["Bug"],
    "applied_tag_ids": ["tag-bug"],
    "created_at": "2026-12-15T12:00:00.000Z"
  },
  "channel": { "id": "555", "name": "hardware-help" },
  "guild": { "id": "99", "name": "Nine Labs" },
  "author": { "id": "u1", "name": "Sika" },
  "timestamp": "2026-12-15T12:00:01.000Z"
}
```

`event` is `"thread_create"`, `"thread_reopened"`, or `"thread_watcher_test"`.

## Thread sync

With an **AI assist webhook URL** on a loopback host (`127.0.0.1`, `localhost`, or `[::1]`), the plugin posts a snapshot of each thread you have joined under a watched channel to `/api/channels/thread-watcher/sync` on the same host. Non-loopback hosts are never synced. Threads you have not joined are never read or sent.

When it syncs: on plugin start and every 5 minutes, on thread create/update and thread list sync for watched channels, and a few seconds after a message in a known thread (bursts are coalesced per thread). A thread is re-sent only when its newest message id, name, tags, or archived state changed, or every 30 minutes so a restarted server repopulates. A thread that was archived gets one final snapshot and is then left alone.

Each snapshot carries the thread name, URL, tags, archived flag, last activity, and the last 50 messages (author display name, timestamp, content, attachment names and URLs, embed titles and descriptions; embed text, fields included, is also copied into the message content). It never carries your Discord token or author and owner user ids; the token stays inside Sunbird. The Chryypt-OS server keeps snapshots in memory only: active threads for 24 hours since their last sync, archived threads for 3 days, at most 100 threads, and everything is gone when the server restarts.

## Development

```bash
node --test
```

## License

[MIT](../../LICENSE). Not affiliated with Discord.
