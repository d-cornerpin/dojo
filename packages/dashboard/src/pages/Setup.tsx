import { useLayoutEffect, useState, useEffect, useCallback, useMemo, useRef, type ComponentType, type MutableRefObject } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { Model, Provider } from '@dojo/shared';
import * as api from '../lib/api';
import { isEnterNotComposing } from '../lib/enter-key';
import { isListedAgentModel, isPickableAgentModel, defaultRoleModel, saveRoleAgent } from '../lib/role-models';
import { AUTOMATION_SEND_HINT } from '../lib/automation-permission';
import { useAccountConnecting } from '../hooks/useAccountConnecting';
import { SetupDeps, SetupPermissions } from '../components/SetupDeps';
import type { StandardModelsState } from '../components/settings/StandardModels';
import { VoiceSetupStep } from '../components/VoiceSetupStep';
import { OrbProvider, useDojoOrb } from '../components/orb/OrbProvider';
import { DojoOrb } from '../components/orb/DojoOrb';
import { WebSocketProvider } from '../hooks/useWebSocket';
import { ToastProvider, useToast } from '../hooks/useToast';
import { Dojo3Notifications } from '../components/Dojo3Notifications';
import { DojoTutorial } from '../components/DojoTutorial';
import { YourProfileStep } from './SetupProfileStep';
import { formatCost } from '../lib/model-cost';
import { prefersReducedMotion } from '../lib/theme';
import { ImportWizard } from '../components/ImportWizard';
import { LaunchButton } from '../components/SetupLaunchButton';
import { StepBody, StepDots, StepForm, type StepProps } from '../components/SetupFrame';
import { AgentModelOption, modelLabel } from '../components/AgentModelOption';
import { AddProviderForm, type AddTyped } from '../components/settings/ProvidersTab';
import { IMBridgeSettings } from '../components/settings/IMBridgeSettings';
import { useModelSearch } from '../components/settings/ModelsTab';
import { Button, Check, Choice, Field, Icon, LoadFailed, Loading, Note, Question, Row, Select } from '../components/ui';

// `waits`: Next is shut until the step is ready. `saves`: Next submits the step's form.
const STEPS: Array<{ id: string; title: string; waits?: boolean; saves?: boolean; Body?: ComponentType<StepProps & { pendingRef: MutableRefObject<AddTyped | null> }> }> = [
  { id: 'welcome', title: 'Welcome' },
  { id: 'dependencies', title: 'Equip the Dojo', waits: true, Body: (p) => <SetupDeps {...p} /> },
  { id: 'permissions', title: 'macOS Permissions', Body: () => <SetupPermissions /> },
  { id: 'provider', title: 'AI Providers', Body: ({ onReady, pendingRef, shown }) => <ProviderStep onReady={onReady} pendingRef={pendingRef} shown={shown} /> },
  { id: 'models', title: 'Models', waits: true, saves: true, Body: (p) => <ModelsStep {...p} /> },
  { id: 'your-profile', title: 'Your Profile', waits: true, saves: true, Body: (p) => <YourProfileStep {...p} /> },
  { id: 'primary-agent', title: 'Main Agent', waits: true, saves: true, Body: (p) => <PrimaryAgentStep {...p} /> },
  { id: 'pm-agent', title: 'Project Manager', waits: true, saves: true, Body: (p) => <PMAgentStep {...p} /> },
  { id: 'trainer-agent', title: 'Technique Trainer', waits: true, saves: true, Body: (p) => <TrainerAgentStep {...p} /> },
  { id: 'dreamer', title: 'Dreamer', waits: true, saves: true, Body: (p) => <DreamerStep {...p} /> },
  { id: 'imessage', title: 'iMessage', waits: true, saves: true, Body: (p) => <IMessageStep {...p} /> },
  { id: 'web-search', title: 'Web Search', waits: true, saves: true, Body: (p) => <WebSearchStep {...p} /> },
  { id: 'workspace', title: 'Google Workspace', Body: () => <WorkspaceStep /> },
  { id: 'voice', title: 'Voice Mode', Body: () => <VoiceSetupStep /> },
  { id: 'complete', title: 'Enter the Dojo' },
];
const LAST = STEPS.length - 1;

// The setup wizard renders OUTSIDE the authenticated chrome (and thus outside
// the app-wide OrbProvider + WebSocketProvider), so it brings its own, the
// same way Login does for the orb. The WebSocketProvider is needed because the
// voice step subscribes to live model-download progress over the socket.
export const Setup = () => (
  <ToastProvider>
    <OrbProvider>
      <WebSocketProvider>
        <SetupWizard />
      </WebSocketProvider>
    </OrbProvider>
  </ToastProvider>
);

