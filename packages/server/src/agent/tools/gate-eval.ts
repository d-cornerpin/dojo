// ════════════════════════════════════════════════════════════════════════════
// ANSWERING A GATE: `gates.ts` DECLARES each ladder row's requirement; this
// file ANSWERS one. Declaration is pure
// and testable without a database; evaluation touches brokers, grant rows and
// identity predicates. `errorCode` and `auditAs` are per ROW, not per family:
// the outcome classifier reads `errorCode`, so flattening the mix of codes and
// bare refusals would silently re-classify refusals. Keep both fields exact.
// ════════════════════════════════════════════════════════════════════════════

import { isPrimaryAgent, isHealerAgent, isPMAgent, getPMAgentId, isSystemServiceAgent } from '../../config/platform.js';
import { effectsFor } from './registry.js';
import {
  authorizeFs, authorizeAppleScript, authorizeNet, authorizeSpawn, authorizeSystemControl,
  authorizeExecShapedCall,
  resolveCommandArg, resolveUrlArg, resolveFixedHost,
  grantFor, type Verdict,
} from '../brokers/index.js';
import { deny } from '../brokers/types.js';
import { EFFECT_FROM_ARGS, EFFECT_FROM_FIXED, argValues, type EffectKind } from './types.js';
import {
  mayUseChannel, holdsCredentialGrant,
  toolCategoryGranted, toolCategoryLabels,
} from '../access/read.js';
import { heldGroupsClause } from './held-groups.js';
import { holdsDojoInspect, DOJO_INSPECT_REFUSAL } from '../../inspect/grant.js';
import type { ToolGate } from './gates.js';
import { callerPaths } from '../effects/scopes.js';
import { resolveProcessCwd } from './process-run.js';
import { getDb } from '../../db/connection.js';
import { currentAddress, describeAddressee } from '../v2/turn-address.js';
import { NOTHING_RAN } from '../engine-lines.js';
import { turnContext } from '../turn-context.js';
import { askerOf } from '../../work/done/asker.js';

/** Who holds reset_session (the main agent and the Healer): read by this gate and by the tool surface's strip. */
export const holdsResetSession = (agentId: string): boolean => isPrimaryAgent(agentId) || isHealerAgent(agentId);

/** The Healer's two routine repairs, made without the owner: end a helper, and switch an agent's model. */
export const HEALER_REPAIR_TOOLS: ReadonlySet<string> = new Set(['kill_agent', 'update_agent']);
type AgentRef = { id: string; createdBy: string | null; label: string } | null;
const ownerMade = (target: AgentRef): boolean => ['dashboard', 'user', 'system'].includes(target?.createdBy ?? '');
/** By itself the Healer repairs only a helper an agent made (and never ends one kept for good, which carries standing work). */
const healerMayRepair = (target: AgentRef): boolean => !!target && !ownerMade(target) && !isPrimaryAgent(target.id) && !isSystemServiceAgent(target.id);
const keptForGood = (id: string): boolean => !!getDb().prepare("SELECT 1 FROM agents WHERE id = ? AND (CASE WHEN json_valid(config) THEN json_extract(config, '$.persist') END) = 1").get(id);
const isHealerModelSwitch = ({ agentId, name, args, resolveRef }: GateContext): boolean => isHealerAgent(agentId)
  && name === 'update_agent' && args.model_id !== undefined && ['name', 'system_prompt', 'permissions', 'tools', 'grants'].every((k) => args[k] === undefined)
  && healerMayRepair(resolveRef('agent', String(args.agent_id ?? '')));
/** The Dojo itself: the main agent and the service agents it runs on. */
const isTheDojo = (id: string): boolean => isPrimaryAgent(id) || isSystemServiceAgent(id);
/** Does this call change the Dojo itself? `tunnel` status only looks; changing a plain helper is the main agent's own work. */
const controlsTheDojo = ({ name, args, resolveRef }: GateContext): boolean => name === 'tunnel' ? args.action !== 'status'
  : name !== 'update_agent' || isTheDojo(resolveRef('agent', String(args.agent_id ?? ''))?.id ?? '');
/** A phone call or an SMS never unlocks the Dojo controls, even when it shows the owner's number (a shown number can be forged). */
const askedByCallOrText = (channel: string | null): boolean => channel === 'phone' || channel === 'sms';

