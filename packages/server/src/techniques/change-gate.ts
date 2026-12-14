// The one place that decides whether a change to a technique may run now. A refusal is the call's result; null lets it run.

import { NOTHING_RAN } from '../agent/engine-lines.js';
import { getOwnerName } from '../config/platform.js';
import { ownerAskedInThisTurn } from '../work/row-authority.js';
import { getTechnique, resolveTechniqueRef } from './technique-dir.js';

const CHECKED = new Set(['update_technique', 'delete_technique', 'publish_technique']);

export function techniqueChangeGate(agentId: string, tool: string, args: Record<string, unknown>, _refusedOnceSigs: Set<string>): string | null {
  const name = tool.replace(/^user_/, '');
  if (!CHECKED.has(name)) return null;
  const ref = resolveTechniqueRef(String(args.name ?? ''));
  const technique = ref.ok ? getTechnique(ref.id) : null;
  if (!technique) return null;
  const ownerSaidYes = () => ownerAskedInThisTurn(agentId, args.user_quote).ok;
  // A technique from outside this Dojo is published only on the owner's yes in the message this turn answers.
  if (name === 'publish_technique' && technique.importedFrom !== null && !ownerSaidYes()) {
    return `${NOTHING_RAN} Not published: "${technique.name}" came from outside this Dojo, so ${getOwnerName()} decides. The main agent publishes it in a turn that answers his yes, with user_quote set to his exact sentence; any other agent tells the main agent it is ready (send_to_agent).`;
  }
  // A pinned technique changes only when the owner asks for it in the message this turn answers.
  if (name !== 'publish_technique' && technique.pinned && !ownerSaidYes()) {
    return `${NOTHING_RAN} "${technique.name}" is pinned by ${getOwnerName()}. It changes only when he asks: in a turn answering his message, call again with user_quote set to his exact sentence asking for this change.`;
  }
  return null;
}
