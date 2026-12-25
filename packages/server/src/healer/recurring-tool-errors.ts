// Report of repeated tool errors last seen in the last seven days (counts run from first seen), and whether the remedy registry
// (tools/error-remedies.ts) has an answer; an error with no remedy is the Healer's cue to ask for one.

import { getDb } from '../db/connection.js';
import { hasRemedy } from '../tools/error-remedies.js';
import type { DiagnosticItem } from './diagnostic.js';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const RECURRING_MIN_HITS = 2;

interface SignatureRow { tool: string; sample: string; hits: number; agents: string }

export function getRecurringToolErrors(): DiagnosticItem[] {
  const rows = getDb().prepare(
    `SELECT tool, sample, hits, agents FROM tool_error_signatures
      WHERE hits >= ? AND last_at > ? ORDER BY hits DESC, last_at DESC`,
  ).all(RECURRING_MIN_HITS, Date.now() - WEEK_MS) as SignatureRow[];
  if (rows.length === 0) return [];
  const lines = rows.map((r) => {
    const agents = (JSON.parse(r.agents) as string[]).length;
    const remedy = hasRemedy(r.tool, r.sample) ? 'yes' : 'no';
    return `- ${r.tool}: ${r.hits} hits, ${agents} agent${agents === 1 ? '' : 's'} since first seen, remedy registered: ${remedy}. Sample: ${r.sample}`;
  });
  return [{
    severity: 'info',
    code: 'RECURRING_TOOL_ERRORS',
    title: `${rows.length} tool error${rows.length === 1 ? '' : 's'} still happening this week`,
    detail: `Repeated tool errors still happening this week (tool, hits and agents since first seen, remedy):\n${lines.join('\n')}\nAll of them, with first/last seen: the tool_error_signatures table.`,
  }];
}
