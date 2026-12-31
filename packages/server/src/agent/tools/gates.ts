// THE GATES, DECLARED. `gatesForCall` returns the gates for a call; the
// dispatcher runs ONE loop in order and the FIRST failing message is what the
// agent sees (scenarios assert on it). Resources come from each tool's declared
// `effects[]`, so a renamed arg fails the conformance walk, never un-gates.

import { PM_ONLY_WORK_OPS } from '../../tracker/pm-agent.js';
import { workOperation } from '../../tools/work-verbs.js';
import { MAC_KINDS, macKinds } from '../mac/contract.js';
import { effectsFor } from './registry.js';
import { CREDENTIAL_NAME } from '../../credentials/secret-values.js';
import { getSmsReachability, describeSmsRecipients } from '../../services/capability-registry.js';
import { toolCategoryLabels } from '../access/read.js';
import { EFFECT_FROM_ARGS, argValues, type ToolEffect } from './types.js';
import type { AccessChannel } from '@dojo/shared';

/** OWNER-FACING CONTROLS: the SAME set `getFilteredTools` (surface.ts) strips the surface
 *  with; never let the two become two lists. `reset_session` is absent on purpose: the Healer needs it. */
export const PRIMARY_ONLY_TOOLS = new Set<string>([
  'apply_update', 'check_for_update',
  'set_capability_model', 'set_channel', 'set_daily_limit', 'set_voice', 'set_user_presence',
  'open_settings', 'dashboard_navigate',
  'update_agent', 'get_agent_profile',
  'create_agent_group', 'update_group', 'assign_to_group', 'delete_group',
  'raise',
]);

/** The calls that change the Dojo itself: they run only for the owner's own words (the `owner_turn` gate). */
export const DOJO_CONTROL_TOOLS = new Set<string>(['apply_update', 'set_channel', 'set_capability_model', 'set_voice', 'set_user_presence', 'update_agent', 'tunnel', 'set_daily_limit']);

/** Every gate kind; `row` names the old ladder row it carries. */
export type ToolGate =
  /** The declared file effects of one kind whose paths the caller names; each path is asked. */
  | { readonly kind: 'fs'; readonly effect: FsEffect; readonly effects: readonly ToolEffect[]; readonly row: string }
  /** Two doors, argv on `proc` and script on `shell`; `exec_allow` covers both unless withheld. */
  | { readonly kind: 'proc'; readonly row: string }
  | { readonly kind: 'shell'; readonly row: string }
  | { readonly kind: 'applescript'; readonly row: string }
  /** The declared `args.` addresses of the call; each value is asked. */
  | { readonly kind: 'net'; readonly effects: readonly ToolEffect[]; readonly subAgentsOnly?: true; readonly row: string }
  | { readonly kind: 'spawn'; readonly row: string }
  | { readonly kind: 'primary_only'; readonly message: string; readonly row: string }
  | { readonly kind: 'owner_turn'; readonly row: string }
  /** Asks the CHANNEL for its grant, not a role; sentence byte-identical by design. */
  | { readonly kind: 'channel'; readonly channel: AccessChannel; readonly message: string; readonly row: string }
  /** `service: null` (credential_list) gates on holding ANY `secrets` grant. */
  | { readonly kind: 'credential'; readonly service: string | null; readonly row: string }
  /** The positive CATEGORY grant, checked LAST; proof: `the-category-gate.test.ts`. */
  | { readonly kind: 'category'; readonly row: string }
  | { readonly kind: 'primary_or_healer'; readonly row: string }
  | { readonly kind: 'inspect_grant'; readonly row: string }
  | { readonly kind: 'pm_only_operation'; readonly operation: string; readonly row: string }
  | { readonly kind: 'creator_only'; readonly ref: string; readonly row: string }
  | { readonly kind: 'system_control'; readonly category: string; readonly row: string };

/** The Mac tools, each offered to an agent that holds any of its grants; what one call needs is asked when it is made. */
export const SYSTEM_CONTROL_GRANTS: Readonly<Record<string, readonly string[]>> = {
  mac_control: MAC_KINDS,
  applescript_run: ['applescript'],
};

type FsEffect = 'fs_read' | 'fs_write';
const FS_ROWS: ReadonlyArray<readonly [FsEffect, string]> = [['fs_read', '1'], ['fs_write', '2']];
/** Ids the platform recorded name its own library or upload, not a folder the caller chose. */
const PLATFORM_RECORDS: ReadonlySet<string> = new Set(['technique_dir', 'attachment_row']);

/** The effects the file and network checks ask, for every tool: each `args.` path or address the caller names. */
export function callerEffects(name: string, kind: FsEffect | 'net'): ToolEffect[] {
  return (effectsFor(name) ?? []).filter((e) => e.kind === kind && e.from.startsWith(EFFECT_FROM_ARGS)
    && !(e.via && PLATFORM_RECORDS.has(e.via)));
}

