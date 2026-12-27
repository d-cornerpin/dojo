// Strips markdown to plain text for a text message (SMS or iMessage), mail, Teams and a line of a list; unchanged on
// plain input, so safe on every outbound body. Kept separate from voice/text-sanitize.ts.

import { stripVoiceMarkers } from './voice-markers.js';

/** A message as one run of plain words, for a line of a list; a link keeps its words only. */
export const plainWords = (text: string): string =>
  formatForPlainTextChannel(stripVoiceMarkers(text).replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')).replace(/\s+/g, ' ');

export function formatForPlainTextChannel(input: string): string {
  if (!input) return input;
  let s = input.replace(/\r\n/g, '\n');

  // Code and web addresses are set aside whole (a private-use mark stands in), so no rule below reads them.
  const held: string[] = [];
  const hold = (text: string): string => `\uE000${held.push(text) - 1}q`;
  s = s.replace(/```[a-zA-Z0-9_-]*\n?([\s\S]*?)\n?```/g, (_m, code: string) => hold(code));
  s = s.replace(/```[a-zA-Z0-9_-]*\n?/g, '');
  s = s.replace(/`([^`\uE000]+)`/g, (_m, code: string) => hold(code));
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label: string, url: string) => (label.trim() === url.trim() ? url : `${label} (${url})`));
  // Closing marks and punctuation after an address are not part of it.
  s = s.replace(/https?:\/\/[^\s<>\uE000|]*[^\s<>\uE000|*_~.,;:!?)\]'"]/g, hold);
  // Emphasis: an open marker must be followed by a non-space and a close marker preceded by one, so `*` as an
  // operator (2 * 3 * 4) is left alone; `_` and `__` also cannot sit inside a word (snake_case_word).
  s = s.replace(/(\*\*)(?=\S)(.*?)(?<=\S)\1/g, '$2');
  s = s.replace(/(?<![A-Za-z0-9])(__)(?=\S)(.*?)(?<=\S)\1(?![A-Za-z0-9])/g, '$2');
  s = s.replace(/(?<![A-Za-z0-9*])(\*)(?=\S)(.*?)(?<=\S)\1(?![A-Za-z0-9*])/g, '$2');
  s = s.replace(/(?<![A-Za-z0-9])(_)(?=\S)(.*?)(?<=\S)\1(?![A-Za-z0-9])/g, '$2');
  s = s.replace(/~~(.*?)~~/g, '$1');
  // Line-oriented: use [ \t] not \s in classes and anchors, since \s matches newlines and merges lines.
  s = s.replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '');
  s = s.replace(/^[ \t]{0,3}>[ \t]?/gm, '');
  s = s.replace(/^[ \t]*\|?[ \t:|-]*-[ \t:|-]*\|?[ \t]*$/gm, '');
  s = s.replace(/^[ \t]*\|(.+)\|[ \t]*$/gm, (_m, row: string) =>
    row.split('|').map((c) => c.trim()).filter(Boolean).join(', '));
  s = s.replace(/^([ \t]*)[-*+][ \t]+/gm, '$1• ');
  s = s.replace(/^[ \t]*([-*_])\1{2,}[ \t]*$/gm, '');
  s = s.replace(/\n{3,}/g, '\n\n');

  return s.replace(/\uE000(\d+)q/g, (_m, i: string) => held[Number(i)]).trim();
}
