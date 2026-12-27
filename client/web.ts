import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Platform } from "react-native";
import {
  addBookmarkEntry,
  normalizeSnippet,
  parseBookmarks,
  removeBookmarkEntry,
  storageKeyForAgent,
  stripWhitespace,
  type BookmarkEntry,
} from "./storage";

/*
 * Quick Bookmarks for Paseo desktop and web.
 *
 * - Attaches a matching bookmark button inside the Quote plugin's selection bar
 *   when `[data-paseo-quote]` is installed and showing a valid chat selection.
 * - Falls back to its own compact floating "Bookmark" pill when Quote is not
 *   installed.
 * - Renders subtle numbered jump buttons (1..9) right below Paseo's left-side
 *   conversation dash rail (`[data-testid="chat-outline-rail"]`).
 * - Hovering a number shows a snippet preview with a delete (×) button.
 * - Clicking a number scrolls smoothly to the saved highlight, waits for scroll
 *   to settle, and flashes the exact passage in warm gold.
 *
 * On iOS and Android, returns a no-op cleanup.
 */

// ---------------------------------------------------------------------------
// Host DOM selectors (Paseo 0.22+)

const CHAT_SCROLL = '[data-testid="agent-chat-scroll"]';
const OUTLINE_RAIL = '[data-testid="chat-outline-rail"]';
const OUTLINE_TICK = '[data-testid^="chat-outline-tick-"], [data-testid^="chat-outline-range-tick-"]';
const PANE = '[data-testid^="workspace-pane-"]';
const ACTIVE_AGENT_TAB = '[data-testid^="workspace-tab-agent_"][aria-selected="true"]';
const AGENT_TAB_PREFIX = "workspace-tab-agent_";
const MESSAGE_ATTR = "data-message-id";
const QUOTE_HOST = "[data-paseo-quote]";
const INJECTED_BTN_ATTR = "data-paseo-quick-bookmark";
const OVERLAY_HOST_ATTR = "data-paseo-quick-bookmarks-ui";

// ---------------------------------------------------------------------------
// Minimal DOM interfaces (keeps tsconfig free of DOM lib)

interface DomRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

interface DomEvent {
  readonly type: string;
  readonly target: DomNode | null;
  preventDefault(): void;
  stopPropagation(): void;
}

type DomListener = (event: DomEvent) => void;

interface DomEventTarget {
  addEventListener(type: string, listener: DomListener, capture?: boolean): void;
  removeEventListener(type: string, listener: DomListener, capture?: boolean): void;
}

interface DomNode extends DomEventTarget {
  readonly nodeType: number;
  textContent: string | null;
  readonly parentElement: DomElement | null;
  readonly isConnected: boolean;
  readonly childNodes: ArrayLike<DomNode>;
  appendChild<T extends DomNode>(child: T): T;
  removeChild<T extends DomNode>(child: T): T;
  contains?(other: DomNode | null): boolean;
}

interface DomStyle {
  display: string;
  setProperty(name: string, value: string, priority?: string): void;
  readonly color: string;
  readonly backgroundColor: string;
  readonly fontFamily: string;
}

interface DomShadowRoot extends DomNode {
  innerHTML: string;
  querySelector(selector: string): DomElement | null;
  querySelectorAll(selector: string): ArrayLike<DomElement>;
}

interface DomElement extends DomNode {
  readonly style: DomStyle;
  readonly shadowRoot: DomShadowRoot | null;
  readonly offsetWidth: number;
  readonly offsetHeight: number;
  scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  innerHTML: string;
  className: string;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  closest(selector: string): DomElement | null;
  querySelector(selector: string): DomElement | null;
  querySelectorAll(selector: string): ArrayLike<DomElement>;
  getBoundingClientRect(): DomRect;
  attachShadow(init: { mode: "open" }): DomShadowRoot;
  click?(): void;
  remove(): void;
  scrollTo?(options: { top: number; behavior?: "smooth" | "auto" }): void;
  scrollIntoView?(options?: { behavior?: "smooth" | "auto"; block?: "center" | "nearest" }): void;
  insertAdjacentElement?(position: "afterend" | "beforeend", element: DomElement): DomElement | null;
}

interface DomRange {
  readonly startContainer: DomNode;
  readonly startOffset: number;
  readonly endContainer: DomNode;
  readonly endOffset: number;
  readonly commonAncestorContainer: DomNode;
  setStart(node: DomNode, offset: number): void;
  setEnd(node: DomNode, offset: number): void;
  selectNodeContents(node: DomNode): void;
  getBoundingClientRect(): DomRect;
  getClientRects(): ArrayLike<DomRect>;
  toString(): string;
}

interface DomSelection {
  readonly rangeCount: number;
  readonly isCollapsed: boolean;
  getRangeAt(index: number): DomRange;
  removeAllRanges(): void;
  toString(): string;
}

interface DomDocument extends DomEventTarget {
  readonly body: DomElement | null;
  readonly documentElement: DomElement | null;
  createElement(tag: string): DomElement;
  createRange(): DomRange;
  querySelector(selector: string): DomElement | null;
  querySelectorAll(selector: string): ArrayLike<DomElement>;
  getSelection(): DomSelection | null;
}

interface DomStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface DomMutationObserver {
  observe(target: DomNode, options: Record<string, unknown>): void;
  disconnect(): void;
}

interface DomWindow extends DomEventTarget {
  readonly innerWidth: number;
  readonly innerHeight: number;
  readonly location?: { readonly pathname?: string };
  readonly localStorage?: DomStorage;
  getComputedStyle(element: DomElement): DomStyle;
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
  setInterval(fn: () => void, ms: number): number;
  clearInterval(id: number): void;
  requestAnimationFrame(fn: () => void): number;
  cancelAnimationFrame(id: number): void;
}

interface DomGlobals {
  document?: DomDocument;
  window?: DomWindow;
  MutationObserver?: new (cb: () => void) => DomMutationObserver;
}

const g = globalThis as unknown as DomGlobals;

// ---------------------------------------------------------------------------
// Icons & helpers

