# thread-watcher

A [Sunbird](https://github.com/sunbird-tools/sunbird) plugin that tells you when a thread is created or reopened in a channel you watch. Click the notification to jump to it. It can also POST each event to a webhook, such as a local Chryypt-OS listener.

Part of [sunbird-plugins](../../README.md).

## Install

Install [Sunbird](https://sunbird.tools/), open **Settings -> Sunbird -> Plugins** in Discord, then pick one:

- **Repository:** under **Repositories -> + URL**, paste the index link and install `thread-watcher`.
- **Direct file:** press **+ File** and pick [`plugin/thread-watcher.js`](plugin/thread-watcher.js), or press **+ URL** and paste the file link.

```
Index: https://raw.githubusercontent.com/Ry0x7/sunbird-plugins/main/index.json
File:  https://raw.githubusercontent.com/Ry0x7/sunbird-plugins/main/plugins/thread-watcher/plugin/thread-watcher.js
```

## Use

Watch a channel or forum by pasting its ID in Settings, right-clicking it and choosing **Watch channel for threads**, or running `/watch-channel` inside it. You can filter alerts by keyword or forum tag.

**Thread Assist** (optional) sends a thread's last 50 messages to your AI webhook for coaching notes. Right-click the thread, use the message action, or run `/assist-thread`. Replies go to your DMs by default. It only runs on its own if you turn that on.

## Permissions

| Permission | Why |
| --- | --- |
| `discord` | Read channel, server, tag and author names. |
| `gateway` | Hear about new and updated threads without polling. |
| `http` | Send events to your webhook and snapshots to your own machine. Unused if both are blank. |

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| Watched channel IDs | empty | Comma or newline separated. `<#id>` works too. |
| Keyword filters | empty | Matches thread title and first message, any case. |
| Forum tag filters | empty | Tag names or IDs. |
| Notify on reopened threads | on | Alert when an archived thread comes back. |
| Desktop / in-app notification | on | Clickable banner that opens the thread. |
| Show toast | on | Short Sunbird toast. |
| Notification sound | off | Current Phoenix builds have no sound API yet. |
| Webhook URL | empty | `http://` or `https://` endpoint for matched threads. |
| AI assist webhook URL | empty | Local Chryypt-OS endpoint for assist. Also decides where sync posts. |
| Auto-assist on reply | off | Run Thread Assist when you reply in a watched thread. |
| Mention me on Thread Assist | on | Ping you on each reply. |
| AI assist mention user ID | empty | Ping this ID instead of yours. |
| DM me on Thread Assist | on | Send replies to your DMs. |
| AI assist target channel ID | empty | Channel used when DM is off. |
| Sync joined threads to Chryypt-OS | on | See [Thread sync](#thread-sync). |
| Test webhook | button | Sends a test event. |

## Webhook payload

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

`event` is `thread_create`, `thread_reopened` or `thread_watcher_test`.

## Thread sync

If the AI assist URL points at your own machine (`127.0.0.1`, `localhost` or `[::1]`), the plugin sends threads you've joined under watched channels to `/api/channels/thread-watcher/sync`, so your agent can read them. Other hosts get nothing, and threads you haven't joined are never read.

- It syncs on start, every 5 minutes, and shortly after changes. A thread is re-sent only when something changed, or every 30 minutes. Archived threads get one last snapshot.
- A snapshot holds the thread name, URL, tags, archive state, last activity and last 50 messages with attachments and embeds. No token, and no author or owner user IDs.
- Chryypt-OS keeps them in memory: 24 hours for active threads, 3 days for archived, 100 at most. A restart clears them.

## Development

```bash
node --test
```

## License

[MIT](../../LICENSE). Not affiliated with Discord.
