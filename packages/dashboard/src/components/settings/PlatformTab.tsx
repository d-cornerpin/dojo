// ── Settings → The Dojo tab: the cards it stacks: the switch, agent limits, Ollama, remote access,
// search, migration, theme, orb quality, server control. Also exports AgentSdkSetup for the provider form.

import { Question } from '../Question';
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
const CardLoadFailed = ({ what, retry }: { what: string; retry: () => void }) => (
  <div className="note--bad" role="alert">
    Could not load {what}, so it can&apos;t be changed right now. Nothing has been changed.{' '}
    <button type="button" className="btn btn--sm" onClick={retry}>Retry</button>
  </div>
);

const SaveState = ({ saved, error }: { saved: boolean; error: string | null }) => (
  <>
    {saved && <span className="pill pill--ok">Saved</span>}
    {error && <span className="note--bad">{error}</span>}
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
    <div className="tile space-y-3">
      <div>
        <div className="scard__title">Restart</div>
        <div className="scard__desc">Restart the Dojo if it looks stuck. It is back in a few seconds.</div>
      </div>

      {!confirming && !restarting && (
        <button type="button" onClick={() => setConfirming(true)} className="btn">
          Restart the Dojo
        </button>
      )}

      {confirming && !restarting && (
        <Question className="" onCancel={() => setConfirming(false)}>
          <div className="note--warn">
            This stops the Dojo now. The installed app starts it again by itself. If you started it with{' '}
            <code>npm run dev</code>, you must start it again yourself.
          </div>
          <div className="srow flex-wrap">
            <button type="button" onClick={() => setConfirming(false)} className="btn btn--sm">Cancel</button>
            <button type="button" onClick={doRestart} className="btn btn--primary btn--sm">Restart now</button>
          </div>
        </Question>
      )}

      {restarting && <div className="note--warn">Restarting. This page reconnects by itself.</div>}

      <div className="space-y-2">
        <div className="flabel">Old versions</div>
        <p className="fhelp">
          Each update keeps a copy of the version before it. The newest {keepCount} are worth keeping.
        </p>
        {backupsLoading && <p className="fhelp">Loading...</p>}
        {!backupsLoading && backups && (
          <>
            <p className="fhelp">
              {backups.count === 0 ? 'No backups on disk.' : `${backups.count} backup(s) on disk.`}
            </p>
            {backups.count > keepCount && (
              <button type="button" onClick={doCleanup} disabled={cleaning} className="btn btn--sm">
                {cleaning ? 'Cleaning up...' : `Clean up (keep most recent ${keepCount})`}
              </button>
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
    <div className="tile">
      <div className="scard__title">Orb</div>
      <div className="scard__desc">
        Lower settings save power.
      </div>
      {ORB_QUALITY_OPTIONS.map((opt) => {
        const selected = pref === opt.id;
        return (
          <div
            key={opt.id}
            role="radio"
            aria-checked={selected}
            tabIndex={0}
            onClick={() => choose(opt.id)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(opt.id); } }}
            className={`radio-card ${selected ? 'is-selected' : ''}`}
          >
            <span className="radio-card__dot" />
            <div>
              <div className="radio-card__name">{opt.name}</div>
              <div className="radio-card__desc">{opt.desc}</div>
            </div>
          </div>
        );
      })}
    </div>
  );
};

const MigrationSettings = () => {
  const [showImport, setShowImport] = useState(false);

  return (
    <div className="tile">
      <div className="scard__title">Migration</div>
      <div className="scard__desc">
        Move your whole Dojo to another Mac, or bring one here.
      </div>

      <div className="srow flex-wrap">
        <MigrationExport />
        <button type="button" onClick={() => setShowImport(true)} className="btn">
          Import Dojo
        </button>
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
  if (load.status === 'loading') return <div className="tile loading-state">Loading...</div>;
  if (load.status === 'failed') return <CardLoadFailed what="the Ollama setting" retry={load.reload} />;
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
    <div className="tile">
      <div className="scard__title">{SETTINGS_CARDS.ollama.title}</div>
      <div className="scard__desc">
        How many different agent models each Ollama may keep loaded at once. The Dojo&apos;s own models stay loaded too.
      </div>
      <StandardModels repair />
      <label className="flabel">Models loaded at once</label>
      <div className="srow flex-wrap">
        <input type="number" min={1} max={8} value={maxConcurrent} onChange={(e) => setMaxConcurrent(e.target.value)} className="finput" />
        <button type="button" onClick={handleSave} disabled={saving} className="btn btn--primary btn--sm">
          {saving ? 'Saving...' : 'Save'}
        </button>
        <SaveState saved={saved} error={error} />
      </div>
      <div className="fhelp">Agents that need another model wait their turn.</div>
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
  if (load.status === 'loading') return <div className="tile loading-state">Loading...</div>;
  if (load.status === 'failed') return <CardLoadFailed what="the capacity limits" retry={load.reload} />;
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
    <div className="tile">
      <div className="scard__title">Dojo capacity</div>
      <div className="scard__desc">How many helpers an agent may start, and how deep.</div>
      <div className="fgrid">
        {AGENT_LIMIT_KEYS.map((item) => (
          <div key={item.key}>
            <label className="flabel">{item.label}</label>
            <input
              type="number"
              min={item.min}
              max={item.max}
              value={values[item.key] ?? item.default}
              onChange={(e) => setValues(prev => ({ ...prev, [item.key]: e.target.value }))}
              className="finput"
            />
            <div className="fhelp">{item.description}</div>
          </div>
        ))}
      </div>
      <div className="srow flex-wrap">
        <button type="button" onClick={handleSave} disabled={saving} className="btn btn--primary">
          {saving ? 'Saving...' : 'Save limits'}
        </button>
        <SaveState saved={saved} error={error} />
      </div>
    </div>
  );
};

export const SearchSettings = () => {
  const load = useGuardedLoad<{ provider?: string | null; hasKey: boolean }>('search-config', () => api.getSearchConfig());
  if (load.status === 'loading') return <div className="tile loading-state">Loading...</div>;
  if (load.status === 'failed') return <CardLoadFailed what="the search settings" retry={load.reload} />;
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
    <div className="tile">
      <div className="scard__title">{SETTINGS_CARDS.webSearch.title}</div>
      <div className="scard__desc">Lets your agents search the web.</div>

      <label className="flabel">Provider</label>
      <select value={provider} onChange={(e) => setProvider(e.target.value)} className="finput field--select">
        <option value="brave">Brave Search</option>
      </select>

      <label className="flabel mt-3">API key</label>
      <input
        type="password"
        value={apiKey}
        onChange={(e) => setApiKey(e.target.value)}
        placeholder={hasKey ? '••••••••••••••••' : 'Brave Search API key'}
        aria-label="API key"
        className="finput"
      />
      <div className="fhelp mb-3">
        Free for 2,000 searches a month.{' '}
        <a href="https://api-dashboard.search.brave.com/app/keys" target="_blank" rel="noopener noreferrer" className="link">Get a key</a>
        {' · '}
        <a href="https://api-dashboard.search.brave.com/register" target="_blank" rel="noopener noreferrer" className="link">Sign up</a>
      </div>

      {error && <div className="note--bad">{error}</div>}
      {validationResult === 'valid' && <div className="note--ok">The key works.</div>}

      <div className="srow flex-wrap">
        <button type="button" onClick={handleSave} disabled={saving || !apiKey.trim()} className="btn btn--primary btn--sm">
          {saving ? 'Saving...' : 'Save'}
        </button>
        <button type="button" onClick={handleValidate} disabled={validating || (!apiKey.trim() && !hasKey)} className="btn btn--sm">
          {validating ? 'Validating...' : 'Validate'}
        </button>
        <span className="toolbar__spacer" />
        {saved && <span className="pill pill--ok">Saved</span>}
        <span className={`pill ${hasKey ? 'pill--ok' : ''}`}>{hasKey ? 'Configured' : 'Not configured'}</span>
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
      <p className="fhelp">
        Uses your Claude Pro or Max plan. Needs Claude Code installed and signed in.{' '}
        <a href="https://claude.ai/upgrade" target="_blank" rel="noopener noreferrer" className="link">Get Claude Pro ↗</a>
      </p>

      <div className="space-y-1 fhelp">
        <div>{status?.cliInstalled ? `✓ Claude Code installed (${status.version})` : '1. Install Claude Code. Run this in your terminal:'}</div>
        {!status?.cliInstalled && <code className="block break-all">curl -fsSL https://claude.ai/install.sh | bash</code>}
        <div>{done ? '✓ Signed in to Claude' : '2. Sign in to your Claude account.'}</div>
        {status?.cliInstalled && !done && <div>Run <code>claude</code> in your terminal, sign in, then press Verify.</div>}
      </div>

      {status?.cliInstalled && (
        <div className="srow flex-wrap">
          <button type="button" onClick={handleVerify} disabled={verifying} className="btn btn--primary btn--sm">
            {verifying ? 'Verifying...' : 'Verify'}
          </button>
        </div>
      )}
      {authResult && !done && (
        <div className="note--bad">{authResult.error ?? 'Not signed in. Run `claude` in your terminal and sign in.'}</div>
      )}

      <div className="note--warn">
        Plan use follows Anthropic&apos;s usage policies. If it gives you trouble, switch to an API key.
      </div>
    </div>
  );
};
