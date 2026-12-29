// The assemble step's two first-iteration hints: the technique matcher and the context-gap nudge.
// One file because one shape: same fire condition, both append past the volatile boundary via the registry.

import { isPMAgent } from '../../../../config/platform.js';
import { listTechniques, type TechniqueDetail } from '../../../../techniques/store.js';
import { learnedNote } from '../../../../techniques/learning.js';
import { mayUseTechnique } from '../../../access/read.js';
import { type TechniqueMatch, SEMANTIC_STRONG_THRESHOLD, buildTechniqueMatchQuery, semanticTechniqueMatches } from '../../classifiers/technique.js';
import { injectRegistryMessage } from '../../../../prompt/registry/assembler.js';
import type { AssemblyContext } from '../../../../prompt/registry/types.js';
import type { AssembledContext } from '../../../../memory/assembler.js';
import type { AgentTurnState } from '../../state.js';
import { techniqueFitsRoom, techniqueRoomTokens } from '../../../../memory/technique-room.js';
import { messageLaneOf, tagMessageLane } from '../../../../memory/message-lane-tag.js';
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
  readonly mctx: AssemblyContext;
  readonly messages: AssembledContext['messages'];
  readonly roomTokens?: number;   // what the array has left for this injection (`memory/technique-room.ts`)
}

