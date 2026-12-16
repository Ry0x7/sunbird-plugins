# thread-favorites

A [Sunbird](https://github.com/sunbird-tools/sunbird) plugin that puts the threads from your favorite channels on one page, so you don't have to open each channel's **Threads** list.

Part of [sunbird-plugins](../../README.md).

## Install

Install [Sunbird](https://sunbird.tools/), open **Settings → Sunbird → Plugins** in Discord, then pick one:

- **Repository:** under **Repositories → + URL**, paste the index link and install `thread-favorites`.
- **Direct file:** press **+ File** and pick [`plugin/thread-favorites.js`](plugin/thread-favorites.js), or press **+ URL** and paste the file link.

```
Index: https://raw.githubusercontent.com/Ry0x7/sunbird-plugins/main/index.json
File:  https://raw.githubusercontent.com/Ry0x7/sunbird-plugins/main/plugins/thread-favorites/plugin/thread-favorites.js
```

Use the raw index link, not the GitHub repo URL. Sunbird reads a repo URL as a release file, which doesn't exist here.

## Use

Right-click a channel and choose **Add to thread favorites**. Right-clicking a thread adds its parent channel. Open the page from **Threads** in the server list, or the header button (the only option on mobile).

Threads are listed newest first and refresh as they change.

## Permissions

| Permission | Why |
| --- | --- |
| `discord` | Read channel names and list their threads. |
| `gateway` | Refresh the open page when threads change. |

Nothing leaves your client beyond the Discord calls it already makes.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| Threads per channel | 25 | Most threads shown per channel. |
| Include recently archived threads | off | Also show archived public threads. |

## Development

```sh
npm test
```

## Support

- [GitHub Sponsors](https://github.com/sponsors/Ry0x7)
- [Ko-fi](https://ko-fi.com/ry0x7)

## License

[MIT](../../LICENSE). Not affiliated with Discord.
