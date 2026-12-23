import { useCallback, useMemo, useState } from 'react';
import type { AccessGrants, AgentDetail, IntegrationLevel } from '@dojo/shared';
import { ACCESS_CHANNELS } from '@dojo/shared';
import * as api from '../lib/api';
import type { AccessCatalog } from '../lib/api';
import { useToast } from '../hooks/useToast';
import { TechniqueSelector } from './TechniqueSelector';
import { useGuardedLoad } from '../lib/load-guard';
import { usePanelCollapse } from '../hooks/usePanelCollapse';
import { splitLabel } from './AccessControls';
import { KnowsManifestItem, ManageManifestItems, ReachManifestItems } from './AccessManifest';
import { AccessTryCall } from './AccessTryCall';
import {
  accountLevel, categoryChecked, clone, credentialsGranted, grantsPatch, hasMaster, inertChannels,
  isDirty, mailWriteWithoutSend, masterOn, setAccountLevel, setCategory, setChannelTier, setCredentials, setKindLevel,
  setMaster, setPlaud, setTechnique, setTechniqueAccess, setToolMode, techniqueAccessOn,
  techniqueChecked, toolMode, type AccountRow, type Provider, type ToolMode,
} from '../lib/access-edits';
import { useContentChange } from '../lib/use-content-change';
import { CHANNEL_LABEL, accessDigest, knowsSummary, reachSummary, talkSummary, toolsSummary } from '../lib/access-summary';
import {
  buildLegacyAccess, legacyDirty, legacyReachSummary, manageSummary, readLegacyAccess, type LegacyAccess,
} from '../lib/manifest-edits';
import { Button, Check, Choice, Note, Row, Select, SwitchRow } from './ui';

// The one place the owner sets what an agent may do: a collapsed digest, then five folded questions.
// It computes nothing: every control is a field one save sends to the validated resolver.

const LEVELS: Array<{ value: IntegrationLevel; label: string }> = [
  { value: 'none', label: 'No access' },
  { value: 'read', label: 'Read' },
  { value: 'full', label: 'Read & write' },
];

const PROVIDER_LABEL: Record<Provider, string> = { google: 'Google', microsoft: 'Microsoft' };

/** An account row's plain name: whose account it is, and which one. */
const accountName = (provider: Provider, row: { kind: 'agent' | 'user'; email: string | null; id: string }): string =>
  `${row.kind === 'user' ? 'Your' : 'The dojo’s'} ${PROVIDER_LABEL[provider]} account (${row.email ?? row.id})`;

