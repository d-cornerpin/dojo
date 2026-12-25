import { describe, it, expect } from 'vitest';
import { parseWatch, describeWatch } from '../watch.js';

describe('a watch is read and described in plain words', () => {
  it('refuses what is not a watch, naming the fault', () => {
    expect(parseWatch('landlord')).toEqual({ ok: false, error: 'watch must be an object with a kind.' });
    expect(parseWatch({ kind: 'rss' })).toEqual({ ok: false, error: 'watch.kind must be one of page, command, words, calendar, no_reply.' });
    expect(parseWatch({ kind: 'page' })).toEqual({ ok: false, error: 'A page watch needs url.' });
    expect(parseWatch({ kind: 'command', script: '' })).toEqual({ ok: false, error: 'A command watch needs script.' });
    for (const words of [[], ['  ']]) {
      expect(parseWatch({ kind: 'words', words })).toEqual({ ok: false, error: 'A words watch needs words: a list of words or phrases.' });
    }
  });

  it('trims the words of a words watch', () => {
    expect(parseWatch({ kind: 'words', words: [' landlord '] })).toEqual({ ok: true, watch: { kind: 'words', words: ['landlord'] } });
  });

  it('says each kind in one sentence', () => {
    expect(describeWatch({ kind: 'page', url: 'https://example.com/a' })).toBe('Watches the page https://example.com/a');
    expect(describeWatch({ kind: 'command', script: 'x' })).toBe('Watches the output of a command');
    expect(describeWatch({ kind: 'words', words: ['landlord', 'deposit'] })).toBe('Waits for a message with: landlord, deposit');
    expect(describeWatch({ kind: 'calendar', title: 'Standup', minutesBefore: 15 })).toBe('Runs 15 minutes before meetings with "Standup"');
  });
});
