import { fullDiskAccessInstructions, FULL_DISK_ACCESS_VERIFY } from '@dojo/shared';
import { useState, useEffect, useCallback } from 'react';
import { request } from '../lib/api';
import { automationInstructions, AUTOMATION_VERIFY } from '../lib/automation-permission';
import { StandardModels } from './settings/StandardModels';

// Dependencies & Local Models: OOBE step.

// Paths are relative to the shared api client's /api base. Setup routes are
// tokenless only during a genuine first run, so calls go through `request`,
// which carries token and CSRF once present and survives a mid-setup restart.
const API = '/setup';

type DepStatus = 'checking' | 'installed' | 'installing' | 'failed' | 'not-installed';

interface DepState {
  node: DepStatus;
  brew: DepStatus;
  ollama: DepStatus;
  ollamaRunning: boolean;
  cliclick: DepStatus;
  playwright: DepStatus;
  nomic: DepStatus;
  gws: DepStatus;
  gcloud: DepStatus;
}

interface OllamaModel {
  name: string;
  size: number;
  protected?: boolean;
  details?: { parameter_size?: string };
}

// ── Dep check item ──

const DepItem = ({ label, status, detail, error, onRetry }: {
  label: string;
  status: DepStatus;
  detail?: string;
  error?: string;
  onRetry?: () => void;
}) => {
  const icon = status === 'installed' ? '\u2705'
    : status === 'installing' ? '\u{1F504}'
    : status === 'checking' ? '\u23F3'
    : status === 'failed' ? '\u274C'
    : '\u2B1C';

  return (
    <div className="flex items-center justify-between gap-2 py-2.5">
      <div className="flex items-center gap-3 min-w-0">
        <span className={`text-lg ${status === 'installing' ? 'animate-spin' : ''}`} aria-hidden="true">{icon}</span>
        <div className="min-w-0 break-words">
          <span className="text-sm text-ui/90">{label}</span>
          {detail && <p className="fhelp">{detail}</p>}
          {error && <p className="note--bad">{error}</p>}
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {status === 'installing' && <span className="fhelp animate-pulse">Installing...</span>}
        {status === 'checking' && <span className="fhelp animate-pulse">Checking...</span>}
        {(status === 'failed' || status === 'not-installed') && onRetry && (
          <button onClick={onRetry} className="btn btn--sm" aria-label={`${status === 'failed' ? 'Retry' : 'Install'} ${label}`}>
            {status === 'failed' ? 'Retry' : 'Install'}
          </button>
        )}
      </div>
    </div>
  );
};

// ── Main component ──

