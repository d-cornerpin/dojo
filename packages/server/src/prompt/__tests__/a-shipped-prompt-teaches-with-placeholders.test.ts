// ════════════════════════════════════════════════════════════════════════════════════════
// A SHIPPED PROMPT TEACHES WITH PLACEHOLDERS, NOT WITH PEOPLE — OWNER RULING 2026-10-05 #5.
//
// The decisions batch asked it as a question — *"Example names in shipped prompts (fictional
// names stay, or anonymized placeholders?)"* — and the ruling is PLACEHOLDERS. The names were
// adjudicated FICTIONAL on 2026-09-26, so this was never a leak; what the earlier adjudication
// deliberately left open is the question this ruling closes: *"whether a prompt should teach by
// example agent NAMES at all"*. It should not. A model handed `[USER · Tutor]` as the shape of a
// party tag has been given an invented person to reason about, and on a box where the invented
// word happens to be a real agent or a real contact it is worse than invented.
//
// ── WHAT THIS SCANS, AND WHY IT IS ANCHORED RATHER THAN WHOLESALE ──
// The shipped template and the text the two prompt builders produce, as the model gets them.
// The whole shipped prompt corpus is tens of thousands of words of English, and English is full
// of capitalised words. So the clause does not sweep prose: it walks the EXAMPLE SLOTS — the
// lines whose entire job is to show a shape — and holds those to the rule that a party, a
// contact or an agent appears there as a ROLE PLACEHOLDER. Each anchor is a regex over one
// shipped surface, and a surface whose anchor matches NOTHING fails loudly rather than passing
// vacuously, which is the trap an anchored scan would otherwise walk into.
//
// ── THE NAME SHAPE, AND THE ONE DECLARED VOCABULARY ──
// A person-name-shaped token is `Capitalised` mid-sentence. Sentence-initial words are exempt by
// POSITION (an example that begins a sentence tells you nothing about who), ALL-CAPS is exempt
// by shape, and five words that legitimately appear mid-line are declared below with the reason
// each is not a person. That list is deliberately tiny and must be ADDED TO by hand: a new
// capitalised word in an example slot reds here and someone has to say which kind of word it is.
// That is the direction a blocklist of retired names could never cover — and a blocklist is also
// exactly what must not be written down, because a name list in a public repository is the leak
// `deploy/checks/check-no-personal-names.mjs` exists to prevent.
//
// ── WHAT THIS IS NOT ──
// Not the names gate. That gate matches the LIVE roster and the owner's recorded name at check
// time and writes nothing down; it found these lines only as a COLLISION and carried them on a
// dated allowlist. The allowlist entry is retired in the gate-side half of this change, and this
// clause is what stands in its place: the gate answers "is this a real person", this answers "is
// this a person at all".
// ════════════════════════════════════════════════════════════════════════════════════════

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { buildDreamerCycleMessage } from '../../vault/dream-batches.js';
import { getDepthPrompt } from '../../memory/summarize.js';

const dreamerSoul = (): string => fs.readFileSync(new URL('../../../../../templates/DREAMER-SOUL.md', import.meta.url), 'utf-8');
const cycleMessage = (): string =>
  buildDreamerCycleMessage('', 0, 1, { totalEntries: 0, pinnedCount: 0, permanentCount: 0 } as never, []);
const compactionPrompt = (): string => getDepthPrompt(0, 500);

/** THE EXAMPLE SLOTS. A new shipped prompt that teaches a party shape belongs here. */
const EXAMPLE_SLOTS: ReadonlyArray<{ what: string; text: () => string; anchor: RegExp }> = [
  { what: "the Dreamer's per-type format table", text: dreamerSoul, anchor: /^\| `(?:fact|preference|relationship|decision|event|note|procedure)` \|/ },
  { what: 'the contact_remember routing bullet', text: dreamerSoul, anchor: /Person-as-entity observations/ },
  { what: "the Dreamer cycle message's party tags", text: cycleMessage, anchor: /^Conversation attribution:/ },
  { what: "the compaction prompt's INPUT FORMAT party tags", text: compactionPrompt, anchor: /^\[USER · <name>\] = an inbound message/ },
  { what: "the compaction prompt's attribution rule", text: compactionPrompt, anchor: /MUST state which party\/conversation it belongs to/ },
];

