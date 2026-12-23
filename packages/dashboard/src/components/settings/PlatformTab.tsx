// ── Settings → The Dojo tab: the cards it stacks: the switch, agent limits, Ollama, remote access,
// search, migration, theme, orb quality, server control. Also exports AgentSdkSetup for the provider form.

import { SETTINGS_CARDS } from '@dojo/shared';
import { useGuardedLoad } from '../../lib/load-guard';
import { useState, useEffect } from 'react';
import * as api from '../../lib/api';
import { useToast } from '../../hooks/useToast';
import { RemoteAccessSettings } from './RemoteAccessSettings';
import { MigrationExport } from '../MigrationExport';
import { ImportWizard } from '../ImportWizard';
import { StandardModels } from './StandardModels';
import { LooksSettings } from './LooksSettings';
import { TourCard } from './TourCard';
import { ThemeSettings } from './ThemeSettings';
import {
  getOrbQualityCached,
  refreshOrbQualityFromServer,
  setOrbQuality,
  type OrbQualityPref,
} from '../orb/orbQuality';
import { Button, Choice, Field, LoadFailed, Loading, Note, Question, Select, Icon } from '../ui';


export const PlatformTab = () => {
  return (
    <div className="scards">
      <LooksSettings />
      <AgentLimitsSettings />
      <OllamaSettings />
      <RemoteAccessSettings />
      <SearchSettings />
      <MigrationSettings />
      <TourCard />
      <ThemeSettings />
      <OrbQualitySettings />
      <ServerControlSettings />
    </div>
  );
};

// A card whose settings could not be read offers only Retry, never its built-in defaults.
const SaveState = ({ saved, error }: { saved: boolean; error: string | null }) => (
  <>
    {saved && <span className="badge badge--good">Saved</span>}
    {error && <Note kind="error">{error}</Note>}
  </>
);

