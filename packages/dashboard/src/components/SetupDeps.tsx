import { fullDiskAccessInstructions, FULL_DISK_ACCESS_VERIFY } from '@dojo/shared';
import { useState, useEffect, useCallback } from 'react';
import { request } from '../lib/api';
import { automationInstructions, AUTOMATION_VERIFY } from '../lib/automation-permission';
import { StandardModels } from './settings/StandardModels';
import { StepBody } from './SetupFrame';
import { Button, Dots, Icon, Note, Question, Row, Loading } from './ui';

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

const gb = (bytes: number): string => (bytes >= 2 ** 30 ? `${(bytes / 2 ** 30).toFixed(1)} GB` : `${Math.round(bytes / 2 ** 20)} MB`);

// ── Dep check item ──

const DEP_WORD: Record<DepStatus, string> = {
  checking: 'Checking', installing: 'Installing', installed: 'Installed', failed: 'Failed', 'not-installed': 'Not installed',
};

const DepItem = ({ label, status, detail, error, onRetry }: {
  label: string;
  status: DepStatus;
  detail: string;
  error?: string;
  onRetry?: () => void;
}) => (
  <Row name={label} help={detail} control={
    <>
      <span role="img" aria-label={DEP_WORD[status]} data-tip={DEP_WORD[status]} className={status === 'installed' ? 'text-good' : status === 'failed' ? 'text-error' : 'text-ink-3'}>
        {status === 'installing' || status === 'checking' ? <Dots />
          : <Icon name={status === 'installed' ? 'check' : status === 'failed' ? 'x' : 'minus'} />}
      </span>
      {(status === 'failed' || status === 'not-installed') && onRetry && (
        <Button small onClick={onRetry} aria-label={`${status === 'failed' ? 'Retry' : 'Install'} ${label}`}>
          {status === 'failed' ? 'Retry' : 'Install'}
        </Button>
      )}
    </>
  }>
    {error && <Note kind="error">{error}</Note>}
  </Row>
);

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
  const [removing, setRemoving] = useState<{ name: string; busy?: boolean; refused?: string } | null>(null);   // the model asked about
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
    setDepErrors({});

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
      setDepErrors({ check: result.error });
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
    setRemoving({ name, busy: true });
    const r = await request(`${API}/ollama/models/${encodeURIComponent(name)}`, { method: 'DELETE' });
    if (r.ok) await loadInstalledModels();
    setRemoving(r.ok ? null : { name, refused: r.error });
  };

  const hasFailed = [deps.ollama, deps.cliclick, deps.playwright, deps.nomic, deps.gws, deps.gcloud].some(s => s === 'failed');

  const pct = pullProgress && pullProgress.total > 0 ? Math.round((pullProgress.completed / pullProgress.total) * 100) : null;
  const speed = pullProgress && pullElapsed > 0 && pullProgress.completed > 0 ? `${(pullProgress.completed / 1048576 / pullElapsed).toFixed(1)} MB/s` : null;

  return (
    <div className="space-y-6">
      <StepBody lead="What the Dojo needs. Whatever is missing is installed now; this can take a few minutes.">
        {depErrors.check && <Note kind="error">{depErrors.check}</Note>}
        {hasFailed && !allInstalling && <Button onClick={installAllMissing}>Retry all</Button>}
        <div>
        <DepItem label="Node.js" status={deps.node} detail="Runs the Dojo" />
        <DepItem label="Homebrew" status={deps.brew} detail="Installs the other tools" />
        <DepItem
          label="Ollama"
          status={deps.ollama}
          detail={deps.ollamaRunning ? 'Running' : deps.ollama === 'installed' ? 'Installed, not running yet' : 'Runs models on this Mac'}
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
      </StepBody>

      {phase === 'models' && deps.ollamaRunning && deps.nomic === 'installed' && (
        <>
          <div className="card">
            <h2 className="t-title mb-1.5">Dojo's two models</h2>
            <p className="t-desc mb-3">
              One answers the Dojo's yes/no questions, the other writes titles, and memory summaries when an agent's own
              model cannot be reached. They run on this Mac and download by themselves.
            </p>
            <StandardModels repair />
          </div>

          <div className="card space-y-4">
            <div>
              <h2 className="t-title mb-1.5">Models for your agents</h2>
              <p className="t-desc">Optional. Download a local model, or skip this and use cloud models.</p>
            </div>

            <div className="flex gap-2">
              <input
                value={manualModel}
                onChange={(e) => setManualModel(e.target.value)}
                placeholder="Model name, e.g. llama3.3"
                aria-label="Model name"
              />
              <Button busy={pulling !== null} onClick={() => pullModel(manualModel.trim())} disabled={!manualModel.trim()}>Download</Button>
            </div>

            {pulling && (
              <div className="space-y-1.5">
                <div className="flex justify-between gap-2">
                  <span className="t-field min-w-0 break-words">{/verifying|writing/.test(pullProgress?.status ?? '') ? 'Verifying' : 'Downloading'} {pulling}</span>
                  <span className="t-desc shrink-0">{Math.floor(pullElapsed / 60)}m {pullElapsed % 60}s</span>
                </div>
                <div className="bar"><i style={{ width: `${pct ?? 0}%` }} /></div>
                <p className="t-desc">
                  {pct === null ? <Loading inline label="Starting..." /> : [`${pct}%`, `${gb(pullProgress!.completed)} of ${gb(pullProgress!.total)}`, speed].filter(Boolean).join(' · ')}
                </p>
                <p className="t-desc">Stay on this page, or the download stops.</p>
              </div>
            )}

            {pullError && <Note kind="error">{pullError}</Note>}

            {installedModels.length > 0 && (
              <div>
                <h3 className="t-label">Installed models</h3>
                {installedModels.map((m) => {
                  const isEmbedding = m.name.includes('embed');
                  return (
                    <Row key={m.name} name={m.name} help={`${gb(m.size)}${isEmbedding ? ', for memory search' : ''}`}
                      control={!isEmbedding && !m.protected && <Button kind="danger" small onClick={() => setRemoving({ name: m.name })} aria-label={`Remove ${m.name}`}>Remove</Button>}>
                      {removing?.name === m.name && (
                        <Question ask="Remove this model from this Mac?" yes="Remove" busy={removing.busy} onYes={() => removeModel(m.name)} onCancel={() => setRemoving(null)}>
                          {removing.refused && <Note kind="error">{removing.refused}</Note>}
                        </Question>
                      )}
                    </Row>
                  );
                })}
              </div>
            )}
          </div>
        </>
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
  const STATE = {
    granted: { icon: 'check', color: 'text-good', word: 'Granted' },
    denied: { icon: 'x', color: 'text-error', word: 'Not granted' },
    unknown: { icon: 'info', color: 'text-ink-3', word: 'The Dojo cannot check this from here. Tap the name to see how.' },
  } as const;

  return (
    <StepBody lead="These let your agents use your Mac. They are optional; you can grant them later in System Settings.">
      <div>
        {permItems.map((item) => {
          const key = (permissions[item.key] ?? 'unknown') as keyof typeof STATE;
          const state = STATE[key] ?? STATE.unknown;
          const granted = key === 'granted';
          return (
            <Row
              key={item.key} name={item.label} help={item.description}
              open={expandedHint === item.key}
              onToggle={granted ? undefined : () => setExpandedHint(expandedHint === item.key ? null : item.key)}
              control={
                <>
                  <span role="img" aria-label={state.word} data-tip={state.word} className={state.color}><Icon name={state.icon} /></span>
                  {!granted && <Button small onClick={() => openSettings(item.apiKey)}>Open Settings</Button>}
                </>
              }
            >
              {!granted && <p className="t-body text-ink-2 break-words">{item.hint}</p>}
            </Row>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button busy={checking} onClick={checkPermissions}>Check again</Button>
        <span className="t-desc">The Dojo runs as "node", so grant them to node, not Terminal.</span>
      </div>
    </StepBody>
  );
};