const OWNER_FACING_TOOLS = new Set(['dreamer_run_now', 'cost_summary']);
const IMESSAGE_PRIMARY_ONLY = new Set(['imessage_send', 'imessage_list_contacts']);
const CREDENTIAL_TOOLS = new Set(['credential_list', 'credential_get', 'credential_add', 'credential_update', 'credential_delete']);

export function gatesForCall(name: string, args: Record<string, unknown>): ToolGate[] {
  const gates: ToolGate[] = [];

  for (const [effect, row] of FS_ROWS) {
    // Browser file access belongs to transfers. Check every supplied path even on a malformed call.
    const declared = callerEffects(name, effect);
    const effects = name === 'web_browse'
      ? declared.filter((e) => argValues(args, e.from).some((v) => v != null))
      : declared;
    if (effects.length > 0) gates.push({ kind: 'fs', effect, effects, row });
  }
  if (name === 'exec') gates.push({ kind: 'proc', row: '3' });
  if (name === 'shell') gates.push({ kind: 'shell', row: '3s' });
  if (name === 'spawn_agent') gates.push({ kind: 'spawn', row: '4' });
  // web_search has no argument to key on: it reaches a fixed host.
  if (name === 'web_search') gates.push({ kind: 'net', effects: [], row: '6' });
  // Guidance only: when SMS is live the refusal names it, so escalation targets a door that can open.
  if (IMESSAGE_PRIMARY_ONLY.has(name)) {
    const sms = getSmsReachability();
    gates.push({
      kind: 'channel',
      channel: 'imessage',
      row: '7',
      message: `Permission denied: this agent has no grant for this channel, so ${name} sent nothing. The owner or the main agent can give it.`
        + (sms.live
          ? ` iMessage may not be the live channel here: SMS is enabled on this server`
            + ` (approved: ${describeSmsRecipients(sms)}) under its own grant, so name SMS when you ask.`
          : ''),
    });
  }
  // Keyed on the OPERATION: three actions on one verb, so name-keying locks nothing.
  const pmOnlyOp = workOperation(name, args);
  if (pmOnlyOp !== null && PM_ONLY_WORK_OPS.has(pmOnlyOp)) {
    gates.push({ kind: 'pm_only_operation', operation: pmOnlyOp, row: '8' });
  }
  if (PRIMARY_ONLY_TOOLS.has(name)) {
    gates.push({
      kind: 'primary_only',
      row: '9',
      message: `Permission denied: ${name} is an owner-facing control reserved for the primary agent. The request was not performed. Escalate to the primary agent if this needs to happen.`,
    });
  }
  if (DOJO_CONTROL_TOOLS.has(name)) gates.push({ kind: 'owner_turn', row: '9o' });
  if (name === 'reset_session') gates.push({ kind: 'primary_or_healer', row: '10' });
  if (name === 'dojo_inspect') gates.push({ kind: 'inspect_grant', row: '10i' });
  if (name === 'kill_agent') gates.push({ kind: 'creator_only', ref: String(args.agent_id ?? ''), row: '11' });
  if (OWNER_FACING_TOOLS.has(name)) {
    gates.push({
      kind: 'primary_only',
      row: '13',
      message: `Permission denied: only the primary agent can call ${name}.`,
    });
  }
  if (name === 'web_browse') gates.push({ kind: 'system_control', category: 'web_browse', row: '14a' });
  // Every address a tool declares is asked for a helper; web_fetch's check binds the main agent too, as it always has.
  const net = callerEffects(name, 'net');
  if (net.some((e) => argValues(args, e.from).some((v) => v != null))) {
    gates.push(name === 'web_fetch' ? { kind: 'net', effects: net, row: '5' } : { kind: 'net', effects: net, subAgentsOnly: true, row: '14b' });
  }
  // applescript leaves this row to its own kind so the script text is audited.
  if (name === 'applescript_run') gates.push({ kind: 'applescript', row: '15' });
  if (name === 'mac_control') for (const category of macKinds(args)) gates.push({ kind: 'system_control', category, row: '15' });
  // A call that names a saved login uses it, so it passes the same credential grant as credential_get.
  const named = new RegExp(CREDENTIAL_NAME.source).exec(JSON.stringify(args ?? {}))?.[1] ?? null;
  if (CREDENTIAL_TOOLS.has(name) || named) {
    const service = typeof args.service_name === 'string' ? args.service_name : named;
    gates.push({ kind: 'credential', service, row: '16' });
  }
  // LAST so earlier sentences win; a tool the index does not name mints nothing.
  if (name !== 'dojo_inspect' && toolCategoryLabels(name).length > 0) gates.push({ kind: 'category', row: '17' });

  return gates;
}
