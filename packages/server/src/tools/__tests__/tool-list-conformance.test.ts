// Two pins on hand-maintained tool-name lists, checked against the registry:
// every listed name is real, and coverage-critical sets miss nothing that should be in them.
import { describe, it, expect } from 'vitest';
import { classifyTool, channelOfSendTool } from '@dojo/shared';
import { TOOL_CATEGORIES } from '../categories.js';

// Leaf / plain-data imports: agent/tools.ts has a module-init circular import, so it stays out.
import { STRUCTURING_OPS } from '../../agent/v2/classifiers/hoarding.js';
import { canonicalToolSignature } from '../../agent/v2/classifiers/loop.js';
import { WORK_OP_CONCURRENCY } from '../../agent/v2/classifiers/concurrency.js';
import { isWorkOp } from '../work-verbs.js';
import { RECEIPT_TOOLS, RECEIPT_EXEMPT } from '../../receipts/store.js';
import { SEND_TO_PEOPLE, USER_TWINNED_SEND_PREFIXES } from '../../agent/sensei-policy.js';
import { SEND_TO_PEOPLE_NA } from './send-to-people-na.js';

// user_ twins are minted at runtime, absent from categories.ts: isRealTool strips the prefix.
const REGISTRY = new Set(TOOL_CATEGORIES.flatMap((c) => c.tools));
function isRealTool(name: string): boolean {
  if (name.includes(':')) return isWorkOp(name);
  if (REGISTRY.has(name)) return true;
  if (name.startsWith('user_') && REGISTRY.has(name.slice(5))) return true;
  return false;
}

// Hand-maintained tool-name lists, as {label, names}; record maps contribute their keys.
const HAND_LISTS: Array<{ label: string; names: string[] }> = [
  { label: 'hoarding.STRUCTURING_OPS', names: [...STRUCTURING_OPS] },
  { label: 'concurrency.WORK_OP_CONCURRENCY (keys)', names: Object.keys(WORK_OP_CONCURRENCY) },
  { label: 'receipts.RECEIPT_TOOLS (keys)', names: Object.keys(RECEIPT_TOOLS) },
  { label: 'sensei.SEND_TO_PEOPLE', names: [...SEND_TO_PEOPLE] },
];

describe('tool-list conformance — surviving hand lists reference real tools', () => {
  it('the registry is populated (guards against an empty/partial categories import)', () => {
    expect(REGISTRY.size).toBeGreaterThan(100);
  });

  for (const { label, names } of HAND_LISTS) {
    it(`${label}: every member is a real tool`, () => {
      const phantom = names.filter((n) => !isRealTool(n));
      expect(phantom, `phantom tool name(s) in ${label}: ${phantom.join(', ')}`).toEqual([]);
    });
  }
});

describe('tool-list conformance — coverage-critical derived predicates', () => {
  const EFFECTFUL_CANARY = [
    'calendar_create',
    'calendar_create_ms',
    'calendar_update_ms',
    'calendar_delete_ms',
    'user_gmail_send',
    'user_calendar_create',
    'drive_upload',
    'onedrive_upload',
    'sheets_append',
    'office_create_word_document',
    'teams_send_channel_message',
    'imessage_send',
    'file_write',
  ];
  for (const name of EFFECTFUL_CANARY) {
    it(`classifyTool('${name}') === 'effectful-action' (progress / side-effect coverage)`, () => {
      expect(classifyTool(name)).toBe('effectful-action');
    });
  }

  const RETRIEVAL_CANARY = ['gmail_search', 'calendar_agenda_ms', 'outlook_read', 'onedrive_read', 'user_gmail_search'];
  for (const name of RETRIEVAL_CANARY) {
    it(`classifyTool('${name}') === 'retrieval'`, () => {
      expect(classifyTool(name)).toBe('retrieval');
    });
  }

  it("classifyTool bookkeeping/delivery anchors hold", () => {
    expect(classifyTool('tracker_update_status')).toBe('bookkeeping');
    expect(classifyTool('send_to_agent')).toBe('bookkeeping');
    expect(classifyTool('show_to_user')).toBe('delivery');
  });

});

describe('tool-list conformance — SEND_TO_PEOPLE covers every channel send (security surface)', () => {
  const sendTools = [...REGISTRY].filter((n) => channelOfSendTool(n) !== null).sort();

  it('there is at least one channel-send tool to check', () => {
    expect(sendTools.length).toBeGreaterThan(5);
  });

  it('every channelOfSendTool-recognized send is in SEND_TO_PEOPLE', () => {
    const deny = new Set(SEND_TO_PEOPLE);
    const uncovered = sendTools.filter((n) => !deny.has(n));
    expect(uncovered, `channel sends missing from SEND_TO_PEOPLE: ${uncovered.join(', ')}`).toEqual([]);
  });
});

// Match a name against a ledger of exact names or "family*" globs; reasons are human notes.
function matchesLedger(name: string, ledger: Readonly<Record<string, string>>): boolean {
  for (const pattern of Object.keys(ledger)) {
    if (pattern.endsWith('*')) {
      if (name.startsWith(pattern.slice(0, -1))) return true;
    } else if (pattern === name) {
      return true;
    }
  }
  return false;
}