const SetupWizard = () => {
  const [params, setParams] = useSearchParams();   // ?step=, counted from 1: a reload and the browser's Back keep the place
  const at = Math.min(Math.max(Math.trunc(Number(params.get('step'))) || 1, 1), STEPS.length) - 1;
  const reached = useRef(0);   // a step stays mounted once visited, so Back and Next keep what was typed
  reached.current = Math.max(reached.current, at);
  const [ready, setReady] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);   // the step whose save runs
  const [importing, setImporting] = useState(false);
  const [asking, setAsking] = useState(false);   // no model to answer with: go on all the same?
  const [shownAt, setShownAt] = useState(at);
  // The question and the import belong to their page: they end when it changes, by a button or by the browser.
  if (shownAt !== at) { setShownAt(at); setAsking(false); setImporting(false); }
  const here = useRef(at);   // the page on screen when a slow answer comes
  here.current = at;
  const stageRef = useRef<HTMLDivElement>(null);
  const pendingProvider = useRef<AddTyped | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastHeight = useRef(0);
  useLayoutEffect(() => {
    const card = scrollRef.current!.parentElement!;
    const before = lastHeight.current;
    const after = card.offsetHeight;
    if (before && before !== after && !prefersReducedMotion()) {
      card.style.height = before + 'px';
      void card.offsetHeight;
      card.style.transition = 'height var(--turn)';
      card.style.height = after + 'px';
    }
    const finish = () => { card.style.transition = card.style.height = ''; };
    const done = (e: TransitionEvent) => { if (e.target === card && e.propertyName === 'height') finish(); };
    const size = new ResizeObserver(() => { lastHeight.current = card.offsetHeight; });
    size.observe(card);
    card.addEventListener('transitionend', done);
    return () => {
      size.disconnect();
      card.removeEventListener('transitionend', done);
      finish();
    };
  }, [at, importing]);
  const navigate = useNavigate();
  const dojoOrb = useDojoOrb();
  const { toasts, removeToast } = useToast();

  const step = STEPS[at];
  const open = (at === 0 && !importing) || at === LAST;

  useEffect(() => {
    dojoOrb.setEmotion(at === LAST ? 'success' : at === 0 ? 'curious' : 'calm');
  }, [at, dojoOrb]);
  useEffect(() => {
    dojoOrb.setState(busy === step.id ? 'thinking' : 'idle');
  }, [busy, step.id, dojoOrb]);

  useEffect(() => {
    scrollRef.current?.scrollTo?.(0, 0);
  }, [open, at]);

  // One lasting callback a step, so a step's own effects do not run again at every render.
  const report = useMemo(() => Object.fromEntries(STEPS.map(({ id }) => [id, (is: boolean) => {
    setReady((prev) => (prev[id] === is ? prev : { ...prev, [id]: is }));
  }])), []);

  // The pressed button is gone after a change of page or a question: the keyboard goes to what took its place.
  const focus = (what: string) => stageRef.current?.querySelector<HTMLElement>(what)?.focus();
  useEffect(() => {
    if (!asking) return;
    focus('.stepnav > .question .btn--main');
    return () => focus('.stepdots + .btn');
  }, [asking]);
  const page = `${at} ${importing}`;
  const lastPage = useRef(page);
  useEffect(() => {
    if (lastPage.current === page) return;
    lastPage.current = page;
    focus('h1, .dojo3-setup__open .btn');
    // What a page refused is not said over the next one.
    toasts.filter((t) => t.level === 'error' && !t.sticky).forEach((t) => removeToast(t.id));
  }, [page]);

  const go = (to: number) => setParams({ step: String(to + 1) });
  const noModel = step.id === 'provider' && !ready.provider;
  const waiting = !!step.waits && !ready[step.id];

  // Next saves what a page holds: a provider typed and not yet added is added first, and a refusal keeps the page.
  const next = async () => {
    const add = step.id === 'provider' ? pendingProvider.current : null;
    let has: boolean | undefined = ready.provider;   // undefined: not read yet
    if (add) {
      setBusy(step.id);
      const added = await add();
      setBusy(null);
      if (!added) return;
      has = added.cloud || undefined;
    }
    if (step.id === 'provider' && !(has ?? (await ownModels()).has)) {
      if (here.current === at) setAsking(true);
      return;
    }
    if (here.current !== at) return;
    go(at + 1);
  };

  return (
    <div ref={stageRef} className="dojo3-stage dojo3-setup">
      <div className="dojo3-stage__main">
        <DojoOrb stageRef={stageRef} />
        <div className="dojo3-setup__layout card">
          {!importing && <span className="t-label">Step {at + 1} of {STEPS.length}</span>}
          {open ? <span className="room-word">Dojo</span> : <h1 key={at} className="t-page outline-none" tabIndex={-1}>{importing ? 'Import a Dojo' : step.title}</h1>}

          <div ref={scrollRef} className="dojo3-setup__scroll">
            {importing && <ImportWizard isOobe onClose={() => setImporting(false)} onComplete={() => navigate('/')} />}
            {at === 0 && !importing && <WelcomeStep onBegin={() => go(1)} onImport={() => setImporting(true)} />}
            {STEPS.slice(0, reached.current + 1).map(({ id, Body }, i) => Body && (
              <div key={id} hidden={i !== at}>
                <Body pendingRef={pendingProvider} formId={`setup-${id}`} shown={i === at} onReady={report[id]} onBusy={(is) => setBusy(is ? id : null)}
                  onSaved={() => { if (here.current === i) go(i + 1); }} />
              </div>
            ))}
            {at === LAST && <CompleteStep />}
          </div>

          <Dojo3Notifications />
          {!importing && (
            <div className="dojo3-setup__footer stepnav">
              {asking && (
                <Question safe ask="Your agents need a model to answer. Add a service, or a local model on the Equip the Dojo page." yes="Continue without one" onYes={() => go(at + 1)} onCancel={() => setAsking(false)} />
              )}
              {at > 0 && <Button kind="word" onClick={() => go(at - 1)}>Back</Button>}
              <StepDots count={STEPS.length} at={at} name={step.title} />
              {!open && !asking && (
                <Button key={step.id} kind={waiting || noModel ? 'quiet' : 'main'} disabled={waiting} busy={busy === step.id}
                  {...(step.saves ? { type: 'submit', form: `setup-${step.id}` } : { onClick: () => void next() })}>Next</Button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

// ── Welcome ──

const WelcomeStep = ({ onBegin, onImport }: { onBegin: () => void; onImport: () => void }) => {
  const [broken, setBroken] = useState<string[] | null>(null);   // what does not work; null while it is looked at

  useEffect(() => {
    void api.getHealth().then((r) => setBroken(!r.ok ? ['Dojo server', 'Database'] : r.data.db === 'ok' ? [] : ['Database']));
  }, []);

  return (
    <div className="dojo3-setup__open">
      <p className="t-talk text-ink-2">Prepare to enter the Dojo.</p>
      <Button kind="main" onClick={onBegin}>Begin</Button>
      {!broken ? <Loading />
        : broken.length > 0 ? <Note kind="error">Not working: {broken.join(', ')}</Note>
          : <Note kind="good">Server and database ready</Note>}
      <p className="t-body text-ink-3 mt-auto">
        Moving from another Mac?{' '}
        <button type="button" onClick={onImport} className="link">Import your Dojo</button>
      </p>
    </div>
  );
};

// ── Provider ──

/** Is there a chat model of the owner's own to answer with (the Dojo's two are not), and is one in Ollama?
 *  A connected service whose models are only searched for on the next page counts. A list that could not be read is not "none". */
const ownModels = async (): Promise<{ has: boolean; local: boolean }> => {
  const [models, providers, pair] = await Promise.all([
    api.getModels(), api.getProviders(), api.request<StandardModelsState>('/setup/ollama/standard'),
  ]);
  if (!models.ok || !providers.ok) return { has: true, local: false };
  const dojos: string[] = pair.ok ? Object.values(pair.data?.tags ?? {}) : [];
  const services = providers.data as Provider[];
  const searchable = services.some((p) => p.type === 'openai-compatible' && p.isValidated && p.behavesLike !== 'gemini-api');
  const ollama = new Set(services.filter((p) => p.type === 'ollama').map((p) => p.id));
  const own = models.data.filter((m) => !m.notAChatModel && !m.notForAgents && !(ollama.has(m.providerId) && dojos.includes(m.apiModelId)));
  return { has: searchable || own.length > 0, local: own.some((m) => ollama.has(m.providerId)) };
};

export const ProviderStep = ({ onReady, pendingRef, shown = true }: {
  onReady?: (hasModel: boolean) => void; pendingRef?: MutableRefObject<AddTyped | null>; shown?: boolean;
}) => {
  const [localOnly, setLocalOnly] = useState(false);   // models on this Mac, and no cloud service yet
  const [providers, setProviders] = useState<Provider[]>([]);
  const [formKey, setFormKey] = useState(0);   // a fresh, empty form after each provider is added

  // Load existing providers (when shown and after adding one) so the step shows everything already set up, and say
  // whether there is a model to answer with. A stored provider counts as cloud chat when it is validated, is not
  // Ollama, and stores no `behavesLike` (only the manual choice and the pictures-only Google choice store one).
  const loadProviders = useCallback(async () => {
    const r = await api.getProviders();
    if (!r.ok) return;
    const list = r.data as Provider[];
    setProviders(list);
    const cloud = list.some((p) => p.type !== 'ollama' && p.isValidated && !p.behavesLike);
    const own = cloud ? null : await ownModels();
    setLocalOnly(!!own?.local);
    onReady?.(!own || own.has);
  }, [onReady]);

  // Each time the step is shown: a local model may have been downloaded or removed since.
  useEffect(() => { if (shown) void loadProviders(); }, [shown, loadProviders]);

  return (
    <div className="space-y-4">
      <p className="t-body text-ink-2 text-center">{localOnly
        ? 'Your local models are ready. Add a cloud service for harder work, or go on.'
        : 'Connect a cloud AI provider for your agents. You can add more in Settings.'}</p>

      {providers.length > 0 && (
        <>
          <h2 className="t-label">Configured providers</h2>
          <div className="card py-1">
            {providers.map((p) => (
              <Row key={p.id} name={p.name} control={<span className="t-desc">{p.isValidated ? 'Connected' : 'Not connected'}</span>} />
            ))}
          </div>
          <h2 className="t-label">Add another provider</h2>
        </>
      )}

      <AddProviderForm
        key={formKey}
        pendingRef={pendingRef}
        onValidated={(cloud) => { if (cloud) onReady?.(true); }}
        onCreated={() => { void loadProviders(); }}
        onAdded={() => { void loadProviders(); setFormKey((k) => k + 1); }}
      />
    </div>
  );
};

// ── Models ──

export const SetupBrowseModels = ({ providerId, providerName, onModelsAdded }: { providerId: string; providerName: string; onModelsAdded: () => void }) => {
  const { query, setQuery, results, dropResult, searching, noMatch, searchError, handleSearch } = useModelSearch(providerId);
  const [adding, setAdding] = useState<string | null>(null);
  const [addedCount, setAddedCount] = useState(0);
  const [addError, setAddError] = useState<string | null>(null);

  const handleAdd = async (model: api.BrowseModelResult) => {
    setAdding(model.apiModelId);
    setAddError(null);
    const result = await api.addProviderModel(providerId, model);
    if (!result.ok) setAddError(result.error);
    else {
      // Also enable the model immediately
      const addedId = (result.data as Record<string, unknown>).id as string;
      const enabled = addedId ? await api.enableModels([addedId]) : { ok: true as const };
      if (!enabled.ok) setAddError(`Added, but could not enable: ${enabled.error}`);
      else {
        dropResult(model.apiModelId);
        setAddedCount(prev => prev + 1);
      }
      onModelsAdded();
    }
    setAdding(null);
  };

  return (
    <div className="card space-y-4">
      <div>
        <h2 className="t-title mb-1.5">{providerName}</h2>
        <p className="t-desc">Search for the models you want.</p>
      </div>
      <div className="flex gap-2">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => isEnterNotComposing(e) && handleSearch()}
          placeholder="Search models, e.g. claude or llama"
          aria-label={`Search ${providerName} models`}
        />
        <Button busy={searching} onClick={handleSearch} disabled={!query.trim()}>Search</Button>
      </div>

      {searchError && <Note kind="error">{searchError}</Note>}

      {results.length > 0 && (
        <div className="max-h-64 overflow-y-auto pr-2">
          {results.map((model) => (
            <Row
              key={model.apiModelId}
              name={model.name}
              help={[model.apiModelId, model.contextWindow && `${(model.contextWindow / 1000).toFixed(0)}k context`, ...(model.priceAvailable === false ? ['No price listed'] : [`in ${formatCost(model.inputCostPerM)}/M`, `out ${formatCost(model.outputCostPerM)}/M`])].filter(Boolean).join(' · ')}
              control={<Button small busy={adding === model.apiModelId} onClick={() => handleAdd(model)}>Add & enable</Button>}
            />
          ))}
        </div>
      )}

      {noMatch && <p className="t-desc">No models match &ldquo;{noMatch}&rdquo;.</p>}
      {addError && <Note kind="error">{addError}</Note>}
      {addedCount > 0 && <Note kind="good">{addedCount} model{addedCount !== 1 ? 's' : ''} added and enabled.</Note>}
    </div>
  );
};

export const ModelsStep = ({ shown = true, ...step }: StepProps) => {
  const [models, setModels] = useState<Model[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const known = useRef<Set<string>>(new Set());   // the models listed so far: their ticks are the owner's
  const [loading, setLoading] = useState(true);
  const [saved, setSaved] = useState(true);   // false once a tick changed
  const [failed, setFailed] = useState<string | null>(null);   // why the lists could not be read
  const [saveError, setSaveError] = useState<string | null>(null);

  const loadModels = useCallback(async () => {
    const r = await api.getModels();
    if (!r.ok) return r.error;
    const before = known.current;
    setModels(r.data);
    setSelected((prev) => new Set(r.data.filter((m) => (before.has(m.id) ? prev.has(m.id) : m.isEnabled)).map((m) => m.id)));
    known.current = new Set(r.data.map((m) => m.id));
    return null;
  }, []);

  const load = useCallback(async () => {
    const r = await api.getProviders();
    if (r.ok) setProviders(r.data);
    setFailed(r.ok ? await loadModels() : r.error);
    setLoading(false);
  }, [loadModels]);

  // Each time the step is shown: a provider may have been added since.
  useEffect(() => { if (shown) void load(); }, [shown, load]);

  const hasAggregatorProviders = providers.some(p => p.type === 'openai-compatible');
  const hasDirectProviders = providers.some(p => p.type !== 'openai-compatible');

  const toggleModel = (id: string) => {
    setSaved(false);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSave = async () => {
    setSaveError(null);
    const ids = Array.from(selected);
    const toDisable = models.filter((m) => !selected.has(m.id)).map((m) => m.id);
    const enabled = ids.length > 0 ? await api.enableModels(ids) : { ok: true as const };
    const disabled = !enabled.ok || toDisable.length === 0 ? { ok: true as const } : await api.disableModels(toDisable);
    const failed = !enabled.ok ? enabled : !disabled.ok ? disabled : null;
    if (failed) setSaveError(failed.error ?? 'The models could not be saved.');
    else setSaved(true);
    return !failed;
  };

  return (
    <div className="space-y-4">
      <StepForm {...step} ready={!loading} saved={saved} save={handleSave}>
        {loading ? <Loading /> : failed ? <LoadFailed what="your models" error={failed} onRetry={() => void load()} />
          : providers.length === 0 ? <Note kind="error">No providers yet. Go back and add one.</Note>
          // Direct providers (Anthropic, OpenAI, Ollama): their models are ticked on a list.
          : hasDirectProviders && models.length > 0 && (
            <StepBody lead="Pick the models your agents may use. You can change this in Settings.">
              <div className="max-h-64 overflow-y-auto pr-2">
                {models.map((model) => (
                  <Check key={model.id} label={model.name} hint={providers.find((p) => p.id === model.providerId)?.name} checked={selected.has(model.id)} onChange={() => toggleModel(model.id)} />
                ))}
              </div>
              {saveError && <Note kind="error">{saveError}</Note>}
            </StepBody>
          )}
      </StepForm>

      {/* Aggregator providers (OpenRouter): theirs are searched for */}
      {!failed && providers.filter(p => p.type === 'openai-compatible').map(p => (
        <SetupBrowseModels key={p.id} providerId={p.id} providerName={p.name} onModelsAdded={loadModels} />
      ))}

      {!loading && !failed && hasDirectProviders && !hasAggregatorProviders && models.length === 0 && <p className="empty">This provider offers no models.</p>}
    </div>
  );
};

/** The model a step gives its agent. The list is read each time the step is shown; the choice stays while its model
 *  is there or the agent is on Auto. Else `best` picks one, and `onPicked` says it is not saved yet. `picked` is null until known. */
const useModelPick = (shown: boolean, best: (models: Model[]) => string | Promise<string>, onPicked: () => void) => {
  const [models, setModels] = useState<Model[] | null>(null);
  const [providerNames, setProviderNames] = useState<Record<string, string>>({});
  const [stored, setStored] = useState<string | null>(null);   // what the step read as saved, '' for none
  const [picked, pick] = useState<string | null>(null);

  useEffect(() => {
    if (!shown) return;
    void api.getModels().then((r) => setModels((prev) => (r.ok ? r.data.filter(isListedAgentModel) : prev ?? [])));
    void api.getProviders().then((r) => {
      if (r.ok) setProviderNames(Object.fromEntries((r.data as Provider[]).map((p) => [p.id, p.name])));
    });
  }, [shown]);

  useEffect(() => {
    if (!models || stored === null) return;
    const now = picked ?? stored;
    if (models.length === 0 || now === 'auto' || models.some((m) => m.id === now)) { pick(now); return; }
    let cancelled = false;
    void Promise.resolve(best(models)).then((id) => {
      if (cancelled) return;
      pick(id);
      if (id !== now) onPicked();
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models, stored]);

  return { models: models ?? [], picked, pick, setStored, labelOf: (m: Model) => modelLabel(m, providerNames) };
};

const ModelField = ({ from: { models, picked, pick, labelOf }, help, markFree, onEdit }: {
  from: ReturnType<typeof useModelPick>; help?: string; markFree?: boolean; onEdit: () => void;
}) => (models.length === 0 ? null : (
  <Field label="Model" help={help}>
    <Select value={picked ?? ''} onChange={(e) => { pick(e.target.value); onEdit(); }}>
      {picked === 'auto' && <option value="auto">Auto (Smart Router)</option>}
      {models.map((m) => <AgentModelOption key={m.id} model={m} label={labelOf(m) + (markFree && !m.priceUnknown && m.inputCostPerM === 0 ? ', free' : '')} />)}
    </Select>
  </Field>
));

const firstPickable = (models: Model[]) => models.find(isPickableAgentModel)?.id ?? '';
// A Sonnet-class model, else the cheapest the server accepts for an agent.
const dreamerModel = (models: Model[]) => models.find((m) => m.apiModelId.includes('sonnet'))?.id ?? defaultRoleModel(models);

// ── Primary Agent ──

export const PrimaryAgentStep = ({ shown = true, ...step }: StepProps) => {
  const toast = useToast();
  const [agentName, setAgentName] = useState('');
  const [style, setStyle] = useState('balanced');
  const [personality, setPersonality] = useState('');
  const [saved, setSaved] = useState(false);
  const unsaved = () => setSaved(false);
  const model = useModelPick(shown, firstPickable, unsaved);
  const { setStored } = model;
  const [restyled, setRestyled] = useState(false);
  const [styleChosen, setStyleChosen] = useState(false);
  const [noRules, setNoRules] = useState(false), [error, setError] = useState<string | null>(null);

  const [loadFailed, setLoadFailed] = useState(false);
  const [loadTry, setLoadTry] = useState(0);

  // Hydrate from the existing primary agent (name + model) so re-running the
  // wizard shows what's set up. Already-configured → starts "saved" so you can
  // step through without re-entering or re-saving.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [nameRes, idRes] = await Promise.all([
        api.getSetting('primary_agent_name'),
        api.getSetting('primary_agent_id'),
      ]);
      if (cancelled) return;
      // A failed read of the saved settings is not "nothing saved": nothing here may be saved from it.
      if (!(nameRes.ok && idRes.ok)) { setLoadFailed(true); return; }
      const existingName = nameRes.ok ? (nameRes.data.value ?? '') : '';
      const existingId = idRes.ok ? (idRes.data.value ?? '') : '';
      let existingModel = '';
      if (existingId) {
        const agentRes = await api.getAgent(existingId);
        if (cancelled) return;
        if (!agentRes.ok && agentRes.status !== 404) { setLoadFailed(true); return; }   // its model is not known
        if (agentRes.ok) existingModel = agentRes.data.modelId ?? '';
      }
      if (cancelled) return;
      setLoadFailed(false);
      if (existingName) setAgentName(existingName);
      if (existingName) setSaved(true);
      setStored(existingModel);
    })();
    return () => { cancelled = true; };
  }, [loadTry, setStored]);

  const handleSave = async () => {
    setError(null);

    // Provision first; settings are written only once the server accepted the agent. `primary`
    // lets the server find the stored primary by id (a renamed primary is renamed, never duplicated).
    const provisionResult = await api.request<{ id?: string }>('/setup/provision-agent', {
      method: 'POST',
      body: JSON.stringify({ id: 'primary', name: agentName.trim(), modelId: model.picked || undefined, classification: 'sensei', primary: true }),
    });

    if (!provisionResult.ok) { toast.error(provisionResult.error ?? 'The agent could not be created.'); return false; }
    for (const [key, value] of [['primary_agent_name', agentName.trim()], ['primary_agent_id', provisionResult.data?.id || 'primary']]) {
      const res = await api.setSetting(key, value);
      if (!res.ok) { setError(res.error ?? 'Failed to save the agent settings'); return false; }
    }
    // Generate identity files (SOUL.md etc.)
    const userNameResult = await api.getSetting('owner_name');
    const userName = userNameResult.ok ? userNameResult.data.value ?? '' : '';
    const identityResult = await api.generateIdentity({
      agentName: agentName.trim(),
      communicationStyle: styleChosen ? style : undefined,
      rules: personality.trim(),
      userName,
      userRole: '',
      userPreferences: '',
      restyle: restyled,
    });
    if (!identityResult.ok) { setError(`Agent created, but its identity files could not be written: ${identityResult.error ?? 'unknown error'}`); return false; }

    const unread = identityResult.data?.soulHasNoRules === true;   // said in a note: the page stays until the next Next
    setNoRules(unread);
    setSaved(true);
    return !unread;
  };

  if (loadFailed) return <LoadFailed what="your saved settings for this step" onRetry={() => setLoadTry((n) => n + 1)} />;

  return (
    <StepForm {...step} ready={model.picked !== null && !!agentName.trim()} saved={saved} save={handleSave}
      lead="The one you talk to. It manages the other agents, does tasks, searches the web, uses your Mac, and messages you here or by iMessage.">
      <Field label="Agent name">
        <input type="text" value={agentName} onChange={(e) => { setAgentName(e.target.value); setSaved(false); }} placeholder="Your agent's name" />
      </Field>

      <ModelField from={model} onEdit={unsaved} />

      <div>
        <span className="t-field block mb-1.5">Communication style</span>
        <Choice
          label="Communication style"
          value={style}
          options={[{ v: 'casual', l: 'Casual' }, { v: 'balanced', l: 'Balanced' }, { v: 'formal', l: 'Formal' }]}
          onChange={(v) => { setStyle(v); setStyleChosen(true); setRestyled(true); setSaved(false); }}
        />
      </div>

      <Field label="Instructions (optional)" help="You can change this later with Settings on the agent's card in Agents.">
        <textarea value={personality} onChange={(e) => { setPersonality(e.target.value); setRestyled(true); setSaved(false); }} placeholder="e.g. Explain your reasoning. Ask before making changes." />
      </Field>

      {error && <Note kind="error">{error}</Note>}
      {saved && noRules && <Note kind="warn">Your agent's personality has no Rules section, so its style and rules were not changed.</Note>}
    </StepForm>
  );
};

// ── Project Manager and Technique Trainer ──

const RoleAgentStep = ({ role, lead, placeholder, modelHelp, shown = true, ...step }: StepProps & {
  role: 'pm' | 'trainer'; lead: string; placeholder: string; modelHelp: string;
}) => {
  const toast = useToast();
  const [name, setName] = useState('');
  const [saved, setSaved] = useState(false);
  const unsaved = () => setSaved(false);
  const model = useModelPick(shown, defaultRoleModel, unsaved);   // never a local one the server refuses
  const { setStored } = model;
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadTry, setLoadTry] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [nameRes, modelRes] = await Promise.all([
        api.getSetting(`${role}_agent_name`),
        api.getSetting(`${role}_agent_model`),
      ]);
      if (cancelled) return;
      // A failed read of the saved settings is not "nothing saved": nothing here may be saved from it.
      if (!(nameRes.ok && modelRes.ok)) { setLoadFailed(true); return; }
      setLoadFailed(false);
      if (nameRes.data.value) setName(nameRes.data.value);
      if (nameRes.data.value) setSaved(true);   // already set up: step through freely
      setStored(modelRes.data.value ?? '');
    })();
    return () => { cancelled = true; };
  }, [loadTry, role, setStored]);

  const handleSave = async () => {
    const refused = await saveRoleAgent(role, name, model.picked ?? '');   // the server's sentence, never "saved"
    setSaved(!refused);
    if (refused) toast.error(refused);
    return !refused;
  };

  if (loadFailed) return <LoadFailed what="your saved settings for this step" onRetry={() => setLoadTry((n) => n + 1)} />;

  return (
    <StepForm {...step} ready={model.picked !== null && !!name.trim()} saved={saved} save={handleSave}
      lead={lead}>
      <Field label="Name">
        <input type="text" value={name} onChange={(e) => { setName(e.target.value); setSaved(false); }} placeholder={placeholder} />
      </Field>

      <ModelField from={model} help={modelHelp} markFree onEdit={unsaved} />
    </StepForm>
  );
};

