// Text folded for matching: lower case, without accents ("São Paulo" → "sao paulo"),
// so a search finds what was typed either way. Shared by the search
// (src/lib/searchIndex.ts) and the title suggestions (src/daybook/titleSuggest.ts).

export const fold = (s: string): string =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/ł/g, 'l');

/**
 * `s` folded, with where each folded character came from in `s`: `map[i]` is
 * the index in `s` of the character folded character `i` belongs to, and
 * `map[folded.length]` is `s.length`. Folding one character can give none
 * (a combining accent), one or several ("İ" → "i̇" → "i"), so a match in the
 * folded text is found in the original through this.
 */
export function foldWithMap(s: string): { folded: string; map: number[] } {
  let folded = '';
  const map: number[] = [];
  let i = 0;
  for (const ch of s) {
    const piece = fold(ch);
    for (let k = 0; k < piece.length; k++) map.push(i);
    folded += piece;
    i += ch.length;
  }
  map.push(s.length);
  return { folded, map };
}

/**
 * `text` split around the first match of the folded `query`: the parts
 * before, of and after it, as written. Null when it does not match.
 */
export function splitMatch(text: string, query: string): { before: string; match: string; after: string } | null {
  const q = fold(query.trim());
  if (!q) return null;
  const { folded, map } = foldWithMap(text);
  const at = folded.indexOf(q);
  if (at < 0) return null;
  const start = map[at];
  // The end is where the character after the match begins (or the end of the
  // text); a match that ends inside what one character folded to takes all of it.
  let j = at + q.length;
  while (j < folded.length && map[j] === map[j - 1]) j++;
  const end = map[j];
  return { before: text.slice(0, start), match: text.slice(start, end), after: text.slice(end) };
}
