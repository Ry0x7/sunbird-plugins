# thread-watcher

> Part of the [sunbird-plugins library](../../README.md). Install it from the library index below.

A [Sunbird](https://github.com/sunbird-tools/sunbird) plugin for Discord Phoenix that watches selected channels and forums for newly created or reopened threads, alerts you with a clickable notification to jump straight into the thread, and optionally POSTs a compact JSON event to a webhook (such as a local Chryypt-OS listener).

## What it does

- **Event-driven gateway detection:** listens to `threadCreate` and `threadUpdate` gateway events for your watched channel/forum IDs — no polling loops.
- **Quick watch toggles:** enter channel/forum IDs in Settings (comma- or newline-separated, `<#id>` mentions also accepted), right-click any channel (or thread) to **Watch channel for threads** / **Stop watching channel**, or run `/watch-channel` inside a channel or thread.
- **Optional filters:** filter alerts by case-insensitive keywords (matched against thread title and starter text) and/or forum tag names or IDs.
- **Reopened thread detection:** optionally alerts when an archived thread in a watched channel is unarchived, while ignoring routine renames and edits.
- **Actionable notifications & quick jump:** shows a native Sunbird notification banner (`phoenix.ui.notify`) with thread title, author, channel, and tags — clicking it opens `discord://discord.com/channels/<guild>/<thread>` (falling back to clipboard copy when `openUrl` is unavailable), plus an optional toast.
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
| `http` | POST matched thread events to your optional Webhook URL (unused when Webhook URL is blank). |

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

## Development

```bash
node --test
```

## License

[MIT](../../LICENSE). Not affiliated with Discord.