export const PMAgentStep = (props: StepProps) => (
  <RoleAgentStep {...props} role="pm" placeholder="e.g. Scout" modelHelp="A cheaper model is enough."
    lead="Tracks tasks, reminds agents about work that has stopped moving, and tells you about problems." />
);

export const TrainerAgentStep = (props: StepProps) => (
  <RoleAgentStep {...props} role="trainer" placeholder="e.g. Coach" modelHelp="A capable model works best: it writes detailed instructions."
    lead="Turns repeated work into techniques your agents can reuse." />
);

// ── Dreamer ──

export const DreamerStep = ({ shown = true, ...step }: StepProps) => {
  const toast = useToast();
  const [dreamTime, setDreamTime] = useState('03:00');
  const [saved, setSaved] = useState(false);
  const unsaved = () => setSaved(false);
  const model = useModelPick(shown, dreamerModel, unsaved);
  const { setStored } = model;

  const [loadFailed, setLoadFailed] = useState(false);
  const [loadTry, setLoadTry] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const cfgRes = await api.getDreamingConfig();
      if (cancelled) return;
      // A failed read of the saved settings is not "nothing saved": nothing here may be saved from it.
      if (!(cfgRes.ok)) { setLoadFailed(true); return; }
      setLoadFailed(false);
      const cfg = cfgRes.data;
      if (cfg.dreamTime) setDreamTime(cfg.dreamTime);
      // An existing dreamer config (a model was chosen) → step through freely.
      if (cfg.modelId) setSaved(true);
      setStored(cfg.modelId ?? '');
    })();
    return () => { cancelled = true; };
  }, [loadTry, setStored]);

  const handleSave = async () => {
    const r = await api.updateDreamingConfig({ modelId: model.picked || undefined, dreamTime });
    setSaved(r.ok);
    if (!r.ok) toast.error(r.error ?? 'The Dreamer settings could not be saved.');   // the server's refusal, never "saved"
    return r.ok;
  };

  if (loadFailed) return <LoadFailed what="your saved settings for this step" onRetry={() => setLoadTry((n) => n + 1)} />;

  return (
    <StepForm {...step} ready={model.picked !== null && !!dreamTime} saved={saved} save={handleSave}
      lead="Each night the Dreamer reads the day's conversations and saves what matters to the Vault, so your agents do not forget it.">
      <ModelField from={model} help="It runs every night, so cost counts. A mid-size model such as Sonnet works well." markFree onEdit={unsaved} />

      <Field label="Time" help="Pick a time when you are not using the Dojo.">
        <input type="time" value={dreamTime} onChange={(e) => { setDreamTime(e.target.value); setSaved(false); }} />
      </Field>
    </StepForm>
  );
};