const BOOKMARK_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/></svg>`;
const CHECK_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;
const CLOSE_SVG = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function parseRgb(color: string): [number, number, number] | null {
  const m = color.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function isDarkColor(color: string): boolean {
  const rgb = parseRgb(color);
  if (!rgb) return true;
  const luminance = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
  return luminance < 0.5;
}

function readThemePalette(doc: DomDocument, win: DomWindow, anchor: DomElement | null) {
  let dark = true;
  let font = "system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
  let cur: DomElement | null = anchor ?? doc.body;
  while (cur) {
    const cs = win.getComputedStyle(cur);
    if (cs.fontFamily) font = cs.fontFamily;
    if (cs.backgroundColor && cs.backgroundColor !== "rgba(0, 0, 0, 0)" && cs.backgroundColor !== "transparent") {
      dark = isDarkColor(cs.backgroundColor);
      break;
    }
    cur = cur.parentElement;
  }

  if (dark) {
    return {
      dark: true,
      font,
      bg: "#1e1f22",
      bgHover: "rgba(255, 255, 255, 0.1)",
      border: "rgba(255, 255, 255, 0.13)",
      fg: "#f2f3f5",
      muted: "rgba(242, 243, 245, 0.65)",
      accent: "#f5c451",
      accentBg: "rgba(245, 196, 81, 0.16)",
      shadow: "0 8px 24px rgba(0, 0, 0, 0.45)",
    };
  }
  return {
    dark: false,
    font,
    bg: "#ffffff",
    bgHover: "rgba(0, 0, 0, 0.06)",
    border: "rgba(0, 0, 0, 0.12)",
    fg: "#18181b",
    muted: "rgba(24, 24, 27, 0.62)",
    accent: "#b7791f",
    accentBg: "rgba(217, 155, 38, 0.16)",
    shadow: "0 8px 24px rgba(0, 0, 0, 0.14)",
  };
}

// ---------------------------------------------------------------------------
// Local storage helpers (fail closed on write error)

function loadBookmarks(win: DomWindow, agentId: string): BookmarkEntry[] {
  try {
    return parseBookmarks(win.localStorage?.getItem(storageKeyForAgent(agentId)));
  } catch {
    return [];
  }
}

function saveBookmarks(win: DomWindow, agentId: string, list: readonly BookmarkEntry[]): boolean {
  try {
    if (!win.localStorage) return false;
    const key = storageKeyForAgent(agentId);
    if (list.length === 0) {
      win.localStorage.removeItem(key);
    } else {
      win.localStorage.setItem(key, JSON.stringify(list));
    }
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Agent & DOM discovery (strictly pane-local to avoid cross-pane leaks)

function isVisibleElement(el: DomElement | null): el is DomElement {
  if (!el || !el.isConnected) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

function resolveAgentIdForScroll(doc: DomDocument, win: DomWindow, scrollEl: DomElement): string | null {
  const pane = scrollEl.closest(PANE);
  if (pane) {
    const tabs = pane.querySelectorAll(ACTIVE_AGENT_TAB);
    let found: string | null = null;
    for (let i = 0; i < tabs.length; i++) {
      const tab = tabs[i];
      if (!isVisibleElement(tab)) continue;
      const testId = tab.getAttribute("data-testid") ?? "";
      if (testId.startsWith(AGENT_TAB_PREFIX)) {
        const id = testId.slice(AGENT_TAB_PREFIX.length);
        if (id) {
          if (found && found !== id) return null; // ambiguous
          found = id;
        }
      }
    }
    return found;
  }

  // Single-pane / mobile-width fallback: only when no split panes exist.
  const allPanes = doc.querySelectorAll(PANE);
  if (allPanes.length === 0) {
    const tabs = doc.querySelectorAll(ACTIVE_AGENT_TAB);
    let found: string | null = null;
    for (let i = 0; i < tabs.length; i++) {
      const tab = tabs[i];
      if (!isVisibleElement(tab)) continue;
      const testId = tab.getAttribute("data-testid") ?? "";
      if (testId.startsWith(AGENT_TAB_PREFIX)) {
        const id = testId.slice(AGENT_TAB_PREFIX.length);
        if (id) {
          if (found && found !== id) return null;
          found = id;
        }
      }
    }
    if (found) return found;
  }

  const pathname = win.location?.pathname ?? "";
  const match = pathname.match(/\/agents\/([^/?#]+)/);
  return match?.[1] ?? null;
}

function findVisibleOutlineRail(scrollEl: DomElement): DomElement | null {
  const scope = scrollEl.closest(PANE);
  if (scope) {
    const rails = scope.querySelectorAll(OUTLINE_RAIL);
    for (let i = 0; i < rails.length; i++) {
      const rail = rails[i];
      if (isVisibleElement(rail)) return rail;
    }
    return null;
  }

  // Walk up a few ancestors only (never document-wide so split panes never borrow rails).
  let cur: DomElement | null = scrollEl.parentElement;
  for (let depth = 0; depth < 6 && cur; depth++) {
    const rails = cur.querySelectorAll(OUTLINE_RAIL);
    for (let i = 0; i < rails.length; i++) {
      const rail = rails[i];
      if (isVisibleElement(rail)) return rail;
    }
    cur = cur.parentElement;
  }
  return null;
}

function getVisibleChatScrolls(doc: DomDocument): DomElement[] {
  const all = doc.querySelectorAll(CHAT_SCROLL);
  const visible: DomElement[] = [];
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (!el || !el.isConnected) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width >= 120 && rect.height >= 120) {
      visible.push(el);
    }
  }
  return visible;
}

function findQuoteHost(doc: DomDocument): DomElement | null {
  const host = doc.querySelector(QUOTE_HOST);
  return host && host.isConnected ? host : null;
}

function isQuoteBarVisible(doc: DomDocument): DomElement | null {
  const host = findQuoteHost(doc);
  if (!host) return null;
  if (host.style.display === "none") return null;
  const bar = host.shadowRoot?.querySelector(".bar") ?? null;
  if (!isVisibleElement(bar)) return null;
  return host;
}

// ---------------------------------------------------------------------------
// Selection snapshot & whitespace-agnostic text search

interface SelectionSnapshot {
  readonly agentId: string;
  readonly scrollEl: DomElement;
  readonly text: string;
  readonly prefix: string;
  readonly suffix: string;
  readonly messageId: string | null;
  readonly scrollRatio: number;
  readonly rect: DomRect;
}

function elementOf(node: DomNode | null): DomElement | null {
  if (!node) return null;
  return node.nodeType === 1 ? (node as DomElement) : node.parentElement;
}

/**
 * Computes exact prefix/suffix around the real selection range inside `container`
 * using Range measurement instead of `indexOf` (so repeated words get their true context).
 */
function extractContextFromRange(
  doc: DomDocument,
  container: DomElement,
  range: DomRange,
): { prefix: string; suffix: string } {
  try {
    const preRange = doc.createRange();
    preRange.selectNodeContents(container);
    preRange.setEnd(range.startContainer, range.startOffset);
    const before = preRange.toString();

    const postRange = doc.createRange();
    postRange.selectNodeContents(container);
    postRange.setStart(range.endContainer, range.endOffset);
    const after = postRange.toString();

    return {
      prefix: before.slice(-40),
      suffix: after.slice(0, 40),
    };
  } catch {
    return { prefix: "", suffix: "" };
  }
}

function captureSelection(doc: DomDocument, win: DomWindow): SelectionSnapshot | null {
  const sel = doc.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;

  const range = sel.getRangeAt(0);
  const startEl = elementOf(range.startContainer);
  const endEl = elementOf(range.endContainer);
  const scrollEl = startEl?.closest(CHAT_SCROLL) ?? null;
  if (!scrollEl || !endEl || endEl.closest(CHAT_SCROLL) !== scrollEl) return null;

  const cleanText = normalizeSnippet(sel.toString());
  if (!cleanText || stripWhitespace(cleanText).length < 2) return null;

  const rect = range.getBoundingClientRect();
  if (rect.width <= 0 && rect.height <= 0) return null;

  const agentId = resolveAgentIdForScroll(doc, win, scrollEl);
  if (!agentId) return null;

  const messageEl = startEl?.closest(`[${MESSAGE_ATTR}]`) ?? null;
  const messageId = messageEl?.getAttribute(MESSAGE_ATTR) ?? null;
  const { prefix, suffix } = extractContextFromRange(doc, messageEl ?? scrollEl, range);

  const maxScroll = Math.max(1, scrollEl.scrollHeight - scrollEl.clientHeight);
  const scrollRatio = clamp(scrollEl.scrollTop / maxScroll, 0, 1);

  return {
    agentId,
    scrollEl,
    text: cleanText,
    prefix,
    suffix,
    messageId,
    scrollRatio,
    rect,
  };
}

function collectTextNodes(root: DomNode, out: DomNode[]): void {
  const children = root.childNodes;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (!child) continue;
    if (child.nodeType === 3) {
      if (child.textContent) out.push(child);
    } else if (child.nodeType === 1) {
      collectTextNodes(child, out);
    }
  }
}

/**
 * Finds the best matching DOM Range for `bookmark` inside `root` by stripping
 * all whitespace on both sides so inline code, bold, and punctuation match cleanly.
 */
function findTextRange(doc: DomDocument, root: DomElement, bookmark: BookmarkEntry): DomRange | null {
  const needle = stripWhitespace(bookmark.text).toLowerCase();
  if (needle.length < 2) return null;

  const textNodes: DomNode[] = [];
  collectTextNodes(root, textNodes);
  if (textNodes.length === 0) return null;

  let compact = "";
  const map: Array<{ node: DomNode; offset: number }> = [];

  for (const node of textNodes) {
    const str = node.textContent ?? "";
    for (let i = 0; i < str.length; i++) {
      const ch = str[i]!;
      if (/\s/.test(ch)) continue;
      const lower = ch.toLowerCase();
      for (let k = 0; k < lower.length; k++) {
        compact += lower[k]!;
        map.push({ node, offset: i });
      }
    }
  }

  const needleCandidates = [needle, needle.slice(0, 80), needle.slice(0, 40)].filter(
    (s, idx, arr) => s.length >= 2 && arr.indexOf(s) === idx,
  );

  const pref = stripWhitespace(bookmark.prefix).toLowerCase();
  const suff = stripWhitespace(bookmark.suffix).toLowerCase();

  for (const query of needleCandidates) {
    let bestIdx = -1;
    let bestScore = -1;
    let searchFrom = 0;
    while (true) {
      const idx = compact.indexOf(query, searchFrom);
      if (idx < 0) break;
      let score = 0;
      if (pref) {
        const before = compact.slice(Math.max(0, idx - pref.length - 4), idx);
        const probe = pref.slice(-14);
        if (probe && before.includes(probe)) score += 2;
      }
      if (suff) {
        const after = compact.slice(idx + query.length, idx + query.length + suff.length + 4);
        const probe = suff.slice(0, 14);
        if (probe && after.includes(probe)) score += 2;
      }
      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
      searchFrom = idx + 1;
    }

    if (bestIdx >= 0) {
      const startPos = map[bestIdx];
      const endPos = map[bestIdx + query.length - 1];
      if (startPos && endPos) {
        const range = doc.createRange();
        range.setStart(startPos.node, startPos.offset);
        const endLen = endPos.node.textContent?.length ?? 0;
        range.setEnd(endPos.node, Math.min(endLen, endPos.offset + 1));
        return range;
      }
    }
  }

  return null;
}

function escapeAttrValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

const LOAD_EARLIER_RE =
  /^(?:(?:load|show|view)\s+(?:earlier|older|more|previous)(?:\s+(?:messages?|history|turns?))?|(?:earlier|older|previous)\s+(?:messages?|history|turns?))$/i;

function findLoadEarlierButton(scrollEl: DomElement): DomElement | null {
  const buttons = scrollEl.querySelectorAll('button, [role="button"]');
  for (let i = 0; i < buttons.length; i++) {
    const btn = buttons[i];
    if (!isVisibleElement(btn)) continue;
    if (btn.getAttribute("disabled") !== null || btn.getAttribute("aria-disabled") === "true") {
      continue;
    }
    if (btn.closest(`[${MESSAGE_ATTR}]`)) continue;
    const label = normalizeSnippet(btn.textContent ?? "");
    if (!label || label.length > 48) continue;
    if (LOAD_EARLIER_RE.test(label)) return btn;
  }
  return null;
}

function setScrollTopImmediate(scrollEl: DomElement, top: number): void {
  if (scrollEl.scrollTo) {
    scrollEl.scrollTo({ top, behavior: "auto" });
  } else {
    scrollEl.scrollTop = top;
  }
}

// ---------------------------------------------------------------------------
// Styles for our shadow UI

const UI_STYLE = `
:host {
  all: initial;
  font-family: var(--pqb-font, system-ui, -apple-system, BlinkMacSystemFont, sans-serif);
}