/**
 * Mid-line capitalised words that name NOBODY, each with the reason it is here. Short on
 * purpose: this is the list a reviewer reads, and a long one would stop being read.
 */
const NOT_A_PERSON = new Map<string, string>([
  ['Tunnel', 'a noun in the `fact` template example — the entry\'s subject'],
  ['Slides', 'a noun in the `preference` template example'],
  ['Cloudflare', 'a vendor named in the tunnel examples'],
  ['Drive', 'Google Drive, in the `procedure` template example'],
  ['Every', 'the first word of a bullet, after the list marker'],
]);

/**
 * THE REPLACEMENT VOCABULARY — a CLOSED set, so the anonymising cannot drift into inventing a
 * new kind of placeholder per prompt, and `<Cousin>` cannot pass for one.
 *
 * Roles, not people: who the party IS to the owner. The upper-case-free shape is deliberate —
 * these read as slots, and the name-shape rule below would flag `<Cousin>` exactly as it flags a
 * bare name, so the two halves of the rule agree.
 */
const ROLE_PLACEHOLDERS = [
  '<the owner>', '<a contact>', '<another contact>', '<that contact>', '<an agent>',
  '<that agent>', '<a client>', '<an address>', '<their employer>', '<a first name>',
  '<their full name>',
] as const;

/** A position that makes the next word sentence-initial, so its capital says nothing. */
const SENTENCE_START = /(?:^|[.!?:;*("“[>])\s*$/;

function personShapedTokens(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(/\b[A-Z][a-z]{2,}\b/g)) {
    if (SENTENCE_START.test(line.slice(0, m.index))) continue;
    if (NOT_A_PERSON.has(m[0])) continue;
    out.push(m[0]);
  }
  return out;
}

describe('owner ruling #5 — example people in shipped prompts are role placeholders', () => {
  it.each(EXAMPLE_SLOTS)('$what: found, shown with role placeholders, and naming nobody', ({ text, anchor }) => {
    const lines = text().split('\n').filter((line) => anchor.test(line));
    expect(lines, 'a scan that matched nothing would report a clean sweep').not.toEqual([]);
    expect(ROLE_PLACEHOLDERS.some((r) => lines.join('\n').includes(r)), 'anonymised, not deleted').toBe(true);
    expect(lines.flatMap(personShapedTokens)).toEqual([]);
  });

  it('⚠ CONTROLS — the detector refuses a planted name and accepts the placeholder it replaced', () => {
    expect(personShapedTokens('([USER · Tutor], [USER · Nephew Example (imessage)])')).toEqual(['Tutor', 'Nephew', 'Example']);
    expect(personShapedTokens('([USER · <the owner>], [USER · <a contact> (imessage)])')).toEqual([]);
    expect(personShapedTokens('| `event` | `<x>.` | `Verve Health deck shipped.` |')).toEqual(['Verve', 'Health']);
    expect(personShapedTokens('| `event` | `<x>.` | `<a client> deck shipped.` |')).toEqual([]);
    // Sentence-initial and ALL-CAPS stay exempt, or the rule would flag ordinary prose.
    expect(personShapedTokens('Conversation attribution: a SPECIFIC person or channel.')).toEqual([]);
    // And the declared vocabulary is spent on the words it says it is, not on a name.
    expect([...NOT_A_PERSON.keys()].every(w => /^[A-Z][a-z]{2,}$/.test(w))).toBe(true);
    expect(NOT_A_PERSON.size).toBeLessThanOrEqual(8);
    // A placeholder spelled with a capital is a name wearing brackets, and the name-shape rule
    // already refuses it — stated here so the two halves of the rule are visibly consistent.
    expect(ROLE_PLACEHOLDERS.filter(r => /[A-Z]/.test(r))).toEqual([]);
    expect(personShapedTokens('[USER · <Cousin>]')).toEqual(['Cousin']);
  });
});