// ── iMessage ──

export const IMessageStep = (step: StepProps) => {
  const [card, setCard] = useState<{ on: boolean; dirty: boolean } | null>(null);   // null until the saved list is read
  const saveCard = useRef(async () => false);
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const [welcome, setWelcome] = useState<{ ok: boolean; text: string } | null>(null);

  // After a save that landed: an enabled bridge sends its welcome text to prove it works; a text that did not go says so.
  const afterSave = async (enabled: boolean, primary: string) => {
    if (!enabled) { setWelcome(null); return; }
    if (!primary) { setWelcome({ ok: true, text: 'Saved. No sender is starred as you, so no welcome message was sent.' }); return; }
    setWelcome(null);
    setSending(true);
    const result = await api.request('/system/imessage/welcome', { method: 'POST', body: JSON.stringify({ recipient: primary }) });
    setSending(false);
    setWelcome(result.ok
      ? { ok: true, text: 'iMessage is set up. Check your phone for a welcome message.' }
      : { ok: false, text: `iMessage saved, but the welcome message did not send: ${result.error?.replace(/\.$/, '')}. ${AUTOMATION_SEND_HINT}` });
  };

  return (
    <div className="space-y-4">
      {/* On, the card's own button saves and sends a test; off, there is nothing to test, so Next saves. */}
      <StepForm {...step} ready={!!card && !(card.on && card.dirty)} saved={!card?.dirty} save={() => saveCard.current()}
        onBusy={(is) => { setSaving(is); step.onBusy?.(is); }}>
        <p className="t-body text-ink-2 text-center">Text your agent from your phone. To go on without it, leave this off and press Next.</p>
      </StepForm>
      <fieldset disabled={saving} className="min-w-0">
        <IMBridgeSettings
          saveRef={saveCard}
          onSaved={(enabled, primary) => { void afterSave(enabled, primary); }}
          onDirtyChange={(dirty, on) => setCard({ dirty, on })}
          sending={sending}
          saveLabel={(on) => (on ? 'Save and test' : null)}
        />
      </fieldset>
      {welcome && (welcome.ok
        ? <Note kind="good" role="status">{welcome.text}</Note>
        : <Note kind="error">{welcome.text}</Note>)}
    </div>
  );
};

