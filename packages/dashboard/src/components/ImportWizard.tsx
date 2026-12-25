import { useState, useRef, useEffect, useCallback, type DragEvent } from 'react';
import type { ExportManifest, PostMigrationCheck } from '@dojo/shared';
import { useWebSocket } from '../hooks/useWebSocket';
import { request, getVersion } from '../lib/api';
import { waitForRestart } from '../lib/wait-for-restart';
import { useUnmountSignal } from '../lib/use-unmount-signal';
import { StepDots } from './SetupFrame';
import { Button, Check, Dialog, Field, Icon, Note, Question, Row, Loading } from './ui';

type WizardStep = 'upload' | 'scan' | 'restore' | 'deps' | 'setup';
const STEP_ORDER: WizardStep[] = ['upload', 'scan', 'restore', 'deps', 'setup'];
const STEP_LABELS: Record<WizardStep, string> = {
  upload: 'Upload', scan: 'Scan', restore: 'Restore', deps: 'Install', setup: 'Set up',
};

interface Props {
  /** OOBE (embedded, "Enter the Dojo") vs authed Settings (modal, "Done"). */
  isOobe?: boolean;
  /** Render inside a centered modal (Settings) vs embedded in the page (OOBE). */
  asModal?: boolean;
  /** Jump straight to a step (e.g. 'setup' when resuming from the banner). */
  initialStep?: WizardStep;
  /** Called when the user finishes/closes after a successful import. */
  onComplete?: () => void;
  /** Called to dismiss the wizard without finishing (modal X / cancel). */
  onClose?: () => void;
}

interface Preflight {
  manifest: ExportManifest;
  integrityOk: boolean;
  passwordOk: boolean;
  diskOk: boolean;
  needBytes: number;
  freeBytes: number | null;
}

