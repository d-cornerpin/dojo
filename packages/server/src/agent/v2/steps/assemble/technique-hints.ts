// The assemble step's two first-iteration hints: the saved techniques close to the request and the context-gap nudge.
// One file because one shape: same fire condition, both append past the volatile boundary via the registry.

import { extractPayloadFromA2AMessage } from '@dojo/shared';
import { isPMAgent } from '../../../../config/platform.js';
import { listTechniques, rankBySearch, type TechniqueDetail } from '../../../../techniques/store.js';
import { techniqueLine, techniquesAreSearched } from '../../../../techniques/index-builder.js';
import type { TechniqueMetadata } from '../../../../techniques/technique-dir.js';
import { learnedNote } from '../../../../techniques/learning.js';
import { mayUseTechnique } from '../../../access/read.js';
import { type TechniqueMatch, SEMANTIC_STRONG_THRESHOLD, buildTechniqueMatchQuery, semanticTechniqueMatches } from '../../classifiers/technique.js';
import { injectRegistryMessage } from '../../../../prompt/registry/assembler.js';
import type { AssemblyContext } from '../../../../prompt/registry/types.js';
import type { AssembledContext } from '../../../../memory/assembler.js';
import type { AgentTurnState } from '../../state.js';
import { techniqueFitsRoom, techniqueRoomTokens } from '../../../../memory/technique-room.js';
import { messageLaneOf, tagMessageLane } from '../../../../memory/message-lane-tag.js';
import { servedAssignMessageIds } from '../../../../memory/served-ask.js';
import { getMessagesByIds } from '../../../../memory/store.js';
import { engineRunSubject } from '../../../../memory/recall-lane.js';
import { turnContext } from '../../../turn-context.js';
import { createLogger } from '../../../../logger.js';
import { techniqueFamilies, toolNamesIn, usableIntegrationFamilies } from '../../../../memory/integration-status-lane.js';
import { getFilteredTools } from '../../../tools/surface.js';
import { getAgentAlwaysLoadedTools } from '../../../../tools/tool-docs.js';
import { LOAD_TOOL_DOCS_MAX_PER_CALL, markToolsLoaded } from '../../../../tools/tool-session-set.js';

const logger = createLogger('v2-loop');
export interface TechniqueHintsInput {
  readonly agentId: string;
  readonly personSaid: string;   // the person's own words, without the platform's header, fence or notice
  readonly scheduledRun?: string | null;   // the text that started a scheduled run
  readonly mctx: AssemblyContext;
  readonly messages: AssembledContext['messages'];
  readonly roomTokens?: number;   // what the array has left for this injection (`memory/technique-room.ts`)
}

/** Appends nothing to `state`: neither block writes it; both mutate `mctx` and the messages in place. */
export async function injectTechniqueAndGapHints(state: AgentTurnState, input: TechniqueHintsInput): Promise<void> {
  const { agentId, personSaid, mctx, messages } = input;

  // The engine looks for the techniques that fit the request, once, on the turn's first call; never for the PM (its
  // reports land as role='user').
  if (state.loopCount === 1 && !isPMAgent(agentId)) {
    try {
      await nameTheClosest(input);
    } catch (err) {
      // "no such table" is tests/fresh-install noise: debug, not warn, keeps the WARN-rate signal clean.
      const msg = err instanceof Error ? err.message : String(err);
      const isMissingTable = /no such table/i.test(msg);
      if (isMissingTable) {
        logger.debug('v2 techniqueMatcher: techniques table not present (expected in tests/fresh DBs)', { agentId }, agentId);
      } else {
        logger.warn('v2 techniqueMatcher failed (non-fatal)', { agentId, error: msg }, agentId);
      }
    }
  }

  // Engine sees a gap (an attachment with no instruction): advisory nudge to ASK; the agent may ignore it.
  if (state.loopCount === 1 && personSaid && !isPMAgent(agentId)) {
    try {
      // The guard is the loop's: it reads the live messages tail; the registry renders the gap message.
      if (messages.length === 0 || messages[messages.length - 1].role === 'user') {
        injectRegistryMessage('msg.context-gap', messages, mctx);
      }
    } catch { /* advisory only, never block the turn */ }
  }
}

export const textOf = (m: Pick<AssembledContext['messages'][number], 'content'>): string => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
export const isTechniqueShown = (m: object): boolean => messageLaneOf(m) === 'msg.technique-strong';

/** A later call is built from the stored rows, which never hold the technique message of the first call: it goes back
 *  directly behind the ask, the same bytes. The form without the steps stands in when the ask left the view or the room is gone. */
