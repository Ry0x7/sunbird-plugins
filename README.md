# sunbird-plugins

A small library of [Sunbird](https://github.com/sunbird-tools/sunbird) plugins for Discord
Phoenix, by [Ry0x7](https://github.com/Ry0x7). Each plugin is a single JavaScript file with
no build step. This library supersedes the standalone `sunbird-forum-brain` and
`sunbird-thread-favorites` repos, which are being retired (pointer READMEs, then archived).

## Plugins

| Plugin | What it does | Docs |
|---|---|---|
| **channel-extractor** | Extracts channel messages and full embeds (such as changelogs) to a local webhook via right-click, `/extract-channel`, or live watch, with dedupe and rate limiting. | [plugins/channel-extractor](plugins/channel-extractor/README.md) |
| **forum-brain** | Exports Discord forum threads directly to Chryypt-OS (or an optional local Markdown receiver). Triggers: channel right-click menu, `/export-forum`, `/export-guild`, `/export-all`, plus a message action. | [plugins/forum-brain](plugins/forum-brain/README.md) |
| **thread-favorites** | Favorite channels from the right-click menu and see all their threads on one dedicated page, newest first, refreshing live. | [plugins/thread-favorites](plugins/thread-favorites/README.md) |
| **thread-watcher** | Watch channels and forums via gateway events for new or reopened threads, with keyword/tag filters, click-to-jump notifications, and optional webhook alerts. | [plugins/thread-watcher](plugins/thread-watcher/README.md) |

## Install

Add this repository index in Discord Phoenix (Settings -> Sunbird -> Plugins ->
Repositories -> + URL):

```
https://raw.githubusercontent.com/Ry0x7/sunbird-plugins/main/index.json
```

Then install either plugin from the list. Or install a file directly with **+ URL**:

- channel-extractor: `https://raw.githubusercontent.com/Ry0x7/sunbird-plugins/main/plugins/channel-extractor/plugin/channel-extractor.js`
- forum-brain: `https://raw.githubusercontent.com/Ry0x7/sunbird-plugins/main/plugins/forum-brain/plugin/forum-brain.js`
- thread-favorites: `https://raw.githubusercontent.com/Ry0x7/sunbird-plugins/main/plugins/thread-favorites/plugin/thread-favorites.js`
- thread-watcher: `https://raw.githubusercontent.com/Ry0x7/sunbird-plugins/main/plugins/thread-watcher/plugin/thread-watcher.js`

forum-brain defaults to pushing exports directly to Chryypt-OS at `http://127.0.0.1:3773`
(zero extra processes required), and can optionally also write `.md` files to disk using
its local receiver (`node receiver/brain-receiver.mjs`), see its README.

## Layout

```
index.json                          library index Sunbird reads
plugins/
  channel-extractor/
    plugin/channel-extractor.js     the plugin (single file, permissions: discord gateway http)
    test/                           extraction, dedupe, rate limit, live watch and header tests
  forum-brain/
    plugin/forum-brain.js           the plugin (single file, permissions: discord http)
    receiver/brain-receiver.mjs     localhost file writer it POSTs exports to
    test/                           mocked-phoenix flow tests + header regression test
  thread-favorites/
    plugin/thread-favorites.js      the plugin (single file, permissions: discord gateway)
    test/                           registration, page, fallback and header tests
  thread-watcher/
    plugin/thread-watcher.js        the plugin (single file, permissions: discord gateway http)
    test/                           gateway event, filter, notification, webhook and header tests
test/index.test.mjs                 validates the library index and all plugin headers
```

## Development

```bash
node --test
```

Tests run every plugin in a mocked `phoenix` sandbox against fixture Discord REST data, so
no live Discord session is needed. Known gotcha, now covered by regression tests: Sunbird
splits `@permissions` on whitespace, so `discord,http` is read as one unknown token and the
installer refuses the plugin. Always write permissions space-separated.

## Support

If these save you time, you can support the work here:

- [GitHub Sponsors](https://github.com/sponsors/Ry0x7)
- [Ko-fi](https://ko-fi.com/ry0x7)

## License

[MIT](LICENSE)
