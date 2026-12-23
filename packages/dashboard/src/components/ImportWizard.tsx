import { useState, useRef, useEffect, useCallback, type DragEvent } from 'react';
import type { PostMigrationCheck } from '@dojo/shared';
import { useWebSocket } from '../hooks/useWebSocket';
import { request, getVersion } from '../lib/api';
import { waitForRestart } from '../lib/wait-for-restart';
import { useUnmountSignal } from '../lib/use-unmount-signal';
import type { ExportManifest } from './PostMigrationBanner';
import { Button, Dialog, Field, Note, Dots, Icon } from './ui';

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
  freeBytes: number | null;
}

const fmtBytes = (n: number | null | undefined): string => {
  if (!n && n !== 0) return '-';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n, i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${u[i]}`;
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
  const [showLog, setShowLog] = useState(false);

  // setup / checks
  const [checks, setChecks] = useState<PostMigrationCheck[]>([]);
  const [markedDone, setMarkedDone] = useState<Set<string>>(new Set());
  const [busyCta, setBusyCta] = useState<string | null>(null);
  // The previous Dojo folder the import set aside, while it is still on this Mac.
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
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      subscribe('migration:progress', (e: any) => {
        if (e.data) setRestoreProgress({ progress: e.data.progress, message: e.data.message });
      }),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      subscribe('migration:depsetup', (e: any) => {
        const d = e.data || {};
        if (typeof d.line === 'string') setDepLines((prev) => [...prev.slice(-400), d.line]);
        if (d.done) { setDepRunning(false); setDepDone(true); }
      }),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      subscribe('migration:checks', (e: any) => {
        if (e.data?.checks) setChecks(e.data.checks);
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
    if (result.ok) setPreflight(result.data);
    else setError(result.error || 'Scan failed');
    setScanning(false);
  };

  const runRestore = useCallback(async () => {
    if (!file) return;
    setRestoring(true); setError(null);
    setRestoreProgress({ progress: 2, message: 'Starting…' });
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
      await waitForRestart({ expectedVersion: null, previousVersion: before.ok ? before.data.version : null, signal: closeSignal(),
        onStatus: (message) => setRestoreProgress({ progress: 100, message }) });
      setStep('deps');
    } else {
      setError(result.error || 'Import failed');
    }
    setRestoring(false);
  }, [file, password, apiBase]);

  const runDeps = useCallback(async () => {
    setDepRunning(true); setDepDone(false); setDepLines([]); setError(null);
    const result = await request(`${apiBase}/run-dependency-setup`, { method: 'POST' });
    if (!result.ok) { setError(result.error || 'Could not start the installer'); setDepRunning(false); setDepDone(true); }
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
    if (result.ok) setModelDone((d) => new Set(d).add(model));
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
        : <a href={cta.target} className="btn btn--main btn--s">{cta.label}</a>;
    }
    if (cta.type === 'open_system_settings') {
      return <Button kind="main" small onClick={() => openSystemSettings(cta.target || 'full_disk')} disabled={busyCta === `sys-${cta.target}`}>{cta.label}</Button>;
    }
    if (cta.type === 'reconnect_oauth') {
      const p = cta.target || 'google';
      return <Button kind="main" small busy={busyCta === `oauth-${p}`} onClick={() => reconnectOAuth(p)}>{cta.label}</Button>;
    }
    if (cta.type === 'run_installer') {
      return <Button small onClick={rerunInstaller}>{cta.label}</Button>;
    }
    if (cta.type === 'recheck') {
      return <Button small onClick={recheck}>{cta.label}</Button>;
    }
    return null;
  };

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
  const actionCards = checks.filter((c) => c.category === 'action' && c.status !== 'ok' && !markedDone.has(c.id) && !isEmailAccount(c.id));
  const techniqueCards = checks.filter((c) => c.category === 'technique' && !markedDone.has(c.id));
  // Ollama models get their own section with download progress + retry: pull
  // them out of the generic automated list.
  const ollamaModels = checks.filter((c) => c.id.startsWith('ollama-model-'));
  const automated = checks.filter((c) => !c.id.startsWith('ollama-model-') && !isEmailAccount(c.id) && (c.category === 'automated' || (!c.category && c.status === 'ok')));
  const missingModels = ollamaModels.filter((m) => m.status !== 'ok' && !modelDone.has(m.label)).length;
  const emailNeedsAuth = emailAccounts.filter((a) => a.status !== 'ok').length;
  const remaining = actionCards.length + techniqueCards.length + emailNeedsAuth;

  // ── Step bodies ──
  const StatusRow = ({ ok, label, sub }: { ok: boolean | 'pending'; label: string; sub?: string }) => (
    <div className="flex items-start gap-3 py-1.5">
      <span className={`w-5 text-center shrink-0 ${ok === 'pending' ? 'text-busy-ink' : ok ? 'text-good-ink' : 'text-error-ink'}`}>
        {ok === 'pending' ? <Dots /> : ok ? <Icon name="check" small /> : <Icon name="x" small />}
      </span>
      <div className="min-w-0">
        <div className="t-body break-words">{label}</div>
        {sub && <div className="t-desc mt-1.5 break-words">{sub}</div>}
      </div>
    </div>
  );

  let body: React.ReactNode = null;

  if (step === 'upload') {
    body = (
      <div className="space-y-4">
        <p className="t-desc mb-3.5">Pick the <strong>dojo-export.zip</strong> from your other Mac and type its password.</p>
        {!file ? (
          <div
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            onClick={() => fileInputRef.current?.click()}
            className={`border-2 border-dashed round-l p-8 text-center cursor-pointer transition-colors ${dragOver ? 'border-busy-ink' : 'border-hair hover:border-ink-4'}`}
          >
            <p className="t-body">Drop your <strong>dojo-export.zip</strong></p>
            <p className="t-desc mt-1.5">or click to choose it</p>
            <input ref={fileInputRef} type="file" accept=".zip" className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); }} />
          </div>
        ) : (
          <div className="well round-s p-3 flex items-center justify-between">
            <div className="min-w-0">
              <div className="t-body break-all">{file.name}</div>
              <div className="t-desc mt-1.5 break-words">{fmtBytes(file.size)}{manifest ? ` · from ${manifest.exported_from.hostname}` : ' · reading…'}</div>
            </div>
            <button onClick={() => { setFile(null); setManifest(null); }} type="button" className="link shrink-0 ml-3">Change</button>
          </div>
        )}
        <Field label="Export password">
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        {error && <Note kind="error" className="mb-3">{error}</Note>}
      </div>
    );
  } else if (step === 'scan') {
    body = (
      <div className="space-y-4">
        <p className="t-desc mb-3.5">Checking the file. Nothing on this Mac changes yet.</p>
        {scanning && <StatusRow ok="pending" label="Checking the file and password…" />}
        {preflight && (
          <div className="well round-s p-3">
            <StatusRow ok={preflight.integrityOk} label="File check" sub={preflight.integrityOk ? 'Complete and undamaged' : 'Damaged, export it again'} />
            <StatusRow ok={preflight.passwordOk} label="Password" sub={preflight.passwordOk ? 'Correct' : 'Wrong password for this file'} />
            <StatusRow ok={preflight.diskOk} label="Disk space" sub={`${fmtBytes(preflight.freeBytes)} free · needs ~${fmtBytes(preflight.manifest.contents.database_size_bytes * 2)}`} />
          </div>
        )}
        {preflight && (
          <div className="well round-s p-3 t-desc space-y-1 break-words">
            <div className="t-field mb-1">This export contains</div>
            <div>{preflight.manifest.contents.agents_count} agents · {preflight.manifest.contents.techniques_count} techniques · {preflight.manifest.contents.vault_entries_count} vault entries</div>
            <div>Database {fmtBytes(preflight.manifest.contents.database_size_bytes)} · Providers: {preflight.manifest.contents.providers.join(', ') || 'none'}</div>
            {preflight.manifest.contents.google_workspace_connected && <div>Google Workspace: {preflight.manifest.contents.google_workspace_email}</div>}
            {preflight.manifest.contents.ollama_models.length > 0 && <div>Ollama models: {preflight.manifest.contents.ollama_models.join(', ')}</div>}
          </div>
        )}
        {preflight?.manifest.contents.cloudflare_named_tunnel && (
          <Note kind="error" className="mb-3">
            <p className="font-medium">Turn off the Cloudflare tunnel on your old Dojo first</p>
            <p>
              Its <strong>named tunnel</strong> can only run on one Mac, or neither connects. On the old Mac, open{' '}
              <strong>Settings → Dojo → Remote access</strong> and turn it off.
            </p>
            <label className="flex items-start gap-2 cursor-pointer">
              <input type="checkbox" checked={ackTunnel} onChange={(e) => setAckTunnel(e.target.checked)} className="mt-0.5" />
              <span>I&apos;ve turned off the tunnel on my old Dojo.</span>
            </label>
          </Note>
        )}
        {!isOobe && (
          <Note kind="warn" className="mb-3">
            This replaces the Dojo on this Mac. It is backed up first.
          </Note>
        )}
        {error && <Note kind="error" className="mb-3">{error}</Note>}
      </div>
    );
  } else if (step === 'restore') {
    body = (
      <div className="space-y-4">
        <p className="t-desc mb-3.5">Restoring your agents, files and keys.</p>
        <div className="relative h-2 bg-tint-2 round overflow-hidden">
          <div className="absolute inset-y-0 left-0 bg-busy-ink round transition-all duration-300" style={{ width: `${Math.max(2, restoreProgress.progress)}%` }} />
        </div>
        <p className="t-desc mt-1.5 text-center break-words">{restoreProgress.message || (restoring ? 'Working…' : '')}</p>
        {error && (
          <div className="space-y-2">
            <Note kind="error" className="mb-3">{error}</Note>
            <Button kind="main" small onClick={() => { void runRestore(); }}>Retry</Button>
          </div>
        )}
      </div>
    );
  } else if (step === 'deps') {
    body = (
      <div className="space-y-4">
        <p className="t-desc mb-3.5">Installing what your Dojo and its techniques need. This can take a few minutes.</p>
        <div className="flex items-center gap-3">
          <span className={`w-5 text-center ${depDone ? 'text-good-ink' : 'text-busy-ink'}`}>{depDone ? <Icon name="check" small /> : <Dots />}</span>
          <span className="t-body">{depDone ? 'Installed.' : 'Installing…'}</span>
          <button onClick={() => setShowLog((s) => !s)} type="button" className="link ml-auto">{showLog ? 'Hide log' : 'Show log'}</button>
        </div>
        {showLog && (
          <pre className="max-h-56 overflow-auto t-desc well round-s p-2 whitespace-pre-wrap break-all">{depLines.join('\n') || 'Starting…'}</pre>
        )}
        {error && <Note kind="error" className="mb-3">{error}</Note>}
      </div>
    );
  } else { // setup
    body = (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <p className="t-body">
            {remaining === 0 && missingModels === 0
              ? 'Your Dojo is set up and matches the original.'
              : `${remaining} item${remaining === 1 ? '' : 's'} need you${missingModels ? `${remaining ? ', plus' : ''} ${missingModels} model${missingModels === 1 ? '' : 's'} to download` : ''}.`}
          </p>
          <Button small onClick={recheck} className="shrink-0">Re-check</Button>
        </div>

        {actionCards.length > 0 && (
          <div className="space-y-2">
            <h4 className="t-label mb-1.5">Needs you</h4>
            {actionCards.map((c) => (
              <div key={c.id} className="well round-s p-3 flex items-start gap-3">
                <span className="mt-0.5">{<Icon name="alert" small />}</span>
                <div className="min-w-0 flex-1">
                  <div className="t-body break-words">{c.label}</div>
                  {c.detail && <div className="t-desc mt-1.5 break-words">{c.detail}</div>}
                </div>
                <div className="shrink-0 flex flex-col items-end gap-1">
                  {renderCta(c)}
                  <button type="button" onClick={recheck} className="link">Re-check</button>
                </div>
              </div>
            ))}
          </div>
        )}

        {emailAccounts.length > 0 && (
          <div className="space-y-2">
            <h4 className="t-label mb-1.5">Email accounts</h4>
            {emailAccounts.map((c) => {
              const ok = c.status === 'ok';
              return (
                <div key={c.id} className="well round-s p-3 flex items-start gap-3">
                  <span className={ok ? 'text-good-ink mt-0.5' : 'mt-0.5'}>{ok ? <Icon name="check" small /> : <Icon name="alert" small />}</span>
                  <div className="min-w-0 flex-1">
                    <div className="t-body break-words">{c.label}</div>
                    {c.detail && <div className="t-desc mt-1.5 break-words">{ok ? 'Signed in on this Mac.' : c.detail}</div>}
                  </div>
                  {!ok && (
                    <div className="shrink-0 flex flex-col items-end gap-1">
                      {renderCta(c)}
                      <button type="button" onClick={recheck} className="link">Re-check</button>
                    </div>
                  )}
                  {ok && <span className="badge badge--good">connected</span>}
                </div>
              );
            })}
          </div>
        )}

        {techniqueCards.length > 0 && (
          <div className="space-y-2">
            <h4 className="t-label mb-1.5">Technique setup</h4>
            {techniqueCards.map((c) => (
              <div key={c.id} className="well round-s p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="t-field min-w-0 break-words">{c.label}</div>
                  <button onClick={() => setMarkedDone((p) => new Set(p).add(c.id))} type="button" className="link shrink-0">Mark done</button>
                </div>
                <div className="mt-2 space-y-1">
                  {(c.detailItems ?? []).map((it, i) => (
                    <div key={i} className="flex items-start gap-2 t-desc">
                      <span className={`shrink-0 ${it.kind === 'install' ? 'text-good-ink' : ''}`}>{it.kind === 'install' ? <Icon name="check" small /> : <Icon name="minus" small />}</span>
                      <span className="min-w-0 break-words">
                        {it.kind === 'install' ? <>Installed: <span className="t-value break-all">{it.text}</span></> : it.text}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {ollamaModels.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="t-label mb-1.5">Local models</h4>
              {ollamaModels.some((m) => m.status !== 'ok' && !modelDone.has(m.label)) && (
                <Button kind="main" small busy={pullingModel !== null} onClick={() => pullAllModels(ollamaModels.filter((m) => m.status !== 'ok' && !modelDone.has(m.label)).map((m) => m.label))} disabled={!!pullingModel} className="shrink-0">Download all</Button>
              )}
            </div>
            {ollamaModels.map((m) => {
              const name = m.label;
              const done = m.status === 'ok' || modelDone.has(name);
              const active = pullingModel === name;
              const err = modelErr[name];
              const pct = active && modelProgress && modelProgress.total > 0 ? Math.round((100 * modelProgress.completed) / modelProgress.total) : 0;
              return (
                <div key={m.id} className="well round-s p-2.5">
                  <div className="flex items-center gap-2 t-body">
                    <span className={done ? 'text-good-ink' : active ? 'text-busy-ink' : err ? 'text-error-ink' : ''}>
                      {done ? <Icon name="check" small /> : active ? <Dots /> : err ? <Icon name="x" small /> : <Icon name="minus" small />}
                    </span>
                    <span className="t-value min-w-0 break-all">{name}</span>
                    <span className="ml-auto">
                      {done ? (
                        <span className="badge badge--good">downloaded</span>
                      ) : active ? (
                        <span className="t-desc">
                          {fmtBytes(modelProgress?.completed)}{modelProgress && modelProgress.total > 0 ? ` / ${fmtBytes(modelProgress.total)}` : ''}
                        </span>
                      ) : (
                        <Button small onClick={() => pullModel(name)} disabled={!!pullingModel}>
                          {err ? 'Retry' : 'Download'}
                        </Button>
                      )}
                    </span>
                  </div>
                  {active && (
                    <div className="relative h-1.5 bg-tint-2 round overflow-hidden mt-2">
                      <div className="absolute inset-y-0 left-0 bg-busy-ink round transition-all" style={{ width: `${Math.max(3, pct)}%` }} />
                    </div>
                  )}
                  {err && !active && <div className="t-desc text-error-ink mt-1 break-words">{err}</div>}
                </div>
              );
            })}
          </div>
        )}

        {oldCopy && (
          <div className="well round-s p-3 flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <div className="t-body">Your old Dojo folder is still on this Mac ({fmtBytes(oldCopy.bytes)}).</div>
              <div className="t-value mt-1.5 break-all">{oldCopy.path}</div>
              {error && <Note kind="error" className="mb-3">{error}</Note>}
            </div>
            <Button kind="danger" small onClick={deleteOldCopy} disabled={busyCta === 'old-copy'} className="shrink-0">Delete the old copy</Button>
          </div>
        )}

        <details className="well round-s p-3">
          <summary className="t-label mb-1.5 cursor-pointer">Moved over by itself ({automated.length})</summary>
          <div className="mt-2 space-y-1">
            {automated.map((c) => (
              <div key={c.id} className="flex items-center gap-2 t-desc">
                <span className={c.status === 'ok' ? 'text-good-ink' : c.status === 'in_progress' ? 'text-busy-ink' : ''}>
                  {c.status === 'ok' ? <Icon name="check" small /> : c.status === 'in_progress' ? <Dots /> : <Icon name="alert" small />}
                </span>
                <span className="min-w-0 break-words">{c.label}</span>
                {c.status !== 'ok' && c.cta && <span className="ml-auto">{renderCta(c)}</span>}
              </div>
            ))}
          </div>
        </details>
      </div>
    );
  }

  // ── Footer nav ──
  const idx = STEP_ORDER.indexOf(step);
  const canNext =
    step === 'upload' ? !!file && !!manifest && password.length >= 8 :
    step === 'scan' ? scanPass :
    false;

  const footer = (
    <div className="flex items-center justify-between pt-2">
      <Button onClick={onClose}>
        {step === 'setup' ? 'Close' : 'Cancel'}
      </Button>
      <div className="flex items-center gap-2">
        {step === 'upload' && <Button kind="main" onClick={runScan} disabled={!canNext}>Scan</Button>}
        {step === 'scan' && <Button kind="main" onClick={() => setStep('restore')} disabled={!canNext}>Import</Button>}
        {step === 'setup' && <Button kind="main" onClick={() => onComplete?.()}>{isOobe ? 'Enter the Dojo' : 'Done'}</Button>}
      </div>
    </div>
  );

  const stepper = (
    <div className="flex flex-wrap items-center gap-1.5 mb-4">
      {STEP_ORDER.map((s, i) => (
        <div key={s} className="flex items-center gap-1.5">
          <span className={`badge ${i < idx ? 'badge--good' : i === idx ? '' : ''}`}>
            {i < idx ? <Icon name="check" small /> : i + 1} {STEP_LABELS[s]}
          </span>
        </div>
      ))}
    </div>
  );

  const content = (
    <div className="space-y-1">
      <h3 className="t-title mb-1.5">Import a Dojo</h3>
      {stepper}
      {body}
      {footer}
    </div>
  );

  if (!asModal) return content;

  return (
    <Dialog title="Import a Dojo" size="full" locked={scanning || restoring || depRunning || pullingModel !== null} closeOnBackdrop={false} onClose={() => onClose?.()}>
      {content}
    </Dialog>
  );
};
