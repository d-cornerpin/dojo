// The one repeat rule, for every agent: when the same call brings back the same result a 4th time the engine
// stops that call, and it runs again only after the agent calls `continue_repeating` with a reason; the next
// stops are at 8, 20, 50, 100 and every further 100. The same call with a new result is work and never counts.
// A send to an agent counts per recipient within the turn, whatever its wording; other calls count over two turns.

import { createHash } from 'node:crypto';
import type { ToolCall } from '@dojo/shared';
import { createLogger } from '../../logger.js';
import type { TurnContext } from '../turn-context.js';
import { markToolsLoaded } from '../../tools/tool-session-set.js';
import { RESULT_READ_TOOL, readCall } from '../../memory/tool-result-view.js';

const logger = createLogger('v2-loop');

export const LIFT_TOOL = 'continue_repeating';
const RUNGS = [4, 8, 20, 50, 100];
// Refusals of one unchanged signature before the turn's tool phase ends. Counting refusals, not calls, keeps
// fan-outs and corrected retries safe: only a call that is not executing anyway can reach this rung.
const TERMINAL_AT = 3;
// How many different reads a job remembers across its turns, and how many jobs keep theirs: one read again with the
// same result is not the job moving.
const JOB_READS = 256;
const JOBS = 16;
const SENDS = new Set(['send_to_agent', 'broadcast_to_group']);
/** The tools that run a command: whether it reads or changes is not in its declaration. */
export const COMMANDS = new Set(['exec', 'shell']);
// Clock-shaped text: ISO dates and times, clock times, the time formatter's day and month words, epochs, durations.
const CLOCK = /\d{4}-\d\d-\d\d(T[\d:.]+Z?)?|\b\d{1,2}:\d\d(:\d\d)?(\s?[AP]M)?|\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b|\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}\b|\b\d{10}(\d{3})?\b|\b\d+(\.\d+)?\s?(ms|s|sec|seconds|min|minutes)\b/g;
/** The text with every clock-shaped run (dates, times, "3 minutes") replaced by '#': "the same apart from the clock". */
export function maskClock(text: string): string { return text.replace(CLOCK, '#'); }

// The fence's random code: after "EXTERNAL <kind> " (the head and the end line) and after "carries code ", nowhere else.
const FENCE_CODE = /(?<=EXTERNAL [a-z]+(?: [a-z]+)* )[0-9a-f]{8}\b|(?<=carries code )[0-9a-f]{8}\b/g;
/** The text with every fence code out: a code is fresh at each render, so it never makes an answer new. */
const stripFenceCodes = (text: string): string => text.replace(FENCE_CODE, '');

/** Per call, how many times each result came back. */
type Counts = Map<string, Map<string, number>>;
interface Window {
  ref: TurnContext;
  turn: number;
  before: Counts;
  now: Counts;
  first: [Map<string, string>, Map<string, string>];   // the first call id per exact result, this turn and the last
  reads: [Map<string, Record<string, unknown>>, Map<string, Record<string, unknown>>];  // per read call id, the args it really read with
  stopAt: Map<string, number>;
  refused: Map<string, number>;
  fresh: number;
  jobReads: Set<string>;   // the reads of the job this turn serves, oldest first; of a turn with none, those of the turns just before too
  jobs: Map<string, Set<string>>;   // every job's reads by its id, the job served last at the end; '' for turns with none
}
const windows = new Map<string, Window>();
/** An agent that ended, or began a new session, has no earlier calls to count: its window and results are let go. */
export function forgetRepeats(agentId: string): void { windows.delete(agentId); }

