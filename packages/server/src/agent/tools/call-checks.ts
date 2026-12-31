// The answers a tool call can get BEFORE it runs, in the door's order: deny set, project-manager wall, unknown
// arguments, malformed JSON, a look's send to others, the declared gates. It only answers: no audit row, no log line, no capability.
import { resolveAgentRef } from '../tool-helpers.js';
import { gatesForCall } from './gates.js';
import { argsForPeople } from '../../credentials/secret-fields.js';
import { toolDefinitions, toolDefinitionsByName } from './definitions.js';
import { pdfToolDefinitions } from '../pdf-tools.js';
import { macKinds, macWithheld } from '../mac/contract.js';
import { getAgentDenySet, getFilteredTools } from './surface.js';
import { toolGrantsFor } from '../access/read.js';
import { describeNameFailure } from '../../tools/name-help.js';
import { allUnknownArgsRefusal, unreadArgsRefusal } from './unknown-args-refusal.js';
import { unreadWorkArgs, type WorkOp } from '../../tools/work-verbs.js';
import { agentCanSelfCompleteById, permissionDeniedMessage } from './util.js';
import { refuseSendOnALook } from '../v2/send-recipient.js';
import { evaluateGate } from './gate-eval.js';
import { isPMAgent, isPrimaryAgent } from '../../config/platform.js';
import { pmMayCall } from '../../tracker/pm-agent.js';
import { getDb } from '../../db/connection.js';
import type { ToolErrorCode } from '@dojo/shared';

/** A refusal given before the call runs. `audit` is null for bad arguments: those are not audited. */
export interface CallRefusal {
  content: string;
  errorCode?: ToolErrorCode;
  audit: { as: string; resource: string | null; reason: string } | null;
}
type Answer = { refusal: CallRefusal | null; unknownArgsWarning: string | null };
const refused = (content: string, errorCode: ToolErrorCode | null, audit: CallRefusal['audit'] = null): Answer =>
  ({ refusal: { content, ...(errorCode ? { errorCode } : {}), audit }, unknownArgsWarning: null });

/** The unknown-argument census over the RUNTIME surface, not the core array (blind to
 *  provider tools and `user_` twins). `declared: null` for a not-live name: warn nothing. */
export function unknownArgsAgainstSchema(
  name: string,
  args: Record<string, unknown> | undefined,
): { declared: ReadonlySet<string> | null; extras: string[]; unread: string[]; op: WorkOp | null } {
  const def = toolDefinitionsByName().get(name);
  if (!def || !def.input_schema || typeof def.input_schema !== 'object') {
    return { declared: null, extras: [], unread: [], op: null };
  }
  const schema = def.input_schema as { properties?: Record<string, unknown> };
  const declared = new Set(Object.keys(schema.properties ?? {}));
  const extras = Object.keys(args ?? {}).filter(
    (k) => !k.startsWith('__') && !declared.has(k),
  );
  const { op, unread } = unreadWorkArgs(name, args, declared);
  return { declared, extras, unread, op };
}