/** What a gate answered, plus enough to audit and render it. */
export interface GateOutcome {
  readonly gate: ToolGate;
  readonly verdict: Verdict;
  /** The resource the gate looked at, for the audit row. Null for identity gates. */
  readonly resource: string | null;
  /** Ladder-row-specific `errorCode`; the outcome classifier reads it, so the
   *  mix of codes and bare refusals must not be flattened or rows re-classify. */
  readonly errorCode: 'PERMISSION_DENIED' | null;
  /** The action name the ladder's `auditLog` used where it differs (one row audits `spawn`); empty: not audited. */
  readonly auditAs: string;
}

export interface GateContext {
  readonly agentId: string;
  readonly name: string;
  readonly args: Record<string, unknown>;
  /** `kill_agent` / `delete_group` ref resolution, injected so this module does
   *  not have to import `agent/tools.ts` and close a cycle. */
  readonly resolveRef: (entity: 'agent' | 'group', ref: string) => AgentRef;
}

const allowed: Verdict = { allowed: true, rule: 'gate-not-applicable' };

function skip(gate: ToolGate): GateOutcome {
  return { gate, verdict: allowed, resource: null, errorCode: null, auditAs: '' };
}

/** Resource source for a declared effect: `args.<dotted>` walks the argument
 *  object, `fixed:<host>` is a constant; `derived:*` cannot resolve before the
 *  handler runs, so it is never a gate. */
function declaredFrom(name: string, kind: EffectKind): string | null {
  const effect = effectsFor(name)?.find((e) => e.kind === kind);
  return effect?.from ?? null;
}

