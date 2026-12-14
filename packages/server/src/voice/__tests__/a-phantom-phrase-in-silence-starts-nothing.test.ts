// A phantom phrase of the speech model invented in silence ("thanks for watching", "[BLANK_AUDIO]")
// must not start a turn, and the agent's own words echoed back through a speaker are not the caller.
// Pure function cases.

import { describe, it, expect } from 'vitest';
import { isPhantom, isEchoOf } from '../backchannel.js';

describe('isPhantom', () => {
  const PHRASES = [
    'thank you for watching',
    'thanks for watching',
    'thank you so much for watching',
    'please subscribe',
    'subscribe',
    'like and subscribe',
    'you',
  ];

  it('every phantom phrase is a phantom, with and without a trailing period', () => {
    for (const phrase of PHRASES) {
      expect(isPhantom(phrase)).toBe(true);
      expect(isPhantom(`${phrase}.`)).toBe(true);
    }
  });

  it('a phantom phrase with an exclamation mark is a phantom', () => {
    expect(isPhantom('Thanks for watching!')).toBe(true);
  });

  it('a bracketed tag, a parenthesised tag and music signs are phantoms', () => {
    expect(isPhantom('[BLANK_AUDIO]')).toBe(true);
    expect(isPhantom('(music)')).toBe(true);
    expect(isPhantom('♪ ♪')).toBe(true);
  });

  it('an exact repeat of one phantom sentence is one phantom', () => {
    expect(isPhantom('thank you for watching. thank you for watching.')).toBe(true);
  });

  it('real words are kept, including a bare "no" and bare closings', () => {
    expect(isPhantom('thank you for watching the kids today')).toBe(false);
    expect(isPhantom('no')).toBe(false);
    expect(isPhantom('thank you')).toBe(false);
    expect(isPhantom('bye')).toBe(false);
    expect(isPhantom('you said three')).toBe(false);
  });
});

describe('isEchoOf', () => {
  it('the agent\'s own sentence coming back is an echo', () => {
    expect(isEchoOf('shall I book the three pm slot', ['Shall I book the three pm slot?'])).toBe(true);
  });

  it('a real request that only shares most of its words is not an echo', () => {
    // 5 of its 6 words occur among the spoken words, 83 percent, under the 90 percent bar.
    expect(isEchoOf('book the three pm slot please', ['Shall I book the three pm slot?'])).toBe(false);
  });

  it('fewer than four heard words is never an echo', () => {
    expect(isEchoOf('yes do it', ['Shall I book the three pm slot?'])).toBe(false);
  });
});