// ── Google Workspace ──

interface GoogleSignIn {
  connected: boolean;
  email: string | null;
  accounts: Array<{ id: string; kind: 'agent' | 'user'; connected: boolean; lastVerified: string | null }>;
}

export const WorkspaceStep = () => {
  const [email, setEmail] = useState<string | null>(null);   // the connected account
  const [error, setError] = useState<string | null>(null);

  const seen = useCallback((s: GoogleSignIn) => { if (s.connected) setEmail(s.email ?? 'Google'); }, []);
  const { connecting, awaitNew, end, opened, signInLine } = useAccountConnecting<GoogleSignIn>('/google/status', seen);
  useEffect(() => { void api.request<GoogleSignIn>('/google/status').then((r) => { if (r.ok) seen(r.data); }); }, [seen]);

  const handleConnect = async () => {
    setError(null);
    const attempt = awaitNew('agent', []);
    const result = await api.request<{ authUrl: string }>('/google/connect', { method: 'POST' });
    if (result.ok) { opened(attempt, result.data.authUrl); window.open(result.data.authUrl, '_blank', 'width=600,height=700'); }
    else { setError(result.error); end(attempt); }
  };

  return (
    <StepBody lead="Lets your agents use Gmail, Calendar, Drive, Docs, Sheets and Slides. Your main agent gets full access. You choose what each other agent may use on its page.">
      {email ? <Note kind="good">Connected as <strong>{email}</strong></Note> : (
        <div className="flex flex-wrap items-center gap-2">
          <Button busy={!!connecting} onClick={handleConnect}>Sign in with Google</Button>
          {!connecting && <span className="t-desc">Or later, in Settings.</span>}
        </div>
      )}
      {!email && signInLine('agent')}
      {error && <Note kind="error">{error}</Note>}
    </StepBody>
  );
};

