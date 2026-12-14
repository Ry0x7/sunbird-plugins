# thread-favorites

> Part of the [sunbird-plugins library](../../README.md). Install it from the library index below; the old standalone `sunbird-thread-favorites` repo is being retired in its favor.

A [Sunbird](https://github.com/sunbird-tools/sunbird) plugin for Discord Phoenix that lets you watch every thread in a channel from one dedicated page.

Instead of clicking a channel's **Threads** button and digging through the list, right-click the channel once to favorite it. A **Thread favorites** page then collects active threads from all your favorited channels in one place, so you can monitor support tickets or recurring threads at a glance.

> Work in progress. The implementation lands on a feature branch and merges after review.

## What it does

- Adds **Add to thread favorites** / **Remove from thread favorites** to the channel right-click menu. Right-clicking a thread itself favorites its parent channel.
- Adds a **Threads** entry to the server list and a header button that open a dedicated native page.
- Lists each favorited channel's active threads, newest activity first, with one tap to jump straight into a thread. Forum channels are read from `/channels/{id}/threads`; other channels fall back to the guild's active thread list.
- Refreshes the open page automatically when a thread is created, updated, or deleted in a favorited channel.
- Optionally includes recently archived public threads.
- Persists the favorites locally in Sunbird plugin storage.

## Install

1. Install [Sunbird](https://sunbird.tools/) for your Discord Phoenix client.
2. In Discord, open **Settings → Sunbird → Plugins**.

Choose either install path:

- **Repository:** open **Repositories → + URL** and paste the raw index:
  `https://raw.githubusercontent.com/Ry0x7/sunbird-plugins/main/index.json`
  Then install `thread-favorites` from the listed plugin.
- **Direct file:** press **+ File** and pick [`plugin/thread-favorites.js`](plugin/thread-favorites.js), or press **+ URL** and paste:
  `https://raw.githubusercontent.com/Ry0x7/sunbird-plugins/main/plugins/thread-favorites/plugin/thread-favorites.js`

Adding the bare GitHub repo URL is not the same as adding the index. Sunbird treats `https://github.com/owner/repo` as that repo's latest release `external.json`, which does not exist until a release is published. Use the raw index URL above instead.

The plugin starts immediately. Its settings appear on its page in Sunbird Settings.

## Permissions

| Permission | Why |
| --- | --- |
| `discord` | Read channel/guild names and list each channel's threads through Discord's API. |
| `gateway` | Watch `threadCreate`, `threadUpdate` and `threadDelete` so an open page refreshes on its own. |

No data leaves your client except the Discord API calls your session already makes. In the plugin header these are space-separated (`discord gateway`); a comma-separated value is rejected as an unknown permission.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| Threads per channel | 25 | Maximum threads listed per favorited channel. |
| Include recently archived threads | off | Also list recently archived public threads, not just active ones. |

## Platform notes

The channel right-click menu and the server-list button are desktop-only APIs in Phoenix; on mobile, use the header button to open the page. Page availability follows the client build, and optional APIs are guarded so older builds keep running.

## Development

```sh
npm test
```

The tests run the plugin in a stubbed `phoenix` runtime and cover registration, favoriting, page rendering, archived-thread opt-in, live refresh, and cleanup. They also check that `index.json` is a valid plugin index whose entry resolves to a real file, so the "not a plugin index" install error cannot return.

## Support

If this plugin saves you time, you can support it through:

- [GitHub Sponsors](https://github.com/sponsors/Ry0x7)
- [Ko-fi](https://ko-fi.com/ry0x7)

## License

[MIT](LICENSE). Not affiliated with Discord.