// Under launchd the server restarts itself; a hand-started dev server does not, so the confirm says so.
const ServerControlSettings = () => {
  const [confirming, setConfirming] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [backups, setBackups] = useState<api.ListPlatformBackupsResponse | null>(null);
  const [backupsLoading, setBackupsLoading] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const toast = useToast();
  const keepCount = backups?.keepDefault ?? 2;   // the server's number; the label and the request share it

  useEffect(() => {
    const load = async () => {
      setBackupsLoading(true);
      const result = await api.listPlatformBackups();
      if (result.ok) setBackups(result.data);
      setBackupsLoading(false);
    };
    load();
  }, []);

  const doRestart = async () => {
    setRestarting(true);
    const result = await api.restartServer();
    if (!result.ok) {
      toast.error(`Restart failed: ${result.error}`);
      setRestarting(false);
      setConfirming(false);
      return;
    }
    const mode = result.data?.mode ?? 'production';
    toast.info(
      mode === 'production'
        ? 'Restarting. Back in a few seconds.'
        : 'The Dojo stopped. Start it again yourself (npm run dev).',
    );
    // Leave the "restarting" overlay up; the reconnect logic reloads the page when the
    // server returns, so there is deliberately no setRestarting(false) here.
  };

  const doCleanup = async () => {
    setCleaning(true);
    const result = await api.cleanupPlatformBackups(keepCount);
    if (!result.ok) {
      toast.error(`Cleanup failed to start: ${result.error}`);
      setCleaning(false);
      return;
    }
    const data = result.data;
    if (data?.status === 'noop') {
      toast.info(data.message);
      setCleaning(false);
      return;
    }
    toast.info(`Cleaning up ${data?.targetCount ?? '?'} backup(s). This can take a few minutes.`);

    // Poll until the server-side cleanup finishes.
    const start = Date.now();
    const MAX_POLL_MS = 10 * 60 * 1000; // 10-minute ceiling on our patience
    while (Date.now() - start < MAX_POLL_MS) {
      await new Promise(r => setTimeout(r, 5000));
      const status = await api.getCleanupStatus();
      if (!status.ok) continue; // transient; keep polling
      const s = status.data;
      if (s && !s.inProgress) {
        if (s.error) {
          toast.error(`Cleanup failed: ${s.error}`);
        } else if (s.failedCount > 0) {
          toast.warning(`Cleanup partially complete: ${s.deletedCount} deleted, ${s.failedCount} failed. ${s.remainingOnDisk} backups still on disk.`);
        } else {
          toast.info(`Cleaned up ${s.deletedCount} backup(s). ${s.remainingOnDisk} kept.`);
        }
        const refresh = await api.listPlatformBackups();
        if (refresh.ok) setBackups(refresh.data);
        setCleaning(false);
        return;
      }
    }
    toast.warning('Cleanup is still running. Check back later.');
    setCleaning(false);
  };

  return (
    <div className="card space-y-3">
      <div>
        <div className="t-title mb-1.5">Restart</div>
        <div className="t-desc mb-3.5">Restart the Dojo if it looks stuck. It is back in a few seconds.</div>
      </div>

      {!confirming && !restarting && (
        <Button onClick={() => setConfirming(true)}>
          Restart the Dojo
        </Button>
      )}

      {confirming && !restarting && (
        <Question safe yes="Restart now" onYes={doRestart} onCancel={() => setConfirming(false)} ask={<>
          This stops the Dojo now. The installed app starts it again by itself. If you started it with{' '}
          <code>npm run dev</code>, you must start it again yourself.
        </>} />
      )}

      {restarting && <Note kind="warn" className="mb-3">Restarting. This page reconnects by itself.</Note>}

      <div className="space-y-2">
        <div className="t-label mb-1.5">Old versions</div>
        <p className="t-desc mt-1.5">
          Each update keeps a copy of the version before it. The newest {keepCount} are worth keeping.
        </p>
        {backupsLoading && <p className="t-desc mt-1.5">Loading...</p>}
        {!backupsLoading && backups && (
          <>
            <p className="t-desc mt-1.5">
              {backups.count === 0 ? 'No backups on disk.' : `${backups.count} backup(s) on disk.`}
            </p>
            {backups.count > keepCount && (
              <Button small busy={cleaning} onClick={doCleanup}>{`Clean up (keep most recent ${keepCount})`}</Button>
            )}
          </>
        )}
      </div>
    </div>
  );
};

const ORB_QUALITY_OPTIONS: { id: OrbQualityPref; name: string; desc: string }[] = [
  { id: 'full', name: 'Full', desc: 'The animated glass orb.' },
  { id: 'lite', name: 'Lite', desc: 'Softer and slower, easier on a laptop.' },
  { id: 'static', name: 'Static', desc: 'Frozen, so it uses almost no power. Still shows task icons.' },
];

const OrbQualitySettings = () => {
  const [pref, setPref] = useState<OrbQualityPref>(() => getOrbQualityCached());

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
    <div className="card">
      <div className="t-title mb-1.5">Orb</div>
      <div className="t-desc mb-3.5">
        Lower settings save power.
      </div>
      <Choice label="Orb" value={pref} options={ORB_QUALITY_OPTIONS.map((o) => ({ v: o.id, l: o.name }))} onChange={choose} />
      <p className="t-desc mt-2">{ORB_QUALITY_OPTIONS.find((o) => o.id === pref)?.desc}</p>
    </div>
  );
};

const MigrationSettings = () => {
  const [showImport, setShowImport] = useState(false);

  return (
    <div className="card">
      <div className="t-title mb-1.5">Migration</div>
      <div className="t-desc mb-3.5">
        Move your whole Dojo to another Mac, or bring one here.
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <MigrationExport />
        <Button onClick={() => setShowImport(true)}>
          Import Dojo
        </Button>
      </div>

      {showImport && (
        <ImportWizard
          asModal
          onClose={() => setShowImport(false)}
          onComplete={() => window.location.reload()}
        />
      )}
    </div>
  );
};

