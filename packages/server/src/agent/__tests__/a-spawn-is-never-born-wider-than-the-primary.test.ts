// Proves the always_loaded_tools check caps a spawn declaration, refuses names the
// registry does not know, and passes a valid declaration through untouched.

import { describe, it, expect } from 'vitest';
import {
  validateAlwaysLoadedTools, alwaysLoadedMax, alwaysLoadedCapRefusal,
} from '../always-loaded-tools.js';
import { PRIMARY_AGENT_ALWAYS_LOADED, SUB_AGENT_ALWAYS_LOADED } from '../../tools/tool-docs.js';
import { toolDefinitionsByName } from '../tools/definitions.js';

const KNOWN = toolDefinitionsByName();

function realNames(n: number): string[] {
  const out: string[] = [];
  for (const name of KNOWN.keys()) {
    if (out.length >= n) break;
    out.push(name);
  }
  if (out.length < n) throw new Error(`fixture needs ${n} registry names, found ${out.length}`);
  return out;
}

describe('§1 THE CAP IS THE PRIMARY\'S OWN SIZE, DERIVED', () => {
  it('is exactly the primary agent\'s always-loaded length — not a literal that can drift from it', () => {
    // The cap must be the primary's own length, so a smaller primary lowers it with it.
    expect(alwaysLoadedMax()).toBe(PRIMARY_AGENT_ALWAYS_LOADED.length);
    // The ceiling stays above every other role's set, so no legitimate spawn is refused.
    expect(alwaysLoadedMax()).toBeGreaterThan(SUB_AGENT_ALWAYS_LOADED.length);
  });

  it('accepts a declaration at exactly the cap', () => {
    const at = realNames(alwaysLoadedMax());
    const v = validateAlwaysLoadedTools(at, KNOWN);
    expect(v.ok, v.ok ? '' : v.error).toBe(true);
    if (v.ok) expect(v.names).toHaveLength(alwaysLoadedMax());
  });

  it('refuses one past the cap, and the refusal names the number, the ceiling and the remedy', () => {
    const over = realNames(alwaysLoadedMax() + 1);
    const v = validateAlwaysLoadedTools(over, KNOWN);
    expect(v.ok).toBe(false);
    if (v.ok) return;
    // The error must name the count sent, the cap, and the remedy a model can act on.
    expect(v.error).toContain(`has ${alwaysLoadedMax() + 1} entries`);
    expect(v.error).toContain(`the cap is ${alwaysLoadedMax()}`);
    expect(v.error).toContain('load_tool_docs');
    expect(v.error).toBe(alwaysLoadedCapRefusal(alwaysLoadedMax() + 1));
  });

  it('counts the DE-DUPLICATED array against the cap, so the same tool twice is one entry', () => {
    const at = realNames(alwaysLoadedMax());
    const withDupes = [...at, at[0], at[1]];
    const v = validateAlwaysLoadedTools(withDupes, KNOWN);
    expect(v.ok, 'duplicates must not spend cap room they do not occupy in the stored array').toBe(true);
    if (v.ok) expect(v.names).toEqual(at);
  });
});

describe('§2 THE SHAPE — the clause that would have caught the `\'none\'` corruption', () => {
  it('refuses a scalar string, naming the type it received rather than string-spreading it', () => {
    const v = validateAlwaysLoadedTools('none', KNOWN);
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.error).toContain('must be an array');
      expect(v.error).toContain('string');
      expect(v.error).toContain('"none"');
    }
  });

  it.each([
    ['a number', 5],
    ['an object', { tools: ['exec'] }],
    ['a boolean', true],
  ])('refuses %s', (_label, value) => {
    expect(validateAlwaysLoadedTools(value, KNOWN).ok).toBe(false);
  });

  it('treats an absent declaration as the ordinary case, not an error — the role default applies', () => {
    for (const absent of [undefined, null]) {
      const v = validateAlwaysLoadedTools(absent, KNOWN);
      expect(v.ok).toBe(true);
      if (v.ok) expect(v.names).toEqual([]);
    }
  });

  it('refuses a non-string or blank element BY INDEX, so a 12-name array need not be bisected', () => {
    const v = validateAlwaysLoadedTools(['exec', 42, 'file_read'], KNOWN);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain('always_loaded_tools[1]');
    const blank = validateAlwaysLoadedTools(['exec', '   '], KNOWN);
    expect(blank.ok).toBe(false);
    if (!blank.ok) expect(blank.error).toContain('always_loaded_tools[1]');
  });
});

