// One marker taxonomy: each family's shared matchers match the live spellings, and the shared package exports them.
import { describe, it, expect } from 'vitest';
import { A2A_INBOUND_PREFIXES, A2A_INBOUND_RE, A2A_INBOUND_ANYWHERE_RE, A2A_ENVELOPE_RE, SOURCE_ENVELOPE_PREFIXES, ENGINE_SCAFFOLD_PREFIXES, ENGINE_SCAFFOLD_RE, NEW_SESSION_BRACKET_RE, NEW_SESSION_BRACKET_ANYWHERE_RE } from '@dojo/shared';

describe('E18 drift 1 — one flag, not two (the /i seed pair)', () => {
  it('matches BOTH cases of the modern envelope from the ONE matcher', () => {
    expect(A2A_INBOUND_RE.test('[A2A:REQUEST thread:bp0atnn9 from:notary] hi')).toBe(true);
    expect(A2A_INBOUND_RE.test('[a2a:request thread:bp0atnn9 from:notary] hi')).toBe(true);
  });

  it('the anchored and unanchored forms are built from ONE prefix list', () => {
    for (const p of A2A_INBOUND_PREFIXES) {
      expect(A2A_INBOUND_RE.test(`${p}x`), `anchored misses ${p}`).toBe(true);
      expect(A2A_INBOUND_ANYWHERE_RE.test(`padding ${p}x`), `unanchored misses ${p}`).toBe(true);
    }
    // and the anchored one is genuinely anchored, or it is not two forms at all
    expect(A2A_INBOUND_RE.test('some prose then [A2A: later')).toBe(false);
  });
});

describe('E18 drift 2 — GROUP BROADCAST is in the taxonomy', () => {
  it('the shared list carries it (it was in neither shared module)', () => {
    expect(A2A_INBOUND_PREFIXES).toContain('[SOURCE: GROUP BROADCAST FROM');
    expect(SOURCE_ENVELOPE_PREFIXES).toContain('[SOURCE: GROUP BROADCAST FROM');
  });

  it('a broadcast is inbound PEER traffic, never the owner speaking', () => {
    const row = '[SOURCE: GROUP BROADCAST FROM notary] the deck is ready';
    expect(A2A_INBOUND_RE.test(row)).toBe(true);
    expect(SOURCE_ENVELOPE_PREFIXES.some((pre) => row.startsWith(pre))).toBe(true);
  });
});

describe('E18 drift 3 — the [System note:] colon-requirement leak', () => {
  it('classifies [System note: …] as engine scaffolding, not owner chat', () => {
    // The old ENGINE_PREFIXES had '[System:' (colon REQUIRED) and '[SYSTEM' (case
    // SENSITIVE). '[System note:' matched neither, so it reached deriveOrigin's fallthrough
    // and came out kind:'user' relation:'owner'.
    expect(ENGINE_SCAFFOLD_RE.test('[System note: the user renamed you]')).toBe(true);
    expect(ENGINE_SCAFFOLD_PREFIXES).toContain('[System note');
  });

  it('still matches the forms that already worked, in both cases', () => {
    for (const s of ['[System: reset]', '[SYSTEM] x', '[Engine hint: y]', '[CONTINUITY BRIEF]',
      '[Context note: the owner pressed Stop on your previous work]', '[DOJO technique]']) {
      expect(ENGINE_SCAFFOLD_RE.test(s), `${s} is not recognised`).toBe(true);
    }
  });
});

describe('thread ids are not hex', () => {
  it('the envelope reads a named thread id', () => {
    expect(A2A_ENVELOPE_RE.exec('[A2A:REPLY thread:bp0atnn9 from:herald] x')?.[2]).toBe('bp0atnn9');
  });
});

describe('the new-session family — both live spellings, and no false positive', () => {
  it('matches the bracket form AND the dated form', () => {
    // platform-noise.ts required `\[New Session\]` and therefore missed the dated form,
    // which is what the attachment tests write.
    expect(NEW_SESSION_BRACKET_RE.test('[New Session] Your previous conversation…')).toBe(true);
    expect(NEW_SESSION_BRACKET_RE.test('[New Session: 2026-05-04 — fresh context]')).toBe(true);
    expect(NEW_SESSION_BRACKET_ANYWHERE_RE.test('prefix [New Session] suffix')).toBe(true);
  });

  it('does NOT match a prose sentence that merely starts the same way', () => {
    // receipt.ts tested `startsWith('[New Session')` with no closer at all.
    expect(NEW_SESSION_BRACKET_RE.test('[New Sessions are great]')).toBe(false);
  });
});

const SHAPES: Record<string, string[]> = {
  'the inbound-A2A alternation': ['A2A_INBOUND_RE', 'A2A_INBOUND_ANYWHERE_RE', 'A2A_INBOUND_PREFIXES'],
  'the A2A envelope regex': ['A2A_ENVELOPE_RE'],
  'the technique fresh-read sentinel': ['TECHNIQUE_FRESH_SENTINEL'],
  'the engine-scaffolding prefix list': ['ENGINE_SCAFFOLD_PREFIXES', 'ENGINE_SCAFFOLD_RE'],
};

describe('the shared package exports each shape', () => {
  it.each(Object.entries(SHAPES))('%s', async (_name, symbols) => {
    const shared = await import('@dojo/shared') as Record<string, unknown>;
    for (const sym of symbols) expect(shared[sym], `@dojo/shared does not export ${sym}`).toBeDefined();
  });
});