.fallback-pill {
  position: fixed;
  z-index: 2147483001;
  display: none;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border-radius: 9px;
  border: 1px solid var(--pqb-border);
  background: var(--pqb-bg);
  color: var(--pqb-fg);
  box-shadow: var(--pqb-shadow);
  font-size: 12.5px;
  font-weight: 500;
  line-height: 16px;
  cursor: pointer;
  pointer-events: auto;
  user-select: none;
  -webkit-user-select: none;
  transition: background 120ms ease, transform 120ms ease;
}
.fallback-pill:hover {
  background: var(--pqb-bg-hover);
}
.fallback-pill svg {
  display: block;
  flex-shrink: 0;
  color: var(--pqb-accent);
}

.rail-stack {
  position: fixed;
  z-index: 40;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  pointer-events: auto;
  user-select: none;
  -webkit-user-select: none;
}

.bm-num {
  all: unset;
  box-sizing: border-box;
  width: 20px;
  height: 18px;
  border-radius: 5px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 1;
  color: var(--pqb-muted);
  background: transparent;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease, transform 120ms ease;
}
.bm-num:hover,
.bm-num:focus-visible,
.bm-num[data-active="true"] {
  color: var(--pqb-accent);
  background: var(--pqb-accent-bg);
  outline: none;
}
.bm-num:active {
  transform: scale(0.92);
}

