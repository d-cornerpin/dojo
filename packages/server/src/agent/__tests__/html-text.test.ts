// Unit tests for agent/html-text.ts — the pure HTML → text transform that
// `web_fetch` hands an agent. Two contracts these pin:
//  - entities decode in ONE pass, so a decoded value is never decoded again
//    (`&amp;lt;` must stay `&lt;`, not collapse to `<`).
//  - <li> and <br> match with optional attributes (`<li class="x">` keeps its
//    bullet, `<br class="x">` still breaks the line).

import { describe, it, expect } from 'vitest';
import { stripHtmlTags } from '../html-text.js';

describe('stripHtmlTags — entity decoding in a single pass', () => {
  it('a double-encoded entity is decoded once, not twice', () => {
    // The page literally shows `&lt;b&gt;`; in the HTML that arrives as
    // `&amp;lt;b&amp;gt;`. One pass must leave it as `&lt;b&gt;`.
    expect(stripHtmlTags('a &amp;lt;b&amp;gt; c')).toBe('a &lt;b&gt; c');
  });

  it('single-encoded entities still decode (the one-pass change must not break these)', () => {
    expect(stripHtmlTags('Uncle &amp; Niece &lt;3')).toBe('Uncle & Niece <3');
  });

  it('quot, #39 and nbsp decode together (nbsp stays a space)', () => {
    expect(stripHtmlTags('&quot;hi&quot; &#39;x&#39;&nbsp;y')).toBe('"hi" \'x\' y');
  });
});

describe('stripHtmlTags — list items and line breaks keep their attributes', () => {
  it('an <li> with attributes keeps its bullet, and so does an uppercase one', () => {
    const out = stripHtmlTags('<ul><li class="x">one</li><LI>two</LI></ul>');
    expect(out).toContain('- one');
    expect(out).toContain('- two');
    expect(out).toBe('- one\n- two'); // separate lines
  });

  it('a <br> with attributes still breaks the line', () => {
    expect(stripHtmlTags('a<br class="x">b')).toBe('a\nb');
  });
});

describe('stripHtmlTags — markup removal and paragraph breaks', () => {
  it('a script block and a comment are removed', () => {
    expect(stripHtmlTags('<script>secret()</script>hello<!-- note -->world')).toBe('helloworld');
  });

  it('paragraph tags leave a blank line between paragraphs', () => {
    expect(stripHtmlTags('<p>a</p><p>b</p>')).toBe('a\n\nb');
  });
});

describe('decodeHtmlEntities — every numeric and the standard named entities, one pass', () => {
  it('decimal and hex numeric references decode', async () => {
    const { decodeHtmlEntities } = await import('../html-text.js');
    expect(decodeHtmlEntities('&#39; &#x27; &#8217; &#x1F600;')).toBe("' ' ’ \u{1F600}");
  });
  it('named entities beyond the first six decode', async () => {
    const { decodeHtmlEntities } = await import('../html-text.js');
    expect(decodeHtmlEntities('caf&eacute; &mdash; &copy; 2026 &hellip; &euro;5 &rsquo;s &Omega;')).toBe('café — © 2026 … €5 ’s Ω');
  });
  it('is single-pass, leaves unknown or invalid references alone, and keeps nbsp a plain space', async () => {
    const { decodeHtmlEntities } = await import('../html-text.js');
    expect(decodeHtmlEntities('&amp;#39; &amp;eacute;')).toBe('&#39; &eacute;');
    expect(decodeHtmlEntities('&bogus; &#xD800; &#99999999; AT&T')).toBe('&bogus; &#xD800; &#99999999; AT&T');
    expect(decodeHtmlEntities('a&nbsp;b')).toBe('a b');
  });
  it('stripHtmlTags uses it', () => {
    expect(stripHtmlTags('<p>caf&eacute; &#65;</p>')).toBe('café A');
  });
});

describe('decodeHtmlEntities — numeric references 128-159 are Windows-1252, control characters stay written', () => {
  it('maps the 1252 range the way browsers do', async () => {
    const { decodeHtmlEntities } = await import('../html-text.js');
    expect(decodeHtmlEntities('it&#146;s &#150; &#147;ok&#148; &#128;5 &#133;')).toBe('it\u2019s \u2013 \u201cok\u201d \u20ac5 \u2026');
    expect(decodeHtmlEntities('&#x92;')).toBe('\u2019');
  });
  it('the five undefined slots and other control characters are left as written; tab and newline decode', async () => {
    const { decodeHtmlEntities } = await import('../html-text.js');
    expect(decodeHtmlEntities('&#129; &#141; &#27; &#127; &#x1B;')).toBe('&#129; &#141; &#27; &#127; &#x1B;');
    expect(decodeHtmlEntities('a&#9;b&#10;c')).toBe('a\tb\nc');
  });
});
