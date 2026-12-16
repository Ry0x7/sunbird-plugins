# forum-brain

> Part of the [sunbird-plugins library](../../README.md). Install it from the library index below; the old standalone `sunbird-forum-brain` repo is being retired in its favor.

A [Sunbird](https://github.com/sunbird-tools/sunbird) plugin that exports Discord forum
threads directly to Chryypt-OS (`/api/channels/forum-brain/sync`), and optionally writes
AI-readable Markdown files via a tiny local receiver (`receiver/brain-receiver.mjs`) for
an Obsidian vault, a RAG corpus, or a plain folder.

Built for feeding an AI brain: every thread becomes one Markdown file with a YAML
frontmatter header, hydrated mentions, and a clean chronological transcript that language
models parse without any cleanup.

## What you get

| Piece | What it is |
|---|---|
| `plugin/forum-brain.js` | The Sunbird plugin. Single file, installs via **+ File**, no build step. Defaults to direct Chryypt-OS sync at `http://127.0.0.1:3773`. |
| `receiver/brain-receiver.mjs` | Optional zero-dependency Node server on `127.0.0.1` that writes exported Markdown files to disk. |
| `test/forum-brain.test.mjs` | Full flow tests against a mocked `phoenix` API and fixture Discord data. |

```
Discord Phoenix ──phoenix.discord──> forum threads + messages
       │
   forum-brain.js  formats snapshot + Markdown, POSTs to localhost
       │
       ├──> Chryypt-OS (/api/channels/forum-brain/sync)  persists & trains knowledge (default)
       └──> brain-receiver.mjs (/thread, optional)       writes <root>/<guild>/<channel>/<date>_<thread>_<id>.md
```

## Setup

**1. Install the plugin.** In Discord Phoenix: Settings -> Sunbird -> Plugins -> **+ File**
and pick `plugin/forum-brain.js`. Or add the library repository (Repositories -> + URL):
`https://raw.githubusercontent.com/Ry0x7/sunbird-plugins/main/index.json`
then install `forum-brain` from the list. It starts right away and points at
`http://127.0.0.1:3773` by default.

**2. Check the connection.** On the plugin's settings page press **Test Chryypt-OS**. You
should see "Chryypt-OS is up".

**3. Optional local Markdown files.** If you also want `.md` files written to disk, start
the receiver (Node 18+, no dependencies) pointing `--root` at your vault/corpus folder,
then set **Receiver URL (optional)** to `http://127.0.0.1:8787`:

```bash
node receiver/brain-receiver.mjs --root "C:/path/to/vault/00 Inbox/Discord Forums"
# optional: --port 8787 --host 127.0.0.1
```

The plugin declares two permissions, and only these:

- `discord`: REST calls made as your session (listing guilds, channels, threads, messages)
- `http`: POST exports to `http://127.0.0.1:8787`

Nothing is sent anywhere except Discord itself and your own machine.

## Usage

| Trigger | What it does |
|---|---|
| Channel menu "Export forum to brain" | Right-click a forum (or media) channel to export every post in it. Forum channels have no message composer, so this is the main way to export from the forum view itself. Right-clicking a thread exports its parent forum. |
| `/export-forum` | Exports every thread of the forum (or media) channel you have open. Forum channels have no composer, so run this from inside a thread; it resolves the parent forum. |
| `/export-guild` | Exports every forum channel in the guild of the channel you have open. |
| `/export-all` | Backfill. Walks every forum channel in every guild you are in. |
| Message action "Export thread to brain" | Long-press a message inside a forum thread to export just that thread. If the receiver is down, the export goes to your clipboard instead. |

All command feedback is local (only you see it). Bulk runs show progress as toasts and
finish with an OS notification.

### Settings

| Setting | Default | Meaning |
|---|---|---|
| Chryypt-OS server URL | `http://127.0.0.1:3773` | Loopback Chryypt-OS server URL. Exported threads push directly to `/api/channels/forum-brain/sync` so Chryypt-OS persists them and trains Freebuff knowledge. Non-loopback hosts are ignored. |
| Sync exported threads to Chryypt-OS | on | Push a snapshot (last 50 messages, no user IDs or tokens) of each exported thread directly to the loopback Chryypt-OS server. Turn off to stop sending. |
| Receiver URL (optional) | empty | Optional local `brain-receiver.mjs` URL (e.g. `http://127.0.0.1:8787`) if you also want `.md` files written to disk. |
| Include bot messages | on | Off skips bot/webhook messages entirely. |
| Include reactions | on | Adds a compact `*reactions: ...*` line. |
| Skip unchanged threads | on | Bulk runs skip threads with no new messages since the last export/sync to each target (`lastExport:` and `lastChryyptSync:` are tracked separately). A failed Chryypt-OS sync is retried on the next run. Turn off once to force a full re-export. |
| Delay between API calls | 150 ms | Throttle for staying under Discord rate limits. Raise it if you are in many guilds. |
| Test Chryypt-OS | button | Sends a `forum_brain_test` check to Chryypt-OS and reports stored thread count. |
| Test receiver | button | Checks `/health` on your optional local Markdown receiver. |

### When things go wrong

- **Receiver down during a bulk run:** the run stops instead of hammering a dead endpoint,
  and already-exported threads are remembered, so you can just start the receiver and run
  again.
- **Discord rate limit (429):** the plugin waits for `retry_after` and retries, and paces
  every request with the configurable delay.
- **Single-thread export with the receiver down:** falls back to your clipboard.

## Output format

One file per thread, organized by guild and channel:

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

Why this shape works for AI distillation:

- Frontmatter is queryable metadata: in Obsidian, Dataview can list threads by guild, tag,
  or date without reading bodies.
- One file equals one thread, which is a natural chunk size for summarization and RAG.
- Mentions are hydrated (`@Sika`, `#hardware-help`, `@mod`) instead of raw `<@700111>` IDs,
  so no ID soup in the distilled output.
- Messages are strictly chronological with a uniform `**author** · timestamp` header, and
  replies carry an explicit `> reply to` line, so the conversation structure survives
  flattening.
- Attachments, embeds, and reactions are one-line metadata with URLs, so nothing is lost
  without bloating the transcript.

## Development

```bash
node --test
```

Tests load `plugin/forum-brain.js` into a `node:vm` sandbox with a fully mocked `phoenix`
object and fixture Discord REST data, then drive the commands, the message action, the
rate-limit retry, the receiver-failure paths, and the real receiver over HTTP.

## Privacy

Exports run as your Discord session, see only what you can see, and go over the wire only
to loopback hosts (`127.0.0.1`, `localhost`, `[::1]`). The receiver binds to localhost by
default and refuses paths that escape its root. Chryypt-OS snapshots never include your
Discord token or author/owner user IDs, and the server keeps them in memory only (24 h active,
3 days archived, gone on restart).

## Support

If this saves you time, you can support the work here:

- [GitHub Sponsors](https://github.com/sponsors/Ry0x7)
- [Ko-fi](https://ko-fi.com/ry0x7)

## License

[MIT](LICENSE)
