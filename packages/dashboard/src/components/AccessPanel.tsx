import { useCallback, useMemo, useState } from 'react';
import type { AccessGrants, AgentDetail, IntegrationLevel } from '@dojo/shared';
import { ACCESS_CHANNELS } from '@dojo/shared';
import * as api from '../lib/api';
import type { AccessCatalog } from '../lib/api';
import { useToast } from '../hooks/useToast';
import { TechniqueSelector } from './TechniqueSelector';
import { useGuardedLoad } from '../lib/load-guard';
import { splitLabel } from './AccessControls';
import { KnowsManifestItem, ManageManifestItems, ReachManifestItems } from './AccessManifest';
import { AccessTryCall } from './AccessTryCall';
import {
  accountLevel, categoryChecked, clone, credentialsGranted, grantsPatch, hasMaster, inertChannels,
  isDirty, mailWriteWithoutSend, masterOn, setAccountLevel, setCategory, setChannelTier, setCredentials, setKindLevel,
  setMaster, setPlaud, setTechnique, setTechniqueAccess, setToolMode, techniqueAccessOn,
  techniqueChecked, toolMode, type AccountRow, type Provider, type ToolMode,
} from '../lib/access-edits';
import { useEdited } from '../hooks/useDraft';
import { CHANNEL_LABEL, accessDigest, knowsSummary, reachSummary, talkSummary, toolsSummary } from '../lib/access-summary';
import {
  buildLegacyAccess, legacyDirty, legacyReachSummary, manageSummary, readLegacyAccess, type LegacyAccess,
} from '../lib/manifest-edits';
import { Button, Check, Choice, FoldCard, LoadFailed, Note, Row, Select, SwitchRow, Loading, useFold } from './ui';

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
  `${row.kind === 'user' ? 'Your' : 'The Dojo’s'} ${PROVIDER_LABEL[provider]} account (${row.email ?? row.id})`;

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
  const [draft, setDraft] = useEdited<AccessGrants | null>(`access:${agent.id}:grants`, stored);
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
  const [legacy, setLegacy] = useEdited<LegacyAccess>(`access:${agent.id}:legacy`, storedLegacy);
  const storedAlways = agent.equippedTechniques ?? [];
  const [always, setAlways] = useEdited(`access:${agent.id}:always`, storedAlways);
  const alwaysMoved = always.join('\n') !== storedAlways.join('\n');

  const doRow = useFold().fold;
  const reachRow = useFold().fold;
  const talkRow = useFold().fold;
  const knowsRow = useFold().fold;
  const manageRow = useFold().fold;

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
  const edit = useCallback((next: AccessGrants) => setDraft(next), [setDraft]);

  // ONE SAVE, ONE PUT. The grants half rides the validated `grants` body; the folded half
  // rides the same `permissions` / `toolsPolicy` / `config` fields its own door reads. Each
  // is sent ONLY if it moved, so a save that touches one half never rewrites the other and
  // never writes an audit row for it.
  const save = async () => {
    if (!stored || !draft) return;
    const patch = grantsPatch(stored, draft);
    const legacyMoved = manifestEditable && legacyDirty(storedLegacy, legacy);
    if (Object.keys(patch).length === 0 && !legacyMoved && !alwaysMoved) return;
    const body: Record<string, unknown> = {};
    if (Object.keys(patch).length > 0) body.grants = patch;
    if (alwaysMoved) body.equippedTechniques = always;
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

  const dirty = stored && draft ? isDirty(stored, draft) || alwaysMoved || (manifestEditable && legacyDirty(storedLegacy, legacy)) : false;
  // A connected account keeps its level when the default for later ones changes.
  const pinned = (provider: Provider, rows: AccountRow[]) =>
    rows.reduce((g, r) => setAccountLevel(g, provider, r, accountLevel(g, provider, r)), draft!);
  const accountRows = (provider: Provider, rows: AccountRow[], load: { status: string; reload: () => void }) => draft && (
    load.status === 'failed'
      ? [<LoadFailed key="failed" what={`your connected ${PROVIDER_LABEL[provider]} accounts, so their access can't be changed right now`} onRetry={load.reload} />]
      : load.status === 'loading'
        ? [<Loading key="loading" label={`Loading your ${PROVIDER_LABEL[provider]} accounts...`} />]
        : [...rows.map((r) => {
        const level = accountLevel(draft, provider, r);
        return (
          <SwitchRow
            key={r.id}
            name={accountName(provider, r)}
            help={level === 'none' ? 'Not granted.' : undefined}
            on={level !== 'none'}
            onChange={(v) => edit(setAccountLevel(draft, provider, r, v ? 'read' : 'none'))}
          >
            {level !== 'none' && (
              <Choice
                label="How much of it"
                value={level}
                options={LEVELS.filter((l) => l.value !== 'none').map((l) => ({ v: l.value, l: l.label }))}
                onChange={(v) => edit(setAccountLevel(draft, provider, r, v))}
              />
            )}
          </SwitchRow>
        );
      }), ...(['agent', 'user'] as const).map((kind) => (
        <Row
          key={kind}
          name={`${kind === 'user' ? 'Your' : 'The Dojo’s'} ${PROVIDER_LABEL[provider]} ${rows.length > 0 ? 'accounts connected later' : 'account'}`}
          help={rows.length > 0 ? undefined : 'Nothing is connected yet. This applies once one is.'}
          control={(
            <Select className="max-w-[45%] sm:max-w-[180px]" aria-label={`${PROVIDER_LABEL[provider]} ${kind === 'user' ? 'your' : 'Dojo'} account access`} value={draft.integrations[provider][kind]} onChange={(e) => edit(setKindLevel(pinned(provider, rows), provider, kind, e.target.value as IntegrationLevel))}>
              {LEVELS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
            </Select>
          )}
        />
      ))]
  );

  const questions = () => {
    if (!stored || !draft) return null;
    const master = hasMaster(draft);
    const on = masterOn(draft);
    const mode = toolMode(draft);
    const inert = inertChannels(draft, catalog?.channelGroups ?? {});
    const reach = legacyReachSummary(legacy);
    return (
    <div data-unsaved={dirty}>
      <div className="t-desc mb-3">{agent.name} may use only what is turned on here. Changes apply when you press Save.</div>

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
      <Row name="What it can do" help={toolsSummary(draft)} {...doRow}>
        <Choice<ToolMode>
          label="How many tools"
          value={mode}
          options={[{ v: 'full', l: 'Full tool access' }, { v: 'individual', l: 'Individual tool access' }]}
          onChange={(v) => { if (catalog) edit(setToolMode(draft, v, labels)); }}
        />
        {catalogLoad.status === 'failed' && <LoadFailed what="the tool list, so tool groups can't be changed right now" onRetry={catalogLoad.reload} />}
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
      <Row name="What it can reach" help={reachSummary(draft, reach, { google, microsoft })} {...reachRow}>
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
      <Row name="Who it can talk to" help={talkSummary(draft)} {...talkRow}>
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

      {/* 4. Techniques: the always list offers and shows only granted ones, and keeps the rest of its draft. */}
      <Row name="What it knows" help={knowsSummary(draft, legacy.shareProfile)} {...knowsRow}>
        <KnowsManifestItem state={legacy} onChange={setLegacy} editable={manifestEditable} note={manifestNote} />
        {catalogLoad.status === 'failed' ? (
          <LoadFailed what="the technique list" onRetry={catalogLoad.reload} />
        ) : catalogLoad.status === 'loading' ? (
          <Loading />
        ) : techniqueCatalog.length === 0 ? (
          <div className="t-desc mt-1.5">No published techniques yet. Publish one and it shows here.</div>
        ) : (
          <>
            <SwitchRow
              name="Can use techniques"
              help="Step-by-step recipes it may follow."
              on={techniqueAccessOn(draft)}
              onChange={(v) => edit(setTechniqueAccess(draft, v))}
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
                  <div className="t-field mb-2">Always in its head</div>
                  <TechniqueSelector
                    selected={always.filter((id) => techniqueChecked(draft, id))}
                    only={grantedTechniqueIds}
                    onChange={(next) => setAlways([
                      ...always.filter((id) => next.includes(id) || !techniqueChecked(draft, id)),
                      ...next.filter((id) => !always.includes(id)),
                    ])}
                  />
                  <div className="t-desc mt-1.5">Added to every turn.</div>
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
        help={manifestEditable ? manageSummary(legacy) : 'Set by the Dojo'}
        {...manageRow}
      >
        <ManageManifestItems state={legacy} onChange={setLegacy} editable={manifestEditable} note={manifestNote} />
      </Row>
      {manifestEditable && <AccessTryCall agentId={agent.id} />}

      <div className="flex justify-end gap-2 mt-4">
        <Button small disabled={!dirty || saving} onClick={() => { setDraft(clone(stored)); setLegacy(storedLegacy); setAlways(storedAlways); }}>
          Reset
        </Button>
        <Button kind="main" small busy={saving} disabled={!dirty || saving} onClick={save}>Save access</Button>
      </div>
    </div>
    );
  };

  return (
    <div className="max-w-4xl">
      <FoldCard
        name="Access"
        control={!(stored && draft) && <Loading inline />}
        closed={stored && draft && <p className="t-desc">{accessDigest(stored, { runsPrograms: storedLegacy.execOn, connected: { google, microsoft } })}</p>}
      >
        {questions()}
      </FoldCard>
    </div>
  );
};