export const OllamaSettings = () => {
  const load = useGuardedLoad<string | null>('ollama_max_concurrent_models', async (key) => {
    const r = await api.getSetting(key);
    return r.ok ? { ok: true as const, data: r.data.value } : r;
  });
  if (load.status === 'loading') return <Loading className="card" />;
  if (load.status === 'failed') return <div className="card"><LoadFailed what="the Ollama setting" onRetry={load.reload} /></div>;
  return <OllamaSettingsEditor initial={load.data} />;
};

const OllamaSettingsEditor = ({ initial }: { initial: string | null }) => {
  const [maxConcurrent, setMaxConcurrent] = useState(initial || '1');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async () => {
    setSaving(true);
    setSaved(false);
    setError(null);
    const res = await api.setSetting('ollama_max_concurrent_models', maxConcurrent);
    if (res.ok) {
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } else {
      setError(res.error);
    }
    setSaving(false);
  };

  return (
    <div className="card">
      <div className="t-title mb-1.5">{SETTINGS_CARDS.ollama.title}</div>
      <div className="t-desc mb-3.5">
        How many different agent models each Ollama may keep loaded at once. The Dojo&apos;s own models stay loaded too.
      </div>
      <StandardModels repair />
      <label className="t-field block mb-1.5">Models loaded at once</label>
      <div className="flex items-center gap-2 flex-wrap">
        <input type="number" min={1} max={8} value={maxConcurrent} onChange={(e) => setMaxConcurrent(e.target.value)} />
        <Button kind="main" small busy={saving} onClick={handleSave}>Save</Button>
        <SaveState saved={saved} error={error} />
      </div>
      <div className="t-desc mt-1.5">Agents that need another model wait their turn.</div>
    </div>
  );
};

const AGENT_LIMIT_KEYS = [
  { key: 'spawn_max_children', label: 'Helpers per agent', description: 'Most running at once.', default: 3, min: 1, max: 20 },
  { key: 'spawn_max_depth', label: 'Helper levels', description: 'How deep helpers may start helpers.', default: 2, min: 1, max: 10 },
];

export const AgentLimitsSettings = () => {
  // Every limit is read before any is shown: a limit that failed to read must not appear as its
  // built-in default, because Save writes them all.
  const load = useGuardedLoad<Record<string, string>>('agent-limits', async () => {
    const initial: Record<string, string> = {};
    for (const item of AGENT_LIMIT_KEYS) {
      const result = await api.getSetting(item.key);
      if (!result.ok) return result;
      initial[item.key] = result.data.value ? result.data.value : String(item.default);
    }
    return { ok: true as const, data: initial };
  });
  if (load.status === 'loading') return <Loading className="card" />;
  if (load.status === 'failed') return <div className="card"><LoadFailed what="the capacity limits" onRetry={load.reload} /></div>;
  return <AgentLimitsEditor initial={load.data ?? {}} />;
};

const AgentLimitsEditor = ({ initial }: { initial: Record<string, string> }) => {
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async () => {
    setSaving(true);
    setSaved(false);
    setError(null);
    let failure: string | null = null;
    for (const item of AGENT_LIMIT_KEYS) {
      const val = values[item.key];
      if (val !== undefined) {
        const res = await api.setSetting(item.key, val);
        if (!res.ok) {
          failure = `${item.label}: ${res.error}`;
          break;
        }
      }
    }
    setSaved(failure === null);
    setError(failure);
    if (failure === null) setTimeout(() => setSaved(false), 2000);
    setSaving(false);
  };

  return (
    <div className="card">
      <div className="t-title mb-1.5">Dojo capacity</div>
      <div className="t-desc mb-3.5">How many helpers an agent may start, and how deep.</div>
      <div className="fgrid">
        {AGENT_LIMIT_KEYS.map((item) => (
          <Field key={item.key} label={item.label} help={item.description}>
            <input
              type="number"
              min={item.min}
              max={item.max}
              value={values[item.key] ?? item.default}
              onChange={(e) => setValues(prev => ({ ...prev, [item.key]: e.target.value }))}
            />
          </Field>
        ))}
      </div>
      <div className="flex items-center gap-2 flex-wrap">
        <Button kind="main" busy={saving} onClick={handleSave}>Save limits</Button>
        <SaveState saved={saved} error={error} />
      </div>
    </div>
  );
};