// Stable JSON with keys sorted at every depth; a JSON.stringify replacer array would erase nested keys.
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of Object.keys(obj).sort()) {
    const v = obj[key];
    if (v === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${stableStringify(v)}`);
  }
  return `{${parts.join(',')}}`;
}

/** Canonical signature: tool name + stable-stringified args. */
export function identicalCallSignature(tool: string, args: unknown): string {
  let argsKey: string;
  try {
    argsKey = stableStringify(args ?? {});
  } catch {
    argsKey = String(args);
  }
  return `${tool}:${argsKey}`;
}

/** The result with clock-shaped text masked, and fence codes and a page view's IDs out, so none makes an answer new; counts and other ids stay. */
export function fingerprint(text: string, blocks?: unknown, tool?: string): string {
  const masked = maskClock(stripFenceCodes(tool === 'web_browse' ? text.replace(/\[r\d+\]|\bcursor p\d+\b/g, '#') : text)).replace(/\s+/g, ' ');
  return createHash('sha1').update(masked + (blocks ? stripFenceCodes(JSON.stringify(blocks)) : '')).digest('hex').slice(0, 16);
}

function keyOf(tool: string, args: unknown): string {
  if (!SENDS.has(tool)) return identicalCallSignature(tool, args);
  const a = (args ?? {}) as { agent?: unknown; group_id?: unknown };
  return `${tool}:${String(a.agent ?? a.group_id ?? '').trim().toLowerCase()}`;
}
const nextStop = (n: number): number => RUNGS.find((r) => r > n) ?? Math.floor(n / 100) * 100 + 100;
const stopOf = (w: Window, key: string): number => w.stopAt.get(key) ?? RUNGS[0];
const isSend = (key: string): boolean => SENDS.has(key.slice(0, key.indexOf(':')));
const seenWords = (key: string, n: number): string => isSend(key)
  ? `this would be message ${n} to this recipient`
  : `this exact call has returned the same result ${n} times`;
const WAYS = `Use what you have or do something different. If repeating it is really what the job needs, call ${LIFT_TOOL} with a one-line reason, then make the call again.`;

/** The agent's window in this turn: the next turn number keeps the last turn's counts as `before`; any other
 *  turn, a second run under the same number included, starts clean. */
function windowAt(agentId: string, ref: TurnContext): Window {
  const w = windows.get(agentId);
  if (w?.ref === ref) return w;
  const turn = ref.turnNumber ?? 0;
  const before: Counts = w?.turn === turn - 1 ? w.now : new Map();
  const stopAt = new Map([...(w?.stopAt ?? [])].filter(([key]) => before.has(key)));
  const jobs = w?.jobs ?? new Map<string, Set<string>>();
  const job = ref.servedJob ?? '';
  // A job's first turn takes over the reads of the turns just before it, one of which opened it.
  const jobReads = (job && jobs.get(job)) || (w?.turn === turn - 1 && jobs.get('')) || new Set<string>();
  jobs.delete('');
  jobs.delete(job);
  jobs.set(job, jobReads);
  if (jobs.size > JOBS) jobs.delete(jobs.keys().next().value!);
  const next: Window = {
    ref, turn, before, now: new Map(), stopAt, refused: new Map(), fresh: 0, jobReads, jobs,
    first: [new Map(), w?.turn === turn - 1 ? w.first[0] : new Map()],
    reads: [new Map(), w?.turn === turn - 1 ? w.reads[0] : new Map()],
  };
  windows.set(agentId, next);
  return next;
}

// The keys of a read that name a place in the result; a blank search names none, as the reader treats it as absent.
const READ_PLACES = ['from_line', 'to_line', 'offset', 'search'];
const namesPlace = (at: Record<string, unknown>): boolean => READ_PLACES.some((k) => at[k] !== undefined && !(k === 'search' && String(at[k]).trim() === ''));

/** The call to run: a read of a kept read's own result lands behind that read, so a chain of reads of any length
 *  leads to the first result and the repeat rule counts it; other calls come back as they came, question reads unrecorded. */
export function callToRun(agentId: string, turn: TurnContext, tc: ToolCall): ToolCall {
  if (tc.name !== RESULT_READ_TOOL) return tc;
  const w = windowAt(agentId, turn);
  const at = (tc.arguments ?? {}) as Record<string, unknown>;
  const behind = typeof at.id === 'string' ? w.reads[0].get(at.id) ?? w.reads[1].get(at.id) : undefined;
  const place: Record<string, unknown> = {};
  if (behind && !namesPlace(at)) for (const k of READ_PLACES) if (behind[k] !== undefined) place[k] = behind[k];
  const call: ToolCall = behind ? { ...tc, arguments: { ...at, ...place, id: behind.id } } : tc;
  if (typeof at.question !== 'string' || at.question.trim() === '') w.reads[0].set(tc.id, call.arguments);
  return call;
}

/** The most times one result of this call came back in the window; a send counts within this turn only. */
function timesSeen(w: Window, key: string): number {
  const now = w.now.get(key);
  const before = isSend(key) ? undefined : w.before.get(key);
  let most = 0;
  for (const fp of new Set([...(now?.keys() ?? []), ...(before?.keys() ?? [])])) {
    most = Math.max(most, (now?.get(fp) ?? 0) + (before?.get(fp) ?? 0));
  }
  return most;
}

/** The count a stop is judged on: a send is stopped before it goes out, so the one about to go counts. */
const due = (w: Window, key: string): number => timesSeen(w, key) + (isSend(key) ? 1 : 0);

/** The refusal for a stopped call, which does not run; null when it may run. */
export function repeatStopRefusal(agentId: string, turn: TurnContext, tool: string, args: unknown): string | null {
  const w = windowAt(agentId, turn);
  const key = keyOf(tool, args);
  const n = due(w, key);
  if (n < stopOf(w, key)) return null;
  w.refused.set(key, (w.refused.get(key) ?? 0) + 1);
  markToolsLoaded(agentId, [LIFT_TOOL]); // a reset may have dropped the lift from the session's tools
  return `[Engine: not run. ${seenWords(key, n)}, so the engine stopped it; a plain retry does not lift the stop. ${WAYS}]`;
}

/** Counts an executed call's result, and a work call's result new to the window as the job moving (a `read`'s: new to
 *  the job); returns the stop notice when this result reaches the call's next stop (a send is stopped before it runs). */
export function noteRepeatResult(agentId: string, turn: TurnContext, tool: string, args: unknown, fp: string, work: boolean, read = false): string | null {
  const w = windowAt(agentId, turn);
  const key = keyOf(tool, args);
  const results = w.now.get(key) ?? new Map<string, number>();
  const same = SENDS.has(tool) ? '' : fp;
  results.set(same, (results.get(same) ?? 0) + 1);
  w.now.set(key, results);
  const n = (results.get(same) ?? 0) + (w.before.get(key)?.get(same) ?? 0);
  let again = n > 1;
  if (work && read && !isSend(key)) {   // a send's key holds no words, so a new message would look like an old one
    const seen = `${key}|${fp}`;
    again = (w.jobReads.delete(seen) && !!turn.servedJob) || again;
    w.jobReads.add(seen);
    if (w.jobReads.size > JOB_READS) w.jobReads.delete(w.jobReads.values().next().value!);
  }
  if (work && !again) w.fresh += 1;
  if (isSend(key) || n !== stopOf(w, key)) return null;
  logger.warn('v2: repeat rule stopped a call', { agentId, call: key.slice(0, 160), times: n }, agentId);
  return `\n\n[Engine: ${seenWords(key, n)}, so the engine has stopped this call; asking again will not change the answer. ${WAYS}]`;
}

// The pointer's fixed frame: the id of the call it names fills the first gap and appears again inside the read call.
const POINTER_HEAD = '[Engine: the same result as your identical call ';
const POINTER_MID = ' earlier; nothing changed. Read it again with ';
const POINTER_TAIL = ' if you need it.]';

/** The pointer for an exact repeat of a result already in the window (never a send or the read tool's own result),
 *  with the id of the call it names; records a first sight. */
export function identicalResultPointer(agentId: string, turn: TurnContext, tool: string, args: unknown, callId: string, raw: string): { id: string; pointer: string } | null {
  const { first } = windowAt(agentId, turn);
  const key = keyOf(tool, args);
  if (isSend(key) || tool === RESULT_READ_TOOL) return null;
  const at = `${key}|${createHash('sha1').update(stripFenceCodes(raw)).digest('hex')}`;
  const seen = first[0].get(at) ?? first[1].get(at);
  if (!seen) { first[0].set(at, callId); return null; }
  const pointer = `${POINTER_HEAD}${seen}${POINTER_MID}${readCall(seen)}${POINTER_TAIL}`;
  if (raw.length <= pointer.length) return null;
  markToolsLoaded(agentId, [RESULT_READ_TOOL]); // a reset may have dropped the read tool from the session's tools
  return { id: seen, pointer };
}

/** True for text shaped as one of these pointers, even with an engine note appended after it: the stand-in a
 *  repeated call's row holds, not a copy of the result, which may have been cut when it was first shown. */
export function isIdenticalResultPointer(text: string): boolean {
  return text.startsWith(POINTER_HEAD) && text.includes(POINTER_MID) && text.includes(POINTER_TAIL);
}

/** The job's momentum this turn: new work results, and the agent's choices to continue that count. */
export function freshResults(agentId: string, turn: TurnContext | undefined): number {
  const w = windows.get(agentId);
  return w && w.ref === turn ? w.fresh : 0;
}

/** True once a signature has been refused TERMINAL_AT times; the loop then ends the turn's tool phase. */
export function isSignatureTerminal(agentId: string, turn: TurnContext, tool: string, args: unknown): boolean {
  return (windowAt(agentId, turn).refused.get(keyOf(tool, args)) ?? 0) >= TERMINAL_AT;
}

/** True when the engine refused any repeated call this turn (an engine decision, for the turn record). Read from
 *  this map, not latched at the refusal site, because parallel runOne callbacks clobber each other's state. */
export function anyRepeatRefused(agentId: string, turn: TurnContext): boolean {
  return windowAt(agentId, turn).refused.size > 0;
}

/** The lift: every call stopped now runs again until its next stop. The reason is recorded as the call's argument. */
export function liftRepeatStops(agentId: string, reason: unknown): { content: string; isError: boolean } {
  if (typeof reason !== 'string' || !reason.trim()) {
    return { content: `${LIFT_TOOL} needs a one-line reason: why running the stopped call again is useful. Nothing was lifted.`, isError: true };
  }
  const nothing = { content: 'Nothing is stopped right now, so there is nothing to continue.', isError: false };
  const w = windows.get(agentId);
  if (!w) return nothing;
  const stopped = [...new Set([...w.now.keys(), ...w.before.keys()])].filter((key) => due(w, key) >= stopOf(w, key));
  if (stopped.length === 0) return nothing;
  // Choosing to continue, with a reason, is the job moving; on a job's own turn, not when all it repeats is reads. A
  // command may be a change that prints the same words each time, so continuing one counts.
  if (!w.ref.servedJob || stopped.some((key) => COMMANDS.has(key.slice(0, key.indexOf(':'))) || ![...w.jobReads].some((r) => r.startsWith(`${key}|`)))) w.fresh += 1;
  const lifted = stopped.map((key) => {
    w.stopAt.set(key, nextStop(due(w, key)));
    w.refused.delete(key);
    return `${key.slice(0, key.indexOf(':'))} (stopped again at ${stopOf(w, key)})`;
  });
  logger.info('v2: repeat stop lifted', { agentId, calls: stopped.map((key) => key.slice(0, 160)), reason }, agentId);
  return { content: `Continuing: ${lifted.join(', ')}.`, isError: false };
}
