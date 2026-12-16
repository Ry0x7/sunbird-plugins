# forum-brain

A [Sunbird](https://github.com/sunbird-tools/sunbird) plugin that exports Discord forum threads to Chryypt-OS. An optional receiver also saves each thread as a Markdown file, for an Obsidian vault, a RAG corpus or a plain folder.

Part of [sunbird-plugins](../../README.md).

## Setup

1. In Discord, open **Settings -> Sunbird -> Plugins -> + File** and pick `plugin/forum-brain.js`. Or add the library index under **Repositories -> + URL** and install `forum-brain`.
2. On its settings page, press **Test Chryypt-OS**. You should see "Chryypt-OS is up".
3. Want `.md` files too? Start the receiver (Node 18+), then set **Receiver URL** to `http://127.0.0.1:8787`.

```bash
# library index
https://raw.githubusercontent.com/Ry0x7/sunbird-plugins/main/index.json

# optional receiver (also takes --port and --host)
node receiver/brain-receiver.mjs --root "C:/path/to/vault/00 Inbox/Discord Forums"
```

## Export

| Trigger | Exports |
|---|---|
| Right-click a forum channel, **Export forum to brain** | Every post in that forum. Right-clicking a thread does the same for its parent. |
| `/export-forum` | The forum you have open (run it inside a thread). |
| `/export-guild` | Every forum in this server. |
| `/export-all` | Every forum in every server you're in. |
| Long-press a message, **Export thread to brain** | That one thread. |

Only you see the command feedback. Bulk runs show toasts and notify you when done.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| Chryypt-OS server URL | `http://127.0.0.1:3773` | Local addresses only. |
| Sync exported threads to Chryypt-OS | on | Sends the last 50 messages of each thread, without user IDs or tokens. |
| Receiver URL (optional) | empty | Set this to also write `.md` files. |
| Include bot messages | on | Includes bot and webhook messages. |
| Include reactions | on | Adds a reactions line. |
| Skip unchanged threads | on | Bulk runs skip threads with nothing new. Turn off to re-export all. |
| Delay between API calls | 150 ms | Raise it if you hit rate limits. |
| Test Chryypt-OS | button | Checks the server and shows the stored thread count. |
| Test receiver | button | Checks the receiver. |

## Output

```
<root>/nine-labs/hardware-help/2026-12-01_fixing-the-flux-capacitor-noise_123456789012345678.md
```

```markdown
---
title: "Fixing the flux capacitor noise"
source: "discord-forum"
guild: "Nine Labs"
channel: "hardware-help"
channel_type: "forum"
thread_id: "1234567890123456789"
thread_author: "Sika"
created: "2026-12-01T10:00:00.000+00:00"
last_message: "2026-12-03T22:11:00.000+00:00"
archived: false
message_count: 14
participants: ["Sika", "chryypt", "nyx"]
tags: ["solved", "hardware"]
exported_at: "2026-12-15T09:30:00.000+00:00"
exported_by: "forum-brain 0.1.0"
---

# Fixing the flux capacitor noise

> Forum post in **Nine Labs #hardware-help** by **Sika**. 14 messages.

**Sika** · 2026-12-01T10:00:00.000+00:00

The noise started after the update.

- attachment: coil.jpg · image/jpeg · 204.1 KB · https://cdn.discordapp.com/...

**chryypt** · 2026-12-01T11:00:00.000+00:00

> reply to @Sika

Did you check the coil?

*reactions: 👍 ×2 · :blobwave: ×1*
```

One thread per file, oldest message first. Mentions show as names instead of raw IDs, and the frontmatter works with Obsidian Dataview.

## If something fails

- **Receiver down during a bulk run:** the run stops. Start the receiver and run again. Finished threads are skipped.
- **Discord rate limit:** the plugin waits and retries.
- **Receiver down for one thread:** the export goes to your clipboard.

## Privacy

The plugin asks for two permissions: `discord` (read what you can read) and `http`. It only talks to Discord and your own machine. The receiver listens on localhost and can't write outside its folder. Chryypt-OS keeps snapshots in memory (24 hours active, 3 days archived).

## Development

```bash
node --test
```

## Support

- [GitHub Sponsors](https://github.com/sponsors/Ry0x7)
- [Ko-fi](https://ko-fi.com/ry0x7)

## License

[MIT](../../LICENSE)