// ── Web Search ──

export const WebSearchStep = (step: StepProps) => {
  const [provider, setProvider] = useState('brave');
  const [apiKey, setApiKey] = useState('');
  const [hasKey, setHasKey] = useState(false);   // one is stored; it is a secret, never echoed
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api.getSearchConfig().then((res) => {
      if (cancelled || !res.ok) return;
      if (res.data.provider) setProvider(res.data.provider);
      if (res.data.hasKey) setHasKey(true);
    });
    return () => { cancelled = true; };
  }, []);

  const typed = apiKey.trim() !== '';

  const handleSave = async () => {
    setError(null);
    const checked = await api.validateSearchKey(provider, apiKey.trim());
    const stored = checked.ok ? await api.setSearchConfig(provider, apiKey.trim()) : checked;
    if (stored.ok) { setHasKey(true); setApiKey(''); }
    else setError(checked.ok ? `The key works but could not be saved: ${stored.error}` : stored.error);
    return stored.ok;
  };

  return (
    <StepForm {...step} ready saved={!typed} save={handleSave}
      lead="Lets your agents search the web. Without a key, press Next; you can add one later in Settings.">
      <Field
        label="Brave Search key (optional)"
        help={hasKey && !typed ? 'A key is saved. Enter a new one to replace it.' : <>There is a free tier. <a href="https://brave.com/search/api" target="_blank" rel="noopener noreferrer" className="link">Get a key <Icon name="external" small /></a></>}
      >
        <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="BSA..." />
      </Field>
      {error && <Note kind="error">{error}</Note>}
    </StepForm>
  );
};

// ── Complete ──

const CompleteStep = () => {
  const [showTutorial, setShowTutorial] = useState(false);

  return (
    <div className="dojo3-setup__open">
      <h1 className="t-page outline-none" tabIndex={-1}>You're all set</h1>
      <LaunchButton />
      <Button kind="word" onClick={() => setShowTutorial(true)}>Show me around</Button>
      <p className="t-desc">
        In your first chat, tap a suggestion to start. It sends one normal message;
        one that sets up a routine runs on its own schedule, and each run costs a message.
      </p>
      {showTutorial && <DojoTutorial onClose={() => setShowTutorial(false)} />}
    </div>
  );
};
