# Quick Bookmarks for Paseo

Highlight text in a Paseo conversation to save numbered quick-jump bookmarks right below the left-side conversation dash rail — with no side panel required.

![Quick Bookmarks screenshot](assets/screenshot.png)

## Features

- **Highlight to bookmark:** Select any passage in a chat thread and click the bookmark button.
- **Quote bar integration with standalone fallback:** Attaches a matching bookmark icon inside the Quote plugin's selection bar when Quote is installed, and falls back to its own compact floating **Bookmark** pill when Quote is not installed.
- **Numbered left-rail jumps (1–9):** Small numbers appear directly below the left-side dash rail. Click any number to scroll straight to the exact passage with a brief gold highlight.
- **Hover preview and delete:** Hover a number to read a short snippet and click `×` to remove it.
- **Smart slot rotation:** Holds up to 9 bookmarks per thread; saving a 10th replaces the oldest slot instead of wiping out recent saves.
- **Local-only storage:** Stores bookmarks locally in browser storage per thread. Sends nothing over the network.

## Install

```bash
paseo plugin add github:tanglefast23/paseo-quick-bookmarks
```

## Development

```bash
npm install
npm run typecheck
```

## License

MIT