export async function evaluateGate(gate: ToolGate, ctx: GateContext): Promise<GateOutcome> {
  const { agentId, name, args } = ctx;

  switch (gate.kind) {
    // Every path the caller names is asked; a read that leaves the Mac is asked on the share surface.
    case 'fs': {
      for (const [resolved, effect] of gate.effects.flatMap((e) => callerPaths(e, args).map((r) => [r, e] as const))) {
        // Present but not a string: refused, never coerced.
        if (!resolved.ok) return { gate, verdict: deny('arg-not-a-string', resolved.reason), resource: null, errorCode: 'PERMISSION_DENIED', auditAs: name };
        const verdict = authorizeFs(grantFor(agentId), gate.effect, resolved.value, effect.leaves ? 'share' : effect.names ? 'list' : 'tool', name);
        if (!verdict.allowed) return { gate, verdict, resource: resolved.value.lexical, errorCode: 'PERMISSION_DENIED', auditAs: name };
      }
      return skip(gate);
    }

    // Both exec doors share ONE seam: `authorizeExecShapedCall`, the same call
    // `destructive-gate.ts` uses. Absent arg skips; malformed arg is refused.
    case 'proc':
    case 'shell': {
      const from = declaredFrom(name, gate.kind);
      if (!from || !from.startsWith(EFFECT_FROM_ARGS)) return skip(gate);
      const [raw] = argValues(args, from);
      if (raw === undefined || raw === null) return skip(gate);
      const verdict = authorizeExecShapedCall(grantFor(agentId), gate.kind, raw, resolveProcessCwd(args.cwd).cwd);
      return {
        gate,
        verdict,
        resource: Array.isArray(raw) ? raw.join(' ') : String(raw),
        errorCode: 'PERMISSION_DENIED',
        auditAs: name,
      };
    }

    // The applescript row: the SCRIPT itself is what gets authorized.
    case 'applescript': {
      const from = declaredFrom(name, 'applescript');
      if (!from || !from.startsWith(EFFECT_FROM_ARGS)) return skip(gate);
      const [raw] = argValues(args, from);
      const resolved = resolveCommandArg(raw);
      if (!resolved.ok) {
        if (resolved.code === 'not_present') return skip(gate);
        return { gate, verdict: deny('arg-not-a-string', resolved.reason), resource: null, errorCode: 'PERMISSION_DENIED', auditAs: name };
      }
      return {
        gate,
        verdict: authorizeAppleScript(grantFor(agentId), resolved.value),
        resource: resolved.value.trimmed.slice(0, 200),
        errorCode: 'PERMISSION_DENIED',
        auditAs: name,
      };
    }

    case 'net': {
      // A sub-agent-only net gate: the primary agent browses freely.
      if (gate.subAgentsOnly && isPrimaryAgent(agentId)) return skip(gate);
      const declared = (effectsFor(name) ?? []).filter((e) => e.kind === 'net').map((e) => e.from);
      const [from] = declared;
      if (from?.startsWith(EFFECT_FROM_FIXED)) {
        // `web_search` has NO url argument and reaches one fixed host: easy to lose.
        const host = from.slice(EFFECT_FROM_FIXED.length);
        return {
          gate,
          verdict: await authorizeNet(grantFor(agentId), resolveFixedHost(host)),
          resource: host,
          errorCode: 'PERMISSION_DENIED',
          auditAs: name,
        };
      }
      // Every address the caller names is asked, in order; the first refusal is the verdict.
      for (const raw of declared.filter((f) => f.startsWith(EFFECT_FROM_ARGS)).flatMap((f) => argValues(args, f))) {
        const resolved = resolveUrlArg(raw);
        if (!resolved.ok) {
          if (resolved.code === 'not_present') continue;
          // An unparseable url is not a permission refusal: bare `isError`, no audit row.
          return { gate, verdict: deny('invalid-url', resolved.reason, `Invalid URL: ${String(raw)}`), resource: null, errorCode: null, auditAs: '' };
        }
        const verdict = await authorizeNet(grantFor(agentId), resolved.value);
        if (!verdict.allowed) return { gate, verdict, resource: resolved.value.href, errorCode: 'PERMISSION_DENIED', auditAs: name };
      }
      return skip(gate);
    }

    case 'spawn':
      // The ladder audited this one as `spawn`, not `spawn_agent`.
      return { gate, verdict: authorizeSpawn(grantFor(agentId)), resource: null, errorCode: 'PERMISSION_DENIED', auditAs: 'spawn' };

    case 'primary_only':
      return isPrimaryAgent(agentId) || isHealerModelSwitch(ctx)
        ? skip(gate)
        : {
            gate,
            verdict: deny(`primary-only:${name}`, `${name} is restricted to the primary agent only`, gate.message),
            resource: null,
            // Keep per-row: row 9 refuses with no code, rows 7 and 13 with PERMISSION_DENIED.
            errorCode: gate.row === '9' ? null : 'PERMISSION_DENIED',
            auditAs: name,
          };

    // Only the owner's own words change the Dojo itself: the turn's address decides, and on an engine turn who asked for the work it serves.
    case 'owner_turn': {
      const addr = currentAddress(agentId);
      // A call or a text is not the owner's own words for the Dojo itself, even when it shows his number.
      const byCallOrText = addr?.kind === 'person' && addr.isOwner && askedByCallOrText(addr.inboundChannel);
      if (!controlsTheDojo(ctx) || !addr || (addr.kind === 'person' && addr.isOwner && !byCallOrText)) return skip(gate);
      const served = addr.kind === 'engine' ? turnContext(agentId)?.servedWork?.taskId : null;
      const asker = served ? askerOf(served) : null;
      // Work he asked for by call or text does not unlock the Dojo later: a delay must not unlock what the call or text could not.
      const askerByCallOrText = asker?.kind === 'person' && asker.owner && askedByCallOrText(asker.channel);
      if (addr.kind === 'engine' && (!asker || (asker.kind === 'person' && asker.owner && !askerByCallOrText))) return skip(gate);
      const whom = addr.kind === 'engine' ? (askerByCallOrText
        ? 'serves work he asked for by a phone call or a text, which never changes the Dojo itself even from his number: he changes it from the dashboard'
        : 'runs work someone else asked for, not him')
        : byCallOrText ? 'was a phone call or a text, which never changes the Dojo itself even from his number: he changes it from the dashboard'
        : `answers ${describeAddressee(addr)}, not him`;
      return {
        gate, verdict: deny('owner-turn', `${name} changes the Dojo itself and this turn does not answer the owner`,
          `${NOTHING_RAN} Only the owner's own words change the Dojo itself (updates, channels, models, voices, his In/Out, the tunnel, the spending limit), and this turn ${whom}. Nothing was changed. If the owner wants it, he asks you himself; you may tell him it was asked for.`),
        resource: null, errorCode: 'PERMISSION_DENIED', auditAs: name,
      };
    }

    // The channel row asks `mayUseChannel`, not `isPrimaryAgent`: the refused
    // set is the same (the primary holds it) but the owner can now change it.
    case 'channel':
      return mayUseChannel(agentId, gate.channel)
        ? skip(gate)
        : {
            gate,
            verdict: deny(`channel:${gate.channel}`, `${name} is restricted to the primary agent only`, gate.message),
            resource: gate.channel,
            errorCode: 'PERMISSION_DENIED',
            auditAs: name,
          };

    // The credential row asks ONE question, a single grant switch. `gate.service`
    // survives as the AUDIT resource: the message lost detail on purpose, the
    // ledger row did not.
    case 'credential':
      return holdsCredentialGrant(agentId) ? skip(gate) : {
        gate,
        verdict: deny(
          'credential-not-granted',
          'this agent has no access to stored credentials',
          'Permission denied: this agent does not have access to stored credentials. The request was not performed. Ask the primary agent to grant it if this needs to happen.',
        ),
        resource: gate.service,
        errorCode: 'PERMISSION_DENIED',
        auditAs: name,
      };

    // The category row is the wall behind `surface.ts`'s advertised-list strip:
    // same predicate, asked not re-implemented. Any group passes, no group never
    // refuses; `toolCategoryGranted` owns both rules.
    case 'category': {
      if (toolCategoryGranted(agentId, name)) return skip(gate);
      const labels = toolCategoryLabels(name);
      const named = labels.length === 1 ? `"${labels[0]}"` : labels.map((l) => `"${l}"`).join(' or ');
      return {
        gate,
        verdict: deny(
          `category-not-granted:${labels[0]}`,
          `${name} is in the ${named} tool group, which is not in this agent's grants`,
          `Permission denied: ${name} is in the ${named} tool group, which is not in this agent's grants.`
            + ' The request was not performed. Ask the primary agent to grant that group if this needs to happen.'
            + heldGroupsClause(agentId),   // what this agent DOES hold, so the next call picks a held group
        ),
        resource: labels[0],
        errorCode: 'PERMISSION_DENIED',
        auditAs: name,
      };
    }

    case 'primary_or_healer':
      return holdsResetSession(agentId)
        ? skip(gate)
        : {
            gate,
            verdict: deny(
              'primary-or-healer:reset_session',
              'reset_session is restricted to the primary agent and the Healer',
              'Permission denied: reset_session is reserved for the primary agent and the platform Healer. The request was not performed.',
            ),
            resource: null,
            errorCode: null,
            auditAs: name,
          };

    case 'inspect_grant':
      return holdsDojoInspect(agentId) ? skip(gate) : {
        gate, verdict: deny('inspect-grant:dojo_inspect', 'dojo_inspect is held by the main agent, the Healer and agents whose grant names it', DOJO_INSPECT_REFUSAL),
        resource: null, errorCode: 'PERMISSION_DENIED', auditAs: name,
      };

    case 'pm_only_operation':
      return isPMAgent(agentId) || isPrimaryAgent(agentId)
        ? skip(gate)
        : {
            gate,
            verdict: deny(
              `pm-only:${gate.operation}`,
              `${gate.operation} is restricted to the PM agent and the main agent`,
              `Permission denied: only the PM agent and the main agent can call ${gate.operation}. If you think the engine or PM got it wrong, tell the PM why with send_to_agent(agent="${getPMAgentId()}", ...) instead.`,
            ),
            resource: null,
            errorCode: 'PERMISSION_DENIED',
            auditAs: name,
          };

    case 'creator_only': {
      const target = ctx.resolveRef(gate.entity, gate.ref);
      const byUser = ownerMade(target);
      // An unresolved ref falls through to the handler's own friendlier not-found error; the main agent may end any.
      if (!target || target.createdBy === agentId || isPrimaryAgent(agentId) || (gate.entity === 'agent' && isHealerAgent(agentId) && healerMayRepair(target) && !keptForGood(target.id))) return skip(gate);
      const noun = gate.entity === 'agent' ? 'sub-agents you created' : 'squads you created';
      const verb = gate.entity === 'agent' ? 'kill' : 'delete';
      return {
        gate,
        verdict: deny(
          `creator-only:${gate.entity}`,
          `not the creator (created_by=${target.createdBy})`,
          `You can only ${gate.entity === 'agent' ? 'dismiss' : 'delete'} ${noun}. "${target.label}" was created by ${byUser ? 'the user' : 'a different agent'}, so it is not yours to ${verb}. ${byUser ? 'The user dismisses it from the dashboard.' : 'Ask its creator, or the user can dismiss it from the dashboard.'}`,
        ),
        resource: target.id,
        errorCode: null,
        auditAs: name,
      };
    }

    case 'system_control':
      return {
        gate,
        verdict: authorizeSystemControl(grantFor(agentId), gate.category, name),
        resource: gate.category,
        errorCode: 'PERMISSION_DENIED',
        auditAs: name,
      };
  }
}

// ════════════════════════════════════════════════════════════════════════════
// Every refusal the brokers compute is APPLIED, to every agent; nothing is
// recorded-but-not-applied. That is structural: the executor has one refusal
// path and it asks no identity; `tools/__tests__/ladder-rows` pins that shape.
// ════════════════════════════════════════════════════════════════════════════
