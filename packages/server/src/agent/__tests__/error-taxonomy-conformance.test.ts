// Provider-error words and statuses are classified by one table (agent/provider-error.ts).
// This file proves the detector that spots a private copy of that table (a status or a
// provider word searched for as text) counts real probes and ignores calls of the table and comment prose.

import { describe, it, expect } from 'vitest';
import { classifyProviderErrorText } from '../provider-error.js';

/** Blank comments, keeping line count: this file's own prose names every banned probe. */
const stripComments = (s: string): string => s
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1: string) => p1 + ' '.repeat(m.length - p1.length));

/**
 * A PROVIDER-ERROR PROSE PROBE: an HTTP status searched for as TEXT, or provider-error
 * vocabulary searched for as text. Matched on the SHAPE rather than on a function name,
 * because the five tables PHASE-4 T5 deleted did not share a name — they shared this.
 */
const PROBES: readonly RegExp[] = [
  /\.includes\(\s*['"`](?:400|401|402|403|404|408|409|429|500|502|503|504|529)['"`]\s*\)/g,
  /\.includes\(\s*['"`][^'"`]*(?:rate.?limit|overloaded|quota|unauthorized|insufficient_quota|too many requests|invalid.?api.?key|api key)[^'"`]*['"`]\s*\)/gi,
  // The regex spelling of the same table. The vocabulary is written tolerantly
  // (`rate[^a-z]{0,3}limit`) because a regex literal in the source may itself contain `.?`
  // or `[-_ ]?` between the words — a detector that only knew the plain spelling would miss
  // exactly the file that had thought about the spelling.
  /\/[^/\n]*(?:rate[^a-z]{0,3}limit|overloaded|quota|unauthorized|too many requests|invalid[^a-z]{0,3}api[^a-z]{0,3}key)[^/\n]*\/[gimsuy]*\s*\.test\(/gi,
];

function countProbes(text: string): number {
  const src = stripComments(text);
  let n = 0;
  for (const re of PROBES) {
    re.lastIndex = 0;
    while (re.exec(src)) n++;
  }
  return n;
}

describe('T10 Step 1b — one prose->class table, and no room for a third', () => {

  it('NON-VACUITY: the single source still gets the incident right', () => {
    // The census could pass over a table that had stopped working. One control, driving the
    // REAL table on the string that produced the incident. The full behavioural suite is
    // `agent/__tests__/provider-error-classification.test.ts` — cited, not restated.
    expect(classifyProviderErrorText('prompt is too long: 204015 tokens > 200000 maximum').class)
      .not.toBe('auth');
    expect(classifyProviderErrorText('You exceeded your current quota, please check your plan and billing details').class)
      .toBe('quota');
  });
});

describe('T10 Step 1b — the walk bites', () => {
  it('PLANTED FAULT: a fresh private table in a new module is caught', () => {
    // Verbatim shape of what PHASE-4 T5 deleted five copies of.
    const thirdTable = [
      'function classifyIt(msg: string): string {',
      "  const lower = msg.toLowerCase();",
      "  if (lower.includes('401')) return 'auth';",
      "  if (lower.includes('429')) return 'rate_limit';",
      "  if (lower.includes('overloaded')) return 'overloaded';",
      '  return \'unknown\';',
      '}',
    ].join('\n');
    expect(countProbes(thirdTable)).toBe(3);
  });

  it('PLANTED FAULT: the regex spelling of the same table is caught too', () => {
    expect(countProbes("if (/rate.?limit/i.test(msg)) return 'rate_limit';")).toBe(1);
  });

  it('a module that CALLS the table is not a table', () => {
    expect(countProbes("const cls = classifyProviderErrorText(msg).class; if (cls === 'rate_limit') return 1;")).toBe(0);
    expect(countProbes("if (err.status === 429) return 'rate_limit';")).toBe(0);
  });

  it('SELF-TEST: prose describing a probe is not a probe', () => {
    expect(countProbes("// this used to be lower.includes('401')")).toBe(0);
    // POSITIVE CONTROL: the stripper does not blank real code.
    expect(countProbes("if (lower.includes('401')) return 'auth'; // the defect")).toBe(1);
  });
});
