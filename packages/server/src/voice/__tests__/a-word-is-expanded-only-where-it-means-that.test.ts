// "Sun", "NE" and "SE" are read as a day or a direction only where they are one.
import { describe, it, expect } from 'vitest';
import { normalizeForSpeech } from '../text-normalize.js';

describe('a word with two meanings', () => {
  it('stays as written where it is not a day or a direction', () => {
    for (const said of ['The Sun is hot', 'iPhone SE', 'Lincoln, NE']) expect(normalizeForSpeech(said)).toBe(said);
  });

  it('is expanded before a date and beside the wind', () => {
    expect(normalizeForSpeech('Sun, 5 May')).toBe('Sunday, 5 May');
    expect(normalizeForSpeech('Sun Dec 5')).toBe('Sunday December 5th');
    expect(normalizeForSpeech('NE winds, then wind SE')).toBe('north-east winds, then wind south-east');
    expect(normalizeForSpeech('10 mph NE')).toBe('10 miles per hour north-east');
  });
});
