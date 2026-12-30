// THE TURN'S OWN BAG: one object per turn, opened at the top and cleared in its `finally`.
// ONE clear point covers every exit: clean end, mid-loop break, early return, throw.
// A field left `undefined` means no entry; `null` is an explicit null.
// Facts wider than a turn live in turn-state.ts and MUST NOT move here.

// The type import is erased at compile time, so no runtime cycle.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { AgentTurnState } from './v2/state.js';
import type { PendingAttachment } from './pending-attachments.js';
import type { AgentRequest } from './v2/owed.js';
import { StreamingSpeechBuffer } from '../voice/text-sanitize.js';

// Origin of the turn; the kind vocabulary must match migration 112.
export interface TurnRoot {
  kind: 'ask' | 'occurrence' | 'a2a' | 'engine';
  id: string;
  sourceMessageId: string | null;
  conversationId?: string | null;
}

// The work an engine turn serves; the bag's field is null when the referent names a missing row.
export interface ServedWork {
  taskId: string | null;
  runId: string | null;
  taskKind: string | null;
  originConvKey: string | null;
}

export interface TurnContext {
  readonly agentId: string;

  kind: 'user' | 'a2a' | undefined;

  // Scopes recall to this turn's conversation; an engine/A2A turn's explicit null must not latch.
  convKey: string | null | undefined;

  // The same fact as convKey in another unit; BOTH are load-bearing: four other tables still
  // key on conv_key (two JOIN on it). Keep both until those columns are rekeyed. Same 3-state.
  conversationId: string | null | undefined;

  address: import('./v2/turn-address.js').TurnAddress | undefined;

  modelRequestId: string | undefined;

  turnNumber: number | undefined;

  root: TurnRoot | null | undefined;
  servedWork: ServedWork | null | undefined;

  triggerMessageId: string | null | undefined;

  startAckTimer: ReturnType<typeof setTimeout> | null;

  // Written from the streaming TTS callback; only the bag carries the write to its readers.
  phoneStreamBuffer: StreamingSpeechBuffer;

  phoneStreamFlushedAny: boolean;

  // What the caller heard of each streamed part: its words, or nothing when they were talked over or the call had ended.
  phoneStreamSaid: Promise<string>[];

  phoneStreamCallSid: string | null;
  // Early words the caller interrupted before they sounded: they stay in the chat, unspoken at the turn's end.
  phoneHushedAnswer: string | null;

  // execute latches the flag, callLLM reads it and writes the grace: one mechanism across two spans.
  toolPhaseEndedByRepeats: boolean;
  repeatGraceCalls: number;
  mediaWordsStepOwed: boolean;
  // The task this turn parked its job on, and the task the turn was started from (a job item).
  jobParked: string | null;
  servedJob: string | null;

  deferredUserReplyWithTools: string | null;

  deferredNoteId: string | null;

  // The newest message row at pick-up: the turn's view and its answer cover rows at or below it, never later ones.
  pickupSeq: number | null;
  // The mark stands for the turn's first model call: words added to a message from here on would go unread.
  readingBegan: boolean;
  freshTailDropWarned: boolean;
  // The seq of the oldest row this turn's view shows after the trim; undefined until an assembly sets it.
  viewFromSeq: number | undefined;
  // The one conversation this turn's view is kept to (`keptConversation`); null until an assembly keeps it to one.
  keptTo: string | null;

  startAckSteerRequested: boolean;
  startAckSteersInjected: number;
  startAckSteerInjectedAtLoop: number;
  /** Set from the calls that were sent back for a line until a call runs: '' at first, then the line the agent wrote without them. */
  callsHeldForLine?: string | null;

  // The start-ack timer reads this AT FIRE TIME: by value the timer stays quiet forever on a working turn.
  anyToolStartedThisTurn: boolean;

  inboundClassifiedAsWork: boolean | undefined;

