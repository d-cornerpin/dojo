// Structured inter-agent envelope types. The wake and reopen rules live in agent/a2a-transport.ts.

/** Every message intent, in the order the tools offer them. */
export const A2A_INTENTS = [
  'QUESTION',     // Needs an answer
  'ASSIGN',       // Handing off work
  'ANSWER',       // Response to a prior question
  'DELIVERABLE',  // Here's the thing you asked for
  'FYI',          // Awareness, no action needed
  'STATUS',       // Progress update
  'COMPLETE',     // I'm done with my part
  'FAIL',         // I couldn't do it
  'BLOCK',        // I'm stuck, need input
] as const;
export type A2AIntent = typeof A2A_INTENTS[number];

export interface A2AEnvelope {
  intent: A2AIntent;
  threadId: string;
  requiresResponse: boolean;
  payload: string;
  toAgent: string;
  fromAgent: string;
  attachPaths?: string[];
  /** The platform itself originates this (not a peer): stamped origin_kind='engine'. Never for a peer. */
  origin?: 'engine';
}

/** Intents that put the receiver on the hook for a reply; they also reopen a closed thread. `REPLY_NEEDED_SQL` is the list for `IN (...)`. */
export const REPLY_NEEDED_INTENTS: ReadonlySet<string> = new Set(['QUESTION', 'ASSIGN', 'BLOCK']);
export const REPLY_NEEDED_SQL = [...REPLY_NEEDED_INTENTS].map((i) => `'${i}'`).join(', ');
/** The final replies: each answers a request and ends the sender's part in it. `FINAL_REPLY_SQL` is the list for `IN (...)`. */
export const FINAL_REPLY_INTENTS: ReadonlySet<string> = new Set(['ANSWER', 'DELIVERABLE', 'COMPLETE', 'FAIL']);
export const FINAL_REPLY_SQL = [...FINAL_REPLY_INTENTS].map((i) => `'${i}'`).join(', ');

export type A2ADropReason =
  | 'SEMANTIC_DUPLICATE'
  | 'HOP_LIMIT_EXCEEDED'
  | 'MALFORMED_ENVELOPE'
  | 'AGENT_NOT_FOUND'
  // The receiver's row is the only delivery vehicle, so an INSERT that wrote nothing is a drop.
  | 'PERSIST_SKIPPED';