describe('tool-list conformance — SEND_TO_PEOPLE is registry-exhaustive (anti-omission)', () => {
  const send = new Set(SEND_TO_PEOPLE);
  const baseTools = [...REGISTRY];

  it('every base registry tool is either denied in SEND_TO_PEOPLE or exempt-with-reason', () => {
    const unclassified = baseTools.filter((n) => !send.has(n) && !matchesLedger(n, SEND_TO_PEOPLE_NA));
    expect(
      unclassified,
      `\nUNCLASSIFIED TOOL(S) — no comms decision: ${unclassified.join(', ')}\n` +
      `Each must be added to PEOPLE_TOOLS (if it reaches a person on an owner channel: ` +
      `email / Teams / SMS / iMessage / voice) in packages/shared/src/visibility.ts, OR to the ` +
      `SEND_TO_PEOPLE_NA ledger with a one-line reason in packages/server/src/tools/__tests__/send-to-people-na.ts. ` +
      `Leaving it unlisted silently under-blocks the Trainer/Healer.`,
    ).toEqual([]);
  });

  it('every denied base send in a user_-twinned family also denies its user_ twin', () => {
    const missingTwins = [...send].filter(
      (n) =>
        !n.startsWith('user_') &&
        USER_TWINNED_SEND_PREFIXES.some((p) => n.startsWith(p)) &&
        !send.has(`user_${n}`),
    );
    expect(
      missingTwins,
      `\nuser_ SEND TWIN(S) MISSING from SEND_TO_PEOPLE: ${missingTwins.map((n) => `user_${n}`).join(', ')}\n` +
      `The base send is denied but its owner-account (user_) twin is not, so the ` +
      `Trainer/Healer can send from the OWNER's personal account. Add the family's prefix ` +
      `to USER_TWINNED_SEND_PREFIXES in packages/server/src/agent/sensei-policy.ts.`,
    ).toEqual([]);
  });

  it('the not-applicable ledger has no dead entries (exact names must be real tools)', () => {
    const deadExact = Object.keys(SEND_TO_PEOPLE_NA)
      .filter((p) => !p.endsWith('*') && !isRealTool(p));
    expect(deadExact, `SEND_TO_PEOPLE_NA exact entries that are not real tools: ${deadExact.join(', ')}`).toEqual([]);
  });
});

describe('tool-list conformance — RECEIPT_TOOLS covers the whole comms-send surface (anti-omission)', () => {
  // A comms send without a tier or an exemption is a silent gap in delivery verification.
  it('every SEND_TO_PEOPLE member has a receipt tier or an exemption reason', () => {
    const owing = SEND_TO_PEOPLE.filter(
      (n) => !(n in RECEIPT_TOOLS) && !matchesLedger(n, RECEIPT_EXEMPT),
    );
    expect(
      owing,
      `\nCHANNEL-SEND TOOL(S) with no receipt tier or exemption: ${owing.join(', ')}\n` +
      `Add a tier to RECEIPT_TOOLS (how the send is verified: provider-id=1, refetch=2, ` +
      `exit-code=3) OR a reason to RECEIPT_EXEMPT, both in packages/server/src/receipts/store.ts. ` +
      `Without one, the dev harness can't synthesize this send's receipt and the receipt ` +
      `gate goes untested for it.`,
    ).toEqual([]);
  });

  it('RECEIPT_TOOLS keys and RECEIPT_EXEMPT exact entries are real tools', () => {
    const deadTier = Object.keys(RECEIPT_TOOLS).filter((n) => !isRealTool(n));
    const deadExempt = Object.keys(RECEIPT_EXEMPT).filter((p) => !p.endsWith('*') && !isRealTool(p));
    expect(deadTier, `RECEIPT_TOOLS keys not real tools: ${deadTier.join(', ')}`).toEqual([]);
    expect(deadExempt, `RECEIPT_EXEMPT exact entries not real tools: ${deadExempt.join(', ')}`).toEqual([]);
  });
  // canonicalToolSignature keeps every argument key, for every tool and its user_ twin.
  it('⚠ THE LOOP SIGNATURE DROPS NO ARGUMENT, FOR ANY TOOL OR ITS user_ TWIN', () => {
    const args: Record<string, unknown> = {
      // Prose-style argument names plus ordinary ones, so every key kind is covered.
      caption: 'c', message: 'm', content: 'k', text: 't', payload: 'p',
      summary: 's', description: 'd', query: 'q', reason: 'r', note: 'n',
      notes: 'nn', change_summary: 'cs', instructions: 'i',
      prompt: 'pr', path: '/x', max_results: 40,
    };
    const keys = Object.keys(args);
    const everyName = [...REGISTRY, ...[...REGISTRY].map((n) => `user_${n}`)];
    expect(everyName.length).toBeGreaterThan(200);
    const dropped: string[] = [];
    for (const name of everyName) {
      const sig = canonicalToolSignature(name, args);
      for (const k of keys) if (!sig.includes(`"${k}":`)) dropped.push(`${name}.${k}`);
    }
    expect(
      dropped.slice(0, 20),
      `loop signature dropped argument(s): ${dropped.slice(0, 20).join(', ')}${dropped.length > 20 ? ` (+${dropped.length - 20} more)` : ''}. ` +
      `Distinct calls then collapse to one signature, the gate refuses real work, and its message asserts ` +
      `"you already have the result from the first call" — which is only true when the match is full-args identity.`,
    ).toEqual([]);
  });
});
