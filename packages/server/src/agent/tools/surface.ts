// THE ADVERTISED SURFACE: which tools an agent is TOLD about (getFilteredTools); the strip is advice:
// the floor model can emit a denied name from free text, so the executor re-checks. Both read ONE
// parser (agent/access/tools-policy.ts), two would drift; no cat/ module may import agent/tools/index.ts.

import type { ToolDefinition } from './types.js';
import { getDb } from '../../db/connection.js';
import { getAgentPermissions } from '../manifest.js';
import { evaluateMacControl, grantForManifest } from '../brokers/grants.js';
import { toolGrantsFor, toolCategoryGranted, alwaysHeld, mayUsePlaud, holdsCredentialGrant, widestIntegrationLevel, mayUseChannel } from '../access/read.js';
import { channelForTool } from '../access/channels.js';
import { accountKindForTool, levelAllows, serviceOfTool } from '../access/workspace.js';
import { PRIMARY_ONLY_TOOLS, SYSTEM_CONTROL_GRANTS } from './gates.js';
import { macWithheld } from '../mac/contract.js';
import { agentCanSelfComplete } from './util.js';
import { holdsDojoInspect, DOJO_INSPECT } from '../../inspect/grant.js';
import { toolDefinitions } from './definitions.js';
import { isPrimaryAgent, isPMAgent, isHealerAgent } from '../../config/platform.js';
import { holdsResetSession, HEALER_REPAIR_TOOLS } from './gate-eval.js';
import { getToolConfigGeneration } from '../tool-config-generation.js';
import { pdfToolDefinitions } from '../pdf-tools.js';
import { authorizeTechniqueMutation } from '../../techniques/tools.js';
import { googleReadToolDefinitions } from '../../google/tools-read.js';
import { googleWriteToolDefinitions } from '../../google/tools-write.js';
import { slidesToolDefinitions } from '../../google/tools-slides.js';
import { formsToolDefinitions } from '../../google/tools-forms.js';
import { getAgentGoogleAccessLevel, isAnyGoogleAccountConnected, isGoogleServiceEnabledForKind, getGoogleServiceFlagsForKind } from '../../google/auth.js';
import { listGoogleAccounts } from '../../google/accounts.js';
import { listMicrosoftAccounts } from '../../microsoft/accounts.js';
import { microsoftReadToolDefinitions } from '../../microsoft/tools-read.js';
import { microsoftWriteToolDefinitions } from '../../microsoft/tools-write.js';
import { officeCreateToolDefinitions, officeWordEditToolDefinitions, officeExcelEditToolDefinitions, officeEditToolDefinitions } from '../../microsoft/tools-office.js';
import { getAgentMicrosoftAccessLevel, isAnyMicrosoftAccountConnected, isMsServiceEnabledForKind, getMsServiceFlagsForKind } from '../../microsoft/auth.js';
import { plaudReadToolDefinitions } from '../../plaud/tools-read.js';
import { isPlaudConnected } from '../../plaud/auth.js';
import { credentialsToolDefinitions } from '../../credentials/tools.js';
import { EMAIL_SEARCH_TOOL } from '../../tools/unified-read.js';
import { getEffectiveAudioGenModel } from '../../services/audio-gen-model.js';
import { getModelVoiceCatalog, defaultVoiceCatalogFor, formatVoiceCatalog } from '../../services/voice-catalog.js';
import { RESULT_READ_TOOL } from '../../memory/tool-result-view.js';


// Filtered-tools memo: callModel asks once per tool-loop iteration, and each rebuild runs ~185
// synchronous account scans that cannot change mid-turn. Two cheap keys validate the entry: the global
// tool-config generation (bumped by every global surface write) and a per-agent fingerprint.
interface FilteredToolsCacheEntry {
  generation: number;
  fingerprint: string;
  tools: ToolDefinition[];
}
const filteredToolsCache = new Map<string, FilteredToolsCacheEntry>();
// Bound the map: a long-lived server spawns many ephemeral agents, and each would hold one entry
// forever. FIFO (Map keeps insertion order); an evicted agent just recomputes on its next call.
const FILTERED_TOOLS_CACHE_MAX = 512;

