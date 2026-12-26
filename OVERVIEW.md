Quick Bookmarks lets you save numbered jump points to highlighted passages inside a Paseo conversation without opening a side panel.

Highlight any passage of two or more characters in a chat thread and click the bookmark button to save it. When the Quote plugin is installed, the bookmark icon attaches inside the Quote selection bar for chat selections. When Quote is not installed, a compact floating Bookmark button appears above the selected text instead.

Saved bookmarks appear as small numbers (1 through 9) directly below the left-side conversation dash rail. Click a number to scroll to that passage and briefly highlight it in gold. Hover a number to preview the saved snippet or click the close button on the preview card to remove it. Saving the exact same passage twice reuses the existing slot, and saving a tenth bookmark replaces the oldest slot in that thread.

## Setup and compatibility

No accounts, tokens, or external tools are required. Quick Bookmarks requires Paseo 0.22.3 or newer and runs on desktop and web clients only. On iOS and Android, the plugin is a no-op because mobile text selection uses the native platform menu.

## Data access and limits

Bookmarks are stored locally in the client browser's `localStorage` keyed by agent thread ID. Each entry stores the selected text (up to 220 characters), up to 32 characters of surrounding context on each side for disambiguation, the message ID when available, and the scroll position. No data is sent to external servers or agent providers. Saved entries remain in browser storage after uninstall until cleared.

In very long virtualized threads where older messages are no longer loaded in the page, jumping is best-effort and shows a notice if the passage cannot be located.
