// Turns agent text into speakable text: strips markdown, collapses URLs to "link" and absolute paths to
// their basename, replaces fenced code with "code block", then runs normalizeForSpeech. Run it only on text
// buffered to a safe split point (see StreamingSpeechBuffer): partial markdown such as "**hel" would leak
// literal asterisks.

import { stripMoodMarker } from '@dojo/shared';
import { normalizeForSpeech } from './text-normalize.js';

const URL_RE = /\bhttps?:\/\/\S+/g;
const ABSOLUTE_PATH_RE = /(?:^|(?<=\s|\(|\[|"|'))~?\/[\w./\-_+@%]+/g;

export function sanitizeForSpeech(text: string): string {
  let s = text;

  // The orb mood marker only animates the orb and is never spoken (its regex lives in @dojo/shared).
  s = stripMoodMarker(s);

  // Fenced code reads badly aloud, so it is replaced by the words "code block".
  s = s.replace(/```[\s\S]*?```/g, ' code block ');

  s = s.replace(/`([^`\n]+)`/g, '$1');

  s = s.replace(/!\[([^\]]*)\]\([^)\s]+\)/g, (_, alt) => alt || 'image');

  s = s.replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1');

  s = s.replace(URL_RE, (m) => {
    const trailing = m.match(/[).,;!?]+$/)?.[0] ?? '';
    return 'link' + trailing;
  });

  // Absolute and ~/ paths become the basename ("file" without an extension); relative paths like
  // src/foo are left alone because they read naturally in context.
  s = s.replace(ABSOLUTE_PATH_RE, (m) => {
    const trailing = m.match(/[).,;!?]+$/)?.[0] ?? '';
    const clean = trailing ? m.slice(0, -trailing.length) : m;
    const parts = clean.split('/').filter(Boolean);
    const tail = parts[parts.length - 1] ?? '';
    if (!/\.[a-zA-Z0-9]{1,8}$/.test(tail)) return 'file' + trailing;
    return tail + trailing;
  });

  s = s.replace(/^\s*#{1,6}\s+/gm, '');

  s = s.replace(/^\s*>\s+/gm, '');

  s = s.replace(/^\s*[-*_]{3,}\s*$/gm, '');

  s = s.replace(/^(\s*)[-*+]\s+/gm, '$1');

  s = s.replace(/^(\s*)\d+\.\s+/gm, '$1');

  // Emphasis: three markers before two before one.
  s = s.replace(/\*\*\*([^*\n]+?)\*\*\*/g, '$1');
  s = s.replace(/\*\*([^*\n]+?)\*\*/g, '$1');
  s = s.replace(/(?<!\w)__([^_\n]+?)__(?!\w)/g, '$1');
  s = s.replace(/(?<![\w*])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![\w*])/g, '$1');
  s = s.replace(/(?<!\w)_(?!\s)([^_\n]+?)(?<!\s)_(?!\w)/g, '$1');

  s = s.replace(/~~([^~\n]+?)~~/g, '$1');

  // Collapse spaces and tabs but keep newlines.
  s = s.replace(/[ \t]+/g, ' ');

  s = s.replace(/[ \t]+$/gm, '');

  s = normalizeForSpeech(s);

  // With no letter and no digit in any script (a lone emoji) there is nothing to say.
  return /[\p{L}\p{N}]/u.test(s) ? s : '';
}

/** The most a sentence may run before what is written of it is spoken anyway (about 15 seconds of speech). */
const LONGEST_PIECE = 250;
/** The first sentence of a reply, once this long and unfinished, is begun at its latest comma. */
const LONG_OPENING = 80;

// A period after one of these (a title, an initial, "U.S."), or after a list number opening its line, ends no
// sentence even before a capital.
const NOT_AN_END = /(?:(?:^|[\s("'])(?:Mr|Mrs|Ms|Dr|Prof|Sr|St|Mt|vs|e\.g|i\.e|a\.m|p\.m|(?:[A-Z]\.)*[A-Z])|(?:^|\n[ \t]*)\d+)\.$/;

/** Whether a sentence ends after `text`, given what follows it: a period waits to see that no small letter or
 *  digit does. */
const endsSentence = (text: string, rest: string): boolean =>
  /[.!?\u2026]["'\u201d\u2019)\]]*$/.test(text) && !NOT_AN_END.test(text)
  && (!/\.["'\u201d\u2019)\]]*$/.test(text) || /^\s*[^\s\p{Ll}\p{N}]/u.test(rest));

// Streaming-safe wrapper around sanitizeForSpeech: holds chunks and releases text only up to a point where
// every markdown marker is balanced, so a partial `**bo` is never sanitized. flushUnsafe() commits the rest.
export class StreamingSpeechBuffer {
  private buffer = '';
  private opening = true;

  /** The finished sentences as one cleaned text. */
  push(chunk: string): string {
    this.opening = false;   // whoever takes one text wants whole sentences only
    const ready = this.pushSentencesRaw(chunk).join('');
    return ready ? sanitizeForSpeech(ready) : '';
  }

  // Returns zero or more ready sentences or lines as they stand, uncleaned. The rest (and any unbalanced
  // markdown) stays buffered.
  pushSentencesRaw(chunk: string): string[] {
    if (chunk) this.buffer += chunk;
    const out: string[] = [];
    let consumed = 0;
    for (let end = this.findSentenceEnd(0); end > 0; end = this.findSentenceEnd(consumed)) {
      out.push(this.buffer.slice(consumed, end));
      consumed = end;
      this.opening = false;
    }
    this.buffer = this.buffer.slice(consumed);
    return out;
  }

  /** As pushSentencesRaw, but each piece is cleaned, and a piece with nothing left to say is dropped. */
  pushSentences(chunk: string): string[] {
    return this.pushSentencesRaw(chunk).map((raw) => sanitizeForSpeech(raw.trim()).trim()).filter(Boolean);
  }

  /** Take the raw text still held (a word, URL or marker split across chunks). */
  takeRaw(): string { const text = this.buffer; this.buffer = ''; return text; }

  /** Flush everything regardless of unbalanced markdown. */
  flushUnsafe(): string {
    const text = this.buffer;
    this.buffer = '';
    if (!text) return '';
    this.opening = false;
    const out = sanitizeForSpeech(text);
    return out;
  }

  // End-exclusive index of the next cut at or after `start`, or -1: the white space after a sentence's end or a
  // line's end, with markdown balanced up to it. An open `[` holds too, so a time stamp or a link label is not
  // cut in half. An over-long sentence or open mark is cut at its latest comma or colon, else its last word.
  private findSentenceEnd(start: number): number {
    const buf = this.buffer;
    const counts = { star2: 0, under2: 0, star1: 0, under1: 0, tick: 0, tick3: 0, bracket: 0 };
    let pause = -1;
    for (let i = start; i < buf.length; i++) {
      const c = buf[i];
      if (c === '`' && buf[i + 1] === '`' && buf[i + 2] === '`') {
        counts.tick3 ^= 1;
        i += 2;
        continue;
      }
      if (c === '`') { counts.tick ^= 1; continue; }
      if (c === '*' && buf[i + 1] === '*') { counts.star2 ^= 1; i++; continue; }
      // A '*' between white space (a list mark, a times sign) is no emphasis.
      if (c === '*' && buf[i + 1] === ' ' && /^\s?$/.test(buf.charAt(i - 1))) continue;
      if (c === '*') { counts.star1 ^= 1; continue; }
      if (c === '_' && buf[i + 1] === '_') { counts.under2 ^= 1; i++; continue; }
      if (c === '_' && (((i === 0 || !/\w/.test(buf[i - 1])) && (i + 1 < buf.length && !/\s/.test(buf[i + 1])))
        || (counts.under1 === 1 && !/\w/.test(buf.charAt(i + 1))))) {
        counts.under1 ^= 1; continue;
      }
      if (c === '[') { counts.bracket++; continue; }
      if (c === ']') { if (counts.bracket > 0) counts.bracket--; continue; }
      // Single-mark emphasis never pairs across a line.
      if (c === '\n') counts.star1 = counts.under1 = 0;
      const balanced = counts.star2 === 0 && counts.under2 === 0 &&
                       counts.star1 === 0 && counts.under1 === 0 &&
                       counts.tick === 0 && counts.tick3 === 0 && counts.bracket === 0;
      if (!/\s/.test(c)) continue;

      const said = buf.slice(start, i);
      if (balanced) {
        if (c === '\n' ? said.trim() : endsSentence(said, buf.slice(i))) return i;
        if (/[,;:]$/.test(said)) pause = i;
        if (this.opening && said.length >= LONG_OPENING && pause > 0) return pause;
      }
      // A mark that never closes holds no longer than this; a code fence is held, so its code is never read out.
      if (said.length >= LONGEST_PIECE && counts.tick3 === 0) return pause > 0 ? pause : i;
    }
    return -1;
  }
}