/** The door's own answer, asked of a plain save: the write tools are shown only to an agent it lets through. */
const mayWriteTechniques = (agentId: string, classification: string | null | undefined): boolean =>
  authorizeTechniqueMutation(agentId, classification ?? 'apprentice', 'save_technique') === null;

/** ONE SELECT of everything AGENT-SPECIFIC getFilteredTools consumes: manifest source, tools
 * policy/group/lifecycle columns and primary/PM identity; any change flips the memo's key. */
function computeAgentToolFingerprint(agentId: string): string {
  const primary = isPrimaryAgent(agentId) ? '1' : '0';
  const pm = isPMAgent(agentId) ? '1' : '0';
  const row = getDb()
    .prepare('SELECT permissions, spawn_depth, created_by, tools_policy, group_id, classification, task_id FROM agents WHERE id = ?')
    .get(agentId) as {
      permissions: string | null;
      spawn_depth: number | null;
      created_by: string | null;
      tools_policy: string | null;
      group_id: string | null;
      classification: string | null;
      task_id: string | null;
    } | undefined;
  if (!row) return `none\x00${primary}\x00${pm}`;
  return [
    primary,
    pm,
    row.permissions ?? '',
    row.spawn_depth ?? '',
    row.created_by ?? '',
    row.tools_policy ?? '',
    row.group_id ?? '',
    row.classification ?? '',
    mayWriteTechniques(agentId, row.classification),
    row.task_id ?? '',
    alwaysHeld(agentId).join(','),
  ].join('\x00');
}


export function getFilteredTools(agentId: string): ToolDefinition[] {
  const generation = getToolConfigGeneration();
  const fingerprint = computeAgentToolFingerprint(agentId);
  const cached = filteredToolsCache.get(agentId);
  if (cached && cached.generation === generation && cached.fingerprint === fingerprint) {
    return cached.tools;
  }
  const tools = computeFilteredTools(agentId);
  // Callers treat the list as read-only (audited); freeze outside production so a future
  // in-place mutation of the shared cached array trips loudly, not silently for every agent.
  if (process.env.NODE_ENV !== 'production') Object.freeze(tools);
  filteredToolsCache.delete(agentId); // re-insert at the tail so FIFO stays honest
  filteredToolsCache.set(agentId, { generation, fingerprint, tools });
  if (filteredToolsCache.size > FILTERED_TOOLS_CACHE_MAX) {
    const oldest = filteredToolsCache.keys().next().value;
    if (oldest !== undefined) filteredToolsCache.delete(oldest);
  }
  return tools;
}

// The advertised strip is only advice: the model can emit a denied name and reach executeToolInner,
// which re-checks this set. Mirrors the filtered-tools memo; the fingerprint holds tools_policy.
interface DenySetCacheEntry {
  generation: number;
  fingerprint: string;
  deny: Set<string>;
}
const agentDenySetCache = new Map<string, DenySetCacheEntry>();

export function getAgentDenySet(agentId: string): Set<string> {
  const generation = getToolConfigGeneration();
  const fingerprint = computeAgentToolFingerprint(agentId);
  const cached = agentDenySetCache.get(agentId);
  if (cached && cached.generation === generation && cached.fingerprint === fingerprint) {
    return cached.deny;
  }
  const deny = new Set(toolGrantsFor(agentId).deny);
  agentDenySetCache.delete(agentId); // re-insert at the tail so FIFO stays honest
  agentDenySetCache.set(agentId, { generation, fingerprint, deny });
  if (agentDenySetCache.size > FILTERED_TOOLS_CACHE_MAX) {
    const oldest = agentDenySetCache.keys().next().value;
    if (oldest !== undefined) agentDenySetCache.delete(oldest);
  }
  return deny;
}


