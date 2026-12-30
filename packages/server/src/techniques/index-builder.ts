// Builds the technique index injected into agent system prompts.

import { getDb } from '../db/connection.js';
import { techniqueGranted } from '@dojo/shared';
import { getAccessGrants } from '../agent/access/read.js';

// The room the list may take in every call of every agent: about 3,000 tokens, some 70 techniques.
const INDEX_CHARS = 12_000;
const HEAD = '## Available Techniques\n';
// The live user message outranks a technique's standing steps.
const OPEN = 'When a task matches one, open it first with `technique_read(name="<technique-id>")`, then follow its steps. The user\'s live message outranks a technique: if they conflict, follow the user.\n';
const TOO_MANY = ' saved techniques, too many to list here. ';

/** The published techniques for a system prompt: listed whole while they fit, else only counted, and the turn names
 *  the ones close to its request (`technique-hints.ts`). Never a partial list. Without `agentId`, every one, whole. */
export function generateTechniqueIndex(agentId?: string): string {
  const all = getDb().prepare(`
    SELECT id, name, description, tags FROM techniques
    WHERE state = 'published' AND enabled = 1
    ORDER BY name ASC
  `).all() as Array<{ id: string; name: string; description: string | null; tags: string }>;

  // Same predicate as the read door, so no agent is advertised a procedure it would be refused.
  const grants = agentId ? getAccessGrants(agentId) : null;
  const techniques = grants ? all.filter((t) => techniqueGranted(grants, t.id)) : all;
  if (techniques.length === 0) return '';

  const intro = `${HEAD}You have learned the following techniques. ${OPEN}\n`;
  const whole = intro + techniques.map((t) => `${techniqueLine({ ...t, tags: tagsOf(t.tags) })}\n`).join('');
  if (!agentId || whole.length <= INDEX_CHARS) return whole;
  return `${HEAD}You have ${techniques.length}${TOO_MANY}When some may fit a request, they are named beside it. ${OPEN}`;
}

/** True when the agent has too many techniques to list, so the turn searches them for it. */
export const techniquesAreSearched = (agentId: string): boolean => generateTechniqueIndex(agentId).includes(TOO_MANY);

/** One technique as an agent reads it in a list. */
export const techniqueLine = (t: { id: string; name: string; description: string | null; tags: string[] }): string =>
  `- **${t.name}** (${t.id}): ${t.description ?? 'No description'}${t.tags.length > 0 ? ` [${t.tags.join(', ')}]` : ''}`;

function tagsOf(raw: string): string[] {
  try {
    const tags: unknown = JSON.parse(raw);
    return Array.isArray(tags) ? tags : [];
  } catch { return []; }
}

// Draft technique context for agents in a build squad.
export function generateDraftTechniqueContext(agentGroupId: string | null): string {
  if (!agentGroupId) return '';

  const db = getDb();
  const drafts = db.prepare(`
    SELECT id, name, state, directory_path FROM techniques
    WHERE build_squad_id = ? AND state IN ('draft', 'review')
  `).all(agentGroupId) as Array<{ id: string; name: string; state: string; directory_path: string }>;

  if (drafts.length === 0) return '';

  const parts: string[] = [];
  for (const t of drafts) {
    parts.push(`## Technique in Development: ${t.name}`);
    parts.push(`You are helping build this technique. Workspace: ${t.directory_path}`);
    parts.push(`Current TECHNIQUE.md: ${t.directory_path}/TECHNIQUE.md`);
    parts.push(`Status: ${t.state}`);
    parts.push('');
  }

  return parts.join('\n');
}
