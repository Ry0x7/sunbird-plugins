# channel-extractor

A [Sunbird](https://github.com/sunbird-tools/sunbird) plugin that sends a channel's messages and full embeds to a webhook, such as a local Chryypt-OS listener. It suits changelog channels, where the useful text lives in embeds.

Part of [sunbird-plugins](../../README.md).

## Install

Install [Sunbird](https://sunbird.tools/), open **Settings -> Sunbird -> Plugins** in Discord, then pick one:

- **Repository:** under **Repositories -> + URL**, paste the index link and install `channel-extractor`.
- **Direct file:** press **+ File** and pick [`plugin/channel-extractor.js`](plugin/channel-extractor.js), or press **+ URL** and paste the file link.

```
Index: https://raw.githubusercontent.com/Ry0x7/sunbird-plugins/main/index.json
File:  https://raw.githubusercontent.com/Ry0x7/sunbird-plugins/main/plugins/channel-extractor/plugin/channel-extractor.js
```

## Use

Set a webhook URL in Settings, then right-click a channel and choose **Extract channel messages**, or run `/extract-channel` inside it. The last 100 messages are sent oldest first.

To send new messages automatically, add channel IDs to **Watched channel IDs**. Edits are sent again, so embeds that Discord adds after posting are captured.

## Permissions

| Permission | Why |
| --- | --- |
| `discord` | Read messages, channel and server names. |
| `gateway` | Hear about new and edited messages in watched channels. |
| `http` | Send payloads to your webhook. |

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| Watched channel IDs | empty | Comma or newline separated. `<#id>` works too. |
| Webhook URL | empty | `http://` or `https://` endpoint that receives the JSON. |

## Webhook payload

```json
{
  "event": "channel_extract",
  "channel": { "id": "555", "name": "changelogs" },
  "guild": { "id": "99", "name": "Nine Labs" },
  "messages": [
    {
      "id": "1",
      "url": "https://discord.com/channels/99/555/1",
      "author": { "id": "u1", "name": "Update Bot (bot)", "is_bot": true },
      "timestamp": "2026-12-15T12:00:00.000Z",
      "edited_timestamp": "",
      "content": "v2.0 is out",
      "embeds": [{ "title": "Version 2.0", "description": "...", "fields": [], "footer": "Build 200" }],
      "attachments": [{ "filename": "notes.png", "url": "https://cdn.example/notes.png" }]
    }
  ]
}
```

`event` is `channel_extract` for manual runs and `channel_message` for watched channels. Embeds also carry `url`, `timestamp`, `color`, `author`, `image` and `thumbnail`.

## Dedupe and rate limits

A message is sent once, and again only if it changes. This is remembered across restarts for the last 1000 messages. Posts go out in batches of 10, at most one per second, and a failed post is retried on the next run.

## Development

```bash
node --test
```

## License

[MIT](../../LICENSE). Not affiliated with Discord.