export const SearchSettings = () => {
  const load = useGuardedLoad<{ provider?: string | null; hasKey: boolean }>('search-config', () => api.getSearchConfig());
  if (load.status === 'loading') return <Loading className="card" />;
  if (load.status === 'failed') return <div className="card"><LoadFailed what="the search settings" onRetry={load.reload} /></div>;
  return <SearchSettingsEditor initial={load.data!} />;
};

const SearchSettingsEditor = ({ initial }: { initial: { provider?: string | null; hasKey: boolean } }) => {
  const [provider, setProvider] = useState(initial.provider ?? 'brave');
  const [apiKey, setApiKey] = useState('');
  const [hasKey, setHasKey] = useState(initial.hasKey);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] = useState<'valid' | 'invalid' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async () => {
    if (!apiKey.trim()) return;
    setSaving(true);
    setSaved(false);
    setError(null);
    setValidationResult(null);

    const result = await api.setSearchConfig(provider, apiKey.trim());
    if (result.ok) {
      setHasKey(true);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } else {
      setError(result.error);
    }
    setSaving(false);
  };

  const handleValidate = async () => {
    const keyToValidate = apiKey.trim();
    setError(null);
    setValidationResult(null);
    if (!keyToValidate) {
      setError('Type a key to check it.');
      return;
    }
    setValidating(true);

    const result = await api.validateSearchKey(provider, keyToValidate);
    if (result.ok && result.data.valid) {
      setValidationResult('valid');
    } else {
      setValidationResult('invalid');
      setError(result.ok ? 'Key is invalid' : result.error);
    }
    setValidating(false);
  };

  return (
    <div className="card">
      <div className="t-title mb-1.5">{SETTINGS_CARDS.webSearch.title}</div>
      <div className="t-desc mb-3.5">Lets your agents search the web.</div>

      <Field label="Provider">
        <Select value={provider} onChange={(e) => setProvider(e.target.value)}>
          <option value="brave">Brave Search</option>
        </Select>
      </Field>

      <Field label="API key" className="mt-3">
        <input
          type="password"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder={hasKey ? '••••••••••••••••' : 'Brave Search API key'}
          aria-label="API key"
        />
      </Field>
      <div className="t-desc mt-1.5 mb-3">
        Free for 2,000 searches a month.{' '}
        <a href="https://api-dashboard.search.brave.com/app/keys" target="_blank" rel="noopener noreferrer" className="link">Get a key</a>
        {' · '}
        <a href="https://api-dashboard.search.brave.com/register" target="_blank" rel="noopener noreferrer" className="link">Sign up</a>
      </div>

      {error && <Note kind="error" className="mb-3">{error}</Note>}
      {validationResult === 'valid' && <Note kind="good" className="mb-3">The key works.</Note>}

      <div className="flex items-center gap-2 flex-wrap">
        <Button kind="main" small busy={saving} onClick={handleSave} disabled={saving || !apiKey.trim()}>Save</Button>
        <Button small busy={validating} onClick={handleValidate} disabled={validating || (!apiKey.trim() && !hasKey)}>Validate</Button>
        <span className="toolbar__spacer" />
        {saved && <span className="badge badge--good">Saved</span>}
        <span className={`badge ${hasKey ? 'badge--good' : ''}`}>{hasKey ? 'Configured' : 'Not configured'}</span>
      </div>
    </div>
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
