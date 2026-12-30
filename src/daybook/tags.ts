// Daybook: tags (iCalendar CATEGORIES) across events and tasks.
// Reads CATEGORIES directly from raw ICS text, cached per object like
// foldedData (src/lib/searchIndex.ts), so suggestions and tag: search never
// have to parse every stored item.
import { fold } from '@/lib/fold';
import type { RawObject } from '@/lib/ical/parse';

/** Limits for tags added in the editors; existing data beyond them stays untouched. */
export const MAX_TAGS = 20;
export const MAX_TAG_LENGTH = 60;

/** Finds the unquoted ':' separating a content line's name/parameters from its value. */
function valueStart(line: string, from: number): number {
  let quoted = false;
  for (let i = from; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    else if (ch === ':' && !quoted) return i + 1;
  }
  return -1;
}

/** Splits and unescapes one RFC 5545 CATEGORIES value (comma-separated TEXT). */
function splitCategoryValue(raw: string, out: string[]): void {
  let cur = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[++i];
      if (next === 'n' || next === 'N') cur += '\n';
      else if (next === ',' || next === ';' || next === '\\') cur += next;
      else cur += `\\${next}`;
    } else if (ch === ',') {
      const trimmed = cur.trim();
      if (trimmed) out.push(trimmed);
      cur = '';
    } else {
      cur += ch;
    }
  }
  const trimmed = cur.trim();
  if (trimmed) out.push(trimmed);
}

/**
 * Every CATEGORIES value in raw ICS text: unfolded lines, parameters like
 * CATEGORIES;LANGUAGE=en:, escaped commas, several values and several lines.
 */
export function readRawCategories(data: string): string[] {
  const lines = data.replace(/\r?\n[ \t]/g, '').match(/^CATEGORIES[;:][^\r\n]*/gim);
  if (!lines) return [];
  const out: string[] = [];
  for (const line of lines) {
    const start = line[10] === ':' ? 11 : valueStart(line, 10);
    if (start < 0) continue;
    splitCategoryValue(line.slice(start), out);
  }
  return out;
}

/** Per-object cache of CATEGORIES values, kept while the object's raw text is unchanged. */
const tagsCache = new Map<string, { data: string; tags: string[] }>();
const MAX_CACHED = 30000;

export function objectCategories(key: string, data: string): string[] {
  const hit = tagsCache.get(key);
  if (hit && hit.data === data) return hit.tags;
  const tags = readRawCategories(data);
  if (tagsCache.size >= MAX_CACHED) tagsCache.clear();
  tagsCache.set(key, { data, tags });
  return tags;
}

/** Forgets cached per-object tags (called when an account is removed or search cache clears). */
export function clearTagsCache(): void {
  tagsCache.clear();
}

/**
 * Every tag used across the stored objects, most used first, spelled the way
 * it is most often written. Each object counts once per tag so a repeating
 * series with overrides does not outweigh separate items.
 */
export function existingTags(objects: Record<string, Record<string, RawObject>>): string[] {
  const groups = new Map<string, { count: number; forms: Map<string, number> }>();
  for (const [calId, map] of Object.entries(objects)) {
    for (const raw of Object.values(map)) {
      const tags = objectCategories(`${calId}|${raw.url}`, raw.data);
      if (!tags.length) continue;
      const seenInObject = new Set<string>();
      for (const tag of tags) {
        const key = tag.toLowerCase();
        if (seenInObject.has(key)) continue;
        seenInObject.add(key);
        let group = groups.get(key);
        if (!group) {
          group = { count: 0, forms: new Map() };
          groups.set(key, group);
        }
        group.count++;
        group.forms.set(tag, (group.forms.get(tag) ?? 0) + 1);
      }
    }
  }
  const ranked: { name: string; count: number }[] = [];
  for (const group of groups.values()) {
    let best = '';
    let bestCount = -1;
    for (const [form, n] of group.forms) {
      if (n > bestCount) {
        best = form;
        bestCount = n;
      }
    }
    ranked.push({ name: best, count: group.count });
  }
  ranked.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return ranked.map((r) => r.name);
}

/** Folded set of every tag present in the stored objects (for tag: exact-vs-prefix search). */
export function knownFoldedTags(objects: Record<string, Record<string, RawObject>>): Set<string> {
  const out = new Set<string>();
  for (const [calId, map] of Object.entries(objects)) {
    for (const raw of Object.values(map)) {
      for (const tag of objectCategories(`${calId}|${raw.url}`, raw.data)) out.add(fold(tag));
    }
  }
  return out;
}

/**
 * Up to `limit` existing tags that begin with, or else contain, what was typed
 * (ignoring case and accents), leaving out those already chosen.
 */
export function suggestTags(typed: string, existing: readonly string[], chosen: readonly string[], limit = 6): string[] {
  if (chosen.length >= MAX_TAGS) return [];
  const q = fold(typed.trim());
  if (!q) return [];
  const used = new Set(chosen.map((t) => t.toLowerCase()));
  const starts: string[] = [];
  const contains: string[] = [];
  for (const tag of existing) {
    if (used.has(tag.toLowerCase())) continue;
    const f = fold(tag);
    if (f.startsWith(q)) starts.push(tag);
    else if (f.includes(q)) contains.push(tag);
  }
  return [...starts, ...contains].slice(0, limit);
}

/**
 * Adds comma-separated tags from `raw` onto `current`, trimming spaces,
 * skipping duplicates (ignoring case), and enforcing MAX_TAGS / MAX_TAG_LENGTH
 * only on newly added tags (existing ones stay untouched).
 */
export function addTags(current: readonly string[], raw: string): { tags: string[]; changed: boolean } {
  const next = [...current];
  const seen = new Set(current.map((t) => t.toLowerCase()));
  for (const part of raw.split(',')) {
    const clean = part.trim().slice(0, MAX_TAG_LENGTH).trim();
    if (!clean || seen.has(clean.toLowerCase())) continue;
    if (next.length >= MAX_TAGS) break;
    seen.add(clean.toLowerCase());
    next.push(clean);
  }
  return { tags: next, changed: next.length !== current.length };
}

/** The search query token for a tag: tag:work, or tag:"two words" when it has whitespace or a quote (written \" there, and a backslash \\). */
export function tagSearchToken(tag: string): string {
  const clean = tag.trim();
  return /[\s"]/.test(clean) ? `tag:"${clean.replace(/["\\]/g, '\\$&')}"` : `tag:${clean}`;
}