/** Appends nothing to `state`: neither block writes it; both mutate `mctx` and the messages in place. */
export async function injectTechniqueAndGapHints(state: AgentTurnState, input: TechniqueHintsInput): Promise<void> {
  const { agentId, personSaid, mctx, messages, roomTokens } = input;

  // Engine-side fuzzy matching of the ask against published techniques, not a prompt instruction.
  // Fires only: first loop iteration, a real user message, never the PM (its reports land as role='user').
  if (state.loopCount === 1 && personSaid && !isPMAgent(agentId)) {
    try {
      // The candidate set is the agent's GRANT, not the box's: a strong match inlines the whole TECHNIQUE.md,
      // so this filter is the door, the same `mayUseTechnique` every technique reader asks. One switched off is not offered.
      const techniques = listTechniques({ state: 'published' })
        .filter((t) => t.enabled && mayUseTechnique(agentId, t.id))
        .map((t) => ({
          id: t.id,
          name: t.name,
          description: t.description ?? undefined,
          tags: t.tags,
          learned: t.learnedFrom !== null,
        }));
      // Semantic matching against technique-intent embeddings; no keyword fallback.

      // Attachment-aware query: keep filename/kind as intent signal, strip pointer boilerplate.
      const matchQuery = buildTechniqueMatchQuery(personSaid);
      const ranked = await semanticTechniqueMatches(matchQuery, techniques);
      // Among the strong matches, and among the rest, the owner's own come before what the Dojo learned.
      const rank = (m: typeof ranked[number]) => (m.score >= SEMANTIC_STRONG_THRESHOLD ? 2 : 0) + (m.technique.learned ? 0 : 1);
      const matches = await firstThatFit(agentId, ranked.sort((a, b) => rank(b) - rank(a)));
      if (matches.length > 0) {
        // A strong best match (score >= threshold): the technique body as its own message after the ask, at most one
        // per turn. Every other match: a "may be relevant" note, the agent decides.
        const MAX_INLINE_CHARS = 25_000;
        const strongMatch = matches[0].score >= SEMANTIC_STRONG_THRESHOLD ? matches[0] : null;

        let injectedTechniqueId: string | null = null;
        let techniqueInjection: string | null = null;
        if (strongMatch) {
          try {
            const md = strongMatch.detail.instructions;
            if (md) {
              const tooLarge = md.length > MAX_INLINE_CHARS || !techniqueFitsRoom(md.length, roomTokens);   // or more than the room left
              // A SEPARATE engine-marked message right AFTER the ask: prepending into the user's own
              // message would outrank their words; adjacency is what makes the model follow the technique.
              // A FACT, not an order: it says what the engine knows; naming a decision made it narrate.
              const header = `[Engine note: a saved technique, "${strongMatch.technique.name}", may be relevant to this request.${learnedNote(strongMatch.detail.learnedFrom)}`;
              const pointer = `${header} Its steps are too long to show here (${md.length} chars); use_technique('${strongMatch.technique.id}') loads them.]`;
              techniqueInjection = pointer;
              if (!tooLarge) {
                techniqueInjection =
                  `${header} Its steps follow.]\n\n` +
                  `--- TECHNIQUE: ${strongMatch.technique.name} ---\n${md}\n--- END TECHNIQUE ---`;
                // The steps reached the agent, so the call step counts the use off this id.
                mctx.techniqueStrongId = strongMatch.technique.id;
                // The granted tools the steps name load for the session, behind the cached head.
                const permitted = new Set(getFilteredTools(agentId).map((t) => t.name)), head = new Set(getAgentAlwaysLoadedTools(agentId));
                const brought = toolNamesIn(md).filter((n) => permitted.has(n) && !head.has(n)).slice(0, LOAD_TOOL_DOCS_MAX_PER_CALL);
                if (brought.length > 0) markToolsLoaded(agentId, brought);
              }
              const turn = turnContext(agentId);
              const ask = messages.filter((m) => m.role === 'user' && messageLaneOf(m) !== 'lane.engine-end-of-history').at(-1);
              if (turn && ask) turn.techniqueShown = { text: techniqueInjection, pointer, ask: textOf(ask) };
              injectedTechniqueId = strongMatch.technique.id;
              logger.info('v2 techniqueMatcher: injecting strong-match technique as engine message', {
                agentId,
                techniqueId: strongMatch.technique.id,
                techniqueName: strongMatch.technique.name,
                score: strongMatch.score,
                contentChars: md.length,
                inlinedFully: !tooLarge,
              }, agentId);
            }
          } catch (loadErr) {
            logger.warn('v2 techniqueMatcher: strong-match load failed, falling back to hint', {
              agentId,
              techniqueId: strongMatch.technique.id,
              error: loadErr instanceof Error ? loadErr.message : String(loadErr),
            }, agentId);
          }
        }

        // Its own message AFTER the ask (post-assembly): role-merge cannot fuse it; stored rows untouched.
        if (techniqueInjection) {
          mctx.techniqueStrong = techniqueInjection;
          injectRegistryMessage('msg.technique-strong', messages, mctx);
        }

        // All matches but the one shown above.
        const otherMatches = injectedTechniqueId === null ? matches : matches.slice(1);
        if (otherMatches.length > 0) {
          const lines = otherMatches.map(({ technique: t, detail }) => {
            const desc = t.description ? `: ${t.description.replace(/\s+/g, ' ').slice(0, WEAK_DESCRIPTION_CHARS)}` : '';
            return `- "${t.name}"${detail.learnedFrom ? ' (learned by the Dojo)' : ''}${desc}. use_technique('${t.id}') loads it.`;
          });
          const weakHint = `[Engine note: ${injectedTechniqueId ? 'other saved techniques that' : 'saved techniques that'} may be relevant to this request.]\n` +
            lines.join('\n');
          // Post-tail engine message, NOT the system prompt: the match wording changes per message, so
          // keeping it out of the system prefix preserves prompt-cache warmth across turns.
          mctx.techniqueWeakHint = weakHint;
          injectRegistryMessage('msg.technique-weak', messages, mctx);
        }
        logger.debug('v2 techniqueMatcher: surfaced matches', {
          agentId,
          matchCount: matches.length,
          autoInjected: injectedTechniqueId,
          names: matches.map((m) => m.technique.name),
        }, agentId);
      }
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
 *  directly behind the ask, the same bytes. The one-line form stands in when the ask left the view or the room is gone. */
export function putTechniqueBack(agentId: string, ctx: AssembledContext): void {
  const shown = turnContext(agentId)?.techniqueShown, { messages } = ctx;
  if (!shown || messages.length === 0) return;
  // `endsWith`: on a new session's first call the ask wears a notice ahead of its words, and later it does not.
  const ask = messages.map((m) => m.role === 'user' && shown.ask.endsWith(textOf(m))).lastIndexOf(true);
  const content = ask >= 0 && techniqueFitsRoom(shown.text.length, techniqueRoomTokens(ctx)) ? shown.text : shown.pointer;
  messages.splice(ask >= 0 ? ask + 1 : messages.length, 0, tagMessageLane({ role: 'user' as const, content }, 'msg.technique-strong'));
}

const SUGGESTED_AT_MOST = 3, WEAK_DESCRIPTION_CHARS = 160;
const DETAILS_READ_AT_MOST = 20;   // each candidate checked reads its folder

/** The best matches this agent can use as they stand now: the search took time, so each is read again and dropped when
 *  it was switched off, unpublished, removed or no longer granted meanwhile. One naming an integration's tools (from the
 *  tool-name table, never prose) needs that integration: an M365 technique NEVER rides a Gmail ask. */
async function firstThatFit(agentId: string, matches: TechniqueMatch[]): Promise<Array<TechniqueMatch & { detail: TechniqueDetail }>> {
  const fit: Array<TechniqueMatch & { detail: TechniqueDetail }> = [];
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
    if (fit.push({ ...m, detail }) === SUGGESTED_AT_MOST) break;
  }
  return fit;
}