function computeFilteredTools(agentId: string): ToolDefinition[] {
  const manifest = getAgentPermissions(agentId);

  const db = getDb();
  const agentRow = db.prepare('SELECT tools_policy, group_id, classification, task_id FROM agents WHERE id = ?').get(agentId) as { tools_policy: string; group_id: string | null; classification: string | null; task_id: string | null } | undefined;
  const toolsPolicy = toolGrantsFor(agentId);

  // Base toolkit: static `toolDefinitions` plus the PDF tools: no external auth, safe for every agent.
  let filtered = [...toolDefinitions, ...pdfToolDefinitions];

  if (toolsPolicy.allow.length > 0) {
    filtered = filtered.filter(t => toolsPolicy.allow.includes(t.name) || t.name === 'mac_control');   // its own test, by kind of act, is below
  }

  // 2b. Squad coordination stays auto-available to any agent with a group_id, even under a curated
  // allow list, so the squad criterion cannot regress; an explicit deny still wins (the last filter).
  if (agentRow?.group_id) {
    const present = new Set(filtered.map(t => t.name));
    for (const name of ['squad_share', 'squad_recall']) {
      if (present.has(name)) continue;
      const def = toolDefinitions.find(t => t.name === name);
      if (def) filtered.push(def);
    }
  }
  // Past the allow list: the pointer reader (it names the agent's OWN results) and what every agent holds (`alwaysHeld`).
  for (const name of [RESULT_READ_TOOL, ...alwaysHeld(agentId)]) {
    const def = toolDefinitions.find((t) => t.name === name);
    if (def && !filtered.includes(def)) filtered.push(def);
  }

  const hasFileRead = manifest.file_read === '*' || (Array.isArray(manifest.file_read) && manifest.file_read.length > 0);
  const hasFileWrite = manifest.file_write === '*' || (Array.isArray(manifest.file_write) && manifest.file_write.length > 0);
  const hasExec = manifest.exec_allow.length > 0;
  const hasShell = (manifest.shell_allow ?? manifest.exec_allow).length > 0; // absent, the shell follows exec_allow, as in brokers/grants.ts
  const hasNetwork = manifest.network_domains !== 'none';
  const sysControl = manifest.system_control ?? [];
  const hasWebBrowse = sysControl.includes('*') || sysControl.includes('web_browse');

  let removeTools: string[] = [];

  if (!hasFileRead) removeTools.push('file_read', 'file_list');
  if (!hasFileWrite) removeTools.push('file_write', 'file_append', 'file_patch');
  if (!hasExec) removeTools.push('exec');
  if (!hasShell) removeTools.push('shell');
  if (!hasNetwork) removeTools.push('web_search', 'web_fetch');
  const grant = grantForManifest(agentId, manifest);
  for (const [tool, categories] of Object.entries(SYSTEM_CONTROL_GRANTS)) {
    const opens = (c: string) => { const held = evaluateMacControl(grant, c, tool); return held.decided && held.allowed && !(tool === 'mac_control' && macWithheld(toolsPolicy, [c])); };
    if (!categories.some(opens)) removeTools.push(tool);
  }
  if (!hasWebBrowse) removeTools.push('web_browse');
  if (!manifest.can_spawn_agents) removeTools.push('spawn_agent', 'kill_agent', 'spawn_timeout_decision');

  // Only primary gets group, session and presence tools: PRIMARY_ONLY_TOOLS, the SAME constant that
  // executeToolInner enforces (update_agent is one of them); tunnel self-gate mutations; reset_session strips here only.
  if (!isPrimaryAgent(agentId)) removeTools.push(...PRIMARY_ONLY_TOOLS);
  if (!holdsResetSession(agentId)) removeTools.push('reset_session');
  if (!holdsDojoInspect(agentId)) removeTools.push(DOJO_INSPECT);   // the main agent, the Healer, and agents whose grant names it
  if (isHealerAgent(agentId)) removeTools = removeTools.filter((t) => !HEALER_REPAIR_TOOLS.has(t));

  // Technique write tools go to whoever may write (the main agent and the Trainer); everyone can use and list.
  if (!mayWriteTechniques(agentId, agentRow?.classification)) {
    removeTools.push('save_technique', 'publish_technique', 'update_technique', 'submit_technique_for_review', 'delete_technique', 'technique_set_placeholder', 'technique_finalize');
  }

  // complete_task ends the CALLING agent: a SPAWNED-agent lifecycle tool, so agents that must
  // not self-terminate never see it; the handler re-checks the same predicate as enforcement.
  const canSelfComplete = agentRow ? agentCanSelfComplete(agentId, agentRow) : false;
  if (!canSelfComplete) {
    removeTools.push('complete_task');
  }


  if (removeTools.length > 0) {
    filtered = filtered.filter(t => !removeTools.includes(t.name));
  }

  // Permission-aware descriptions carry the agent's real limits so it does not retry a blocked
  // command 20 times.
  if (hasExec && manifest.exec_allow[0] !== '*') {
    const allowedCmds = manifest.exec_allow.join(', ');
    // Only suggest complete_task(status="blocked") to agents that can actually self-complete.
    const blockedHint = canSelfComplete
      ? 'use send_to_agent to ask an agent with broader permissions, or call complete_task(status="blocked")'
      : 'use send_to_agent to ask an agent with broader permissions, or tell the person you are talking to you are blocked';
    filtered = filtered.map(t => {
      if (t.name !== 'exec') return t;
      return {
        ...t,
        description: `${t.description}\n\nYou can ONLY run these commands: ${allowedCmds}. Any other command will be blocked. If you need a command that's not in this list, ${blockedHint}.`,
      };
    });
  }

  if (hasFileRead && manifest.file_read !== '*' && Array.isArray(manifest.file_read)) {
    const allowedPaths = manifest.file_read.join(', ');
    filtered = filtered.map(t => {
      if (t.name !== 'file_read') return t;
      return {
        ...t,
        description: `${t.description}\n\nYou can only read from: ${allowedPaths}. Other paths will be blocked.`,
      };
    });
  }

  if (hasFileWrite && manifest.file_write !== '*' && Array.isArray(manifest.file_write)) {
    const allowedPaths = manifest.file_write.join(', ');
    filtered = filtered.map(t => {
      if (t.name !== 'file_write') return t;
      return {
        ...t,
        description: `${t.description}\n\nYou can only write to: ${allowedPaths}. Other paths will be blocked.`,
      };
    });
  }

  // Inject the configured model's real voice ids so the agent picks one instead of guessing.
  if (filtered.some(t => t.name === 'tts_create')) {
    try {
      const audioModel = getEffectiveAudioGenModel();
      const catalog = audioModel
        ? getModelVoiceCatalog(audioModel.modelId) ?? defaultVoiceCatalogFor(audioModel.apiModelId)
        : null;
      if (catalog && catalog.length > 0) {
        const list = formatVoiceCatalog(catalog);
        filtered = filtered.map(t => {
          if (t.name !== 'tts_create') return t;
          return {
            ...t,
            description: `${t.description}\n\nVOICES for the configured model, pass one of these ids in \`voice\`, picking the closest when the user asks for a specific sound (e.g. "a deep male voice" -> onyx): ${list}. The voice id only sets the base timbre. For character, accent, age, or emotion (gravelly, elderly, excited, pirate, etc.), keep a base voice id AND write the delivery style into the \`text\` as natural narration, the id alone cannot produce it. A voice id not in this list is rejected.`,
          };
        });
      }
    } catch { /* best-effort enrichment, fall back to the static description */ }
  }

  const isPrimary = isPrimaryAgent(agentId);
  const isPM = isPMAgent(agentId);

  const googleAccess = getAgentGoogleAccessLevel(agentId, isPrimary, isPM);
  // Service enabled on ANY connected account of the kind, not just the first row: a stricter test
  // hides tools behind live accounts; a looser one advertises tools whose calls die "Not authenticated".
  const agentKindConnected = isAnyGoogleAccountConnected('agent');
  const userKindConnected = isAnyGoogleAccountConnected('user');

  // Flags precomputed ONCE per kind (one accounts read), not a SELECT per tool; same fact door.
  const googleServiceFlags = {
    agent: getGoogleServiceFlagsForKind('agent'),
    user: getGoogleServiceFlagsForKind('user'),
  } as const;
  const googleLevels = {
    agent: widestIntegrationLevel(agentId, 'google', 'agent'),
    user: widestIntegrationLevel(agentId, 'google', 'user'),
  } as const;

  /** Kind connected, the kind's grant covers the tool (full for a write; the main agent holds all), and its service on. */
  function isToolEnabledByService(t: ToolDefinition): boolean {
    const kind = accountKindForTool(t.name);
    if (!(kind === 'user' ? userKindConnected : agentKindConnected)) return false;
    if (!isPrimary && !levelAllows(googleLevels[kind], t)) return false;
    const service = serviceOfTool('google', t.name);
    return service ? googleServiceFlags[kind][service as Parameters<typeof isGoogleServiceEnabledForKind>[1]] : true;
  }

  if (googleAccess !== 'none') {
    const allGoogleTools = [...googleReadToolDefinitions, ...googleWriteToolDefinitions, ...slidesToolDefinitions, ...formsToolDefinitions];
    filtered.push(...allGoogleTools.filter(isToolEnabledByService));
  }

  const msAccess = getAgentMicrosoftAccessLevel(agentId, isPrimary, isPM);
  const agentSlotMsConnected = isAnyMicrosoftAccountConnected('agent');
  const userSlotMsConnected = isAnyMicrosoftAccountConnected('user');

  // MS flags once per kind (one accounts read), not a SELECT per tool; same fact door.
  const msServiceFlags = {
    agent: getMsServiceFlagsForKind('agent'),
    user: getMsServiceFlagsForKind('user'),
  } as const;
  const msLevels = {
    agent: widestIntegrationLevel(agentId, 'microsoft', 'agent'),
    user: widestIntegrationLevel(agentId, 'microsoft', 'user'),
  } as const;

  /** Like the Google gate, multi-account: some connected account of the kind with the service enabled. */
  function isMsToolEnabledByService(t: ToolDefinition): boolean {
    const kind = accountKindForTool(t.name);
    if (!(kind === 'user' ? userSlotMsConnected : agentSlotMsConnected)) return false;
    if (!isPrimary && !levelAllows(msLevels[kind], t)) return false;
    const service = serviceOfTool('microsoft', t.name);
    return service ? msServiceFlags[kind][service as Parameters<typeof isMsServiceEnabledForKind>[1]] : true;
  }

  if (msAccess !== 'none') {
    filtered.push(...[...microsoftReadToolDefinitions, ...microsoftWriteToolDefinitions].filter(isMsToolEnabledByService));
  }

  // Unified cross-mailbox read: any readable slot with a MAIL-capable account; no user_ twin or param.
  const googleMailCapable = googleAccess !== 'none'
    && ((agentKindConnected && googleServiceFlags.agent.gmail) || (userKindConnected && googleServiceFlags.user.gmail));
  const msMailCapable = msAccess !== 'none'
    && ((agentSlotMsConnected && msServiceFlags.agent.outlook) || (userSlotMsConnected && msServiceFlags.user.outlook));
  if (googleMailCapable || msMailCapable) {
    filtered.push(EMAIL_SEARCH_TOOL);
  }

  // The merged `calendar_agenda` lives in googleReadToolDefinitions so the user_ generator finds it,
  // but it spans every provider: surface it when ANY calendar exists and the Google pass skipped it.
  const calendarCapable =
    (googleAccess !== 'none' && ((agentKindConnected && googleServiceFlags.agent.calendar) || (userKindConnected && googleServiceFlags.user.calendar)))
    || (msAccess !== 'none' && ((agentSlotMsConnected && msServiceFlags.agent.calendar) || (userSlotMsConnected && msServiceFlags.user.calendar)));
  if (calendarCapable && !filtered.some(t => t.name === 'calendar_agenda')) {
    const mergedAgenda = googleReadToolDefinitions.find(t => t.name === 'calendar_agenda');
    if (mergedAgenda) filtered.push(mergedAgenda);
  }

  // Office CREATE + LOCAL Word/Excel edit tools write under the agent's uploads dir (npm only, like
  // pdf_create), so a local-only box edits what it makes; slide ops need Graph: 'full' only.
  filtered.push(...officeCreateToolDefinitions);
  filtered.push(...officeWordEditToolDefinitions);
  filtered.push(...officeExcelEditToolDefinitions);
  if (msAccess === 'full') {
    filtered.push(...officeEditToolDefinitions);
  }

  // Plaud is read-only, one account per install, no service toggles: connected AND (the main agent or
  // the agent's plaud grant). Without it the PM is offered a full Plaud set it cannot use.
  if (isPlaudConnected() && (isPrimary || mayUsePlaud(agentId))) {
    filtered.push(...plaudReadToolDefinitions);
  }

  // The credentials vault (third-party API keys, encrypted at rest) is gated by the agent's
  // credential grant: nothing granted, no vault advertised; a subset keeps the tools, refused per service.
  if (holdsCredentialGrant(agentId)) {
    filtered.push(...credentialsToolDefinitions);
  }

  // [Routes to <email>, <slot> <provider>] prefixes name the exact account; no-slot tools skip it.
  // Emails are read HERE, not at module load, so a reconnect shows up on the next turn, no restart. Each is
  // the first CONNECTED account of its kind, the one a read with no account named goes to.
  const connectedEmail = (accounts: Array<{ connected: boolean; email: string | null }>): string | null =>
    accounts.find(a => a.connected)?.email ?? null;
  const agentGoogleEmail = agentKindConnected ? connectedEmail(listGoogleAccounts('agent')) : null;
  const userGoogleEmail = userKindConnected ? connectedEmail(listGoogleAccounts('user')) : null;
  const agentMsEmail = agentSlotMsConnected ? connectedEmail(listMicrosoftAccounts('agent')) : null;
  const userMsEmail = userSlotMsConnected ? connectedEmail(listMicrosoftAccounts('user')) : null;

  const googleToolNames = new Set([
    ...googleReadToolDefinitions.map(t => t.name),
    ...googleWriteToolDefinitions.map(t => t.name),
    ...slidesToolDefinitions.map(t => t.name),
    ...formsToolDefinitions.map(t => t.name),
  ]);
  const microsoftToolNames = new Set([
    ...microsoftReadToolDefinitions.map(t => t.name),
    ...microsoftWriteToolDefinitions.map(t => t.name),
  ]);

  // The deny list reads the whole surface, built-in and appended alike.
  filtered = filtered.filter(t => !toolsPolicy.deny.includes(t.name));

  // Deliberately after every append: it reads the surface every strip and append above produced and
  // keeps only categories the agent's grants name; a tool in no category is never refused (read.ts).
  filtered = filtered.filter(t => t.name === DOJO_INSPECT || toolCategoryGranted(agentId, t.name));   // dojo_inspect: its grant is its own (strip above)

  // Strip advertised channel tools whose channel grant the agent lacks: nothing executable is removed
  // (the doors already refuse); it stops the prompt and the guidance claiming an unbought capability.
  filtered = filtered.filter(t => {
    const channel = channelForTool(t.name);
    return channel === null || mayUseChannel(agentId, channel);
  });

  const annotated = filtered.map(t => {
    // calendar_agenda is the merged cross-account view, so it skips the misleading [Routes to] prefix.
    if (t.name === 'calendar_agenda') return t;
    const isUserSlot = t.name.startsWith('user_');
    let routesTo: string | null = null;
    let label: string = '';
    if (googleToolNames.has(t.name)) {
      routesTo = isUserSlot ? userGoogleEmail : agentGoogleEmail;
      label = isUserSlot ? "user's Google" : "agent's Google";
    } else if (microsoftToolNames.has(t.name)) {
      routesTo = isUserSlot ? userMsEmail : agentMsEmail;
      label = isUserSlot ? "user's Microsoft" : "agent's Microsoft";
    }
    if (!routesTo) return t;
    return {
      ...t,
      description: `[Routes to ${routesTo}, ${label} account] ${t.description}`,
    };
  });

  return annotated;
}
