# VideoMark for Obsidian

Sync your [VideoMark](https://videomark.online) AI video notes into Obsidian with two-way editing, Obsidian Properties frontmatter, and built-in protection for original video links.

## Features

- **Easy setup:** Paste your 90-day sync token from VideoMark Telegram Mini App (**Settings → Obsidian Sync**) and click **Sync now**.
- **Clean vault structure:** Organizes notes into `VideoMark/<folder>/<note_title>.md` (configurable root folder, plus an optional flat-folder mode).
- **Native Obsidian Properties:** Stores `videomark_id`, `title`, `folder`, `source`, `platform`, `language`, `tags`, `created`, and `updated` in YAML frontmatter, while preserving any extra custom properties you add in Obsidian (`aliases`, `rating`, `status`, etc.).
- **Safe two-way sync:** Edits to note title, folder, tags, or Markdown body in Obsidian sync back to VideoMark.
- **Protected metadata:** Original video links (`source`), `platform`, `language`, and `created` timestamps are read-only and verified server-side so broken or unsafe URLs can never be pushed back.
- **Safe conflict handling (Mini App priority):** If the same note is edited in both VideoMark Mini App and Obsidian before syncing, the VideoMark version wins on the canonical file and your local Obsidian draft is saved as a separate `(Obsidian conflict ...).md` copy so no edits are ever lost.
- **Desktop & Mobile:** Built with Obsidian's native `requestUrl` API (`isDesktopOnly: false`), compatible with Windows, macOS, Linux, iOS, and Android.

## Setup

1. Open the **VideoMark** Telegram Mini App → **Settings** → **Obsidian Sync**.
2. Tap **Generate sync token** and copy the token.
3. In Obsidian, open **Settings → VideoMark**, paste your sync token, and click **Test connection**.
4. Click the VideoMark ribbon icon or run **VideoMark: Sync notes now** from the Command Palette.

## Development

```bash
npm install
npm test
npm run build
```

For manual installation in a vault during development, copy `main.js`, `manifest.json`, and `styles.css` into `<YourVault>/.obsidian/plugins/videomark/`.

## License

MIT
