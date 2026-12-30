// The tool-execution boundary's Outcome: the door answers with one of these so
// "the platform refused" and "the tool broke" are different facts, not prose.
// Classification reads `errorCode` and `isError`: a verdict from prose would move arms on a reword.
import type {
  LiveOutcome, OutcomeApplied, OutcomeFailed, OutcomeRefused, ToolErrorCode, ToolResult,
  ToolSeamReason,
} from '@dojo/shared';
import { providerFactsOf } from './provider-error.js';
import { fenceRanges } from '../tools/external-content.js';
import { readCall, RESULT_READ_TOOL } from '../memory/tool-result-view.js';

/** Only STRUCTURED provider facts (status, `error.type`, transport code) map to a code. A
 *  'text' or 'none' basis stamps nothing: the tool stays `crashed`, which is what "no facts" means. */
export function toolErrorCodeForThrow(err: unknown): ToolErrorCode | undefined {
  const facts = providerFactsOf(err);
  if (facts.basis === 'text' || facts.basis === 'none') return undefined;
  switch (facts.class) {
    case 'rate_limit':
    case 'quota':
      return 'RATE_LIMITED';
    case 'auth':
    case 'access_denied':
      return 'PERMISSION_DENIED';
    case 'network':
      return 'NETWORK_ERROR';
    case 'bad_request':
      return 'INVALID_ARGS';
    default:
      return undefined;
  }
}

export type ToolOutcome =
  | OutcomeApplied<ToolResult>
  | (OutcomeRefused<ToolSeamReason> & { readonly result: ToolResult })
  | (OutcomeFailed<ToolSeamReason> & { readonly result: ToolResult });

/** Compile probe: breaks first if a non-live arm is ever added to `ToolOutcome`. */
export type ToolOutcomeIsLive = ToolOutcome extends LiveOutcome<ToolResult, ToolSeamReason> ? true : never;

export function toolResultOf(o: ToolOutcome): ToolResult {
  return o.kind === 'applied' ? o.value : o.result;
}

/** True when the door refused: nothing ran, and retrying the same call is a spin. */
export function toolWasBlocked(o: ToolOutcome): boolean {
  return o.kind === 'refused' && o.reason === 'blocked';
}

/** What an empty search result says. Its writers and its readers share this one constant. */
export const NO_RESULTS = 'No results found';
/** A search that found nothing: the words open the result of a tool that writes them, never a text that quotes them. */
export const isEmptySearch = (tool: string, content: string): boolean =>
  (tool === 'history_search' || tool === 'web_search') && content.startsWith(NO_RESULTS);

/** How a read opens the line that says it did not cover everything. Its writers and its reader share these words. */
export const MORE_MAY_MATCH = 'More may match';
/** That line, or the footer of a page with more after it, with the call that reads on. */
const GAP_LINE = new RegExp(`^(?:(?:${MORE_MAY_MATCH}|could not (?:read|check))\\b.*|\\[Read (?:lines|chars) .* remain\\.\\n.*)`, 'gm');

type Read = Pick<ToolResult, 'toolCallId' | 'name' | 'content' | 'isError'> & { keptWhole?: string; sameAs?: string; arguments?: Record<string, unknown> };
const figures = (text: string): string[] => text.replace(/(?<=\d)[.,](?=\d{3}\b)/g, '').match(/\d+/g) ?? [];
/** Is the reply counted by later calls: do those that name the file `r` read bring its every figure, in lines `r` had not shown? */
function countedLater(r: Read, later: readonly Read[], reply: string): boolean {
  const file = String(r.arguments?.path ?? '').split('/').pop()!, said = figures(reply);
  const brought = figures(later.filter((c) => file && !c.isError && JSON.stringify(c.arguments ?? {}).includes(file))
    .flatMap((c) => c.content.split('\n')).filter((l) => !r.content.includes(`\t${l}\n`)).join('\n'));
  return said.length > 0 && said.every((n) => brought.includes(n));
}

/** What this turn's reads say they did not cover: the platform's own lines, never fenced text, of each tool's newest
 *  good result (a pointer to an earlier one is passed over), and each result shown in part and not read on. */
export function readGaps(results: readonly Read[], reply = ''): string[] {
  const newest = new Map(results.filter((r) => !r.isError && !r.sameAs).map((r) => [r.name, r]));
  const readOn = new Set(results.filter((r) => r.name === RESULT_READ_TOOL && !r.isError).map((r) => r.arguments?.id));
  return [...newest.values()].filter((r) => !countedLater(r, results.slice(results.indexOf(r) + 1), reply)).flatMap((r) => {
    let own = r.keptWhole ?? r.content;
    for (const f of fenceRanges(own).reverse()) own = own.slice(0, f.headStart) + own.slice(f.endEnd);
    const lines: string[] = own.match(GAP_LINE) ?? [];
    if (r.keptWhole !== undefined && !readOn.has(r.toolCallId)) lines.push(`only part of this result was shown; read on with ${readCall(r.toolCallId)}`);
    return lines.map((l) => `${r.name}: ${l}`);
  });
}

// no_change has no producer (its writers are prose in tracker/tools.ts); no structured reason reads crashed.
export function classifyToolResult(result: ToolResult): ToolOutcome {
  if (result.isError !== true) return { kind: 'applied', value: result };
  const code = result.errorCode;
  if (code === 'PERMISSION_DENIED' || code === 'RATE_LIMITED') {
    return {
      kind: 'refused', reason: 'blocked', result,
      detail: `${result.name}: ${code === 'RATE_LIMITED' ? 'rate limited' : 'not permitted'}`,
    };
  }
  if (code === 'TIMEOUT') {
    return { kind: 'failed', reason: 'cancelled', result, detail: `${result.name}: timed out` };
  }
  // A malformed call is a refusal, not a crash: nothing ran; retry with the arguments corrected.
  if (code === 'INVALID_ARGS' || code === 'UNKNOWN_ARGS' || code === 'PARSE_ERROR') {
    return { kind: 'refused', reason: 'invalid_args', result, detail: `${result.name}: invalid arguments` };
  }
  return { kind: 'failed', reason: 'crashed', result, detail: `${result.name}: ${code ?? 'unclassified error'}` };
}
