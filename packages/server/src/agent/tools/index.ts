// THE EXECUTOR. `executeTool` is the single door every tool call goes through: the
// loop's batches, its auto-delivery sends, the parked a2a resumes. THE ORDER IS THE CONTRACT:
//   0. Repair argument types against the tool's own schema (`repairArgTypes`): a number or a yes/no sent as text, `dryRun` for `dry_run`.
//   1-5. `firstRefusal`: the deny set, the PM overseer wall, unknown arguments, malformed JSON, a look's send to others, the declared gates.
//   6. Open the call's capability.
//   7. The schema boundary (`validateToolArgs`): AFTER the refusals (a refused call answers "permission
//      denied"), BEFORE dispatch (no handler sees a shape it could crash on).
//   8. Dispatch: the handler table, else "unknown tool"; saved-login names are filled in only here.
//   9. The tail: secret blanking, fence, admission, unknown-args warning, for every tool's result;
//      handlers must not return early (a context-budget guarantee rides it). The filled values are released
//      in the call's `finally`.
// Before step 0, outside `executeToolInner`: the send with no recipient, alias resolution, the outbound intent.
// Before the door, in the turn loop: the hold on a helper's destructive call and the main agent's hurdle read the
// same repaired arguments (`steps/call-llm` repairs them as the response arrives).


import { runWithToolCallId } from '../turn-state.js';
import { turnContext } from '../turn-context.js';
import { refuseSendWithNoRecipient, recipientNoteFor, sendsToAnotherPerson } from '../v2/send-recipient.js';
import { classifyToolResult, toolErrorCodeForThrow, type ToolOutcome } from '../tool-outcome.js';
export { toolResultOf, toolWasBlocked, type ToolOutcome } from '../tool-outcome.js';

import { createLogger } from '../../logger.js';
import { resolveToolAlias } from '../../tools/aliases.js';
import { workOperation } from '../../tools/work-verbs.js';
import { withOutboundAsyncIfAbsent, outboundIntentForTool, triedAtDoor } from '../v2/outbound.js';
import { firstRefusal } from './call-checks.js';
import { isPrimaryAgent } from '../../config/platform.js';
import { argsForPeople, fillCredentialNames } from '../../credentials/secret-fields.js';
import { redactText } from '../../inspect/redact.js';
import { validateToolArgs, repairArgTypes } from './validate-args.js';
import { toolDefinitions, toolDefinitionsByName, isBoundaryValidated, getAllToolDefinitions } from './definitions.js';
import { getFilteredTools } from './surface.js';
import { describeNameFailure } from '../../tools/name-help.js';
import { handlerFor } from './handlers.js';
// The definitions leaf owns the registration loop; this file keeps only the cap's reader.
import { getRegisteredMaxResultTokens } from '../v2/classifiers/concurrency.js';
import { TOOL_RESULT_VIEW_CHARS, toolResultView } from '../../memory/tool-result-view.js';
import { CHARS_PER_TOKEN } from '../../memory/budget.js';
import { fenceOutsideSpan } from '../../tools/inbound-fences.js';
import { auditLog } from './util.js';
import { noteRepeatedRefusal } from './repeated-refusal.js';
import { openCallCapability } from '../effects/scopes.js';
import type { ToolCall, ToolResult, ToolErrorCode } from '@dojo/shared';

const logger = createLogger('tools');

// One execution context per call, at the single door (not a shared slot the batch overwrites).
export async function executeTool(agentId: string, toolCall: ToolCall): Promise<ToolOutcome> {
  // Classifies the five-way outcome ONCE from `isError` + `errorCode`, never prose; must be consumed.
  return classifyToolResult(await runWithToolCallId(agentId, toolCall.id, async () => {
    const refused = refuseSendWithNoRecipient(agentId, toolCall.name, toolCall.arguments, toolCall.id);
    if (refused) return refused;
    const r = await executeToolInCallContext(agentId, toolCall);
    if (!r.isError) r.content += recipientNoteFor(agentId, toolCall.name, toolCall.arguments);
    return r;
  }));
}

async function executeToolInCallContext(agentId: string, toolCall: ToolCall): Promise<ToolResult> {
  // Resolve aliases FIRST: every check below sees the CANONICAL name (catches a missed hook).
  const resolved = resolveToolAlias(toolCall.name, (toolCall.arguments ?? {}) as Record<string, unknown>);
  if (resolved.tombstone) {
    return { toolCallId: toolCall.id, name: toolCall.name, content: resolved.tombstone, isError: true, errorCode: 'INVALID_ARGS' };
  }
  // ONE SCOPE PER SEND CALL: the transport records what happened; a pre-transport refusal writes none.
  // A send to someone else lands in that person's conversation, so it never settles this turn's request.
  const conversationId = sendsToAnotherPerson(agentId, resolved.name, resolved.args) ? null : turnContext(agentId)?.root?.conversationId ?? null;
  const intent = outboundIntentForTool(agentId, resolved.name, resolved.args as Record<string, unknown>, conversationId);
  if (intent !== null) {
    return withOutboundAsyncIfAbsent(intent, async () => {
      const result = await dispatchResolved(agentId, toolCall, resolved);
      const tried = result.isError ? triedAtDoor(result.content) : null;
      return tried === null ? result : { ...result, tried: redactText(tried, [agentId]) };
    });
  }
  return dispatchResolved(agentId, toolCall, resolved);
}