.tooltip {
  position: fixed;
  z-index: 2147483002;
  display: none;
  align-items: flex-start;
  gap: 8px;
  max-width: 260px;
  padding: 7px 9px;
  border-radius: 9px;
  border: 1px solid var(--pqb-border);
  background: var(--pqb-bg);
  color: var(--pqb-fg);
  box-shadow: var(--pqb-shadow);
  font-size: 12px;
  line-height: 16px;
  pointer-events: auto;
}
.tooltip-badge {
  flex-shrink: 0;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--pqb-accent-bg);
  color: var(--pqb-accent);
  font-size: 10.5px;
  font-weight: 600;
  margin-top: 1px;
}
.tooltip-text {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--pqb-fg);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.tooltip-del {
  all: unset;
  flex-shrink: 0;
  width: 18px;
  height: 18px;
  border-radius: 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--pqb-muted);
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}
.tooltip-del:hover {
  background: var(--pqb-bg-hover);
  color: var(--pqb-fg);
}

.toast {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 2147483003;
  display: none;
  align-items: center;
  gap: 6px;
  padding: 7px 11px;
  border-radius: 9px;
  border: 1px solid var(--pqb-border);
  background: var(--pqb-bg);
  color: var(--pqb-fg);
  box-shadow: var(--pqb-shadow);
  font-size: 12.5px;
  line-height: 16px;
  pointer-events: none;
}
.toast svg {
  color: var(--pqb-accent);
  flex-shrink: 0;
}

.flash-rect {
  position: fixed;
  z-index: 2147482800;
  pointer-events: none;
  border-radius: 4px;
  background: rgba(245, 196, 81, 0.36);
  box-shadow: 0 0 0 2px rgba(245, 196, 81, 0.55);
  animation: pqb-pulse 1.6s ease-out forwards;
}