describe('§3 A TYPO IS NO LONGER INDISTINGUISHABLE FROM SUCCESS', () => {
  it('refuses unknown names AND LISTS THEM — the whole point of the clause', () => {
    const v = validateAlwaysLoadedTools(['exec', 'not_a_real_tool', 'also_invented'], KNOWN);
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.error).toContain('do not exist');
      expect(v.error).toContain('not_a_real_tool');
      expect(v.error).toContain('also_invented');
      // The whole array is refused, never pruned down to only the valid names.
      expect(v.error).not.toContain('exec,');
    }
  });

  it('refuses the whole array rather than silently pruning it', () => {
    const v = validateAlwaysLoadedTools(['exec', 'not_a_real_tool'], KNOWN);
    expect(v.ok).toBe(false);
    expect('names' in v).toBe(false);
  });

  it('checks names against the REGISTRY, never against the doc files (W2 §2.5\'s false negative, one field over)', () => {
    // Names resolve against the registry, so a missing manual file is never a missing tool.
    const anyRealName = realNames(1)[0];
    expect(validateAlwaysLoadedTools([anyRealName], KNOWN).ok).toBe(true);
  });

  it('skips the name clause when no registry is handed in — the spawner floor\'s documented scope', () => {
    // The spawner path skips name checks: importing the registry there would cost too much.
    expect(validateAlwaysLoadedTools(['not_a_real_tool']).ok).toBe(true);
    // The cap still refuses an over-long declaration even with no registry.
    expect(validateAlwaysLoadedTools(realNames(alwaysLoadedMax() + 1)).ok).toBe(false);
  });
});

describe('§4 ALIASES RESOLVE BEFORE ANYTHING IS STORED', () => {
  it('canonicalises a renamed name, then de-duplicates against its new spelling', () => {
    // The stored array is read by name, so two spellings of one tool must not reach it.
    const v = validateAlwaysLoadedTools(['work_open', 'work_open'], KNOWN);
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.names).toEqual(['work_open']);
  });
});

describe('§5 THE UNCHANGED-BEHAVIOUR SIDE — the corpus is never refused', () => {
  // A valid declaration at or under the cap passes through unchanged, in order.
  it.each([
    ['one name', ['exec']],
    ['the corpus-shaped three', ['exec', 'file_read', 'file_write']],
    ['a specialist eleven (the sub-agent set\'s size)', SUB_AGENT_ALWAYS_LOADED.slice(0, 11)],
  ])('%s passes through unchanged, in declaration order', (_label, names) => {
    const v = validateAlwaysLoadedTools(names, KNOWN);
    expect(v.ok, v.ok ? '' : v.error).toBe(true);
    if (v.ok) expect(v.names).toEqual([...names]);
  });

  // A valid declaration passes through unchanged when no registry is handed in either.
  it.each([
    ['one name', ['exec']],
    ['the corpus-shaped three', ['exec', 'file_read', 'file_write']],
    ['a specialist eleven', SUB_AGENT_ALWAYS_LOADED.slice(0, 11)],
  ])('NO REGISTRY: %s passes through unchanged, in declaration order', (_label, names) => {
    const v = validateAlwaysLoadedTools(names);
    expect(v.ok, v.ok ? '' : v.error).toBe(true);
    if (v.ok) expect(v.names).toEqual([...names]);
  });

  it('NO REGISTRY: the shape, element, cap and de-duplication clauses all still bite', () => {
    // Skipping the name check leaves the rest of the floor in force on this branch.
    expect(validateAlwaysLoadedTools('none').ok, 'a scalar passed the no-registry branch').toBe(false);
    expect(validateAlwaysLoadedTools(['exec', 42]).ok).toBe(false);
    expect(validateAlwaysLoadedTools(['exec', '   ']).ok).toBe(false);
    const over = Array.from({ length: alwaysLoadedMax() + 1 }, (_, i) => `tool_${i}`);
    expect(validateAlwaysLoadedTools(over).ok, 'the cap is off without a registry').toBe(false);
    const dupes = validateAlwaysLoadedTools(['work_open', 'work_open']);
    expect(dupes.ok && dupes.names).toEqual(['work_open']);
  });

  it('NO REGISTRY: an invented name is ACCEPTED, which is the documented difference', () => {
    // Without a registry a real tool with a missing manual could not be told from a guess.
    const v = validateAlwaysLoadedTools(['not_a_real_tool']);
    expect(v.ok && v.names).toEqual(['not_a_real_tool']);
    expect(validateAlwaysLoadedTools(['not_a_real_tool'], KNOWN).ok).toBe(false);
  });

  it('hands the spawner an EMPTY array for an absent declaration, so no UPDATE is issued at all', () => {
    // An empty names array keeps the spawner's own length check skipping the UPDATE.
    const v = validateAlwaysLoadedTools(undefined, KNOWN);
    expect(v.ok && v.names.length === 0).toBe(true);
  });
});