async function dispatchResolved(
  agentId: string,
  toolCall: ToolCall,
  resolved: { name: string; args: Record<string, unknown>; note?: string | null },
): Promise<ToolResult> {
  if (resolved.name === toolCall.name) {
    return executeToolInner(agentId, toolCall);
  }
  const result = await executeToolInner(agentId, { ...toolCall, name: resolved.name, arguments: resolved.args });
  if (resolved.note) result.content += `\n${resolved.note}`;   // after the result: its head says whether a command failed
  return result;
}

async function executeToolInner(agentId: string, toolCall: ToolCall): Promise<ToolResult> {
  if(toolCall.name==='web_browse') {
    const {normalizeBrowserArgs}=await import('../browser/contract.js');
    toolCall={...toolCall,arguments:normalizeBrowserArgs(toolCall.arguments??{})};
    const {withBrowserCall}=await import('../browser/live.js');
    return withBrowserCall(agentId,toolCall.id,()=>dispatchToolCall(agentId,toolCall),toolCall.arguments);
  }
  return dispatchToolCall(agentId,toolCall);
}

async function dispatchToolCall(agentId:string,toolCall:ToolCall):Promise<ToolResult>{
  const { id, name } = toolCall;
  const unread: string[] = [];
  const args = repairArgTypes(toolDefinitionsByName().get(name), toolCall.arguments ?? {}, unread);

  logger.info('Executing tool', { tool: name, args: argsForPeople(name, args) }, agentId);

  let content: string = '';
  let isError = false;
  // The structural reason the call failed, put on the result only when it is an error.
  let errorCode: ToolErrorCode | undefined;
  let missedFile: true | undefined;
  let goneFiles: string[] | undefined;

  // Every answer a call can get before it runs comes from `firstRefusal`; this door writes the audit row and the log line.
  const { refusal, unknownArgsWarning } = await firstRefusal(agentId, name, args);
  if (refusal) {
    if (refusal.audit) { auditLog(agentId, refusal.audit.as, refusal.audit.resource, 'denied', refusal.audit.reason); noteRepeatedRefusal(agentId, name, refusal.audit.reason); }
    logger.warn('Tool call refused before it ran', { tool: name, reason: refusal.audit?.reason ?? refusal.content.slice(0, 200) }, agentId);
    return { toolCallId: id, name, content: refusal.content, isError: true, errorCode: refusal.errorCode ?? 'INVALID_ARGS' };
  }
  if (unknownArgsWarning) logger.warn('Unknown tool args ignored', { tool: name }, agentId);

  // THE CAPABILITY: all gates answered. The declared effects resolved against these
  // args are the only resources the facade will perform; it mints no permission.
  openCallCapability(agentId, name, id, args);

  // THE ONE SCHEMA-VALIDATION BOUNDARY: one validator over `input_schema` and the
  // `fields` sibling (`allowEmpty`, `requiredNotEnforced`). A yes/no that is neither stops the call of every tool.
  const argsError = unread.length > 0 ? `Error: \`${unread.join('`, `')}\` must be true or false. Nothing was done.`
    : isBoundaryValidated(name) ? validateToolArgs(toolDefinitionsByName().get(name), args) : null;
  if (argsError) {
    logger.warn('Tool call rejected by the schema-validation boundary', { tool: name, error: argsError }, agentId);
    return { toolCallId: id, name, content: argsError, isError: true, errorCode: 'INVALID_ARGS' };
  }

  let release = (): void => {};
  try {
    // Dispatch on the OPERATION, not the raw name: verbs key as `<verb>:<discriminator>`.
    const dispatchKey = workOperation(name, args) ?? name;

    // DISPATCH: every key answers from `tools/cat/*` or `tools/provider/*`, built from the
    // definitions, so a name with no handler is unknown. The tail applies to every result.
    const handler = handlerFor(dispatchKey);
    if (handler) {
      // A saved login named in the args is filled in only now, after the log line and every gate.
      const filled = fillCredentialNames(agentId, name, args);
      release = filled.release;
      // A helper's filled text is what runs, so the same checks answer it again; the audit row keeps the names.
      const recheck = filled.args !== args && !isPrimaryAgent(agentId) ? (await firstRefusal(agentId, name, filled.args)).refusal : null;
      if (filled.missing) {
        const m = filled.missing;
        content = m.heredoc
          ? `The saved login "${m.service}" cannot be filled inside a quoted here-document (<<'EOF', <<"EOF" or <<\\EOF), where the shell expands nothing. Use an unquoted one (<<EOF) or printf. Nothing was run.`
          : m.site !== undefined
          ? m.site === null
            // Only a login with no site is one call from being saved; moving a saved site stays the overwrite step.
            ? `The saved login "${m.service}" has no site saved and is filled only into an address on that site. credential_update(service_name="${m.service}", site="<host>") saves the site and keeps the saved values, where <host> is the site this login belongs to. Nothing was run.`
            : `The saved login "${m.service}" is saved for the site "${m.site}" and is filled only into an address on that site. Nothing was run.`
          : `No saved login "${m.service}" has a field "${m.field}". credential_list shows the saved logins, and credential_get gives their names. Nothing was run.`;
        isError = true;
        errorCode = 'INVALID_ARGS';
      } else if (recheck) {
        if (recheck.audit) auditLog(agentId, recheck.audit.as, JSON.stringify(argsForPeople(name, args)), 'denied', recheck.audit.reason);
        content = recheck.content;
        isError = true;
        errorCode = recheck.errorCode;
      } else {
        const outcome = await handler({ agentId, name, args: filled.run, env: filled.env, callId: id, toolCall });
        content = outcome.content;
        isError = outcome.isError;
        if (outcome.errorCode) errorCode = outcome.errorCode;
        missedFile = outcome.missedFile;
        goneFiles = outcome.goneFiles;
      }
    } else {
      // The SAME classified truth as the load_tool_docs path: `unknown`, or `exists_not_allowed`.
      const allowedToolNames = new Set(getFilteredTools(agentId).map(t => t.name));
      const knownToolNames = new Set(getAllToolDefinitions().map(t => t.name));
      content = describeNameFailure([name], allowedToolNames, knownToolNames);
      isError = true;
      errorCode = 'INVALID_ARGS';
      auditLog(agentId, 'tool_call', name, 'error', 'Unknown tool');
    }
  } catch (err) {
    content = `Tool execution failed: ${err instanceof Error ? err.message : String(err)}`;
    isError = true;
    // A provider throw carries a status or structured code: a structural WHY, not a `crashed`.
    errorCode = errorCode ?? toolErrorCodeForThrow(err);
    auditLog(agentId, 'tool_call', name, 'error', content);
  }

  // A secret in any result is blanked here, before the agent, the store or the live frame sees it.
  // Admission: a result longer than its view is kept WHOLE and the agent sees its pointer.
  // The other-people's-text fence applies HERE, before admission, so a whole is stored fenced.
  try { content = fenceOutsideSpan(name, args, redactText(content, [agentId]), toolCall); } finally { release(); }
  const admitted = admitToolResult(name, id, content, isError);
  content = admitted.content;
  const keptWhole = admitted.keptWhole;

  // The unknown-args warning goes on AFTER admission, so a pointer never hides it, and BEHIND the result, whose
  // head says whether a command failed.
  if (unknownArgsWarning) content += `\n\n${unknownArgsWarning}`;

  return {
    toolCallId: id,
    name,
    content,
    isError,
    ...(isError && errorCode ? { errorCode } : {}),
    ...(missedFile ? { missedFile } : {}),
    ...(goneFiles ? { goneFiles } : {}),
    ...(keptWhole !== undefined ? { keptWhole } : {}),
  };
}