export function putTechniqueBack(agentId: string, ctx: AssembledContext): void {
  const shown = turnContext(agentId)?.techniqueShown, { messages } = ctx;
  if (!shown || messages.length === 0) return;
  // `endsWith`: on a new session's first call the ask wears a notice ahead of its words, and later it does not.
  const ask = messages.map((m) => m.role === 'user' && shown.ask.endsWith(textOf(m))).lastIndexOf(true);
  const content = ask >= 0 && techniqueFitsRoom(shown.text.length, techniqueRoomTokens(ctx)) ? shown.text : shown.pointer;
  messages.splice(ask >= 0 ? ask + 1 : messages.length, 0, tagMessageLane({ role: 'user' as const, content }, 'msg.technique-strong'));
}

const MAX_INLINE_CHARS = 25_000, DESCRIPTION_CHARS = 300;
const CLEAR_LEAD = 0.08;   // near twins score within 0.07 of each other, and the wrong one led by up to 0.06
const CLOSE_ENOUGH = 0.5;   // below it nothing fits: small talk and small jobs score up to there, a request with a technique above
const NAMED_WHEN_LISTED = 3, NAMED_WHEN_SEARCHED = 5;
const DETAILS_READ_AT_MOST = 20;   // each candidate checked reads its folder

type Match = TechniqueMatch<TechniqueMetadata>;
const learned = (m: Match): boolean => m.technique.learnedFrom !== null;
/** Strong matches first; among the strong and among the rest, the owner's own ahead of what the Dojo learned. */
const byRank = (a: Match, b: Match): number => rank(b) - rank(a);
const rank = (m: Match): number => (m.score >= SEMANTIC_STRONG_THRESHOLD ? 2 : 0) + (learned(m) ? 0 : 1);

/** What the schedule runs, or what another agent asked, without the platform's own text around it. */
const workHandedOver = (agentId: string, scheduledRun?: string | null): string => scheduledRun
  ? engineRunSubject(scheduledRun)
  : extractPayloadFromA2AMessage(getMessagesByIds(servedAssignMessageIds(agentId))[0]?.content ?? '') ?? '';

/** The candidates in the order they are tried. Where the instructions list nothing, a weak match counts by how close it
 *  is, whoever made it, and the best match by words is among the first five; nothing is named when nothing is close.
 *  When the embedding service is missing the words alone answer. */
async function closest(request: string, techniques: TechniqueMetadata[], searched: boolean): Promise<Match[]> {
  if (!searched) return (await semanticTechniqueMatches(request, techniques)).sort(byRank);
  const found = await semanticTechniqueMatches(request, techniques, true).catch(() => null), byMeaning = found ?? [];
  if (found && !(found[0]?.score >= CLOSE_ENOUGH)) return [];
  const strong = byMeaning.filter((m) => m.score >= SEMANTIC_STRONG_THRESHOLD);
  const all = [...strong.sort(byRank), ...byMeaning.slice(strong.length)];
  const scored = new Map(byMeaning.map((m) => [m.technique.id, m]));
  const [word, ...words] = rankBySearch(techniques, request.slice(0, 500), 0.01).map((t) => scored.get(t.id) ?? { technique: t, score: 0, reasons: ['words'] });
  return [...new Set([...all.slice(0, NAMED_WHEN_SEARCHED - 1), ...(word ? [word] : []), ...all, ...words])];
}

