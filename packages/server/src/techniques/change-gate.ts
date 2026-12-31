// The one place that decides whether a change to a technique may run now. A refusal is the call's result; null lets it run.

import { NOTHING_RAN } from '../agent/engine-lines.js';
import { getOwnerName } from '../config/platform.js';
import { getDb } from '../db/connection.js';
import { identicalCallSignature } from '../agent/v2/repeat-rule.js';
import { ownerAskedInThisTurn } from '../work/row-authority.js';
import { turnContext } from '../agent/turn-context.js';
import { bubble } from '../tracker/owner-words.js';
import { getTechnique, resolveTechniqueRef } from './technique-dir.js';
import { differsNote } from './store.js';
import { learningBatchOf, valuesOfTheWork } from './learning.js';
import { authorizeTechniqueMutation } from './tools.js';

const CHECKED = new Set(['update_technique', 'delete_technique', 'publish_technique']);

export function techniqueChangeGate(agentId: string, tool: string, args: Record<string, unknown>, refusedOnceSigs: Pick<Set<string>, 'has' | 'add'>): string | null {
  const name = tool.replace(/^user_/, '');
  if (name === 'save_technique') return privateDraftRefusal(agentId, args, refusedOnceSigs);
  if (!CHECKED.has(name)) return null;
  // A caller barred from changing techniques at all must read the executor's own refusal, not this gate's advice.
  if (authorizeTechniqueMutation(agentId, (getDb().prepare('SELECT classification FROM agents WHERE id = ?').get(agentId) as { classification: string } | undefined)?.classification ?? 'apprentice', name)) return null;
  const ref = resolveTechniqueRef(String(args.name ?? ''));
  const technique = ref.ok ? getTechnique(ref.id) : null;
  if (!technique) return null;
  const ownerSaidYes = () => ownerAskedInThisTurn(agentId, args.user_quote).ok;
  // A technique from outside this Dojo, or a draft the Dojo learned, is published only on the owner's yes in the message this turn answers.
  if (name === 'publish_technique' && (technique.importedFrom ?? technique.learnedFrom) !== null && !ownerSaidYes()) {
    return `${NOTHING_RAN} Not published: "${technique.name}" ${technique.importedFrom !== null ? 'came from outside this Dojo' : 'was drafted by the nightly learning'}, so ${getOwnerName()} decides, in chat or on the Techniques page. The main agent publishes it in a turn that answers their yes, with user_quote set to their exact sentence; any other agent tells the main agent it is ready (send_to_agent).${differsNote(technique.id)}`;
  }
  // A learned draft that changed between the agent's last words to the owner and their yes is warned once; the identical repeat runs.
  const changedUnseen = () => getDb().prepare(`SELECT 1 FROM techniques t, messages yes WHERE t.id = ? AND yes.id = ?
    AND t.updated_at > t.created_at AND unixepoch(t.updated_at) * 1000 <= yes.sent_at AND unixepoch(t.updated_at) * 1000 >
      (SELECT m.sent_at FROM messages m WHERE m.agent_id = yes.agent_id AND m.seq < yes.seq AND ${bubble('m')} ORDER BY m.seq DESC LIMIT 1)`)
    .get(technique.id, turnContext(agentId)?.root?.sourceMessageId) !== undefined;
  const sig = `technique-warned|${identicalCallSignature(tool, args)}`;
  if (name === 'publish_technique' && technique.learnedFrom !== null && !refusedOnceSigs.has(sig) && changedUnseen()) {
    refusedOnceSigs.add(sig);
    return `${NOTHING_RAN} Not published yet: "${technique.name}" changed after you last wrote to ${getOwnerName()}, before this yes, so the yes may be for the earlier draft. Tell them what it says now and ask again. If they already know of the change, repeat the exact same call in this turn and it will run.`;
  }
  // A pinned technique changes only when the owner asks for it in the message this turn answers.
  if (name !== 'publish_technique' && technique.pinned && !ownerSaidYes()) {
    return `${NOTHING_RAN} "${technique.name}" is pinned by ${getOwnerName()}. It changes only when they ask: in a turn answering their message, call again with user_quote set to their exact sentence asking for this change.`;
  }
  // Replacing the steps of a technique this agent has not read (used it, or saved a version) since its session began is
  // warned once; the identical repeat runs. An agent whose session never began counts every read.
  const since = "COALESCE((SELECT session_started_at FROM agents WHERE id = @a), '')";
  const readIt = () => getDb().prepare(`SELECT EXISTS (SELECT 1 FROM technique_usage WHERE technique_id = @t AND agent_id = @a AND used_at >= ${since})
    OR EXISTS (SELECT 1 FROM technique_versions WHERE technique_id = @t AND changed_by = @a AND created_at >= ${since})`).pluck().get({ t: technique.id, a: agentId }) === 1;
  if (name === 'update_technique' && (args.instructions ?? args.files) !== undefined && !refusedOnceSigs.has(sig) && !readIt()) {
    refusedOnceSigs.add(sig);
    return `${NOTHING_RAN} You have not read "${technique.name}" in this session, and this replaces its steps. Read it first (technique_read), or repeat the exact same call in this turn and it will run.`;
  }
  return null;
}

/** A draft of the nightly learning that repeats a value of the work it was made from goes back with that value named. A
 *  name goes back once: the engine cannot tell a person from a product the method needs. */
function privateDraftRefusal(agentId: string, args: Record<string, unknown>, refusedOnceSigs: Pick<Set<string>, 'has' | 'add'>): string | null {
  const batch = learningBatchOf(agentId);
  if (!batch) return null;
  const { values, names } = valuesOfTheWork(batch, JSON.stringify(args).replaceAll('\\n', '\n'));
  const untold = names.filter((n) => !refusedOnceSigs.has(`name-of-the-work|${n}`));
  if (values.length + untold.length === 0) return null;
  for (const n of untold) refusedOnceSigs.add(`name-of-the-work|${n}`);
  return `${NOTHING_RAN} Not saved: the draft repeats private details of the work it was made from: ${[...values, ...untold].map((v) => `"${v}"`).join(', ')}. A technique holds the method only. Take each one out, or put an invented one in its place, and save the draft again.${
    untold.length > 0 ? ` Keep a name only when it is a product or a place that the method itself needs.` : ''}`;
}