export const SetupDeps = ({ onReady }: { onReady?: (ready: boolean) => void }) => {
  const [deps, setDeps] = useState<DepState>({
    node: 'checking', brew: 'checking', ollama: 'checking',
    ollamaRunning: false, cliclick: 'checking', playwright: 'checking', nomic: 'checking', gws: 'checking', gcloud: 'checking',
  });
  const [depErrors, setDepErrors] = useState<Record<string, string>>({});
  const [phase, setPhase] = useState<'deps' | 'models'>('deps');
  const [installedModels, setInstalledModels] = useState<OllamaModel[]>([]);
  const [pulling, setPulling] = useState<string | null>(null);
  const [pullError, setPullError] = useState<string | null>(null);
  const [pullProgress, setPullProgress] = useState<{ completed: number; total: number; status: string } | null>(null);
  const [manualModel, setManualModel] = useState('');

  const [pullElapsed, setPullElapsed] = useState(0);
  // Next waits for every required dep and stays blocked while a model pulls.
  // The Dojo's own two models are not waited on: they download in the
  // background and their tile shows their progress.
  const requiredReady =
    !pulling &&
    deps.node === 'installed' &&
    deps.brew === 'installed' &&
    deps.ollama === 'installed' &&
    deps.ollamaRunning &&
    deps.nomic === 'installed' &&
    deps.gws === 'installed' &&
    deps.gcloud === 'installed';

  const allInstalling = [deps.ollama, deps.cliclick, deps.playwright, deps.nomic, deps.gws, deps.gcloud].some(s => s === 'installing');

  useEffect(() => {
    onReady?.(requiredReady);
  }, [requiredReady, onReady]);

  // ── Check deps (no auto-install) ──

  const checkDeps = useCallback(async () => {
    setDeps(d => ({ ...d, node: 'checking', brew: 'checking', ollama: 'checking', cliclick: 'checking', playwright: 'checking', nomic: 'checking', gws: 'checking', gcloud: 'checking' }));

    const result = await request<{
      node: { installed: boolean; version: string };
      brew: { installed: boolean };
      ollama: { installed: boolean; running: boolean };
      cliclick: { installed: boolean };
      playwright: { installed: boolean };
      nomic: { installed: boolean };
      gws: { installed: boolean };
      gcloud: { installed: boolean };
    }>(`${API}/deps/check`);

    if (!result.ok) {
      setDeps(d => ({ ...d, node: 'failed', brew: 'failed', ollama: 'failed', cliclick: 'failed', playwright: 'failed', nomic: 'failed', gws: 'failed', gcloud: 'failed' }));
      setDepErrors({ node: result.error, brew: result.error, ollama: result.error, cliclick: result.error, playwright: result.error, nomic: result.error, gws: result.error, gcloud: result.error });
      return;
    }
    const d = result.data;

    setDeps({
      node: d.node.installed ? 'installed' : 'not-installed',
      brew: d.brew.installed ? 'installed' : 'not-installed',
      ollama: d.ollama.installed ? 'installed' : 'not-installed',
      ollamaRunning: d.ollama.running,
      cliclick: d.cliclick.installed ? 'installed' : 'not-installed',
      playwright: d.playwright.installed ? 'installed' : 'not-installed',
      nomic: d.nomic.installed ? 'installed' : 'not-installed',
      gws: d.gws.installed ? 'installed' : 'not-installed',
      gcloud: d.gcloud.installed ? 'installed' : 'not-installed',
    });

    if (d.ollama.installed && d.nomic.installed) {
      setPhase('models');
      loadInstalledModels();
      await request(`${API}/ollama/auto-configure`, { method: 'POST' });
    }

    return d;
  }, []);

  // ── Install a single dep ──

  const installDep = async (dep: string) => {
    setDeps(d => ({ ...d, [dep]: 'installing' }));
    setDepErrors(e => ({ ...e, [dep]: '' }));

    if (dep === 'ollama') {
      const r = await request(`${API}/deps/install/ollama`, { method: 'POST' });
      if (r.ok) {
        setDeps(d => ({ ...d, ollama: 'installed' }));
        await request(`${API}/deps/install/ollama-start`, { method: 'POST' });
        // Re-check to get running state
        const check = await request<{ ollama: { running: boolean } }>(`${API}/deps/check`);
        if (check.ok) setDeps(d => ({ ...d, ollamaRunning: check.data.ollama.running }));
      } else {
        setDeps(d => ({ ...d, ollama: 'failed' }));
        setDepErrors(e => ({ ...e, ollama: r.error }));
      }
    } else if (dep === 'cliclick') {
      const r = await request(`${API}/deps/install/cliclick`, { method: 'POST' });
      setDeps(d => ({ ...d, cliclick: r.ok ? 'installed' : 'failed' }));
      if (!r.ok) setDepErrors(e => ({ ...e, cliclick: r.error }));
    } else if (dep === 'playwright') {
      const r = await request(`${API}/deps/install/playwright`, { method: 'POST' });
      setDeps(d => ({ ...d, playwright: r.ok ? 'installed' : 'failed' }));
      if (!r.ok) setDepErrors(e => ({ ...e, playwright: r.error }));
    } else if (dep === 'gws') {
      const r = await request(`${API}/deps/install/gws`, { method: 'POST' });
      setDeps(d => ({ ...d, gws: r.ok ? 'installed' : 'failed' }));
      if (!r.ok) setDepErrors(e => ({ ...e, gws: r.error }));
    } else if (dep === 'gcloud') {
      const r = await request(`${API}/deps/install/gcloud`, { method: 'POST' });
      setDeps(d => ({ ...d, gcloud: r.ok ? 'installed' : 'failed' }));
      if (!r.ok) setDepErrors(e => ({ ...e, gcloud: r.error }));
    } else if (dep === 'nomic') {
      const r = await request(`${API}/ollama/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'nomic-embed-text' }),
      });
      if (r.ok) {
        setDeps(d => ({ ...d, nomic: 'installed' }));
        await request(`${API}/ollama/auto-configure`, { method: 'POST' });
      } else {
        setDeps(d => ({ ...d, nomic: 'failed' }));
        setDepErrors(e => ({ ...e, nomic: r.error }));
      }
    }
  };

  // ── Auto-install all missing on mount ──

  const installAllMissing = useCallback(async () => {
    const d = await checkDeps();
    if (!d) return;

    if (!d.ollama.installed) {
      await installDep('ollama');
    } else if (d.ollama.installed && !d.ollama.running) {
      setDeps(dd => ({ ...dd, ollama: 'installing' }));
      await request(`${API}/deps/install/ollama-start`, { method: 'POST' });
      await new Promise(r => setTimeout(r, 3000));
      const check = await request<{ ollama: { running: boolean } }>(`${API}/deps/check`);
      if (check.ok) {
        setDeps(dd => ({ ...dd, ollama: 'installed', ollamaRunning: check.data.ollama.running }));
      }
    }

    if (!d.cliclick.installed) await installDep('cliclick');
    if (!d.playwright.installed) await installDep('playwright');
    if (!d.gws.installed) await installDep('gws');
    if (!d.gcloud.installed) await installDep('gcloud');

    // Re-check Ollama running state before pulling nomic
    const recheck = await request<{ ollama: { running: boolean }; nomic: { installed: boolean } }>(`${API}/deps/check`);
    if (recheck.ok) {
      setDeps(dd => ({ ...dd, ollamaRunning: recheck.data.ollama.running }));
      if (!recheck.data.nomic.installed && recheck.data.ollama.running) {
        await installDep('nomic');
      }
    }

    await checkDeps();
    setPhase('models');
    loadInstalledModels();
  }, []);

  useEffect(() => { installAllMissing(); }, []);

  // ── Load installed models ──

  const loadInstalledModels = async () => {
    const r = await request<OllamaModel[]>(`${API}/ollama/models`);
    if (r.ok) setInstalledModels(r.data);
  };

  // ── Pull progress via polling ──

  useEffect(() => {
    if (!pulling) { setPullElapsed(0); setPullProgress(null); return; }

    const timerInterval = setInterval(() => setPullElapsed(e => e + 1), 1000);

    const pollInterval = setInterval(async () => {
      try {
        const r = await request<{
          model: string;
          status: string;
          completed: number;
          total: number;
          layers: number;
          error: string | null;
        } | null>(`${API}/ollama/pull-progress`);
        if (r.ok && r.data && r.data.model === pulling) {
          setPullProgress({
            completed: r.data.completed,
            total: r.data.total,
            status: r.data.status,
          });
        }
      } catch { /* ignore poll errors */ }
    }, 1000);

    return () => {
      clearInterval(timerInterval);
      clearInterval(pollInterval);
    };
  }, [pulling]);

  const pullModel = async (model: string) => {
    setPulling(model);
    setPullError(null);
    setPullElapsed(0);
    setPullProgress(null);
    const r = await request(`${API}/ollama/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
    });
    if (r.ok) {
      await request(`${API}/ollama/auto-configure`, { method: 'POST' });
      await loadInstalledModels();
    } else {
      setPullError(r.error);
    }
    setPulling(null);
  };

  // ── Remove a model ──

  const removeModel = async (name: string) => {
    await request(`${API}/ollama/models/${encodeURIComponent(name)}`, { method: 'DELETE' });
    await loadInstalledModels();
  };

  const hasFailed = [deps.ollama, deps.cliclick, deps.playwright, deps.nomic, deps.gws, deps.gcloud].some(s => s === 'failed');

  return (
    <div className="space-y-6">
      <div>
        <h3 className="scard__title">What the Dojo needs</h3>
        <div className="glass-nested rounded-xl p-4 divide-y divide-gray-700">
          <DepItem label="Node.js" status={deps.node} detail="Runs the Dojo" />
          <DepItem label="Homebrew" status={deps.brew} detail="Installs the other tools" />
          <DepItem
            label="Ollama"
            status={deps.ollama}
            detail={deps.ollamaRunning ? 'Running' : deps.ollama === 'installed' ? 'Installed, starting...' : 'Runs models on this Mac'}
            error={depErrors.ollama}
            onRetry={() => installDep('ollama')}
          />
          <DepItem
            label="cliclick"
            status={deps.cliclick}
            detail="Mouse and keyboard control"
            error={depErrors.cliclick}
            onRetry={() => installDep('cliclick')}
          />
          <DepItem
            label="Playwright Chromium"
            status={deps.playwright}
            detail="The browser your agents use"
            error={depErrors.playwright}
            onRetry={() => installDep('playwright')}
          />
          <DepItem
            label="Google Workspace CLI"
            status={deps.gws}
            detail="Gmail, Calendar, Drive, Docs, Sheets, Slides"
            error={depErrors.gws}
            onRetry={() => installDep('gws')}
          />
          <DepItem
            label="Google Cloud SDK"
            status={deps.gcloud}
            detail="Needed for Google sign-in"
            error={depErrors.gcloud}
            onRetry={() => installDep('gcloud')}
          />
          <DepItem
            label="nomic-embed-text"
            status={deps.nomic}
            detail="Powers memory search"
            error={depErrors.nomic}
            onRetry={deps.ollamaRunning ? () => installDep('nomic') : undefined}
          />
        </div>

        {hasFailed && (
          <div className="mt-3 flex items-center justify-between gap-2 px-1">
            <span className="fhelp">Some installs failed.</span>
            <button onClick={installAllMissing} disabled={allInstalling} className="btn btn--sm">
              Retry all
            </button>
          </div>
        )}

        {allInstalling && <div className="note--warn mt-3">Installing. This can take a few minutes.</div>}

        {requiredReady && <div className="note--ok mt-3">Ready. Go to the next step.</div>}
      </div>

      {phase === 'models' && deps.ollamaRunning && deps.nomic === 'installed' && (
        <div>
          <h3 className="scard__title">Dojo's two models</h3>
          <p className="scard__desc">
            The Dojo installs two small local models of its own: one answers its yes/no questions, the other writes
            titles, and memory summaries when an agent's own model cannot be reached. They download by themselves.
          </p>
          <div className="glass-nested rounded-xl p-4 mb-5 border border-ui/[0.10]">
            <StandardModels repair />
          </div>

          <h3 className="scard__title">Models for your agents</h3>
          <p className="scard__desc">
            Optional. Download a local model for your agents, or skip this and use cloud models.
          </p>

          <div className="flex gap-2 mb-4">
            <input
              value={manualModel}
              onChange={(e) => setManualModel(e.target.value)}
              placeholder="Model name, e.g. llama3.3"
              aria-label="Model name"
              className="finput flex-1 min-w-0"
            />
            <button
              onClick={() => { if (manualModel.trim()) pullModel(manualModel.trim()); }}
              disabled={!manualModel.trim() || pulling !== null}
              className="btn shrink-0"
            >
              {pulling ? 'Downloading...' : 'Download'}
            </button>
          </div>

          {pulling && (() => {
            const pct = pullProgress && pullProgress.total > 0
              ? Math.round((pullProgress.completed / pullProgress.total) * 100)
              : null;
            const downloadedMb = pullProgress ? Math.round(pullProgress.completed / (1024 * 1024)) : 0;
            const totalMb = pullProgress && pullProgress.total > 0 ? Math.round(pullProgress.total / (1024 * 1024)) : null;
            const speed = pullElapsed > 0 && downloadedMb > 0 ? (downloadedMb / pullElapsed).toFixed(1) : null;
            const statusText = pullProgress?.status ?? 'downloading';
            const isVerifying = statusText.includes('verifying') || statusText.includes('writing');

            return (
              <div className="note--warn mb-3">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="min-w-0 break-words">
                    {isVerifying ? 'Verifying' : 'Downloading'} {pulling}
                  </span>
                  <span className="shrink-0">
                    {Math.floor(pullElapsed / 60)}m {pullElapsed % 60}s
                  </span>
                </div>

                <div className="w-full h-2 rounded-full bg-ui/[0.08] overflow-hidden mb-1.5">
                  <div className="h-full rounded-full bg-cp-amber transition-all duration-300" style={{ width: `${pct ?? 0}%` }} />
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span>
                    {pct !== null ? `${pct}%` : 'Starting...'}{' '}
                    {totalMb ? `, ${downloadedMb}MB / ${totalMb > 1024 ? `${(totalMb / 1024).toFixed(1)}GB` : `${totalMb}MB`}` : ''}
                  </span>
                  <span>{speed ? `${speed} MB/s` : ''}</span>
                </div>

                <p className="mt-1.5">Stay on this page, or the download stops.</p>
              </div>
            );
          })()}

          {pullError && (
            <div className="note--bad mb-3">{pullError}</div>
          )}

          {installedModels.length > 0 && (
            <div>
              <h4 className="flabel">Installed models</h4>
              <div className="glass-nested rounded-xl divide-y divide-gray-700">
                {installedModels.map((m) => {
                  const sizeMb = Math.round(m.size / (1024 * 1024));
                  const isEmbedding = m.name.includes('nomic-embed') || m.name.includes('embed');
                  return (
                    <div key={m.name} className="flex items-center justify-between gap-2 px-4 py-2">
                      <div className="min-w-0 break-all">
                        <span className="text-sm text-ui/90">{m.name}</span>
                        <span className="fhelp ml-2">{sizeMb > 1024 ? `${(sizeMb / 1024).toFixed(1)}GB` : `${sizeMb}MB`}</span>
                        {isEmbedding && <span className="fhelp ml-2">(for memory search)</span>}
                      </div>
                      {!isEmbedding && !m.protected && (
                        <button onClick={() => removeModel(m.name)} className="link shrink-0" aria-label={`Remove ${m.name}`}>Remove</button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

// ── Permissions Check: separate OOBE step ──

export const SetupPermissions = () => {
  const [permissions, setPermissions] = useState<Record<string, string>>({});
  const [checking, setChecking] = useState(true);
  const [expandedHint, setExpandedHint] = useState<string | null>(null);

  const checkPermissions = async () => {
    setChecking(true);
    const r = await request<Record<string, string>>(`${API}/permissions/check`);
    if (r.ok) setPermissions(r.data);
    setChecking(false);
  };

  useEffect(() => { checkPermissions(); }, []);

  const openSettings = async (apiKey: string) => {
    await request(`${API}/permissions/request/${apiKey}`, { method: 'POST' });
    // Re-check after a delay (user needs time to toggle in System Settings)
    setTimeout(checkPermissions, 5000);
  };

  const permItems = [
    {
      key: 'screen_recording',
      apiKey: 'screen',
      label: 'Screen Recording',
      description: 'Lets agents see your screen and take screenshots',
      hint: 'Click "Open Settings" first so macOS lists it, then turn on "node" or "screencapture". Not listed? Click "+", press Cmd+Shift+G, and paste what "which node" prints in Terminal.',
    },
    {
      key: 'accessibility',
      apiKey: 'accessibility',
      label: 'Accessibility',
      description: 'Lets agents control the mouse and keyboard',
      hint: 'In System Settings, Privacy & Security, Accessibility, click "+" and add /opt/homebrew/bin/cliclick (Apple Silicon) or /usr/local/bin/cliclick (Intel). Not there? Type "which cliclick" in Terminal and add that path.',
    },
    {
      key: 'full_disk',
      apiKey: 'full-disk-access',
      label: 'Full Disk Access',
      description: 'Lets agents read protected files, such as your iMessages',
      hint: `${fullDiskAccessInstructions(permissions.serverExecPath)} ${FULL_DISK_ACCESS_VERIFY}`,
    },
    {
      key: 'automation',
      apiKey: 'automation',
      label: 'Automation (AppleScript)',
      description: 'Lets agents send iMessages and control apps',
      hint: `${automationInstructions(permissions.serverExecPath)} ${AUTOMATION_VERIFY}`,
    },
  ];

  // Three states because `unknown` is a real server answer (e.g. Accessibility without
  // cliclick); folding it into denied would accuse an owner of denying what they never denied.
  const statusOf = (key: string): string => permissions[key] ?? 'unknown';
  const allGranted = permItems.every(item => statusOf(item.key) === 'granted');
  const anyDenied = permItems.some(item => statusOf(item.key) === 'denied');
  const unprobeable = permItems.filter(item => statusOf(item.key) === 'unknown').length;

  return (
    <div className="space-y-4">
      <p className="scard__desc">
        These let your agents use your Mac. They are optional; you can grant them later in System Settings.
      </p>

      <p className="fhelp">The Dojo runs as "node", so grant them to node, not Terminal.</p>

      <div className="glass-nested rounded-xl p-4 divide-y divide-gray-700">
        {permItems.map((item) => {
          const status = permissions[item.key] ?? 'unknown';
          const icon = status === 'granted' ? '\u2705' : status === 'denied' ? '\u274C' : '\u2753';
          const isExpanded = expandedHint === item.key;

          return (
            <div key={item.key} className="py-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="text-lg" aria-hidden="true">{icon}</span>
                  <div className="min-w-0 break-words">
                    <span className="text-sm text-ui/90">{item.label}</span>
                    <p className="fhelp">{item.description}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {status === 'granted' ? (
                    <span className="fhelp">Granted</span>
                  ) : (
                    <>
                      <button onClick={() => setExpandedHint(isExpanded ? null : item.key)} className="link" aria-expanded={isExpanded}>
                        {isExpanded ? 'Hide help' : 'Help'}
                      </button>
                      <button onClick={() => openSettings(item.apiKey)} className="btn btn--sm">
                        Open Settings
                      </button>
                    </>
                  )}
                </div>
              </div>

              {isExpanded && status !== 'granted' && <div className="note--info mt-2 ml-9 break-words">{item.hint}</div>}
            </div>
          );
        })}
      </div>

      {checking && <p className="fhelp animate-pulse">Checking...</p>}

      <div className="flex items-center justify-between gap-2">
        <button onClick={checkPermissions} className="link">
          Check again
        </button>
        {allGranted && <span className="fhelp">All permissions granted</span>}
        {!allGranted && !anyDenied && unprobeable > 0 && (
          <span className="fhelp">
            Nothing is blocked. The Dojo cannot check {unprobeable === 1 ? 'one row' : `${unprobeable} rows`} from here; see Help.
          </span>
        )}
      </div>
    </div>
  );
};