/** The view the agent sees, plus the whole when that view is its pointer (the recorder keeps it). */
export function admitToolResult(toolName: string, callId: string, content: string, isError = false): { content: string; keptWhole?: string } {
  const size = resultViewChars(toolName, content, isError);
  return callId && content.length > size ? { content: toolResultView(content, callId, size), keptWhole: content } : { content };
}

/** Characters shown whole: never past `TOOL_RESULT_VIEW_CHARS`; a declared `maxResultTokens` lowers it
 *  (x2 for the tool's own pages); an error gets the view alone. */
export function resultViewChars(toolName: string, content: string, isError = false): number {
  const declared = getRegisteredMaxResultTokens(toolName) ?? toolDefinitions.find((t) => t.name === toolName)?.maxResultTokens;
  if (!declared || isError) return TOOL_RESULT_VIEW_CHARS;
  const OWN_PAGE_TRAILERS = [
    /\[Read lines \d+-\d+ of \d+ total\./,
    /\[End of file\. Read lines \d+-\d+ of \d+ total\.\]$/,
    /\[Read chars \d+-\d+ of \d+ total\./,
    /\[End of content\. Read chars \d+-\d+ of \d+ total\.\]$/,
    /\[End of content\. Total: \d+ chars\. Requested offset/,
  ];
  const tail = content.slice(-400);
  const ownPage = OWN_PAGE_TRAILERS.some((re) => re.test(tail));
  return Math.min(declared * CHARS_PER_TOKEN * (ownPage ? 2 : 1), TOOL_RESULT_VIEW_CHARS);
}

// LAST in the file on purpose: `gates.js` already loads the registry; this never moves eval order.
export { effectsFor } from './registry.js';