const fmtBytes = (n: number | null | undefined): string => {
  if (!n && n !== 0) return '-';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n, i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${u[i]}`;
};

const MARKS = { ok: ['check', 'text-good', 'Done'], bad: ['x', 'text-error', 'Not right'], todo: ['alert', 'text-warn', 'Needs you'] } as const;
const Mark = ({ state }: { state: keyof typeof MARKS | 'busy' }) => {
  if (state === 'busy') return <Loading inline label="Working" />;
  const [icon, color, word] = MARKS[state];
  return <span role="img" aria-label={word} className={color}><Icon name={icon} /></span>;
};

export const ImportWizard = ({ isOobe = false, asModal = false, initialStep, onComplete, onClose }: Props) => {
  // ONE mount, authenticated. The leading `/api` belongs to `lib/api`'s door.
  const apiBase = '/migration';
  const { subscribe } = useWebSocket();

  const [step, setStep] = useState<WizardStep>(initialStep ?? 'upload');
  const [file, setFile] = useState<File | null>(null);
  const [manifest, setManifest] = useState<ExportManifest | null>(null);
  const [password, setPassword] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // scan
  const [scanning, setScanning] = useState(false);
  const [preflight, setPreflight] = useState<Preflight | null>(null);
  // When the export carries a named Cloudflare tunnel, the user must confirm
  // they've turned it off on the OLD dojo before we proceed (two dojos can't
  // share one named tunnel + key).
  const [ackTunnel, setAckTunnel] = useState(false);

  // restore
  const [restoreProgress, setRestoreProgress] = useState<{ progress: number; message: string }>({ progress: 0, message: '' });
  const [restoring, setRestoring] = useState(false);

  // deps
  const [depRunning, setDepRunning] = useState(false);
  const [depLines, setDepLines] = useState<string[]>([]);
  const [depDone, setDepDone] = useState(false);
  const [depFailed, setDepFailed] = useState(false);
  const [showLog, setShowLog] = useState(false);

  // setup / checks
  const [checks, setChecks] = useState<PostMigrationCheck[]>([]);
  const [markedDone, setMarkedDone] = useState<Set<string>>(new Set());
  const [busyCta, setBusyCta] = useState<string | null>(null);
  // The previous Dojo folder the import set aside, while it is still on this Mac.
  const [askOldCopy, setAskOldCopy] = useState(false);
  const [oldCopy, setOldCopy] = useState<{ path: string; bytes: number } | null>(null);
  const closeSignal = useUnmountSignal();

  // Ollama model downloads, mirroring OOBE: one at a time, poll byte progress,
  // surface the real error, retry per model.
  const [pullingModel, setPullingModel] = useState<string | null>(null);
  const [modelProgress, setModelProgress] = useState<{ completed: number; total: number; status: string } | null>(null);
  const [modelDone, setModelDone] = useState<Set<string>>(new Set());
  const [modelErr, setModelErr] = useState<Record<string, string>>({});
  const daemonStartedRef = useRef(false);

  // Live WS wiring for the lifetime of the wizard.
  useEffect(() => {
    const unsubs = [
      subscribe('migration:progress', (e) => {
        if (e.type === 'migration:progress') setRestoreProgress({ progress: e.data.progress, message: e.data.message });
      }),
      subscribe('migration:depsetup', (e) => {
        if (e.type !== 'migration:depsetup') return;
        const { line, done, ok } = e.data;
        if (typeof line === 'string') setDepLines((prev) => [...prev.slice(-400), line]);
        if (done) { setDepRunning(false); setDepDone(true); setDepFailed(!ok); }
      }),
      subscribe('migration:checks', (e) => {
        if (e.type === 'migration:checks') setChecks(e.data.checks);
      }),
    ];
    return () => unsubs.forEach((u) => u());
  }, [subscribe]);

  const loadStatus = async () => {
    const result = await request<{ checks?: PostMigrationCheck[]; oldCopy?: { path: string; bytes: number } | null }>(`${apiBase}/import/status`);
    if (result.ok) { setChecks(result.data.checks || []); setOldCopy(result.data.oldCopy ?? null); }
  };

  // Resume case (opened straight at 'setup' from the banner): load the checks.
  useEffect(() => {
    if (step === 'setup' && checks.length === 0) void loadStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  // The "done" frame can be missed (a dropped socket), so the installer's state is read too.
  useEffect(() => {
    if (!depRunning) return;
    const id = setInterval(async () => {
      const result = await request<{ installing?: boolean }>(`${apiBase}/import/status`);
      if (result.ok && result.data.installing === false) { setDepRunning(false); setDepDone(true); }
    }, 5000);
    return () => clearInterval(id);
  }, [depRunning]);

  // When deps finish, pull the latest checks (they also arrive via WS) and move to the guided step.
  useEffect(() => {
    if (depDone) void loadStatus().then(() => setStep('setup'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [depDone]);

  // ── Step actions ──

  const handleFile = async (selected: File) => {
    setError(null); setManifest(null); setFile(selected);
    const result = await request<ExportManifest>(`${apiBase}/manifest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: selected,
    });
    if (result.ok) setManifest(result.data);
    else { setError(result.error || 'Invalid export file'); setFile(null); }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault(); setDragOver(false);
    const f = e.dataTransfer.files[0];
    if (f?.name.endsWith('.zip')) handleFile(f);
    else setError('Please drop a .zip file');
  };

  const runScan = async () => {
    if (!file) return;
    setStep('scan'); setScanning(true); setPreflight(null); setError(null);
    const result = await request<typeof preflight>(`${apiBase}/preflight`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Export-Password': encodeURIComponent(password) },
      body: file,
    });
    // The server tries the password only on a sound file. A wrong one goes back to its field, with the file kept.
    if (result.ok && result.data?.integrityOk && !result.data.passwordOk) {
      setStep('upload');
      setError('That is not the password of this file. Type it again.');
    } else if (result.ok) setPreflight(result.data);
    else setError(result.error || 'Scan failed');
    setScanning(false);
  };

  const runRestore = useCallback(async () => {
    if (!file) return;
    setRestoring(true); setError(null);
    setRestoreProgress({ progress: 2, message: '' });
    const before = await getVersion();
    const result = await request<{ checks?: PostMigrationCheck[] }>(`${apiBase}/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Export-Password': encodeURIComponent(password) },
      body: file,
    });
    if (result.ok) {
      setChecks(result.data.checks || []);
      // The Dojo restarts itself onto the imported data; the installer runs on the new process.
      setRestoreProgress({ progress: 100, message: 'Restored. Dojo is restarting onto your data…' });
      await waitForRestart({ expectedVersion: null, previousVersion: before.ok ? before.data.version : null,
        previousStartedAt: before.ok ? before.data.startedAt : undefined, signal: closeSignal(),
        onStatus: (message) => setRestoreProgress({ progress: 100, message }) });
      setStep('deps');
    } else {
      setError(result.error || 'Import failed');
    }
    setRestoring(false);
  }, [file, password, apiBase]);

  const runDeps = useCallback(async () => {
    setDepRunning(true); setDepDone(false); setDepFailed(false); setDepLines([]); setError(null);
    const result = await request(`${apiBase}/run-dependency-setup`, { method: 'POST' });
    if (!result.ok) { setError(result.error || 'Could not start the installer'); setDepRunning(false); setDepDone(true); setDepFailed(true); }
  }, [apiBase]);

  // Auto-run restore on entering the step; auto-run deps on entering that step.
  const restoreStartedRef = useRef(false);
  const depsStartedRef = useRef(false);
  useEffect(() => {
    if (step === 'restore' && !restoreStartedRef.current) { restoreStartedRef.current = true; void runRestore(); }
    if (step === 'deps' && !depsStartedRef.current) { depsStartedRef.current = true; void runDeps(); }
  }, [step, runRestore, runDeps]);

  const deleteOldCopy = async () => {
    setBusyCta('old-copy'); setError(null);
    const result = await request(`${apiBase}/import/old-copy/delete`, { method: 'POST' });
    if (result.ok) setOldCopy(null); else setError(result.error || 'Could not delete the old copy.');
    setBusyCta(null);
  };

  const recheck = async () => {
    const result = await request<{ checks?: PostMigrationCheck[] }>(`${apiBase}/import/recheck`, { method: 'POST' });
    if (result.ok) setChecks(result.data.checks || []);
  };

  const openSystemSettings = async (pane: string) => {
    setBusyCta(`sys-${pane}`);
    setError(null);
    const result = await request(`/setup/permissions/request/${pane}`, { method: 'POST' });
    if (!result.ok) setError(result.error || "Couldn't open System Settings.");
    // The user needs a moment to toggle the permission; auto re-check after.
    else setTimeout(() => { void recheck(); }, 6000);
    setBusyCta(null);
  };

  // Start an OAuth reconnect right here. target is "<provider>:<accountId>" for a
  // specific account, or just "<provider>" for the primary (legacy). POST
  // /api/<provider>/connect → open the returned authUrl so the user signs in
  // (the redirect resolves on localhost), then auto re-check.
  const reconnectOAuth = async (target: string) => {
    const [provider, accountId] = target.split(':');
    // Open a real new TAB synchronously inside the click handler so the browser
    // keeps the user-gesture and doesn't silently block it (a featured popup, or
    // any window.open AFTER the await, gets blocked). We point the tab at the
    // authUrl once the connect call returns.
    const tab = window.open('about:blank', '_blank');
    setBusyCta(`oauth-${target}`);
    setError(null);
    const qs = accountId ? `?accountId=${encodeURIComponent(accountId)}` : '?slot=agent';
    const result = await request<{ authUrl?: string }>(`/${provider}/connect${qs}`, { method: 'POST' });
    if (result.ok && result.data?.authUrl) {
      if (tab) tab.location.href = result.data.authUrl;
      else window.open(result.data.authUrl, '_blank'); // fallback: a new tab
      // Re-check after the user has had time to finish the browser sign-in.
      setTimeout(() => { void recheck(); }, 8000);
    } else {
      if (tab) tab.close();
      setError((result.ok ? undefined : result.error)
        || 'Could not start the sign-in. During first setup, finish entering the Dojo, then reconnect in Settings.');
    }
    setBusyCta(null);
  };

  const rerunInstaller = async () => {
    setStep('deps'); depsStartedRef.current = false;
  };

  // ── Ollama model downloads (mirror OOBE: stream progress, real errors, retry) ──
  // Poll byte progress while a pull is in flight.
  useEffect(() => {
    if (!pullingModel) return;
    const id = setInterval(async () => {
      const result = await request<{ model: string; completed: number; total: number; status: string }>(
        '/setup/ollama/pull-progress',
      );
      if (result.ok && result.data && result.data.model === pullingModel) {
        setModelProgress({ completed: result.data.completed, total: result.data.total, status: result.data.status });
      }
    }, 1000);
    return () => clearInterval(id);
  }, [pullingModel]);

  const pullModel = useCallback(async (model: string) => {
    setModelErr((e) => { const n = { ...e }; delete n[model]; return n; });
    setPullingModel(model);
    setModelProgress({ completed: 0, total: 0, status: 'starting' });
    // brew install doesn't start the daemon: make sure it's up before the first pull.
    if (!daemonStartedRef.current) {
      daemonStartedRef.current = true;
      await request('/setup/deps/install/ollama-start', { method: 'POST' }); // best effort
    }
    const result = await request('/setup/ollama/pull', {
      method: 'POST',
      body: JSON.stringify({ model }),
    });
    if (result.ok) { setModelDone((d) => new Set(d).add(model)); await recheck(); } // the banner counts the server's checks
    else setModelErr((e) => ({ ...e, [model]: result.error || 'Download failed' }));
    setPullingModel(null);
    setModelProgress(null);
  }, []);

  const pullAllModels = useCallback(async (models: string[]) => {
    for (const m of models) {
      if (modelDone.has(m)) continue;
      await pullModel(m); // sequential: server tracks one pull at a time
    }
  }, [pullModel, modelDone]);

  // ── CTA renderer ──
  const renderCta = (chk: PostMigrationCheck) => {
    const cta = chk.cta;
    if (!cta) return null;
    if (cta.type === 'link') {
      // OOBE isn't authed yet, so settings links would bounce to login: show the
      // path as guidance instead; in the authed dashboard render a real link.
      return isOobe
        ? <span className="t-desc">After entering the Dojo: {cta.label}</span>
        : <a href={cta.target} className="btn btn--quiet btn--s">{cta.label}</a>;
    }
    if (cta.type === 'open_system_settings') {
      return <Button small onClick={() => openSystemSettings(cta.target || 'full_disk')} disabled={busyCta === `sys-${cta.target}`}>{cta.label}</Button>;
    }
    if (cta.type === 'reconnect_oauth') {
      const p = cta.target || 'google';
      return <Button small busy={busyCta === `oauth-${p}`} onClick={() => reconnectOAuth(p)}>{cta.label}</Button>;
    }
    if (cta.type === 'run_installer') {
      return <Button small onClick={rerunInstaller}>{cta.label}</Button>;
    }
    if (cta.type === 'recheck') {
      return <Button small onClick={recheck}>{cta.label}</Button>;
    }
    return null;
  };

  // For what nothing can check: the user says it is done.
  const markDone = (id: string) => <Button kind="word" small onClick={() => setMarkedDone((p) => new Set(p).add(id))}>Mark done</Button>;

  // ── Derived ──
  // Scan passes when the archive is sound AND, if it carries a named Cloudflare
  // tunnel, the user has confirmed they turned it off on the old dojo.
  const tunnelAckNeeded = !!preflight?.manifest.contents.cloudflare_named_tunnel;
  const scanPass = !!preflight && preflight.integrityOk && preflight.passwordOk && preflight.diskOk
    && (!tunnelAckNeeded || ackTunnel);
  // Email accounts get their own always-visible section (✓ connected / ⚠ reconnect)
  // so they never hide in the collapsed "migrated automatically" list: pull them
  // out of every other bucket by id-prefix.
  const isEmailAccount = (id: string) => id.startsWith('google-account-') || id.startsWith('microsoft-account-');
  const emailAccounts = checks.filter((c) => isEmailAccount(c.id));
  // Ollama models get their own section with download progress + retry: pull
  // them out of the other lists.
  const ollamaModels = checks.filter((c) => c.id.startsWith('ollama-model-'));
  // Everything else that is not ok needs the user, whichever group the server filed it under.
  const actionCards = checks.filter((c) => c.category !== 'technique' && c.status !== 'ok' && !markedDone.has(c.id) && !isEmailAccount(c.id) && !c.id.startsWith('ollama-model-'));
  const techniqueCards = checks.filter((c) => c.category === 'technique' && !markedDone.has(c.id));
  const automated = checks.filter((c) => c.status === 'ok' && !c.id.startsWith('ollama-model-') && !isEmailAccount(c.id) && (c.category === 'automated' || !c.category));
  const missingModels = ollamaModels.filter((m) => m.status !== 'ok' && !modelDone.has(m.label)).length;
  const emailNeedsAuth = emailAccounts.filter((a) => a.status !== 'ok').length;
  const remaining = actionCards.length + techniqueCards.length + emailNeedsAuth;

  // ── Step bodies ──
  let body: React.ReactNode = null;

  if (step === 'upload') {
    body = (
      <>
        {!file ? (
          <button
            type="button"
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            onClick={() => fileInputRef.current?.click()}
            className={`empty w-full cursor-pointer ${dragOver ? 'text-accent' : ''}`}
          >
            Drop the dojo-export.zip from your other Mac here, or click to choose it
          </button>
        ) : (
          <Row name={file.name} help={`${fmtBytes(file.size)}${manifest ? ` · from ${manifest.exported_from.hostname}` : ''}`}
            control={<>{!manifest && <Loading inline label="Reading the file..." />}<Button kind="word" small onClick={() => { setFile(null); setManifest(null); }}>Change</Button></>} />
        )}
        <input ref={fileInputRef} type="file" accept=".zip" className="hidden"
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) handleFile(f); }} />
        <Field label="Export password">
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
      </>
    );
  } else if (step === 'scan') {
    const has = preflight?.manifest.contents;
    body = (
      <>
        {scanning && <Row name="Checking the file and password" help="Nothing on this Mac changes yet." control={<Mark state="busy" />} />}
        {preflight && has && (
          <div>
            <Row name="File check" help={preflight.integrityOk ? 'Complete and undamaged' : 'Damaged, export it again'} control={<Mark state={preflight.integrityOk ? 'ok' : 'bad'} />} />
            {preflight.passwordOk && <Row name="Password" help="Correct" control={<Mark state="ok" />} />}
            <Row name="Disk space" help={`${fmtBytes(preflight.freeBytes)} free · needs ~${fmtBytes(preflight.needBytes)}`} control={<Mark state={preflight.diskOk ? 'ok' : 'bad'} />} />
            <Row name="This export contains">
              <div className="t-desc break-words">
                <p>{has.agents_count} agents · {has.techniques_count} techniques · {has.vault_entries_count} vault entries</p>
                <p>Database {fmtBytes(has.database_size_bytes)} · Providers: {has.providers.join(', ') || 'none'}</p>
                {has.google_workspace_connected && <p>Google Workspace: {has.google_workspace_email}</p>}
                {has.ollama_models.length > 0 && <p>Ollama models: {has.ollama_models.join(', ')}</p>}
              </div>
            </Row>
          </div>
        )}
        {tunnelAckNeeded && (
          <Note kind="warn">
            Its named Cloudflare tunnel can only run on one Mac, or neither connects. On the old Mac, open Settings,
            Dojo, Remote access and turn it off.
            <Check label="I turned off the tunnel on my old Dojo." checked={ackTunnel} onChange={setAckTunnel} />
          </Note>
        )}
        {!isOobe && <Note kind="warn">This replaces the Dojo on this Mac. It is backed up first.</Note>}
      </>
    );
  } else if (step === 'restore') {
    body = (
      <>
        <p className="t-body">Restoring your agents, files and keys.</p>
        <div className="bar"><i style={{ width: `${Math.max(2, restoreProgress.progress)}%` }} /></div>
        {!error && (restoreProgress.message ? <p className="t-desc break-words">{restoreProgress.message}</p> : restoring && <Loading inline label="Working..." />)}
      </>
    );
  } else if (step === 'deps') {
    body = (
      <Row name={!depDone ? 'Installing…' : depFailed ? 'Some installs failed' : 'Installed.'} help="What your Dojo and its techniques need. This can take a few minutes."
        control={<><Mark state={!depDone ? 'busy' : depFailed ? 'bad' : 'ok'} /><Button kind="word" small onClick={() => setShowLog((s) => !s)}>{showLog ? 'Hide log' : 'Show log'}</Button></>}>
        {showLog && <pre className="max-h-56 overflow-auto t-value well p-2 whitespace-pre-wrap break-all">{depLines.join('\n') || <Loading inline label="Starting..." />}</pre>}
      </Row>
    );
  } else { // setup
    const toPull = ollamaModels.filter((m) => m.status !== 'ok' && !modelDone.has(m.label)).map((m) => m.label);
    body = (
      <>
        <div className="flex items-center justify-between gap-2">
          <p className="t-body">
            {checks.length === 0 ? 'Press Re-check to see what is left.' : remaining === 0 && missingModels === 0
              ? 'Your Dojo is set up and matches the original.'
              : [remaining > 0 && `${remaining} item${remaining === 1 ? ' needs' : 's need'} you`, missingModels > 0 && `${missingModels} model${missingModels === 1 ? '' : 's'} to download`].filter(Boolean).join(', plus ') + '.'}
          </p>
          <Button small onClick={recheck}>Re-check</Button>
        </div>

        {actionCards.length > 0 && (
          <div>
            <h3 className="t-label">Needs you</h3>
            {actionCards.map((c) => <Row key={c.id} name={c.label} help={c.detail} control={renderCta(c) ?? markDone(c.id)} />)}
          </div>
        )}

        {emailAccounts.length > 0 && (
          <div>
            <h3 className="t-label">Email accounts</h3>
            {emailAccounts.map((c) => (
              <Row key={c.id} name={c.label} help={c.status === 'ok' ? 'Signed in on this Mac.' : c.detail} control={c.status === 'ok' ? <Mark state="ok" /> : renderCta(c)} />
            ))}
          </div>
        )}

        {techniqueCards.length > 0 && (
          <div>
            <h3 className="t-label">Technique setup</h3>
            {techniqueCards.map((c) => (
              <Row key={c.id} name={c.label} control={markDone(c.id)}>
                {(c.detailItems ?? []).map((it, i) => (
                  <p key={i} className="t-desc break-words">{it.text}</p>
                ))}
              </Row>
            ))}
          </div>
        )}

        {ollamaModels.length > 0 && (
          <div>
            <div className="flex items-center justify-between">
              <h3 className="t-label">Local models</h3>
              {toPull.length > 1 && <Button small busy={pullingModel !== null} onClick={() => pullAllModels(toPull)}>Download all</Button>}
            </div>
            {ollamaModels.map(({ id, label: name, status }) => {
              const done = status === 'ok' || modelDone.has(name);
              const active = pullingModel === name;
              const { completed = 0, total = 0 } = (active && modelProgress) || {};
              return (
                <Row key={id} name={name} help={active ? `${fmtBytes(completed)}${total > 0 ? ` of ${fmtBytes(total)}` : ''}` : undefined}
                  control={done ? <Mark state="ok" /> : active ? <Mark state="busy" />
                    : <Button small onClick={() => pullModel(name)} disabled={!!pullingModel}>{modelErr[name] ? 'Retry' : 'Download'}</Button>}>
                  {active ? <div className="bar"><i style={{ width: `${total > 0 ? Math.max(3, (100 * completed) / total) : 3}%` }} /></div>
                    : modelErr[name] && <Note kind="error">{modelErr[name]}</Note>}
                </Row>
              );
            })}
          </div>
        )}

        {oldCopy && (
          <Row name="Your old Dojo folder is still on this Mac" help={`${fmtBytes(oldCopy.bytes)} · ${oldCopy.path}`}
            control={<Button kind="danger" small onClick={() => setAskOldCopy(true)}>Delete the old copy</Button>}>
            {askOldCopy && (
              <Question ask="Delete this folder for good?" yes="Delete" busy={busyCta === 'old-copy'} onYes={() => { void deleteOldCopy(); }} onCancel={() => setAskOldCopy(false)} />
            )}
          </Row>
        )}

        {automated.length > 0 && (
          <details>
            <summary className="t-field">Moved over by itself ({automated.length})</summary>
            {automated.map((c) => (
              <Row key={c.id} name={c.label} control={<Mark state="ok" />} />
            ))}
          </details>
        )}
      </>
    );
  }

  // Closing would not stop what runs on the server.
  const locked = scanning || restoring || depRunning || pullingModel !== null;
  const content = (
    <div className="space-y-4">
      <div className={asModal ? 'space-y-4' : 'card space-y-4'}>
        {body}
        {error && (
          <Note kind="error">
            {error}
            {step === 'restore' && <> <button type="button" className="link" onClick={() => { void runRestore(); }}>Retry</button></>}
          </Note>
        )}
      </div>
      <div className="stepnav">
        <Button kind="word" onClick={onClose} disabled={locked}>{step === 'setup' ? 'Close' : 'Cancel'}</Button>
        <StepDots count={STEP_ORDER.length} at={STEP_ORDER.indexOf(step)} name={STEP_LABELS[step]} />
        {step === 'upload' && <Button kind="main" onClick={runScan} disabled={!file || !manifest || password.length < 8}>Scan</Button>}
        {step === 'scan' && <Button kind="main" onClick={() => setStep('restore')} disabled={!scanPass}>Import</Button>}
        {step === 'setup' && <Button kind="main" onClick={() => onComplete?.()}>{isOobe ? 'Enter the Dojo' : 'Done'}</Button>}
      </div>
    </div>
  );

  if (!asModal) return content;

  // Once the import is in, nothing typed for it is left to lose.
  return (
    <Dialog title="Import a Dojo" size="wide" locked={locked} unsaved={step === 'deps' || step === 'setup' ? false : undefined} onClose={() => onClose?.()}>
      {content}
    </Dialog>
  );
};