export const AccessPanel = ({ agent, onUpdated, manifestEditable, manifestNote }: {
  agent: AgentDetail;
  onUpdated: () => void;
  /** False for the platform's own agents, whose file/command/system settings the
   *  dojo sets. The PARENT decides this: the panel never reads a rank. */
  manifestEditable: boolean;
  manifestNote: string;
}) => {
  const toast = useToast();
  const stored = agent.effectiveGrants ?? null;
  const [draft, setDraft] = useState<AccessGrants | null>(stored ? clone(stored) : null);
  const [saving, setSaving] = useState(false);

  // The legacy half, read once into one shape: `storedLegacy` arrived, `legacy` is the draft.
  const storedLegacy = useMemo(
    () => readLegacyAccess(
      agent.permissions,
      agent.toolsPolicy ?? undefined,
      (agent.config as Record<string, unknown>)?.shareUserProfile === true,
      agent.effectiveGrants ?? null,
    ),
    [agent.permissions, agent.toolsPolicy, agent.config, agent.effectiveGrants],
  );
  const [legacy, setLegacy] = useState<LegacyAccess>(storedLegacy);
  useContentChange(storedLegacy, setLegacy);

  // The dashboard's one collapse idiom, with the default the owner wants: the card AND every
  // row inside it open folded. The key is per-panel rather than per-agent: "I keep this shut"
  // is a fact about the owner, not about the agent.
  const { isCollapsed, toggle } = usePanelCollapse('agent.access.collapse', true);
  const collapsed = isCollapsed('access');
  useContentChange(agent.effectiveGrants ?? null, (next) => setDraft(next ? clone(next) : null));

  // Each read goes through the shared load guard (lib/load-guard.ts): a failed read is "could not
  // load", never "empty", and the controls that depend on it are not offered.
  const catalogLoad = useGuardedLoad<AccessCatalog>('catalog', () => api.getAccessCatalog());
  const accountsOf = (path: string) => async (): Promise<{ ok: true; data: AccountRow[] } | { ok: false; error: string }> => {
    const r = await api.request<{ accounts: AccountRow[] }>(path);
    return r.ok ? { ok: true, data: (r.data.accounts ?? []).filter((a) => a.connected) } : r;
  };
  const googleLoad = useGuardedLoad<AccountRow[]>('google', accountsOf('/google/status'));
  const microsoftLoad = useGuardedLoad<AccountRow[]>('microsoft', accountsOf('/microsoft/status'));
  const catalog = catalogLoad.data;
  const google = googleLoad.data ?? [];
  const microsoft = microsoftLoad.data ?? [];

  const labels = useMemo(() => (catalog?.categories ?? []).map((c) => c.label), [catalog]);
  const techniqueCatalog = useMemo(() => catalog?.techniques ?? [], [catalog]);
  const techniqueIds = useMemo(() => techniqueCatalog.map((t) => t.id), [techniqueCatalog]);
  const grantedTechniqueIds = useMemo(
    () => (draft ? techniqueIds.filter((id) => techniqueChecked(draft, id)) : []),
    [draft, techniqueIds],
  );
  const edit = useCallback((next: AccessGrants) => setDraft(next), []);

  // ONE SAVE, ONE PUT. The grants half rides the validated `grants` body; the folded half
  // rides the same `permissions` / `toolsPolicy` / `config` fields its own door reads. Each
  // is sent ONLY if it moved, so a save that touches one half never rewrites the other and
  // never writes an audit row for it.
  const save = async () => {
    if (!stored || !draft) return;
    const patch = grantsPatch(stored, draft);
    const legacyMoved = manifestEditable && legacyDirty(storedLegacy, legacy);
    if (Object.keys(patch).length === 0 && !legacyMoved) return;
    const body: Record<string, unknown> = {};
    if (Object.keys(patch).length > 0) body.grants = patch;
    if (legacyMoved) {
      const built = buildLegacyAccess(legacy);
      body.basePermissions = (agent.permissions ?? {}) as unknown as Record<string, unknown>;   // the server refuses these whole-object writes if the stored value moved since
      body.baseToolsPolicy = (agent.toolsPolicy ?? {}) as { allow: string[]; deny: string[] };
      body.permissions = built.permissions;
      body.toolsPolicy = built.toolsPolicy;
      body.config = { shareUserProfile: built.shareUserProfile };
    }
    setSaving(true);
    const result = await api.updateAgentConfig(agent.id, body);
    setSaving(false);
    if (result.ok) { toast.success('Access saved'); onUpdated(); }
    else { toast.error(result.error || 'Could not save access.'); }
  };

  const dirty = stored && draft ? isDirty(stored, draft) || (manifestEditable && legacyDirty(storedLegacy, legacy)) : false;
  const loaded = stored && draft;
  const card = {
    name: 'Access',
    help: !loaded
      ? 'Loading this agent’s access…'
      : collapsed
        ? `${accessDigest(stored, { runsPrograms: storedLegacy.execOn })}${dirty ? ' · unsaved changes' : ''}`
        : `${agent.name} may use only what is turned on here. Changes apply when you press Save.`,
    open: !collapsed,
    onToggle: () => toggle('access'),
  };

  if (collapsed || !loaded) return <div className="card max-w-4xl"><Row {...card} /></div>;

  const master = hasMaster(draft);
  const on = masterOn(draft);
  const mode = toolMode(draft);
  const inert = inertChannels(draft, catalog?.channelGroups ?? {});
  const reach = legacyReachSummary(legacy);
  const row = (key: string) => ({ open: !isCollapsed(key), onToggle: () => toggle(key) });

  const accountRows = (provider: Provider, rows: AccountRow[], load: { status: string; reload: () => void }) => (
    load.status === 'failed'
      ? [(
        <div className="t-desc mt-1.5" key="failed">
          Could not load your connected {PROVIDER_LABEL[provider]} accounts, so their access can&apos;t be changed right now.{' '}
          <Button small onClick={load.reload}>Retry</Button>
        </div>
      )]
      : load.status === 'loading'
        ? [<div className="t-desc mt-1.5" key="loading">Loading your {PROVIDER_LABEL[provider]} accounts…</div>]
        : rows.length > 0
      ? rows.map((r) => {
        const level = accountLevel(draft, provider, r);
        return (
          <SwitchRow
            key={r.id}
            name={accountName(provider, r)}
            help={level === 'none' ? 'Not granted.' : undefined}
            on={level !== 'none'}
            onChange={(v) => edit(setAccountLevel(draft, provider, r, v ? 'read' : 'none', rows))}
          >
            {level !== 'none' && (
              <Choice
                label="How much of it"
                value={level}
                options={LEVELS.filter((l) => l.value !== 'none').map((l) => ({ v: l.value, l: l.label }))}
                onChange={(v) => edit(setAccountLevel(draft, provider, r, v, rows))}
              />
            )}
          </SwitchRow>
        );
      })
      : (['agent', 'user'] as const).map((kind) => (
        <Row
          key={kind}
          name={`${kind === 'user' ? 'Your' : 'The dojo’s'} ${PROVIDER_LABEL[provider]} account`}
          help="Nothing is connected yet. This applies once one is."
          control={(
            <Select aria-label={`${PROVIDER_LABEL[provider]} ${kind === 'user' ? 'your' : 'dojo'} account access`} value={draft.integrations[provider][kind]} onChange={(e) => edit(setKindLevel(draft, provider, kind, e.target.value as IntegrationLevel))}>
              {LEVELS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
            </Select>
          )}
        />
      ))
  );

  return (
    <div className="card max-w-4xl">
      <Row {...card}>

      {/* ── Presets ── */}
      <div className="flex flex-wrap gap-2">
        {(catalog?.presets ?? []).map((p) => (
          <Button small tip={p.description} key={p.id} onClick={() => edit({ ...clone(p.grants), channels: master ? clone(p.grants).channels : draft.channels })}>
            {p.label}
          </Button>
        ))}
      </div>
      <div className="t-desc mt-1.5">A profile fills the boxes. Press Save to keep it.</div>

      {/* ── 1 ── */}
      <Row name="What it can do" help={toolsSummary(draft)} {...row('do')}>
        <Choice<ToolMode>
          label="How many tools"
          value={mode}
          options={[{ v: 'full', l: 'Full tool access' }, { v: 'individual', l: 'Individual tool access' }]}
          onChange={(v) => { if (catalog) edit(setToolMode(draft, v, labels)); }}
        />
        {catalogLoad.status === 'failed' && (
          <div className="t-desc mt-1.5">
            Could not load the tool list, so tool groups can&apos;t be changed right now.{' '}
            <Button small onClick={catalogLoad.reload}>Retry</Button>
          </div>
        )}
        <div className="t-desc mt-1.5">
          {mode === 'full'
            ? 'Every tool group, including new ones.'
            : 'Only the ticked groups.'}
        </div>
        {toolMode(draft) === 'individual' && (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(232px,1fr))] gap-x-4">
            {(catalog?.categories ?? []).map((cat) => {
              const { name, hint } = splitLabel(cat.label);
              return (
                <Check
                  key={cat.label}
                  label={name}
                  hint={hint ?? `${cat.tools} tool${cat.tools === 1 ? '' : 's'}`}
                  checked={categoryChecked(draft, cat.label)}
                  onChange={(v) => edit(setCategory(draft, cat.label, v, labels))}
                />
              );
            })}
          </div>
        )}
      </Row>

      {/* ── 2 ── */}
      <Row name="What it can reach" help={reachSummary(draft, reach)} {...row('reach')}>
        <SwitchRow
          name="Plaud recordings"
          help="Transcripts and summaries from your voice recorder."
          on={draft.integrations.plaud}
          onChange={(v) => edit(setPlaud(draft, v))}
        />
        {accountRows('google', google, googleLoad)}
        {accountRows('microsoft', microsoft, microsoftLoad)}
        {mailWriteWithoutSend(draft).map((w) => (
          <Note kind="warn" key={w.provider} className="mb-3">
            {PROVIDER_LABEL[w.provider]} is read &amp; write, but this agent cannot send its mail. It can leave
            drafts for you to send. To let it send, turn on {w.missing === 'master' ? '“Can talk to people” → Email' : 'Email under “Can talk to people”'} below.
          </Note>
        ))}
        <ReachManifestItems state={legacy} onChange={setLegacy} editable={manifestEditable} note={manifestNote} />
        <SwitchRow
          name="Use stored keys & logins"
          help="Read, add, change and delete anything in your key store. It can also run sudo with your saved Mac password."
          risk
          on={credentialsGranted(draft)}
          onChange={(v) => edit(setCredentials(draft, v))}
        />
      </Row>

      {/* ── 3 ── */}
      <Row name="Who it can talk to" help={talkSummary(draft)} {...row('talk')}>
        {master ? (
          <>
            <SwitchRow name="Can talk to people" on={on} onChange={(v) => edit(setMaster(draft, v))} />
            {on && (
              <div className="pl-4 border-l border-hair">
                {ACCESS_CHANNELS.map((channel) => (
                  <SwitchRow
                    key={channel}
                    name={CHANNEL_LABEL[channel]}
                    on={draft.channels[channel] !== 'none'}
                    onChange={(v) => edit(setChannelTier(draft, channel, v ? 'owner' : 'none'))}
                  >
                    {draft.channels[channel] !== 'none' && (
                      <Choice<'owner' | 'all'>
                        label={`Who it may reach on ${CHANNEL_LABEL[channel]}`}
                        value={draft.channels[channel] as 'owner' | 'all'}
                        options={[{ v: 'owner', l: 'Only you' }, { v: 'all', l: 'Anyone approved' }]}
                        onChange={(v) => edit(setChannelTier(draft, channel, v))}
                      />
                    )}
                  </SwitchRow>
                ))}
              </div>
            )}
            {!on && <div className="t-desc mt-1.5">Off: this agent cannot reach any person.</div>}
            {on && inert.map((r) => (
              <Note kind="warn" key={r.channel} className="mb-3">
                {CHANNEL_LABEL[r.channel]} is on, but the “{splitLabel(r.groups[0]).name}” tool group is off,
                so the agent would be refused. Tick that group above.
              </Note>
            ))}
          </>
        ) : (
          <Note kind="warn" className="mb-3">
            This helper talks through your main agent, so it has no switch of its own.
          </Note>
        )}
      </Row>

      {/* 4. Techniques: the grant saves with the panel; equipping saves at once and offers only granted ones. */}
      <Row name="What it knows" help={knowsSummary(draft, legacy.shareProfile)} {...row('knows')}>
        <KnowsManifestItem state={legacy} onChange={setLegacy} editable={manifestEditable} note={manifestNote} />
        {techniqueCatalog.length === 0 ? (
          <div className="t-desc mt-1.5">No published techniques yet. Publish one and it shows here.</div>
        ) : (
          <>
            <SwitchRow
              name="Can use techniques"
              help="Step-by-step recipes it may follow."
              on={techniqueAccessOn(draft)}
              onChange={(v) => edit(setTechniqueAccess(draft, v, techniqueIds))}
            />
            {techniqueAccessOn(draft) ? (
              <div className="pl-4 border-l border-hair">
                <div className="grid grid-cols-[repeat(auto-fill,minmax(232px,1fr))] gap-x-4">
                  {techniqueCatalog.map((t) => (
                    <Check
                      key={t.id}
                      label={t.name}
                      checked={techniqueChecked(draft, t.id)}
                      onChange={(v) => edit(setTechnique(draft, t.id, v, techniqueIds))}
                    />
                  ))}
                </div>
                <div className="mt-3">
                  <div className="t-label mb-2">Always in its head</div>
                  <TechniqueSelector
                    selected={(agent.equippedTechniques ?? []).filter((id) => techniqueChecked(draft, id))}
                    only={grantedTechniqueIds}
                    onChange={async (updated) => {
                      const result = await api.updateAgentConfig(agent.id, { equippedTechniques: updated } as Record<string, unknown>);
                      if (result.ok) { toast.success('Techniques updated'); onUpdated(); }
                      else { toast.error(result.error || 'Could not update techniques.'); }
                    }}
                  />
                  <div className="t-desc mt-1.5">Added to every turn. Saves as soon as you change it.</div>
                </div>
              </div>
            ) : (
              <div className="t-desc mt-1.5">Off: it runs no techniques.</div>
            )}
          </>
        )}
      </Row>

      {/* ── 5 ── */}
      <Row
        name="What it may manage"
        help={manifestEditable ? manageSummary(legacy) : 'Set by the dojo'}
        {...row('manage')}
      >
        <ManageManifestItems state={legacy} onChange={setLegacy} editable={manifestEditable} note={manifestNote} />
      </Row>
      {manifestEditable && <AccessTryCall agentId={agent.id} />}

      <div className="flex justify-end gap-2 mt-4">
        <Button small disabled={!dirty || saving} onClick={() => { setDraft(clone(stored)); setLegacy(storedLegacy); }}>
          Reset
        </Button>
        <Button kind="main" small busy={saving} disabled={!dirty || saving} onClick={save}>Save access</Button>
      </div>
      </Row>
    </div>
  );
};