/** Names the saved techniques closest to the turn's request beside it, one with its steps when it clearly fits. */
async function nameTheClosest({ agentId, personSaid, scheduledRun, mctx, messages, roomTokens }: TechniqueHintsInput): Promise<void> {
  const searched = techniquesAreSearched(agentId);
  // A person's words. Work from another agent or the schedule is matched only where the instructions list nothing.
  const request = buildTechniqueMatchQuery(personSaid || (searched ? workHandedOver(agentId, scheduledRun) : ''));
  // The candidate set is the agent's GRANT, not the box's: this filter is the door, the same `mayUseTechnique`
  // every technique reader asks. One switched off is not offered.
  const techniques = request ? listTechniques({ state: 'published' }).filter((t) => t.enabled && mayUseTechnique(agentId, t.id)) : [];
  const matches = (await firstThatFit(agentId, await closest(request, techniques, searched), searched ? NAMED_WHEN_SEARCHED : NAMED_WHEN_LISTED)).sort(byRank);
  if (matches.length === 0) return;
  // The steps of one technique go in whole when it fits a person's request well and clearly better than the next
  // one: of two near twins the engine cannot tell which is meant, so both are named and the agent chooses.
  const [first, ...others] = matches;
  const next = Math.max(0, ...others.filter((m) => learned(first) || !learned(m)).map((m) => m.score));
  const shown = personSaid && first.score >= SEMANTIC_STRONG_THRESHOLD && first.score - next >= CLEAR_LEAD ? first : null;
  const permitted = new Set(getFilteredTools(agentId).map((t) => t.name));
  const named = shown ? others : matches;
  const lines = named.length === 0 ? '' : `[Engine note: ${shown ? 'other saved techniques that' : 'saved techniques that'} may be relevant to this request. technique_read(name="<technique-id>") opens one${
    searched && permitted.has('list_techniques') ? '; list_techniques(query="<a few words>") finds others' : ''}.]\n${
    named.map((m) => techniqueLine({ ...m.technique, description: m.technique.description?.replace(/\s+/g, ' ').slice(0, DESCRIPTION_CHARS) ?? null }) + (learned(m) ? ' (learned by the Dojo)' : '')).join('\n')}`;

  // A SEPARATE engine-marked message right AFTER the ask: prepending into the user's own message would outrank
  // their words. A FACT, not an order: naming a decision made the model narrate it.
  let text = lines, pointer = lines;
  if (shown) {
    const { technique: t, detail } = shown, md = detail.instructions ?? '';
    const header = `[Engine note: a saved technique, "${t.name}", may be relevant to this request.${learnedNote(detail.learnedFrom)}`;
    const withLines = (note: string): string => (lines ? `${note}\n\n${lines}` : note);
    pointer = withLines(`${header} Its steps are too long to show here (${md.length} chars); technique_read(name="${t.id}") opens them.]`);
    text = pointer;
    const whole = md.length <= MAX_INLINE_CHARS && techniqueFitsRoom(md.length + lines.length, roomTokens);
    if (whole) {
      text = withLines(`${header} Its steps follow.]\n\n--- TECHNIQUE: ${t.name} ---\n${md}\n--- END TECHNIQUE ---`);
      // The steps reached the agent, so the call step counts the use off this id.
      mctx.techniqueStrongId = t.id;
      // The granted tools the steps name load for the session, behind the cached head.
      const head = new Set(getAgentAlwaysLoadedTools(agentId));
      const brought = toolNamesIn(md).filter((n) => permitted.has(n) && !head.has(n)).slice(0, LOAD_TOOL_DOCS_MAX_PER_CALL);
      if (brought.length > 0) markToolsLoaded(agentId, brought);
    }
  }
  const turn = turnContext(agentId);
  const ask = messages.filter((m) => m.role === 'user' && messageLaneOf(m) !== 'lane.engine-end-of-history').at(-1);
  if (turn && ask) turn.techniqueShown = { text, pointer, ask: textOf(ask) };
  mctx.techniqueStrong = text;
  injectRegistryMessage('msg.technique-strong', messages, mctx);
  logger.info('v2 techniqueMatcher: named the techniques close to the request', {
    agentId, stepsShown: mctx.techniqueStrongId ?? null, named: matches.map((m) => `${m.technique.id} ${m.score.toFixed(3)}`),
  }, agentId);
}

/** The best matches this agent can use as they stand now: the search took time, so each is read again and dropped when
 *  it was switched off, unpublished, removed or no longer granted meanwhile. One naming an integration's tools (from the
 *  tool-name table, never prose) needs that integration: an M365 technique NEVER rides a Gmail ask. */
async function firstThatFit(agentId: string, matches: Match[], atMost: number): Promise<Array<Match & { detail: TechniqueDetail }>> {
  const fit: Array<Match & { detail: TechniqueDetail }> = [];
  if (matches.length === 0) return fit;
  const usable = await usableIntegrationFamilies(agentId);
  const { getTechniqueDetail } = await import('../../../../techniques/store.js');
  for (const m of matches.slice(0, DETAILS_READ_AT_MOST)) {
    const detail = getTechniqueDetail(m.technique.id);
    if (!detail?.enabled || detail.state !== 'published' || !detail.instructions?.trim() || !mayUseTechnique(agentId, detail.id)) continue;
    const families = techniqueFamilies(detail.instructions, detail.tags);
    if (families.size > 0 && ![...families].some((f) => usable.has(f))) {
      logger.info('v2 technique: not offered, it works in an integration this agent cannot use now', {
        agentId, techniqueId: detail.id, families: [...families], usable: [...usable],
      }, agentId);
      continue;
    }
    if (fit.push({ ...m, detail }) === atMost) break;
  }
  return fit;
}
