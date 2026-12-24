// Settings, Dojo: your agent, this Dojo, the theme, and upkeep. Also exports AgentSdkSetup for the provider form.

import { SETTINGS_CARDS } from '@dojo/shared';
import { useGuardedLoad } from '../../lib/load-guard';
import { useState, useEffect, type ReactNode } from 'react';
import * as api from '../../lib/api';
import { RemoteAccessSettings } from './RemoteAccessSettings';
import { StandardModels, type StandardModelsState } from './StandardModels';
import { LooksSettings } from './LooksSettings';
import { ThemeSettings } from './ThemeSettings';
import { UpkeepCard } from './UpkeepCard';
import { NumberRow, useFold, useSave } from './SettingRow';
import {
  getOrbQualityCached,
  refreshOrbQualityFromServer,
  setOrbQuality,
  type OrbQualityPref,
} from '../orb/orbQuality';
import { Button, Choice, LoadFailed, Loading, Note, Row, Select, Icon, Saved } from '../ui';

const Group = ({ name, children }: { name: string; children: ReactNode }) => (
  <section>
    <h2 className="t-label mb-3 ml-0.5">{name}</h2>
    {children}
  </section>
);

export const PlatformTab = () => (
  <div className="grid items-start gap-x-5 gap-y-6 md:grid-cols-2 max-w-4xl pt-2">
    <div className="space-y-6 min-w-0">
      <Group name="Your agent">
        <div className="card py-1">
          <LooksSettings />
          <NumberRow name="Helpers per agent" setting="spawn_max_children" fallback={3} max={20} means="How many helpers one agent may have running at once." />
          <NumberRow name="Helper depth" setting="spawn_max_depth" fallback={2} max={10} means="How deep helpers may start helpers of their own." />
          <LocalModelsRow />
        </div>
      </Group>
      <Group name="This Dojo">
        <div className="card py-1">
          <SearchRow />
          <RemoteAccessSettings />
          <OrbRow />
        </div>
      </Group>
    </div>
    <div className="space-y-6 min-w-0">
      <Group name="Theme"><ThemeSettings /></Group>
      <Group name="Upkeep"><UpkeepCard /></Group>
    </div>
  </div>
);

const ORB_QUALITY_OPTIONS: { v: OrbQualityPref; l: string; desc: string }[] = [
  { v: 'full', l: 'Full', desc: 'The animated glass orb.' },
  { v: 'lite', l: 'Lite', desc: 'Softer and slower, easier on a laptop.' },
  { v: 'static', l: 'Static', desc: 'Frozen, so it uses almost no power. Still shows task icons.' },
];

const OrbRow = () => {
  const [pref, setPref] = useState<OrbQualityPref>(() => getOrbQualityCached());
  const { fold } = useFold();

  useEffect(() => {
    let cancelled = false;
    void refreshOrbQualityFromServer().then((v) => { if (!cancelled) setPref(v); });
    return () => { cancelled = true; };
  }, []);

  const choose = (id: OrbQualityPref) => {
    setPref(id);
    setOrbQuality(id); // persists + applies live to any mounted orb
  };

  return (
    <Row name="Orb" {...fold} control={<Choice label="Orb" value={pref} options={ORB_QUALITY_OPTIONS} onChange={choose} />}>
      {ORB_QUALITY_OPTIONS.map((o) => <p key={o.v} className="t-desc">{o.l}: {o.desc}</p>)}
    </Row>
  );
};

/** How many local models stay loaded, and the Dojo's own two; a missing one of those opens the row. */
export const LocalModelsRow = () => {
  const [own, setOwn] = useState<StandardModelsState | null>(null);
  useEffect(() => {
    void api.request<StandardModelsState>('/setup/ollama/standard').then((r) => { if (r.ok) setOwn(r.data); });
  }, []);
  return (
    <NumberRow
      name={`${SETTINGS_CARDS.ollama.title} at once`} setting="ollama_max_concurrent_models" fallback={1} max={8}
      needs={own?.ollama === 'running' && [own.decision, own.writer].includes('missing')}
      means="How many different agent models each Ollama may keep loaded at once, beside the Dojo's own. Agents that need another model wait their turn."
    >
      <StandardModels repair onState={setOwn} />
    </NumberRow>
  );
};

export const SearchRow = () => {
  const load = useGuardedLoad<{ provider?: string | null; hasKey: boolean }>('search-config', () => api.getSearchConfig());
  const name = SETTINGS_CARDS.webSearch.title;
  if (load.status === 'loading') return <Row name={name} control={<Loading inline />} />;
  if (load.status === 'failed') return <Row name={name}><LoadFailed what="the search settings" error={load.error} onRetry={load.reload} /></Row>;
  return <SearchEditor name={name} initial={load.data!} />;
};

