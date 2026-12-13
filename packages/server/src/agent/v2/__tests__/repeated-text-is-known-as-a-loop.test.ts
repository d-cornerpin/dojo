// A model stuck repeating itself: the one rule that says when streamed text is a loop. The cases below are the
// rule's own: a repeated sentence, a repeated paragraph after an opening, a list of different lines, code with
// similar lines, and text too short to judge.

import { describe, it, expect } from 'vitest';
import { isLooped } from '../text-loop.js';

// Deterministic, non-self-repeating filler of an exact length: every 60-character window of it is distinct.
function filler(seed: number, length: number): string {
  let out = '';
  for (let i = 0; out.length < length; i++) out += `segment${seed}-${i} `;
  return out.slice(0, length);
}

describe('a repeated sentence is a loop', () => {
  it('the 60-character sentence repeated 5 times is one', () => {
    const sentence = filler(1, 60);
    expect(sentence).toHaveLength(60);
    expect(isLooped(sentence.repeat(5))).toBe(true);
  });
});

describe('a repeated paragraph is a loop by about 1,300 characters and not before 600', () => {
  it('a 200-character paragraph after a 300-character opening', () => {
    const opening = filler(1, 300);
    const paragraph = filler(2, 200);
    expect(isLooped(opening + paragraph.repeat(1))).toBe(false);
    expect(isLooped(opening + paragraph.repeat(2))).toBe(false);
    expect(isLooped(opening + paragraph.repeat(5))).toBe(true);
  });
});

describe('text that only looks repetitive is not a loop', () => {
  it('a numbered list of 40 different lines is not', () => {
    const list = Array.from({ length: 40 }, (_, i) => `${i + 1}. a distinct line of its own ${i}`).join('\n');
    expect(list.length).toBeGreaterThan(300);
    expect(isLooped(list)).toBe(false);
  });

  it('a block of code with similar lines is not', () => {
    const block = Array.from({ length: 40 }, (_, i) => `const value${i} = compute(${i});`).join('\n');
    expect(block.length).toBeGreaterThan(300);
    expect(isLooped(block)).toBe(false);
  });
});

describe('text shorter than 300 characters never is a loop', () => {
  it('a repeated sentence of only 240 characters is not', () => {
    const sentence = filler(1, 60);
    expect(sentence.repeat(4)).toHaveLength(240);
    expect(isLooped(sentence.repeat(4))).toBe(false);
  });

  it('a 299-character text is not', () => {
    expect(isLooped(filler(1, 299))).toBe(false);
  });
});
describe('lines that share a long beginning are not a loop', () => {
  it('lines that share a long beginning are not a loop at any point of the stream', () => {
    const names = ['hero-banner-large.png', 'team-photo-2026.jpg', 'logo-dark.svg', 'logo-light.svg', 'pricing-table-bg.png',
      'footer-wave.svg', 'icon-set-outline.svg', 'testimonial-anna.jpg', 'testimonial-raj.jpg', 'map-pin.svg',
      'blog-cover-december.png', 'og-default.png'];
    const dir = '/Users/example/Documents/Projects/website-redesign/assets/images/';
    const text = `Here are the image files in that folder:\n\n${names.map((n) => `- ${dir}${n}`).join('\n')}`;
    for (let n = 300; n <= text.length; n++) expect(isLooped(text.slice(0, n))).toBe(false);
  });

  it('a repeated sentence after an opening is still a loop', () => {
    expect(isLooped(filler(2, 30) + filler(1, 60).repeat(5))).toBe(true);
  });
});