@keyframes pqb-pulse {
  0% { opacity: 0.95; }
  55% { opacity: 0.72; }
  100% { opacity: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .flash-rect {
    animation: none;
    opacity: 0.75;
  }
}
`;

// ---------------------------------------------------------------------------
// Shared singleton registry across daemons/reloads

interface BookmarkRegistry {
  readonly clients: PluginClientContext[];
  dispose: (() => void) | null;
}

const REGISTRY_KEY = "__paseoQuickBookmarksV1";

function getRegistry(): BookmarkRegistry {
  const scope = globalThis as unknown as Record<string, BookmarkRegistry | undefined>;
  return (scope[REGISTRY_KEY] ??= {
    clients: [],
    dispose: null,
  });
}

// ---------------------------------------------------------------------------
// Controller

function createQuickBookmarksController(): () => void {
  const doc = g.document!;
  const win = g.window!;

  const host = doc.createElement("div");
  host.setAttribute(OVERLAY_HOST_ATTR, "");
  for (const [prop, val] of [
    ["position", "fixed"],
    ["top", "0"],
    ["left", "0"],
    ["width", "0"],
    ["height", "0"],
    ["z-index", "40"],
    ["pointer-events", "none"],
  ] as const) {
    host.style.setProperty(prop, val, "important");
  }

  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `
    <style>${UI_STYLE}</style>
    <button class="fallback-pill" type="button" aria-label="Bookmark selection">${BOOKMARK_SVG}<span>Bookmark</span></button>
    <div class="rails-layer"></div>
    <div class="tooltip" role="tooltip">
      <span class="tooltip-badge"></span>
      <span class="tooltip-text"></span>
      <button class="tooltip-del" type="button" title="Remove bookmark" aria-label="Remove bookmark">${CLOSE_SVG}</button>
    </div>
    <div class="toast" role="status">${BOOKMARK_SVG}<span class="toast-msg"></span></div>
    <div class="flash-layer"></div>
  `;

  doc.body?.appendChild(host);

  const fallbackPill = shadow.querySelector(".fallback-pill")!;
  const railsLayer = shadow.querySelector(".rails-layer")!;
  const tooltip = shadow.querySelector(".tooltip")!;
  const tooltipBadge = shadow.querySelector(".tooltip-badge")!;
  const tooltipText = shadow.querySelector(".tooltip-text")!;
  const tooltipDel = shadow.querySelector(".tooltip-del")!;
  const toastEl = shadow.querySelector(".toast")!;
  const toastMsg = shadow.querySelector(".toast-msg")!;
  const flashLayer = shadow.querySelector(".flash-layer")!;

  let activeSelection: SelectionSnapshot | null = null;
  let pointerIsDown = false;
  let selectionTimer = 0;
  let toastTimer = 0;
  let tooltipHideTimer = 0;
  let flashTimer = 0;
  let iconResetTimer = 0;
  let jumpTimer = 0;
  let jumpRaf = 0;
  let jumpToken = 0;
  let layoutRaf = 0;
  let lastRailSignature = "";
  let scrollElIds = new WeakMap<DomElement, number>();
  let nextScrollElId = 1;
  let hoveredBookmark: { agentId: string; scrollEl: DomElement; bookmark: BookmarkEntry; index: number } | null = null;
  let quoteObserver: DomMutationObserver | null = null;
  let observedQuoteHost: DomElement | null = null;

  const idOfScrollEl = (el: DomElement): number => {
    let id = scrollElIds.get(el);
    if (!id) {
      id = nextScrollElId++;
      scrollElIds.set(el, id);
    }
    return id;
  };

  const applyTheme = (anchor: DomElement | null) => {
    const p = readThemePalette(doc, win, anchor);
    host.style.setProperty("--pqb-font", p.font);
    host.style.setProperty("--pqb-bg", p.bg);
    host.style.setProperty("--pqb-bg-hover", p.bgHover);
    host.style.setProperty("--pqb-border", p.border);
    host.style.setProperty("--pqb-fg", p.fg);
    host.style.setProperty("--pqb-muted", p.muted);
    host.style.setProperty("--pqb-accent", p.accent);
    host.style.setProperty("--pqb-accent-bg", p.accentBg);
    host.style.setProperty("--pqb-shadow", p.shadow);
  };

  const showToast = (text: string) => {
    win.clearTimeout(toastTimer);
    toastMsg.textContent = text;
    toastEl.style.setProperty("display", "flex");
    toastTimer = win.setTimeout(() => {
      toastEl.style.setProperty("display", "none");
    }, 1800);
  };

  const hideFallbackPill = () => {
    fallbackPill.style.setProperty("display", "none");
  };

  const showFallbackPill = (snap: SelectionSnapshot) => {
    applyTheme(snap.scrollEl);
    fallbackPill.style.setProperty("display", "flex");
    const w = fallbackPill.offsetWidth || 96;
    const h = fallbackPill.offsetHeight || 28;
    const gap = 8;
    const left = clamp(snap.rect.left + snap.rect.width / 2 - w / 2, gap, win.innerWidth - w - gap);
    const above = snap.rect.top - h - gap;
    const below = snap.rect.bottom + gap;
    const top = above >= gap ? above : clamp(below, gap, win.innerHeight - h - gap);
    fallbackPill.style.setProperty("left", `${Math.round(left)}px`);
    fallbackPill.style.setProperty("top", `${Math.round(top)}px`);
  };

  const hideTooltip = () => {
    win.clearTimeout(tooltipHideTimer);
    hoveredBookmark = null;
    tooltip.style.setProperty("display", "none");
  };

  const scheduleHideTooltip = () => {
    win.clearTimeout(tooltipHideTimer);
    tooltipHideTimer = win.setTimeout(() => {
      hideTooltip();
    }, 180);
  };

  const showTooltipFor = (
    btn: DomElement,
    agentId: string,
    scrollEl: DomElement,
    bookmark: BookmarkEntry,
    index: number,
  ) => {
    win.clearTimeout(tooltipHideTimer);
    hoveredBookmark = { agentId, scrollEl, bookmark, index };
    tooltipBadge.textContent = `#${index + 1}`;
    tooltipText.textContent = bookmark.preview;
    tooltip.style.setProperty("display", "flex");
    const btnRect = btn.getBoundingClientRect();
    const tipW = tooltip.offsetWidth || 220;
    const tipH = tooltip.offsetHeight || 44;
    const left = clamp(btnRect.right + 8, 8, win.innerWidth - tipW - 8);
    const top = clamp(btnRect.top - 4, 8, win.innerHeight - tipH - 8);
    tooltip.style.setProperty("left", `${Math.round(left)}px`);
    tooltip.style.setProperty("top", `${Math.round(top)}px`);
  };

  const cancelPendingJump = () => {
    jumpToken++;
    win.clearTimeout(jumpTimer);
    if (jumpRaf) {
      win.cancelAnimationFrame(jumpRaf);
      jumpRaf = 0;
    }
  };

  const flashRects = (rects: readonly DomRect[], clipRect: DomRect) => {
    win.clearTimeout(flashTimer);
    flashLayer.innerHTML = "";
    const capped = rects.slice(0, 14);
    for (const r of capped) {
      if (r.width <= 0 || r.height <= 0) continue;
      if (r.bottom < clipRect.top || r.top > clipRect.bottom) continue;
      const box = doc.createElement("div");
      box.className = "flash-rect";
      box.style.setProperty("left", `${Math.round(r.left - 2)}px`);
      box.style.setProperty("top", `${Math.round(r.top - 1)}px`);
      box.style.setProperty("width", `${Math.round(r.width + 4)}px`);
      box.style.setProperty("height", `${Math.round(r.height + 2)}px`);
      flashLayer.appendChild(box);
    }
    flashTimer = win.setTimeout(() => {
      flashLayer.innerHTML = "";
    }, 1650);
  };

  const waitForScrollSettle = (
    scrollEl: DomElement,
    token: number,
    onSettled: () => void,
    maxWaitMs = 1100,
  ) => {
    const start = Date.now();
    let lastTop = scrollEl.scrollTop;
    let stableFrames = 0;

    const tick = () => {
      if (token !== jumpToken || !scrollEl.isConnected) return;
      const curTop = scrollEl.scrollTop;
      if (Math.abs(curTop - lastTop) < 1) {
        stableFrames++;
      } else {
        stableFrames = 0;
        lastTop = curTop;
      }
      if (stableFrames >= 3 || Date.now() - start >= maxWaitMs) {
        jumpRaf = 0;
        onSettled();
        return;
      }
      jumpRaf = win.requestAnimationFrame(tick);
    };

    jumpRaf = win.requestAnimationFrame(tick);
  };

  const highlightTarget = (scrollEl: DomElement, searchRoot: DomElement, bookmark: BookmarkEntry) => {
    const scrollRect = scrollEl.getBoundingClientRect();
    const freshRange = findTextRange(doc, searchRoot, bookmark);
    if (freshRange) {
      const list = freshRange.getClientRects();
      const rects: DomRect[] = [];
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (item) rects.push(item);
      }
      if (rects.length > 0) {
        flashRects(rects, scrollRect);
        return;
      }
      flashRects([freshRange.getBoundingClientRect()], scrollRect);
      return;
    }
    if (searchRoot !== scrollEl) {
      flashRects([searchRoot.getBoundingClientRect()], scrollRect);
    }
  };

  const tryLocateAndJump = (scrollEl: DomElement, bookmark: BookmarkEntry, token: number): boolean => {
    let messageEl: DomElement | null = null;
    if (bookmark.messageId) {
      messageEl = scrollEl.querySelector(`[${MESSAGE_ATTR}="${escapeAttrValue(bookmark.messageId)}"]`);
    }

    // Prefer the exact text inside the saved message element when mounted.
    if (messageEl) {
      const range = findTextRange(doc, messageEl, bookmark);
      if (range) {
        const targetEl = elementOf(range.startContainer) ?? messageEl;
        targetEl.scrollIntoView?.({ behavior: "smooth", block: "center" });
        waitForScrollSettle(scrollEl, token, () => {
          highlightTarget(scrollEl, messageEl!, bookmark);
        });
        return true;
      }
    }

    // Always fall back to searching the loaded chat DOM by saved text/snippet,
    // even when a messageId was saved (IDs can change or differ across reloads).
    const fallbackRange = findTextRange(doc, scrollEl, bookmark);
    if (fallbackRange) {
      const targetEl = elementOf(fallbackRange.startContainer);
      targetEl?.scrollIntoView?.({ behavior: "smooth", block: "center" });
      waitForScrollSettle(scrollEl, token, () => {
        highlightTarget(scrollEl, scrollEl, bookmark);
      });
      return true;
    }

    // If the saved messageId matched an element whose text changed, still jump to it.
    if (messageEl) {
      messageEl.scrollIntoView?.({ behavior: "smooth", block: "center" });
      waitForScrollSettle(scrollEl, token, () => {
        highlightTarget(scrollEl, messageEl!, bookmark);
      });
      return true;
    }

    return false;
  };

  const scrollAndHighlight = (scrollEl: DomElement, bookmark: BookmarkEntry) => {
    cancelPendingJump();
    const token = jumpToken;

    // Step 1: Check currently loaded DOM immediately (by messageId, then by text).
    if (tryLocateAndJump(scrollEl, bookmark, token)) return;

    const MAX_HISTORY_LOAD_STEPS = 8;
    const loadOlderHistory = (stepsLeft: number, idleSteps: number, prevHeight: number) => {
      if (token !== jumpToken || !scrollEl.isConnected) return;
      if (tryLocateAndJump(scrollEl, bookmark, token)) return;

      if (stepsLeft <= 0 || idleSteps >= 2) {
        showToast("Couldn't find that bookmark in available chat history");
        return;
      }

      const loadBtn = findLoadEarlierButton(scrollEl);
      if (loadBtn) {
        loadBtn.click?.();
      } else {
        setScrollTopImmediate(scrollEl, 0);
      }

      jumpTimer = win.setTimeout(() => {
        if (token !== jumpToken || !scrollEl.isConnected) return;
        if (tryLocateAndJump(scrollEl, bookmark, token)) return;

        const nextHeight = scrollEl.scrollHeight;
        const loadedMore = nextHeight > prevHeight + 20 || Boolean(loadBtn);
        loadOlderHistory(stepsLeft - 1, loadedMore ? 0 : idleSteps + 1, nextHeight);
      }, 400);
    };

    // Step 2: Jump to the saved scroll ratio first (handles virtualized lists).
    const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
    if (maxScroll > 0) {
      const targetTop = Math.round(bookmark.scrollRatio * maxScroll);
      setScrollTopImmediate(scrollEl, targetTop);
      jumpTimer = win.setTimeout(() => {
        if (token !== jumpToken || !scrollEl.isConnected) return;
        if (tryLocateAndJump(scrollEl, bookmark, token)) return;
        // Step 3: Still not found — attempt to load earlier history above.
        loadOlderHistory(MAX_HISTORY_LOAD_STEPS, 0, scrollEl.scrollHeight);
      }, 280);
      return;
    }

    // No scroll range yet; still check for a "Load earlier" button just in case.
    loadOlderHistory(MAX_HISTORY_LOAD_STEPS, 0, scrollEl.scrollHeight);
  };

  const handleSaveCurrentSelection = (injectedBtn?: DomElement) => {
    // Re-validate live selection first so we never save a stale snapshot.
    const snap = captureSelection(doc, win);
    if (!snap) {
      activeSelection = null;
      hideFallbackPill();
      removeQuoteBarButton();
      return;
    }

    const current = loadBookmarks(win, snap.agentId);
    const { bookmarks, slot, replaced, duplicate } = addBookmarkEntry(current, {
      text: snap.text,
      prefix: snap.prefix,
      suffix: snap.suffix,
      messageId: snap.messageId,
      scrollRatio: snap.scrollRatio,
    });

    if (duplicate) {
      hideFallbackPill();
      doc.getSelection()?.removeAllRanges();
      activeSelection = null;
      showToast(`Already saved as bookmark ${slot}`);
      return;
    }

    const saved = saveBookmarks(win, snap.agentId, bookmarks);
    if (!saved) {
      showToast("Couldn't save bookmark");
      return;
    }

    if (injectedBtn) {
      win.clearTimeout(iconResetTimer);
      injectedBtn.innerHTML = CHECK_SVG;
      iconResetTimer = win.setTimeout(() => {
        if (injectedBtn.isConnected) injectedBtn.innerHTML = BOOKMARK_SVG;
      }, 900);
    }

    hideFallbackPill();
    doc.getSelection()?.removeAllRanges();
    activeSelection = null;
    renderRails(true);
    showToast(replaced ? `Replaced bookmark ${slot}` : `Saved bookmark ${slot}`);
  };

  // Inject or remove our button inside Quote plugin's open shadow bar
  const ensureQuoteBarButton = (quoteHost: DomElement) => {
    const bar = quoteHost.shadowRoot?.querySelector(".bar");
    if (!bar) return;
    const existing = bar.querySelector(`[${INJECTED_BTN_ATTR}]`);
    if (existing) {
      existing.style.setProperty("display", "");
      return;
    }

    const btn = doc.createElement("button");
    btn.setAttribute(INJECTED_BTN_ATTR, "true");
    btn.setAttribute("type", "button");
    btn.setAttribute("title", "Bookmark selection");
    btn.setAttribute("aria-label", "Bookmark selection");
    btn.className = "icon-only";
    btn.innerHTML = BOOKMARK_SVG;

    const onDown: DomListener = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const onClick: DomListener = (e) => {
      e.preventDefault();
      e.stopPropagation();
      handleSaveCurrentSelection(btn);
    };
    btn.addEventListener("pointerdown", onDown);
    btn.addEventListener("mousedown", onDown);
    btn.addEventListener("click", onClick);

    const copyBtn = bar.querySelector('[data-action="copy"]');
    if (copyBtn?.insertAdjacentElement) {
      copyBtn.insertAdjacentElement("afterend", btn);
    } else {
      bar.appendChild(btn);
    }
  };

  const removeQuoteBarButton = () => {
    const quoteHost = findQuoteHost(doc);
    const existing = quoteHost?.shadowRoot?.querySelector(`[${INJECTED_BTN_ATTR}]`);
    existing?.remove();
  };

  const watchQuoteHost = (quoteHost: DomElement | null) => {
    if (observedQuoteHost && !observedQuoteHost.isConnected) {
      quoteObserver?.disconnect();
      quoteObserver = null;
      observedQuoteHost = null;
    }
    if (!quoteHost || observedQuoteHost === quoteHost || !g.MutationObserver) return;
    quoteObserver?.disconnect();
    observedQuoteHost = quoteHost;
    quoteObserver = new g.MutationObserver(() => {
      syncSelectionUi();
    });
    quoteObserver.observe(quoteHost, { attributes: true, attributeFilter: ["style"] });
  };

  const syncSelectionUi = () => {
    if (pointerIsDown) return;

    const snap = captureSelection(doc, win);
    const quoteHost = findQuoteHost(doc);
    watchQuoteHost(quoteHost);

    if (!snap) {
      activeSelection = null;
      hideFallbackPill();
      removeQuoteBarButton();
      return;
    }
    activeSelection = snap;

    const visibleQuote = isQuoteBarVisible(doc);
    if (visibleQuote) {
      ensureQuoteBarButton(visibleQuote);
      hideFallbackPill();
      return;
    }

    // If Quote plugin is installed on this page, do not pop up a duplicate standalone
    // pill when Quote just closed its bar (e.g. after Copy). Only show standalone when
    // Quote is not installed at all.
    if (quoteHost) {
      hideFallbackPill();
      return;
    }

    showFallbackPill(snap);
  };

  const scheduleSelectionSync = (delayMs: number) => {
    win.clearTimeout(selectionTimer);
    selectionTimer = win.setTimeout(syncSelectionUi, delayMs);
  };

  // Render numbered bookmark buttons right below each visible left-side dash rail
  const renderRails = (force = false) => {
    const scrolls = getVisibleChatScrolls(doc);
    if (scrolls.length > 0) applyTheme(scrolls[0] ?? null);

    interface RailPlan {
      readonly agentId: string;
      readonly scrollEl: DomElement;
      readonly bookmarks: BookmarkEntry[];
      readonly left: number;
      readonly top: number;
    }

    const plans: RailPlan[] = [];
    const sigParts: string[] = [];

    for (const scrollEl of scrolls) {
      const agentId = resolveAgentIdForScroll(doc, win, scrollEl);
      if (!agentId) continue;

      const bookmarks = loadBookmarks(win, agentId);
      if (bookmarks.length === 0) continue;

      const chatRect = scrollEl.getBoundingClientRect();
      const railEl = findVisibleOutlineRail(scrollEl);
      const railRect = railEl ? railEl.getBoundingClientRect() : null;
      const hasVisibleRail = Boolean(railRect && railRect.width > 0 && railRect.height > 0);

      // Measure the bottom of the actual rendered dashes inside the rail container.
      let anchorLeft: number | null = null;
      let anchorBottom: number | null = null;
      if (railEl && hasVisibleRail) {
        const ticks = railEl.querySelectorAll(OUTLINE_TICK);
        for (let i = 0; i < ticks.length; i++) {
          const tick = ticks[i];
          if (!tick) continue;
          const r = tick.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          if (anchorBottom === null || r.bottom > anchorBottom) {
            anchorBottom = r.bottom;
            anchorLeft = r.left;
          }
        }
      }

      const estHeight = bookmarks.length * 21;
      let left: number;
      let top: number;

      if (anchorBottom !== null && anchorLeft !== null) {
        left = Math.round(anchorLeft);
        top = Math.round(
          clamp(anchorBottom + 10, chatRect.top + 12, Math.max(chatRect.top + 12, chatRect.bottom - estHeight - 16)),
        );
      } else if (hasVisibleRail && railRect) {
        left = Math.round(railRect.left + railRect.width / 2 - 10);
        top = Math.round(
          clamp(railRect.bottom + 10, chatRect.top + 12, Math.max(chatRect.top + 12, chatRect.bottom - estHeight - 16)),
        );
      } else {
        // When Paseo hides the dash rail (narrow pane or <2 prompts), tuck numbers on the far left edge.
        left = Math.round(chatRect.left + 4);
        top = Math.round(chatRect.top + Math.max(24, (chatRect.height - estHeight) / 2));
      }

      plans.push({ agentId, scrollEl, bookmarks, left, top });
      sigParts.push(`${idOfScrollEl(scrollEl)}:${agentId}:${left},${top}:${bookmarks.map((b) => b.id).join(",")}`);
    }

    const nextSignature = sigParts.join("|");
    if (!force && nextSignature === lastRailSignature) {
      return;
    }
    lastRailSignature = nextSignature;
    railsLayer.innerHTML = "";

    for (const plan of plans) {
      const { agentId, scrollEl, bookmarks, left, top } = plan;
      const stack = doc.createElement("div");
      stack.className = "rail-stack";
      stack.style.setProperty("left", `${left}px`);
      stack.style.setProperty("top", `${top}px`);

      bookmarks.forEach((bm, idx) => {
        const btn = doc.createElement("button");
        btn.className = "bm-num";
        btn.setAttribute("type", "button");
        btn.setAttribute("aria-label", `Bookmark ${idx + 1}: ${bm.preview}`);
        btn.textContent = String(idx + 1);

        // Keep keyboard focus in the chat composer when clicking a bookmark number.
        const preventFocusSteal: DomListener = (e) => {
          e.preventDefault();
        };
        btn.addEventListener("pointerdown", preventFocusSteal);
        btn.addEventListener("mousedown", preventFocusSteal);

        btn.addEventListener("pointerenter", () => {
          btn.setAttribute("data-active", "true");
          showTooltipFor(btn, agentId, scrollEl, bm, idx);
        });
        btn.addEventListener("pointerleave", () => {
          btn.removeAttribute("data-active");
          scheduleHideTooltip();
        });
        btn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          btn.removeAttribute("data-active");
          hideTooltip();
          scrollAndHighlight(scrollEl, bm);
        });

        stack.appendChild(btn);
      });

      railsLayer.appendChild(stack);
    }
  };

  const scheduleRailRender = () => {
    if (layoutRaf) return;
    layoutRaf = win.requestAnimationFrame(() => {
      layoutRaf = 0;
      renderRails();
    });
  };

  // Wire up fallback pill + tooltip interactions
  const onPillDown: DomListener = (e) => {
    e.preventDefault();
    e.stopPropagation();
  };
  const onPillClick: DomListener = (e) => {
    e.preventDefault();
    e.stopPropagation();
    handleSaveCurrentSelection();
  };
  fallbackPill.addEventListener("pointerdown", onPillDown);
  fallbackPill.addEventListener("mousedown", onPillDown);
  fallbackPill.addEventListener("click", onPillClick);

  tooltip.addEventListener("pointerenter", () => {
    win.clearTimeout(tooltipHideTimer);
  });
  tooltip.addEventListener("pointerleave", () => {
    scheduleHideTooltip();
  });
  tooltipText.addEventListener("pointerdown", onPillDown);
  tooltipText.addEventListener("mousedown", onPillDown);
  tooltipText.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!hoveredBookmark) return;
    const { scrollEl, bookmark } = hoveredBookmark;
    hideTooltip();
    scrollAndHighlight(scrollEl, bookmark);
  });
  tooltipDel.addEventListener("pointerdown", onPillDown);
  tooltipDel.addEventListener("mousedown", onPillDown);
  tooltipDel.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!hoveredBookmark) return;
    const { agentId, bookmark, index } = hoveredBookmark;
    const updated = removeBookmarkEntry(loadBookmarks(win, agentId), bookmark.id);
    if (!saveBookmarks(win, agentId, updated)) {
      showToast("Couldn't remove bookmark");
      return;
    }
    hideTooltip();
    renderRails(true);
    showToast(`Removed bookmark ${index + 1}`);
  });

  // Global document/window listeners
  const onPointerDown: DomListener = () => {
    pointerIsDown = true;
    hideFallbackPill();
  };
  const onPointerUp: DomListener = () => {
    pointerIsDown = false;
    scheduleSelectionSync(85);
  };
  const onSelectionChange: DomListener = () => {
    const sel = doc.getSelection();
    if (!sel || sel.isCollapsed) {
      activeSelection = null;
      hideFallbackPill();
      removeQuoteBarButton();
      return;
    }
    if (!pointerIsDown) {
      scheduleSelectionSync(110);
    }
  };
  const onKeyUp: DomListener = () => {
    scheduleSelectionSync(90);
  };
  const onResize: DomListener = () => {
    hideTooltip();
    hideFallbackPill();
    scheduleRailRender();
  };
  const onScrollAny: DomListener = () => {
    hideFallbackPill();
  };
  const onClickDoc: DomListener = (e) => {
    if (hoveredBookmark && e.target !== host && !host.contains?.(e.target)) {
      hideTooltip();
    }
    scheduleRailRender();
  };

  doc.addEventListener("pointerdown", onPointerDown, true);
  doc.addEventListener("pointerup", onPointerUp, true);
  doc.addEventListener("selectionchange", onSelectionChange);
  doc.addEventListener("keyup", onKeyUp, true);
  doc.addEventListener("click", onClickDoc, true);
  doc.addEventListener("scroll", onScrollAny, true);
  win.addEventListener("resize", onResize);

  // Observe DOM changes for tab switches, pane resizes, or Quote bar mounting
  let bodyObserver: DomMutationObserver | null = null;
  if (g.MutationObserver && doc.body) {
    bodyObserver = new g.MutationObserver(() => {
      watchQuoteHost(findQuoteHost(doc));
      scheduleRailRender();
    });
    bodyObserver.observe(doc.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-selected"],
    });
  }

  // Periodic light sync for layout shifts (sidebar toggle, window resize, rail growth)
  const syncInterval = win.setInterval(() => {
    renderRails();
  }, 1200);

  renderRails();

  return () => {
    cancelPendingJump();
    win.clearTimeout(selectionTimer);
    win.clearTimeout(toastTimer);
    win.clearTimeout(tooltipHideTimer);
    win.clearTimeout(flashTimer);
    win.clearTimeout(iconResetTimer);
    if (layoutRaf) win.cancelAnimationFrame(layoutRaf);
    win.clearInterval(syncInterval);
    bodyObserver?.disconnect();
    quoteObserver?.disconnect();
    doc.removeEventListener("pointerdown", onPointerDown, true);
    doc.removeEventListener("pointerup", onPointerUp, true);
    doc.removeEventListener("selectionchange", onSelectionChange);
    doc.removeEventListener("keyup", onKeyUp, true);
    doc.removeEventListener("click", onClickDoc, true);
    doc.removeEventListener("scroll", onScrollAny, true);
    win.removeEventListener("resize", onResize);
    removeQuoteBarButton();
    host.remove();
  };
}

// ---------------------------------------------------------------------------
// Public entry point

export function installQuickBookmarks(client: PluginClientContext): () => void {
  if (Platform.OS !== "web" || !g.document || !g.window) return () => {};

  const state = getRegistry();
  state.clients.push(client);
  state.dispose ??= createQuickBookmarksController();

  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    const idx = state.clients.indexOf(client);
    if (idx >= 0) state.clients.splice(idx, 1);
    if (state.clients.length === 0) {
      state.dispose?.();
      state.dispose = null;
    }
  };
}
