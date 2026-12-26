export const MAX_BOOKMARKS_PER_THREAD = 9;
export const STORAGE_PREFIX = "paseo-quick-bookmarks:v1:";

export interface BookmarkEntry {
  readonly id: string;
  readonly text: string;
  readonly preview: string;
  readonly prefix: string;
  readonly suffix: string;
  readonly messageId: string | null;
  readonly scrollRatio: number;
  readonly createdAt: number;
}

export interface AddBookmarkInput {
  readonly text: string;
  readonly prefix?: string;
  readonly suffix?: string;
  readonly messageId?: string | null;
  readonly scrollRatio?: number;
}

export interface AddBookmarkResult {
  readonly bookmarks: readonly BookmarkEntry[];
  readonly slot: number;
  readonly replaced: boolean;
  readonly duplicate: boolean;
}

export function normalizeSnippet(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

export function stripWhitespace(raw: string): string {
  return raw.replace(/\s+/g, "");
}

export function buildPreview(text: string, maxLen = 110): string {
  const clean = normalizeSnippet(text);
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

export function clampRatio(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.min(Math.max(value, 0), 1);
}

export function parseBookmarks(raw: string | null | undefined): BookmarkEntry[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: BookmarkEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.id !== "string" || typeof rec.text !== "string") continue;
      const text = normalizeSnippet(rec.text);
      if (!text) continue;
      out.push({
        id: rec.id,
        text,
        preview: typeof rec.preview === "string" && rec.preview.trim() ? rec.preview : buildPreview(text),
        prefix: typeof rec.prefix === "string" ? rec.prefix : "",
        suffix: typeof rec.suffix === "string" ? rec.suffix : "",
        messageId: typeof rec.messageId === "string" ? rec.messageId : null,
        scrollRatio: clampRatio(typeof rec.scrollRatio === "number" ? rec.scrollRatio : 0),
        createdAt: typeof rec.createdAt === "number" ? rec.createdAt : Date.now(),
      });
      if (out.length >= MAX_BOOKMARKS_PER_THREAD) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function addBookmarkEntry(
  existing: readonly BookmarkEntry[],
  input: AddBookmarkInput,
  now = Date.now(),
): AddBookmarkResult {
  const cleanText = normalizeSnippet(input.text).slice(0, 220);
  const cleanPrefix = normalizeSnippet(input.prefix ?? "").slice(-32);
  const cleanSuffix = normalizeSnippet(input.suffix ?? "").slice(0, 32);
  const msgId = input.messageId ?? null;

  // Avoid consuming another slot for the exact same passage.
  const dupIdx = existing.findIndex(
    (item) =>
      item.messageId === msgId &&
      item.text === cleanText &&
      item.prefix === cleanPrefix &&
      item.suffix === cleanSuffix,
  );
  if (dupIdx >= 0) {
    return { bookmarks: existing, slot: dupIdx + 1, replaced: false, duplicate: true };
  }

  const entry: BookmarkEntry = {
    id: `bm_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    text: cleanText,
    preview: buildPreview(cleanText),
    prefix: cleanPrefix,
    suffix: cleanSuffix,
    messageId: msgId,
    scrollRatio: clampRatio(input.scrollRatio),
    createdAt: now,
  };

  if (existing.length < MAX_BOOKMARKS_PER_THREAD) {
    const next = [...existing, entry];
    return { bookmarks: next, slot: next.length, replaced: false, duplicate: false };
  }

  // When all 9 slots are full, replace the oldest entry by createdAt so repeated
  // saves cycle through slots instead of overwriting the newest save.
  let oldestIdx = 0;
  for (let i = 1; i < existing.length; i++) {
    if ((existing[i]?.createdAt ?? 0) < (existing[oldestIdx]?.createdAt ?? 0)) {
      oldestIdx = i;
    }
  }
  const next = [...existing];
  next[oldestIdx] = entry;
  return { bookmarks: next, slot: oldestIdx + 1, replaced: true, duplicate: false };
}

export function removeBookmarkEntry(
  existing: readonly BookmarkEntry[],
  id: string,
): BookmarkEntry[] {
  return existing.filter((item) => item.id !== id);
}

export function storageKeyForAgent(agentId: string): string {
  return `${STORAGE_PREFIX}${agentId}`;
}