/** The first refusal this call meets before it runs, else the unknown-argument warning its result will carry. */
export async function firstRefusal(agentId: string, name: string, args: Record<string, unknown>): Promise<Answer> {
  // tools_policy.deny: the surface strip is only advice, so a floor model can still emit a denied name.
  const denied = (what: string) => refused(`[BLOCKED by engine] ${what} is not available to this agent (denied by policy). The request was not performed. If this needs to happen, escalate to the primary agent with send_to_agent.`,
    'PERMISSION_DENIED', { as: name, resource: null, reason: `${what} is denied by this agent's tools_policy` });
  if (getAgentDenySet(agentId).has(name)) return denied(name);
  // The PM validates, retasks and inspects; it never executes: the SAME allow-list (`pmMayCall`) is re-checked here.
  if (isPMAgent(agentId) && !pmMayCall(name, args)) {
    return refused(`[BLOCKED by engine] You are the project manager (overseer), so "${name}" is not available to you. You do NOT execute work; you oversee it. Your overseer verbs are: work_validate (open a hand-in's proof with action="open_proof", approve it or send it back with action="decide", redirect open work with action="retask"), work_schedule (pause / resume), work_note (a note on a task or project), work_update (action="get", "list" or "activity" to inspect, "edit" for a task's fields, "hand_in" for a task you work yourself), plus read-only inspection (file_read/file_list, history_search, vault_search) and messaging (send_to_agent, broadcast_to_group). If a worker needs to do "${name}", direct the assigned agent to do it via send_to_agent or work_validate(action="retask").`,
      'PERMISSION_DENIED', { as: name, resource: null, reason: `${name} is outside the PM overseer allow-list` });
  }
  // A helper's named tool list: a built-in left off what it was offered is not run either.
  const named = isPrimaryAgent(agentId) ? [] : toolGrantsFor(agentId).allow;
  if (named.length > 0 && !named.includes(name) && [...toolDefinitions, ...pdfToolDefinitions].some((t) => t.name === name)) {
    const offered = new Set(getFilteredTools(agentId).map((t) => t.name));
    if (!offered.has(name)) {
      return refused(describeNameFailure([name], offered, new Set([name])), 'PERMISSION_DENIED',
        { as: name, resource: null, reason: `${name} is not on this agent's named tool list` });
    }
  }
  if (name === 'mac_control' && macWithheld({ allow: named, deny: [...getAgentDenySet(agentId)] }, macKinds(args))) return denied(`${name} with action ${String(args.action)}`);
  // Unknown arguments: without this a dropped argument is silent and the agent believes it took effect.
  let unknownArgsWarning: string | null = null;
  try {
    const { declared, extras, unread, op } = unknownArgsAgainstSchema(name, args);
    // A declared arg the chosen operation does not read refuses the WHOLE call, before anything runs.
    if (op && unread.length > 0) return refused(unreadArgsRefusal(op, unread), 'UNKNOWN_ARGS');
    // Not-available refusals speak alone: schema advice ("check the spelling") implies the tool is usable.
    if (declared && extras.length > 0 && !(name === 'complete_task' && !agentCanSelfCompleteById(agentId))) {
      const allUnknown = allUnknownArgsRefusal(name, args, declared, extras);
      if (allUnknown) return refused(allUnknown, 'UNKNOWN_ARGS');
      unknownArgsWarning = `[Engine warning: "${name}" was called with arg(s) not in its schema, ${extras.map((e) => `"${e}"`).join(', ')}. These were silently ignored. Declared args: ${[...declared].join(', ') || '(none)'}. If you meant a different param, check the spelling with load_tool_docs(tools=["${name}"]).]`;
    }
  } catch { /* best effort */ }
  // Invalid-JSON args are flagged by model.ts as `__malformed_args`; answer so the model can retry.
  if (args.__malformed_args) {
    const rawSnippet = String(argsForPeople(name, args)?.__malformed_args).slice(0, 300);
    return refused(`Error: Your tool call arguments for "${name}" were malformed JSON and could not be parsed.\n\nThe raw text was:\n${rawSnippet}\n\nPlease retry this tool call with valid JSON arguments. Call load_tool_docs(tools=["${name}"]) to see the expected parameter schema.`, 'PARSE_ERROR');
  }
  const offLook = refuseSendOnALook(agentId, name, args);
  if (offLook) return refused(offLook, 'PERMISSION_DENIED', { as: name, resource: null, reason: 'a look writes only to the owner' });
  // THE GATE LOOP: the gates `agent/tools/gates.ts` declares for this call, in order; the first refusal is the answer.
  for (const gate of gatesForCall(name, args)) {
    const outcome = await evaluateGate(gate, {
      agentId, name, args,
      // Resolvers the handlers use too, injected so the gate module never imports the door.
      resolveRef: (ref) => {
        const resolved = resolveAgentRef(ref, 'kill_agent');
        if (!resolved.ok) return null;
        const row = getDb().prepare('SELECT created_by, name FROM agents WHERE id = ?')
          .get(resolved.id) as { created_by: string | null; name: string | null } | undefined;
        return row ? { id: resolved.id, createdBy: row.created_by, label: row.name ?? resolved.id } : null;
      },
    });
    const { verdict } = outcome;
    if (verdict.allowed) continue;
    return refused(verdict.blockedMessage ?? permissionDeniedMessage(verdict.reason, agentId), outcome.errorCode,
      outcome.auditAs ? { as: outcome.auditAs, resource: outcome.resource, reason: verdict.reason } : null);
  }
  return { refusal: null, unknownArgsWarning };
}
