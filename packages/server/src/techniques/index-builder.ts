// Builds the technique index injected into agent system prompts.

import { getDb } from '../db/connection.js';
import { techniqueGranted } from '@dojo/shared';
import { getAccessGrants } from '../agent/access/read.js';
import { getFilteredTools } from '../agent/tools/surface.js';

// The room the list may take in every call of every agent: about 1,000 tokens.
const INDEX_CHARS = 4_000;
const HEAD = '## Available Techniques\n';
// The live user message outranks a technique's standing steps.
const OPEN = 'When a task matches one, open it first with `technique_read(name="<technique-id>")`, then follow its steps. The user\'s live message outranks a technique: if they conflict, follow the user.\n';
const SEARCH_HINT = `${HEAD}You have saved techniques, too many to list here. Before a task that may have one, search with \`list_techniques(query="<what the task is about>")\`. It is already loaded: call it directly. ${OPEN}`;

/** The published techniques for a system prompt: listed whole while they fit, then by name only, then found by
 *  search, by an agent that holds the search. Never a partial list. Without `agentId`, every published technique, whole. */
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
  const whole = intro + techniques.map((t) => `- **${t.name}** (${t.id}): ${t.description ?? 'No description'}${tagList(t.tags)}\n`).join('');
  if (!agentId || whole.length <= INDEX_CHARS) return whole;
  const names = intro + techniques.map((t) => `- ${t.name} (${t.id})\n`).join('');
  if (names.length <= INDEX_CHARS || !getFilteredTools(agentId).some((t) => t.name === 'list_techniques')) return names;
  return SEARCH_HINT;
}

/** True when the agent's instructions tell it to search its techniques, so the turn loads the search with them. */
export const techniquesAreSearched = (agentId: string): boolean => generateTechniqueIndex(agentId) === SEARCH_HINT;

function tagList(raw: string): string {
  try {
    const tags: unknown = JSON.parse(raw);
    return Array.isArray(tags) && tags.length > 0 ? ` [${tags.join(', ')}]` : '';
  } catch { return ''; }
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