const SearchEditor = ({ name, initial }: { name: string; initial: { provider?: string | null; hasKey: boolean } }) => {
  const [provider, setProvider] = useState(initial.provider ?? 'brave');
  const [apiKey, setApiKey] = useState('');
  const [hasKey, setHasKey] = useState(initial.hasKey);
  const [busy, setBusy] = useState<'save' | 'check' | null>(null);
  const [verdict, setVerdict] = useState<{ good: boolean; words: string } | null>(null);
  const { saved, error, save } = useSave();
  const { fold, setOpen } = useFold();
  const key = apiKey.trim();

  const store = async () => {
    setBusy('save');
    setVerdict(null);
    if (await save(() => api.setSearchConfig(provider, key))) { setHasKey(true); setApiKey(''); }
    setBusy(null);
  };

  const check = async () => {
    setBusy('check');
    const result = await api.validateSearchKey(provider, key);
    const good = result.ok && result.data.valid;
    setVerdict({ good, words: good ? 'The key works.' : result.ok ? 'Key is invalid' : result.error });
    setBusy(null);
  };

  return (
    <Row name={name} {...fold} control={<>
      {saved && <Saved />}
      {hasKey && <span className="dot" role="img" aria-label="Key saved" data-tip="Key saved" />}
      {hasKey || fold.open ? (
        <Select className="!w-auto" aria-label="Search provider" value={provider} onChange={(e) => setProvider(e.target.value)}>
          <option value="brave">Brave Search</option>
        </Select>
      ) : <Button small onClick={() => setOpen(true)}><span className="dot dot--warn" />Add key</Button>}
    </>}>
      <p className="t-desc">Lets your agents search the web.</p>
      <div className="flex items-center gap-2 flex-wrap">
        <input type="password" className="!w-auto flex-1 basis-full sm:basis-0 min-w-0" value={apiKey} aria-label="API key"
          placeholder={hasKey ? 'Brave Search key, saved' : 'Brave Search key'} onChange={(e) => { setApiKey(e.target.value); setVerdict(null); }} />
        <Button small busy={busy === 'check'} onClick={check} disabled={!key}>Validate</Button>
        <Button small busy={busy === 'save'} onClick={store} disabled={!key}>Save</Button>
      </div>
      {error && <Note kind="error">{error}</Note>}
      {verdict && <Note kind={verdict.good ? 'good' : 'error'}>{verdict.words}</Note>}
      <div className="t-desc">
        Free for 2,000 searches a month.{' '}
        <a href="https://api-dashboard.search.brave.com/app/keys" target="_blank" rel="noopener noreferrer" className="link">Get a key</a>
        {' · '}
        <a href="https://api-dashboard.search.brave.com/register" target="_blank" rel="noopener noreferrer" className="link">Sign up</a>
      </div>
    </Row>
  );
};

export const AgentSdkSetup = () => {
  const [status, setStatus] = useState<{ cliInstalled: boolean; version: string | null; packageAvailable: boolean } | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [authResult, setAuthResult] = useState<{ authenticated: boolean; error?: string } | null>(null);

  useEffect(() => {
    api.request<{ cliInstalled: boolean; version: string | null; packageAvailable: boolean }>('/config/agent-sdk/status').then(res => {
      if (res.ok) setStatus(res.data);
    });
  }, []);

  const handleVerify = async () => {
    setVerifying(true);
    setAuthResult(null);
    const res = await api.request<{ authenticated: boolean; error?: string }>('/config/agent-sdk/verify', { method: 'POST' });
    if (res.ok) setAuthResult(res.data);
    setVerifying(false);
  };

  const done = authResult?.authenticated;
  return (
    <div className="space-y-3">
      <p className="t-desc mt-1.5">
        Uses your Claude Pro or Max plan. Needs Claude Code installed and signed in.{' '}
        <a href="https://claude.ai/upgrade" target="_blank" rel="noopener noreferrer" className="link">Get Claude Pro <Icon name="external" small /></a>
      </p>

      <div className="space-y-1 t-desc mt-1.5">
        <div>{status?.cliInstalled ? `Claude Code installed (${status.version})` : '1. Install Claude Code. Run this in your terminal:'}</div>
        {!status?.cliInstalled && <code className="block break-all">curl -fsSL https://claude.ai/install.sh | bash</code>}
        <div>{done ? 'Signed in to Claude' : '2. Sign in to your Claude account.'}</div>
        {status?.cliInstalled && !done && <div>Run <code>claude</code> in your terminal, sign in, then press Verify.</div>}
      </div>

      {status?.cliInstalled && (
        <div className="flex items-center gap-2 flex-wrap">
          <Button kind="main" small busy={verifying} onClick={handleVerify}>Verify</Button>
        </div>
      )}
      {authResult && !done && (
        <Note kind="error" className="mb-3">{authResult.error ?? 'Not signed in. Run `claude` in your terminal and sign in.'}</Note>
      )}

      <Note kind="warn" className="mb-3">
        Plan use follows Anthropic&apos;s usage policies. If it gives you trouble, switch to an API key.
      </Note>
    </div>
  );
};
