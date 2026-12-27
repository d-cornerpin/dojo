import { stripNoReplySentinel, MOOD_MARKER_SOURCE } from './visibility.js';

const DELIVER_CUE_RE = /^\s*\(\(\s*deliver\s*:\s*[^)]*?\s*\)\)\s*/i;
const PAUSE_MARKER_RE = /\s*\[(?:long\s+)?pause\]\s*/gi;
// The orb's mood mark, never shown: stripped wherever it appears.
const MOOD_MARKER_RE = new RegExp(MOOD_MARKER_SOURCE, 'gi');
const TRAILING_PARTIAL_PAUSE_RE =
  /\s*\[(?:long(?:\s+(?:p(?:a(?:u(?:s(?:e)?)?)?)?)?)?|p(?:a(?:u(?:s(?:e)?)?)?)?)?$/i;
const TRAILING_PARTIAL_NO_REPLY_RE =
  /\s*[`*_]*\s*\[n(?:o(?:-(?:r(?:e(?:p(?:l(?:y)?)?)?)?)?)?)?$/i;

export function stripVoiceMarkers(text: string): string {
  if (!text) return text;
  let out = text.replace(MOOD_MARKER_RE, '');
  out = out.replace(DELIVER_CUE_RE, '');
  out = stripNoReplySentinel(out);
  out = out.replace(PAUSE_MARKER_RE, ' ');
  out = out.replace(/(?<=\S) {2,}/g, ' ');   // a line keeps its indent
  out = out.replace(/[ \t]+\n/g, '\n');
  out = out.replace(/\n{3,}/g, '\n\n');
  return out.trim();
}

export function stripVoiceMarkersForStream(text: string): string {
  if (!text) return text;
  // Mid-cue: an unclosed "((" hides the whole bubble until "))" arrives.
  if (/^\s*\(\(/.test(text) && !/\)\)/.test(text)) return '';
  let out = stripVoiceMarkers(text);
  out = out.replace(TRAILING_PARTIAL_PAUSE_RE, '');
  out = out.replace(TRAILING_PARTIAL_NO_REPLY_RE, '');
  return out.trimEnd();
}