  // The start-ack timer reads the first at fire time and later iterations read the second: copies would double-send.
  engineStartAckDeliveredThisTurn: boolean;
  /** Does a person wait on this turn who has heard nothing from it? */
  personUnheard?: () => boolean;
  /** The command that went on in the background so that they hear a line: until its result is read, this turn's words are no answer. */
  commandOut?: string;
  deferredDeliveredByAck: boolean;
  // A line written beside calls that may yet fail; `execute` says it when none did.
  heldLine?: ((state: AgentTurnState) => Promise<AgentTurnState>) | null;

  /** Files shown with this turn's reply; finalize puts the real files (not chips) on the reply's row. */
  replyFiles: PendingAttachment[];

  // Latches that cross loop iterations: reset each round, the filler and the idle nudge would repeat.
  voiceFillerFired: boolean;

  goingIdleDetectorRanThisTurn: boolean;

  // The provider's reset the last model call met (cleared before each call), and a no-answer abort: finalize reads both.
  retryAt: number | null;
  // Recovery changed what the next call will see: what this turn served is served again at once, not after its wait.
  againAtOnce: boolean;
  // The model this turn's own call really dialled (a budget redirect included); null before the first dial.
  dialledModelId: string | null;
  abortHandBack: boolean;
  // Another agent's request this turn serves; finalize marks it served.
  servedRequest: AgentRequest | null;
  // The required reply (v2/forced-reply.ts): armed at most once a turn, and pending until its call returns.
  forcedReplySpent: boolean;
  forceReplyPending: boolean;
  // Its other form after a start line, or an answer given since the message was written: the agent is asked whether that said it all. Silence says yes; words say no, and are the answer.
  startLineWasAnswer?: 'asked' | 'yes' | 'no';
  // Why the reply's push to the person's channel is held (it still shows in chat); null when it is not.
  pushHeld: string | null;

  // Timer closures read it at fire time, so it lives on the bag; no driver let beside it.
  state: AgentTurnState | null;

  // Calls refused or questioned once this turn (the gates' warn-once); the identical repeat proceeds.
  refusedOnceSigs: OnceKeys;

  // The technique message shown on the first call, its one-line form, and the ask it stands behind.
  techniqueShown?: { text: string; pointer: string; ask: string };

  // Names loaded DURING this turn; a call turn's request carries only these (tool-session-set.ts).
  toolsLoadedThisTurn: Set<string>;

  /** Told once this turn that a person is using the Mac: from then on its calls go on beside them. */
  goesOnBesideOwner?: boolean;

  /** Fields this turn set that the page or the app may still take back (`surface/late.ts`). */
  watched?: import('./surface/late.js').Fact[];

  /** What is let go when this turn ends, whichever way it ends. */
  readonly atEnd: Map<string, () => void>;
}

/** Once-keys. One counts only from the answer after the one that raised it: until then the agent has not read the reason.
 *  `answer` is the running answer's calls; with none, a key counts at once. */
export class OnceKeys extends Set<string> {
  answer?: readonly unknown[];
  private readonly raisedIn = new Map<string, readonly unknown[] | undefined>();
  override add(key: string): this {
    if (!super.has(key)) this.raisedIn.set(key, this.answer);
    return super.add(key);
  }
  override has(key: string): boolean {
    return super.has(key) && (this.answer === undefined || this.raisedIn.get(key) !== this.answer);
  }
}

/** Does the work go on after words written now, because calls held for a line never ran or a command still runs? Then they
 *  are a line to the person, checked and sent as any reply, and never the answer. */
export const workGoesOn = (t: TurnContext): boolean => !!t.commandOut || (t.callsHeldForLine === '' && !t.forcedReplySpent);

/** How long a person may hear nothing: a turn still working by then owes a line, and a command still running makes way for it. */
export const ENGINE_START_ACK_AFTER_MS = 30_000;

// Keyed by agentId: peers read each other's bag (send_to_agent's busy check).
const openContexts = new Map<string, TurnContext>();

