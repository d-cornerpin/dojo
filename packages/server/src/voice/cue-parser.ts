// Delivery cue: a reply may start with `((deliver: gentle, slower))`, which becomes the cloud engine's
// synthesis description for that turn. It is stripped for both engines so it is never read aloud;
// one cue per reply bubble, anchored at the start after leading whitespace.

import { MOOD_MARKER_SOURCE, stripMoodMarker } from '@dojo/shared';
import { stripLeadingTimeStamp } from '../memory/message-stamp.js';

// A mood mark ahead of the cue goes with it: both are asked for at the very start of a reply.
const LEADING_MOOD_RE = new RegExp(String.raw`^\s*${MOOD_MARKER_SOURCE}`, 'i');
const CUE_RE = new RegExp(String.raw`^\s*(?:${MOOD_MARKER_SOURCE}\s*)?\(\(\s*deliver\s*:\s*([^)]*?)\s*\)\)\s*`, 'i');

export interface ParsedCue {
  description: string | null;
  body: string;
}

// Parse a leading cue off `text` (an echoed time stamp before or after it goes too); text without a cue comes back unchanged.
export function parseDeliveryCue(raw: string): ParsedCue {
  const text = stripLeadingTimeStamp(raw);
  const m = CUE_RE.exec(text);
  if (!m) return { description: null, body: text };
  const description = m[1].trim();
  const body = stripLeadingTimeStamp(text.slice(m[0].length));
  return {
    description: description.length > 0 ? description : null,
    body,
  };
}

// Stateful extractor for a TTS burst: the cue may arrive split across chunks, so text is held until
// it completes or is clearly not a cue. The description is emitted once per bubble, on resolution.
export interface CueExtractor {
  consume(content: string): { content: string; description: string | null };
  // End a bubble: release text still held (an unclosed cue was not a cue) and look for a cue afresh.
  // Call before the sanitizer flush so the released body rides the same bubble out to TTS.
  flush(): { content: string; description: string | null };
  // The raw text still held while a cue is incomplete.
  held(): string;
}

export function createCueExtractor(): CueExtractor {
  let resolved = false;
  let buffer = '';
  return {
    consume(content: string): { content: string; description: string | null } {
      if (resolved) return { content, description: null };
      buffer += content;
      const parsed = parseDeliveryCue(buffer);
      // Blank, a cue or a mood marker (whole or partial) so far: an echoed time stamp may still follow, so keep holding.
      if (couldBeIncompleteCue(parsed.body) || stripMoodMarker(parsed.body) === '') return { content: '', description: null };
      resolved = true;
      buffer = '';
      return { content: parsed.body, description: parsed.description };
    },
    flush(): { content: string; description: string | null } {
      const parsed = parseDeliveryCue(buffer);
      buffer = '';
      resolved = false;
      return { content: parsed.body, description: parsed.description };
    },
    held: () => buffer,
  };
}

// True when `text` might be a partial cue, or a partial mood marker, still streaming in.
export function couldBeIncompleteCue(text: string): boolean {
  const trimmed = text.replace(LEADING_MOOD_RE, '').replace(/^\s+/, '');
  if (trimmed.length === 0) return false;
  if (trimmed[0] !== '(') return false;
  if (CUE_RE.test(trimmed)) return false;
  return /^\(\(?\s*(d(e(l(i(v(e(r(\s*(:.*)?)?)?)?)?)?)?)?)?$/i.test(trimmed)
    || /^\(\(\s*deliver\s*:[^)]*$/i.test(trimmed)
    || /^\(\(\s*m(o(o(d(\s*(:[^)]*\)?)?)?)?)?)?$/i.test(trimmed);
}
