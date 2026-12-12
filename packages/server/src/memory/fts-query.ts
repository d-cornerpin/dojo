// FTS5 rejects punctuation on a word and reads bare NOT/OR/AND/NEAR as operators, so every term is rebuilt from its
// words and quoted. Terms join with OR and bm25 ranks a row holding more of them first; a "phrase" and a trailing * keep
// their meaning.
export const MAX_SEARCH_WORDS = 8;

/** The words a search looks for: every run of letters, digits or `_` of at least `minChars` characters, in order. */
export function searchWords(text: string, minChars = 3): string[] {
  return (text.match(/[\p{L}\p{N}_]+/gu) ?? []).filter((word) => word.length >= minChars);
}

export function ftsSafeQuery(text: string, maxWords = MAX_SEARCH_WORDS): string {
  return (text.match(/"[^"]*"|[\p{L}\p{N}_]+\*?/gu) ?? []).map((term) => {
    if (term.startsWith('"')) {
      const words = searchWords(term, 1);
      return words.length > 0 ? `"${words.join(' ')}"` : '';
    }
    const word = searchWords(term)[0] ?? '';
    return word ? `"${word}"${term.endsWith('*') ? '*' : ''}` : '';
  }).filter(Boolean).slice(0, maxWords).join(' OR ');
}