export function openTurnContext(agentId: string): TurnContext {
  const ctx: TurnContext = {
    agentId,
    kind: undefined,
    convKey: undefined,
    conversationId: undefined,
    address: undefined,
    modelRequestId: undefined,
    turnNumber: undefined,
    root: undefined,
    servedWork: undefined,
    triggerMessageId: undefined,
    startAckTimer: null,
    phoneStreamBuffer: new StreamingSpeechBuffer(),
    phoneStreamFlushedAny: false,
    phoneStreamSaid: [],
    phoneStreamCallSid: null,
    phoneHushedAnswer: null,
    toolPhaseEndedByRepeats: false,
    mediaWordsStepOwed: false,
    jobParked: null,
    servedJob: null,
    repeatGraceCalls: 2,
    deferredUserReplyWithTools: null,
    deferredNoteId: null,
    pickupSeq: null,
    readingBegan: false,
    freshTailDropWarned: false,
    viewFromSeq: undefined,
    keptTo: null,
    startAckSteerRequested: false,
    startAckSteersInjected: 0,
    startAckSteerInjectedAtLoop: 0,
    anyToolStartedThisTurn: false,
    inboundClassifiedAsWork: undefined,
    engineStartAckDeliveredThisTurn: false,
    deferredDeliveredByAck: false,
    replyFiles: [],
    voiceFillerFired: false,
    goingIdleDetectorRanThisTurn: false,
    retryAt: null,
    againAtOnce: false,
    dialledModelId: null,
    abortHandBack: false,
    servedRequest: null,
    forcedReplySpent: false,
    forceReplyPending: false,
    pushHeld: null,
    state: null,
    refusedOnceSigs: new OnceKeys(),
    toolsLoadedThisTurn: new Set<string>(),
    atEnd: new Map(),
  };
  openContexts.set(agentId, ctx);
  return ctx;
}

export function turnContext(agentId: string): TurnContext | undefined {
  return openContexts.get(agentId);
}

// Close the bag: called from runV2Turn's own `finally`, the ONE clear point on every exit.
// Not the loop's teardown block: it READS root and served work; the wrapper orders the clear after them.
export function endTurnContext(agentId: string): void {
  const ctx = openContexts.get(agentId);
  openContexts.delete(agentId);
  ctx?.atEnd.forEach((letGo) => letGo());
}

/** The turn a record is stamped with. */
export interface TurnStamp {
  readonly turnNumber: number | null;
  readonly root: TurnRoot | null;
  readonly convKey: string | null;
}

// A send outside its own turn (a queued reply's retry) declares that turn; a declared "no turn" stays no turn.
const declaredStamp = new AsyncLocalStorage<{ agentId: string; stamp: TurnStamp }>();

export function asTurn<T>(agentId: string, stamp: TurnStamp, fn: () => T): T {
  return declaredStamp.run({ agentId, stamp }, fn);
}

/** Every writer that stamps a turn asks here: the declared turn first, the agent's live turn only without one. */
export function turnStamp(agentId: string): TurnStamp {
  const declared = declaredStamp.getStore();
  if (declared?.agentId === agentId) return declared.stamp;
  const ctx = openContexts.get(agentId);
  return { turnNumber: ctx?.turnNumber ?? null, root: ctx?.root ?? null, convKey: ctx?.convKey ?? null };
}

// The three states ARE the contract; a reader that flattens them re-opens the bleed:
// `undefined` = outside a turn (legacy fallback), `null` = engine/A2A,
// a string = scope to that conversation.
export function turnConversationScope(agentId: string): string | null | undefined {
  const ctx = openContexts.get(agentId);
  if (!ctx || ctx.conversationId === undefined) return undefined;
  return ctx.conversationId;
}

export interface WorkOrigin {
  kind: 'user_ask' | 'engine_scaffold' | 'a2a_assign' | 'model' | 'reminder' | 'user_direct' | 'system' | null;
  sourceMessageId: string | null;
  turn: number | null;
  convKey: string | null;
}

export function getWorkOriginForAgent(agentId: string, kind: WorkOrigin['kind']): WorkOrigin {
  const ctx = openContexts.get(agentId);
  return {
    kind,
    sourceMessageId: ctx?.root?.sourceMessageId ?? null,
    turn: ctx?.turnNumber ?? null,
    convKey: ctx?.convKey ?? null,
  };
}

export function openTurnContextAgents(): string[] {
  return [...openContexts.keys()];
}
