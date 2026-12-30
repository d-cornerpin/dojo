// THE TOOL-DEFINITION LEAF: types only, ZERO runtime imports, so anything may depend on it.
// Nothing may be added INSIDE input_schema: it ships to the provider and the cache golden hashes it.

import type { ToolScale } from '../../tools/scale-facts.js';
export type EffectKind =
  | 'fs_read'
  | 'fs_write'
  | 'fs_delete'
  | 'proc'
  | 'shell'
  | 'applescript'
  | 'net'
  | 'send'
  | 'spawn'
  | 'secrets';

/** What a tool does, in the brokers' vocabulary. `net` is this platform's own outbound door: a
 * URL handed to a provider to fetch is not one; `send` only when the CALLER names the recipient. */
export const EFFECT_KINDS: readonly EffectKind[] = [
  'fs_read', 'fs_write', 'fs_delete', 'proc', 'shell', 'applescript', 'net', 'send', 'spawn', 'secrets',
] as const;

/** ONE effect and its resource source: `args.<path>` (a real schema property), `fixed:`, `derived:`. */
export interface ToolEffect {
  kind: EffectKind;
  from: string;
  /** Machine-checkable half of a `derived:` declaration; no scope means the facade refuses. */
  scope?: EffectScope;
  /** Named indirection resolving an id to its recorded path; never a callback; no resolve, no grant. */
  via?: EffectIndirection;
  /** On a file read: the call hands the file's bytes off the Mac (mail, text, upload, another agent), so it is asked as a share. */
  leaves?: true;
  /** The call returns names, sizes and types only, never bytes, so it is asked as a listing. */
  names?: true;
  /** Not a change by itself: a copy fetched or made to be looked at, or a message to another agent. */
  aside?: true;
}

export type EffectIndirection = 'attachment_row' | 'technique_dir' | 'agent_canvas_file' | 'office_local_path';

// Templates expand only `~`, `<agentId>` and `{args.<dotted>}` (one path segment, no globs). argTree: the
// root is the directory argument already authorized; agentResolved: the agent resolves its own recorded file.
export type EffectScope =
  | { readonly at: 'tree'; readonly template: string }
  | { readonly at: 'path'; readonly template: string }
  | { readonly at: 'program'; readonly program: string }
  | { readonly at: 'argTree' }
  | { readonly at: 'agentResolved'; readonly via: EffectIndirection };

export const EFFECT_FROM_ARGS = 'args.';
export const EFFECT_FROM_FIXED = 'fixed:';
export const EFFECT_FROM_DERIVED = 'derived:';

/** The values an `args.<dotted>` source names: `[]` after a segment takes every element of that list, at any depth. */
export function argValues(args: Record<string, unknown>, from: string): unknown[] {
  if (!from.startsWith(EFFECT_FROM_ARGS)) return [];
  let cursor: unknown[] = [args];
  for (const seg of from.slice(EFFECT_FROM_ARGS.length).split('.')) {
    const many = seg.endsWith('[]');
    const key = many ? seg.slice(0, -2) : seg;
    cursor = cursor.flatMap((c) => {
      const v = c !== null && typeof c === 'object' ? (c as Record<string, unknown>)[key] : undefined;
      return many ? (Array.isArray(v) ? v : []) : [v];
    });
  }
  return cursor;
}

/** A call asked only to show what it would do, so nothing changed: a patch's dry run, a label search not yet counted. */
export const isPreview = (tool: string, args: Record<string, unknown> | undefined): boolean =>
  (tool === 'file_patch' && args?.dry_run === true)
  || (/^(user_)?gmail_label$/.test(tool) && typeof args?.query === 'string' && args.query.trim() !== '' && typeof args.count !== 'number');

export interface ToolFieldDeclaration {
  /** This argument carries credential material; never store, index or broadcast its value. */
  secret?: true;
  /** Text put into a field: a log line or a notice shows its length; the agent keeps its own words. */
  typed?: true;
  /** Required, but "" or [] is a legitimate value (file_write content ""); read by validate-args.ts. */
  allowEmpty?: true;
  /** Guidance only; enforcing it at the validation boundary would be a NEW refusal, i.e. less capability. */
  requiredNotEnforced?: string;
}


export interface ToolDefinition {
  name: string;
  description: string;
  input_schema: {
    type: 'object';
    properties: Record<string, unknown>;
    required: string[];
  };
  effects: readonly ToolEffect[];
  nonEffects?: Readonly<Record<string, string>>;
  /** Named token that is not a parameter -> reason; stale once the token is gone or declared (census). */
  advertisedNotDeclared?: Readonly<Record<string, string>>;
  fields?: Readonly<Record<string, ToolFieldDeclaration>>;
  /** The run class: safe runs in parallel, serial ordered, agent/special one at a time. Absent = special. */
  concurrency?: 'safe' | 'serial' | 'agent' | 'special';
  /** The call changes something `effects` cannot name: a setting, the screen, a call, or an account's data, where an
   *  agent then needs the full level on that account (`access/workspace.ts`). */
  writes?: true;
  maxResultTokens?: number;
  scale?: ToolScale;   // what ONE call can do (several ids, a page); a sibling of input_schema, never on the wire
}
