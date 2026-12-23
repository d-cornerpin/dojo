import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Model, Provider } from '@dojo/shared';
import * as api from '../lib/api';
import { isEnterNotComposing } from '../lib/enter-key';
import { isListedAgentModel, isPickableAgentModel, defaultRoleModel, saveRoleAgent } from '../lib/role-models';
import { AUTOMATION_SEND_HINT } from '../lib/automation-permission';
import { SetupDeps, SetupPermissions } from '../components/SetupDeps';
import { VoiceSetupStep } from '../components/VoiceSetupStep';
import { OrbProvider, useDojoOrb } from '../components/orb/OrbProvider';
import { DojoOrb } from '../components/orb/DojoOrb';
import { WebSocketProvider } from '../hooks/useWebSocket';
import { ToastProvider, useToast } from '../hooks/useToast';
import { Dojo3Notifications } from '../components/Dojo3Notifications';
import { DojoTutorial } from '../components/DojoTutorial';
import { YourProfileStep, StepLoadFailed } from './SetupProfileStep';
import { formatCost } from '../lib/model-cost';

import { ImportWizard } from '../components/ImportWizard';
import { LaunchButton } from '../components/SetupLaunchButton';
import { AgentModelOption, modelLabel } from '../components/AgentModelOption';
import { AddProviderForm } from '../components/settings/ProvidersTab';
import { IMBridgeSettings } from '../components/settings/IMBridgeSettings';

type Step = 'welcome' | 'dependencies' | 'permissions' | 'provider' | 'models' | 'your-profile' | 'primary-agent' | 'pm-agent' | 'trainer-agent' | 'dreamer' | 'imessage' | 'workspace' | 'web-search' | 'voice' | 'complete';

const STEPS: Step[] = ['welcome', 'dependencies', 'permissions', 'provider', 'models', 'your-profile', 'primary-agent', 'pm-agent', 'trainer-agent', 'dreamer', 'imessage', 'web-search', 'workspace', 'voice', 'complete'];

const STEP_LABELS: Record<Step, string> = {
  welcome: 'Welcome',
  dependencies: 'Equip the Dojo',
  permissions: 'macOS Permissions',
  provider: 'AI Providers',
  models: 'Enable Models',
  'your-profile': 'Your Profile',
  'primary-agent': 'Main Agent',
  'pm-agent': 'Project Manager',
  'trainer-agent': 'Technique Trainer',
  dreamer: 'Dreamer',
  imessage: 'iMessage',
  workspace: 'Google Workspace',
  'web-search': 'Web Search',
  voice: 'Voice Mode',
  complete: 'Enter the Dojo',
};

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
  const [currentStep, setCurrentStep] = useState<Step>('welcome');
  const [stepReady, setStepReady] = useState<Record<string, boolean>>({});
  const [visitedSteps, setVisitedSteps] = useState<Set<Step>>(new Set(['welcome']));
  const stageRef = useRef<HTMLDivElement>(null);
  const dojoOrb = useDojoOrb();

  // The orb sits at the top of the stage, observing, a calm, attentive presence
  // (curious mood over the idle base) watching the user equip their dojo.
  useEffect(() => {
    dojoOrb.setState('listening');
    dojoOrb.setEmotion('curious');
  }, [dojoOrb]);

  // Re-run orb layout once after mount: the engine reads --dojo3-orb-top /
  // --dojo3-orb-size at create time and can resolve to the fallback on the
  // first synchronous read (WebKit), parking the orb. A post-paint resize()
  // re-reads them once settled. (Same fix Login uses.)
  useEffect(() => {
    const id = requestAnimationFrame(() => dojoOrb.resize());
    return () => cancelAnimationFrame(id);
  }, [dojoOrb]);

  const markReady = useCallback((step: Step, ready: boolean) => {
    setStepReady(prev => {
      if (prev[step] === ready) return prev;
      return { ...prev, [step]: ready };
    });
  }, []);

  const currentIndex = STEPS.indexOf(currentStep);

  // Track visited steps so we can keep them mounted
  useEffect(() => {
    setVisitedSteps(prev => {
      if (prev.has(currentStep)) return prev;
      const next = new Set(prev);
      next.add(currentStep);
      return next;
    });
  }, [currentStep]);

  // Steps that require explicit completion before proceeding
  const gatedSteps: Step[] = ['dependencies', 'your-profile', 'primary-agent', 'pm-agent', 'trainer-agent', 'dreamer', 'imessage', 'web-search'];
  const isNextDisabled = gatedSteps.includes(currentStep) && !stepReady[currentStep];

  // Stable callbacks for step onReady props (prevents infinite re-render loops)
  const onDepsReady = useCallback((ready: boolean) => markReady('dependencies', ready), [markReady]);
  const onProviderReady = useCallback((r: boolean) => markReady('provider', r), [markReady]);
  const onProfileReady = useCallback((r: boolean) => markReady('your-profile', r), [markReady]);
  const onPrimaryReady = useCallback((r: boolean) => markReady('primary-agent', r), [markReady]);
  const onPMReady = useCallback((r: boolean) => markReady('pm-agent', r), [markReady]);
  const onTrainerReady = useCallback((r: boolean) => markReady('trainer-agent', r), [markReady]);
  const onDreamerReady = useCallback((r: boolean) => markReady('dreamer', r), [markReady]);
  const onImessageReady = useCallback((r: boolean) => markReady('imessage', r), [markReady]);
  const onWebSearchReady = useCallback((r: boolean) => markReady('web-search', r), [markReady]);

  // Provider step: "are you sure?" when only Ollama is configured
  const [hasCloudProvider, setHasCloudProvider] = useState(false);
  const [showProviderConfirm, setShowProviderConfirm] = useState(false);

  const goNext = () => {
    // Intercept the provider step: warn if no cloud provider
    if (currentStep === 'provider' && !hasCloudProvider) {
      setShowProviderConfirm(true);
      return;
    }
    setShowProviderConfirm(false);
    if (currentIndex < STEPS.length - 1) {
      setCurrentStep(STEPS[currentIndex + 1]);
    }
  };

  const goNextForce = () => {
    setShowProviderConfirm(false);
    if (currentIndex < STEPS.length - 1) {
      setCurrentStep(STEPS[currentIndex + 1]);
    }
  };

  const goBack = () => {
    setShowProviderConfirm(false);
    if (currentIndex > 0) {
      setCurrentStep(STEPS[currentIndex - 1]);
    }
  };

  return (
    <div ref={stageRef} className="dojo3-stage dojo3-setup">
      <div className="dojo3-stage__main">
        <div className="dojo3-backdrop" aria-hidden="true" />
        <DojoOrb stageRef={stageRef} />
        <Dojo3Notifications />
        <div className="dojo3-setup__layout">
          {/* Fixed chrome: the orb (above), the DOJO wordmark, the progress, and
              the step label all stay put; only the card below scrolls */}
          <div className="dojo3-setup__chrome">
            <span className="dojo3-setup__wordmark">DOJO</span>

            {/* Progress */}
            <div className="dojo3-setup__progress" aria-label={`Step ${currentIndex + 1} of ${STEPS.length}`}>
              {STEPS.map((step, i) => (
                <div key={step} className="dojo3-setup__progseg">
                  <span className={`dojo3-setup__dot ${i < currentIndex ? 'is-done' : i === currentIndex ? 'is-current' : ''}`}>
                {i < currentIndex ? '\u2713' : i + 1}
                  </span>
                  {i < STEPS.length - 1 && (
                    <span className={`dojo3-setup__rail ${i < currentIndex ? 'is-done' : ''}`} />
                  )}
                </div>
              ))}
            </div>

            {/* Step Label */}
            <h2 className="dojo3-setup__step">{STEP_LABELS[currentStep]}</h2>
          </div>

          {/* Only this region scrolls */}
          <div className="dojo3-setup__scroll">
            {/* Step Content: steps stay mounted once visited so state is preserved on back/next */}
            <div className="dojo3-setup__card">
          <div style={{ display: currentStep === 'welcome' ? 'block' : 'none' }}>
            {visitedSteps.has('welcome') && <WelcomeStep />}
          </div>
          <div style={{ display: currentStep === 'dependencies' ? 'block' : 'none' }}>
            {visitedSteps.has('dependencies') && <SetupDeps onReady={onDepsReady} />}
          </div>
          <div style={{ display: currentStep === 'permissions' ? 'block' : 'none' }}>
            {visitedSteps.has('permissions') && <SetupPermissions />}
          </div>
          <div style={{ display: currentStep === 'provider' ? 'block' : 'none' }}>
            {visitedSteps.has('provider') && <ProviderStep onReady={onProviderReady} onCloudProviderChange={setHasCloudProvider} />}
          </div>
          <div style={{ display: currentStep === 'models' ? 'block' : 'none' }}>
            {visitedSteps.has('models') && <ModelsStep />}
          </div>
          <div style={{ display: currentStep === 'your-profile' ? 'block' : 'none' }}>
            {visitedSteps.has('your-profile') && <YourProfileStep onReady={onProfileReady} />}
          </div>
          <div style={{ display: currentStep === 'primary-agent' ? 'block' : 'none' }}>
            {visitedSteps.has('primary-agent') && <PrimaryAgentStep onReady={onPrimaryReady} />}
          </div>
          <div style={{ display: currentStep === 'pm-agent' ? 'block' : 'none' }}>
            {visitedSteps.has('pm-agent') && <PMAgentStep onReady={onPMReady} />}
          </div>
          <div style={{ display: currentStep === 'trainer-agent' ? 'block' : 'none' }}>
            {visitedSteps.has('trainer-agent') && <TrainerAgentStep onReady={onTrainerReady} />}
          </div>
          <div style={{ display: currentStep === 'dreamer' ? 'block' : 'none' }}>
            {visitedSteps.has('dreamer') && <DreamerStep onReady={onDreamerReady} />}
          </div>
          <div style={{ display: currentStep === 'imessage' ? 'block' : 'none' }}>
            {visitedSteps.has('imessage') && <IMessageStep onReady={onImessageReady} />}
          </div>
          <div style={{ display: currentStep === 'workspace' ? 'block' : 'none' }}>
            {visitedSteps.has('workspace') && <WorkspaceStep />}
          </div>
          <div style={{ display: currentStep === 'web-search' ? 'block' : 'none' }}>
            {visitedSteps.has('web-search') && <WebSearchStep onReady={onWebSearchReady} />}
          </div>
          <div style={{ display: currentStep === 'voice' ? 'block' : 'none' }}>
            {visitedSteps.has('voice') && <VoiceSetupStep />}
          </div>
          <div style={{ display: currentStep === 'complete' ? 'block' : 'none' }}>
            {visitedSteps.has('complete') && <CompleteStep />}
          </div>
        </div>

        {/* Provider confirmation dialog */}
        {showProviderConfirm && (
          <div className="note--warn mt-4">
            <p>Only Ollama, which runs on this Mac, is set up. Complex tasks work much better with a cloud provider such as Anthropic or OpenAI.</p>
            <div className="flex flex-wrap gap-2 mt-2">
              <button onClick={() => setShowProviderConfirm(false)} className="btn btn--sm btn--primary">
                I'll add one
              </button>
              <button onClick={goNextForce} className="btn btn--sm">
                Continue anyway
              </button>
            </div>
          </div>
        )}

          </div>

          {/* Fixed footer: the nav stays put while the card scrolls */}
          <div className="dojo3-setup__footer">
            <div className="dojo3-setup__nav">
              <button
                onClick={goBack}
                disabled={currentIndex === 0}
                className="btn dojo3-setup__back"
              >
                Back
              </button>
              {currentStep === 'complete' ? (
                <LaunchButton />
              ) : (
                <button
                  onClick={goNext}
                  disabled={isNextDisabled}
                  className="btn btn--primary"
                >
                  Next
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

// ══════════════════════════════════════
// Step Components
// ══════════════════════════════════════

const WelcomeStep = () => {
  const [health, setHealth] = useState<{ backend: boolean; db: boolean } | null>(null);
  const [loading, setLoading] = useState(true);
  const [showImport, setShowImport] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    const check = async () => {
      const result = await api.getHealth();
      if (result.ok) {
        setHealth({ backend: true, db: result.data.db === 'ok' });
      } else {
        setHealth({ backend: false, db: false });
      }
      setLoading(false);
    };
    check();
  }, []);

  if (showImport) {
    return (
      <ImportWizard
        isOobe
        onClose={() => setShowImport(false)}
        onComplete={() => navigate('/')}
      />
    );
  }

  return (
    <div className="space-y-6">
      <p className="text-center text-ui/90">
        Prepare to enter the <strong className="text-ui">DOJO</strong>.
      </p>

      {loading ? (
        <p className="scard__desc text-center py-4">Checking...</p>
      ) : (
        <div className="space-y-3">
          {[
            { label: 'Dojo server', ok: health?.backend },
            { label: 'Database', ok: health?.db },
          ].map((check) => (
            <div key={check.label} className="flex items-center gap-3">
              <span className="text-lg" aria-label={check.ok ? 'OK' : 'Not working'}>{check.ok ? '\u2705' : '\u274C'}</span>
              <span className="text-ui/90">{check.label}</span>
            </div>
          ))}
        </div>
      )}

      <p className="border-t border-ui/[0.10] pt-4 text-center fhelp">
        Moving from another Mac?{' '}
        <button type="button" onClick={() => setShowImport(true)} className="link">
          Import your Dojo
        </button>
      </p>
    </div>
  );
};

// ── Provider ──

export const ProviderStep = ({ onReady, onCloudProviderChange }: { onReady?: (ready: boolean) => void; onCloudProviderChange?: (has: boolean) => void }) => {
  const [hasCloudProvider, setHasCloudProvider] = useState(false);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [formKey, setFormKey] = useState(0);   // a fresh, empty form after each provider is added

  // Always allow Next (we handle the "are you sure" in the parent via the cloud signal)
  useEffect(() => { onReady?.(true); }, [onReady]);

  // The one cloud signal: told the moment a validated cloud provider exists, and never taken back.
  const cloudFound = useCallback(() => { setHasCloudProvider(true); onCloudProviderChange?.(true); }, [onCloudProviderChange]);

  // Load existing providers (on mount + after adding one) so the step shows everything already set up. A stored
  // provider counts as cloud chat when it is validated, is not Ollama, and stores no `behavesLike` (only the manual
  // choice and the pictures-only Google choice store one).
  const loadProviders = useCallback(async () => {
    const r = await api.getProviders();
    if (!r.ok) return;
    const list = r.data as Provider[];
    setProviders(list);
    if (list.some((p) => p.type !== 'ollama' && p.isValidated && !p.behavesLike)) cloudFound();
  }, [cloudFound]);

  useEffect(() => { void loadProviders(); }, [loadProviders]);

  return (
    <div className="space-y-4">
      <p className="scard__desc">
        Connect a cloud AI provider for your agents. You can add more in Settings.
      </p>

      {providers.length > 0 && (
        <div className="space-y-2">
          <h3 className="scard__title">Configured providers</h3>
          <div className="space-y-1.5">
            {providers.map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-2 glass-nested px-3 py-2 rounded-lg">
                <span className="text-sm text-ui/90 min-w-0 break-words">{p.name}</span>
                <span className="fhelp shrink-0">{p.isValidated ? '\u2713 Connected' : 'Not connected'}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-4">
        <h3 className="scard__title">{hasCloudProvider ? 'Add another provider' : 'Add a cloud provider'}</h3>
        <AddProviderForm
          key={formKey}
          onValidated={(cloud) => { if (cloud) cloudFound(); }}
          onCreated={() => { void loadProviders(); }}
          onAdded={() => { void loadProviders(); setFormKey((k) => k + 1); }}
        />
      </div>
    </div>
  );
};

// ── Models ──

export const SetupBrowseModels = ({ providerId, providerName, onModelsAdded }: { providerId: string; providerName: string; onModelsAdded: () => void }) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<api.BrowseModelResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [addedCount, setAddedCount] = useState(0);
  const [searched, setSearched] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const latestSearch = useRef(0);
  const inFlightQuery = useRef('');

  const handleSearch = async () => {
    // Same words already on their way: ignore Enter. Different words: the newer search takes over.
    if (!query.trim() || (searching && inFlightQuery.current === query.trim())) return;
    inFlightQuery.current = query.trim();
    const mine = ++latestSearch.current;
    setSearching(true);
    setSearched(true);
    setSearchError(null);
    try {
      const result = await api.browseProviderModels(providerId, query.trim());
      if (mine !== latestSearch.current) return;
      if (result.ok) setResults(result.data);
      else setSearchError(result.error ?? 'The search did not work.');
    } finally {
      if (mine === latestSearch.current) setSearching(false);
    }
  };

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
        setResults(prev => prev.filter(r => r.apiModelId !== model.apiModelId));
        setAddedCount(prev => prev + 1);
      }
      onModelsAdded();
    }
    setAdding(null);
  };

  return (
    <div className="space-y-3">
      <p className="scard__desc">
        {providerName} has thousands of models. Search for the ones you want.
      </p>

      <div className="flex gap-2">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => isEnterNotComposing(e) && handleSearch()}
          placeholder="Search models, e.g. claude or llama"
          aria-label={`Search ${providerName} models`}
          className="finput flex-1 min-w-0"
        />
        <button onClick={handleSearch} disabled={searching || !query.trim()} className="btn shrink-0">
          {searching ? 'Searching...' : 'Search'}
        </button>
      </div>

      {searchError && <p className="note--bad">{searchError}</p>}

      {results.length > 0 && (
        <div className="space-y-1.5 max-h-64 overflow-y-auto">
          {results.map((model) => (
            <div key={model.apiModelId} className="flex items-center justify-between glass-nested p-2.5 rounded-lg">
              <div className="min-w-0 flex-1">
                <div className="text-sm text-ui/90 break-words">{model.name}</div>
                <div className="fhelp flex flex-wrap items-center gap-x-2">
                  <span className="break-all">{model.apiModelId}</span>
                  {model.contextWindow && <span>{(model.contextWindow / 1000).toFixed(0)}k context</span>}
                  <span>In: {formatCost(model.inputCostPerM)}/M</span>
                  <span>Out: {formatCost(model.outputCostPerM)}/M</span>
                </div>
              </div>
              <button onClick={() => handleAdd(model)} disabled={adding === model.apiModelId} className="btn btn--sm ml-2 shrink-0">
                {adding === model.apiModelId ? 'Adding...' : 'Add & enable'}
              </button>
            </div>
          ))}
        </div>
      )}

      {searched && results.length === 0 && !searching && !searchError && (
        <p className="fhelp text-center">No models match &ldquo;{query}&rdquo;.</p>
      )}

      {addError && <p className="note--bad">{addError}</p>}

      {addedCount > 0 && (
        <p className="note--ok">{addedCount} model{addedCount !== 1 ? 's' : ''} added and enabled.</p>
      )}
    </div>
  );
};

export const ModelsStep = () => {
  const [models, setModels] = useState<Model[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const loadModels = async () => {
    const modelsResult = await api.getModels();
    if (modelsResult.ok) {
      setModels(modelsResult.data);
      const enabled = new Set<string>(modelsResult.data.filter((m: Model) => m.isEnabled).map((m: Model) => m.id));
      setSelected(enabled);
    }
  };

  useEffect(() => {
    const load = async () => {
      const providersResult = await api.getProviders();
      if (!providersResult.ok || providersResult.data.length === 0) {
        setLoading(false);
        setError('No providers yet. Go back and add one.');
        return;
      }
      setProviders(providersResult.data);
      await loadModels();
      setLoading(false);
    };
    load();
  }, []);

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
  };

  if (loading) return <p className="scard__desc text-center py-8">Loading...</p>;
  if (error) return <p className="note--bad">{error}</p>;

  return (
    <div className="space-y-4">
      {/* Direct providers (Anthropic, OpenAI, Ollama): show toggle checkboxes */}
      {hasDirectProviders && models.length > 0 && (
        <>
          <p className="scard__desc">Pick the models your agents may use. You can change this in Settings.</p>
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {models.map((model) => {
              const providerName = providers.find((p) => p.id === model.providerId)?.name;
              return (
              <label key={model.id} className="flex items-center gap-3 px-3 py-2 rounded-lg hover:bg-ui/[0.05] cursor-pointer">
                <input type="checkbox" checked={selected.has(model.id)} onChange={() => toggleModel(model.id)}
                  className="w-4 h-4 rounded shrink-0" />
                <div className="min-w-0 break-words">
                  <span className="text-sm text-ui/90">{model.name}</span>
                  {providerName && (
                    <span className="fhelp ml-2">{providerName}</span>
                  )}
                </div>
              </label>
              );
            })}
          </div>
          {saveError && <p className="note--bad">{saveError}</p>}
          <button onClick={handleSave} disabled={selected.size === 0} className="btn btn--primary">
            {saved ? `\u2713 ${selected.size} enabled` : `Enable ${selected.size} model${selected.size === 1 ? '' : 's'}`}
          </button>
        </>
      )}

      {/* Aggregator providers (OpenRouter): show browse UI */}
      {providers.filter(p => p.type === 'openai-compatible').map(p => (
        <SetupBrowseModels key={p.id} providerId={p.id} providerName={p.name} onModelsAdded={loadModels} />
      ))}

      {/* No models at all and no aggregator */}
      {!hasAggregatorProviders && models.length === 0 && (
        <p className="scard__desc text-center py-4">This provider offers no models.</p>
      )}
    </div>
  );
};

// What a model is called in a wizard list: with its provider, as on the Agents pages.
const useModelLabel = () => {
  const [providerNames, setProviderNames] = useState<Record<string, string>>({});
  useEffect(() => {
    void api.getProviders().then((r) => {
      if (r.ok) setProviderNames(Object.fromEntries((r.data as Provider[]).map((p) => [p.id, p.name])));
    });
  }, []);
  return (m: Model) => modelLabel(m, providerNames);
};
const freeMark = (m: Model) => (m.inputCostPerM === 0 || m.inputCostPerM === null ? ', free' : '');

// ── Primary Agent ──

export const PrimaryAgentStep = ({ onReady }: { onReady?: (ready: boolean) => void }) => {
  const labelOf = useModelLabel();
  const toast = useToast();
  const [agentName, setAgentName] = useState('');
  const [models, setModels] = useState<Model[]>([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [style, setStyle] = useState('balanced');
  const [personality, setPersonality] = useState('');
  const [saved, setSaved] = useState(false);
  const [restyled, setRestyled] = useState(false);
  const [styleChosen, setStyleChosen] = useState(false);
  const [noRules, setNoRules] = useState(false), [error, setError] = useState<string | null>(null);

  const [loadFailed, setLoadFailed] = useState(false);
  const [loadTry, setLoadTry] = useState(0);

  useEffect(() => { onReady?.(saved); }, [saved, onReady]);

  // Hydrate from the existing primary agent (name + model) so re-running the
  // wizard shows what's set up. Already-configured → starts "saved" so you can
  // step through without re-entering or re-saving.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [modelsRes, nameRes, idRes] = await Promise.all([
        api.getModels(),
        api.getSetting('primary_agent_name'),
        api.getSetting('primary_agent_id'),
      ]);
      if (cancelled) return;
      // A failed read of the saved settings is not "nothing saved": nothing here may be saved from it.
      if (!(nameRes.ok && idRes.ok)) { setLoadFailed(true); return; }
      setLoadFailed(false);
      const enabled = modelsRes.ok ? modelsRes.data.filter(isListedAgentModel) : [];
      setModels(enabled);
      const existingName = nameRes.ok ? (nameRes.data.value ?? '') : '';
      const existingId = idRes.ok ? (idRes.data.value ?? '') : '';
      let existingModel = '';
      if (existingId) {
        const agentRes = await api.getAgent(existingId);
        if (!cancelled && agentRes.ok) existingModel = agentRes.data.modelId ?? '';
      }
      if (cancelled) return;
      if (existingName) setAgentName(existingName);
      setSelectedModel(existingModel || (enabled.find(isPickableAgentModel)?.id ?? ''));
      if (existingName) setSaved(true);
    })();
    return () => { cancelled = true; };
  }, [loadTry]);

  const handleSave = async () => {
    if (!agentName.trim()) return;
    setError(null);

    const primaryId = agentName.trim().toLowerCase().replace(/[^a-z0-9]/g, '-');

    // Provision first; settings are written only once the server accepted the agent. `primary`
    // lets the server find the stored primary by id (a renamed primary is renamed, never duplicated).
    const provisionResult = await api.request<{ id?: string }>('/setup/provision-agent', {
      method: 'POST',
      body: JSON.stringify({ id: primaryId, name: agentName.trim(), modelId: selectedModel || undefined, classification: 'sensei', primary: true }),
    });

    if (!provisionResult.ok) { toast.error(provisionResult.error ?? 'The agent could not be created.'); return; }
    for (const [key, value] of [['primary_agent_name', agentName.trim()], ['primary_agent_id', provisionResult.data?.id || primaryId]]) {
      const res = await api.setSetting(key, value);
      if (!res.ok) { setError(res.error ?? 'Failed to save the agent settings'); return; }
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
    if (!identityResult.ok) { setError(`Agent created, but its identity files could not be written: ${identityResult.error ?? 'unknown error'}`); return; }

    setNoRules(identityResult.data?.soulHasNoRules === true);
    setSaved(true);
  };

  if (loadFailed) return <StepLoadFailed onRetry={() => setLoadTry((n) => n + 1)} />;

  return (
    <div className="space-y-4">
      <p className="scard__desc">
        Your <strong className="text-ui/90">main agent</strong> is the one you talk to. It manages other agents, does tasks, searches the web, controls your Mac, and messages you here or by iMessage.
      </p>

      <div>
        <label className="flabel" htmlFor="primary-name">Agent name</label>
        <input id="primary-name" type="text" value={agentName} onChange={(e) => { setAgentName(e.target.value); setSaved(false); }} placeholder="Your agent's name"
          className="finput" />
      </div>

      {models.length > 0 && (
        <div>
          <label className="flabel" htmlFor="primary-model">Model</label>
          <select id="primary-model" value={selectedModel} onChange={(e) => { setSelectedModel(e.target.value); setSaved(false); }}
            className="finput field--select">
            {models.map((m) => <AgentModelOption key={m.id} model={m} label={labelOf(m)} />)}
          </select>
        </div>
      )}

      <div>
        <span className="flabel">Communication style</span>
        <div className="flex flex-wrap gap-4">
          {['casual', 'balanced', 'formal'].map((s) => (
            <label key={s} className="flex items-center gap-2 cursor-pointer">
              <input type="radio" name="style" value={s} checked={style === s} onChange={() => { setStyle(s); setStyleChosen(true); setRestyled(true); setSaved(false); }}
                className="w-4 h-4" />
              <span className="text-sm text-ui/90 capitalize">{s}</span>
            </label>
          ))}
        </div>
      </div>

      <div>
        <label className="flabel" htmlFor="primary-rules">Instructions (optional)</label>
        <textarea id="primary-rules" value={personality} onChange={(e) => { setPersonality(e.target.value); setRestyled(true); setSaved(false); }} rows={4}
          placeholder="e.g. Explain your reasoning. Ask before making changes."
          className="glass-textarea w-full resize-none" />
        <p className="fhelp">You can change this later with Settings on the agent's card in Agents.</p>
      </div>

      {error && <div className="note--bad" role="alert">{error}</div>}
      {saved && noRules && (
        <div className="note--warn">Your agent's personality has no Rules section, so its style and rules were not changed.</div>
      )}

      <button onClick={handleSave} disabled={!agentName.trim() || saved} className="btn btn--primary">
        {saved ? `\u2713 ${agentName} configured` : `Configure ${agentName || 'agent'}`}
      </button>
    </div>
  );
};

// ── Project Manager ──

export const PMAgentStep = ({ onReady }: { onReady?: (ready: boolean) => void }) => {
  const labelOf = useModelLabel();
  const toast = useToast();
  const [pmName, setPmName] = useState('');
  const [models, setModels] = useState<Model[]>([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [saved, setSaved] = useState(false);

  const [loadFailed, setLoadFailed] = useState(false);
  const [loadTry, setLoadTry] = useState(0);

  useEffect(() => { onReady?.(saved); }, [saved, onReady]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [modelsRes, nameRes, modelRes] = await Promise.all([
        api.getModels(),
        api.getSetting('pm_agent_name'),
        api.getSetting('pm_agent_model'),
      ]);
      if (cancelled) return;
      // A failed read of the saved settings is not "nothing saved": nothing here may be saved from it.
      if (!(nameRes.ok && modelRes.ok)) { setLoadFailed(true); return; }
      setLoadFailed(false);
      const enabled = modelsRes.ok ? modelsRes.data.filter(isListedAgentModel) : [];
      setModels(enabled);
      const existingName = nameRes.ok ? (nameRes.data.value ?? '') : '';
      const existingModel = modelRes.ok ? (modelRes.data.value ?? '') : '';
      if (existingName) setPmName(existingName);
      // The cheapest model the server accepts for an agent (never a local one it refuses).
      setSelectedModel(existingModel || await defaultRoleModel(enabled));
      if (existingName) setSaved(true);   // already set up → step through freely
    })();
    return () => { cancelled = true; };
  }, [loadTry]);

  const handleSave = async () => {
    const refused = await saveRoleAgent('pm', pmName, selectedModel);   // the server's sentence, never "saved"
    if (refused) toast.error(refused);
    setSaved(!refused);
  };

  if (loadFailed) return <StepLoadFailed onRetry={() => setLoadTry((n) => n + 1)} />;

  return (
    <div className="space-y-4">
      <p className="scard__desc">
        The <strong className="text-ui/90">project manager</strong> tracks tasks, reminds agents about work that has stopped moving, and tells you about problems.
      </p>

      <div>
        <label className="flabel" htmlFor="pm-name">Name</label>
        <input id="pm-name" type="text" value={pmName} onChange={(e) => { setPmName(e.target.value); setSaved(false); }}
          placeholder="e.g. Scout" className="finput" />
      </div>

      {models.length > 0 && (
        <div>
          <label className="flabel" htmlFor="pm-model">Model</label>
          <select id="pm-model" value={selectedModel} onChange={(e) => { setSelectedModel(e.target.value); setSaved(false); }}
            className="finput field--select">
            {models.map((m) => <AgentModelOption key={m.id} model={m} label={labelOf(m) + freeMark(m)} />)}
          </select>
          <p className="fhelp">A cheaper model is enough.</p>
        </div>
      )}

      <button onClick={handleSave} disabled={saved || !pmName.trim()} className="btn btn--primary">
        {saved ? '\u2713 Saved' : 'Save'}
      </button>
    </div>
  );
};

// ── Trainer Agent ──

export const TrainerAgentStep = ({ onReady }: { onReady?: (ready: boolean) => void }) => {
  const labelOf = useModelLabel();
  const toast = useToast();
  const [trainerName, setTrainerName] = useState('');
  const [models, setModels] = useState<Model[]>([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [saved, setSaved] = useState(false);

  const [loadFailed, setLoadFailed] = useState(false);
  const [loadTry, setLoadTry] = useState(0);

  useEffect(() => { onReady?.(saved); }, [saved, onReady]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [modelsRes, nameRes, modelRes] = await Promise.all([
        api.getModels(),
        api.getSetting('trainer_agent_name'),
        api.getSetting('trainer_agent_model'),
      ]);
      if (cancelled) return;
      // A failed read of the saved settings is not "nothing saved": nothing here may be saved from it.
      if (!(nameRes.ok && modelRes.ok)) { setLoadFailed(true); return; }
      setLoadFailed(false);
      const enabledModels = modelsRes.ok ? modelsRes.data.filter(isListedAgentModel) : [];
      setModels(enabledModels);
      const existingName = nameRes.ok ? (nameRes.data.value ?? '') : '';
      const existingModel = modelRes.ok ? (modelRes.data.value ?? '') : '';
      if (existingName) setTrainerName(existingName);
      setSelectedModel(existingModel || await defaultRoleModel(enabledModels));
      if (existingName) setSaved(true);
    })();
    return () => { cancelled = true; };
  }, [loadTry]);

  const handleSave = async () => {
    const refused = await saveRoleAgent('trainer', trainerName, selectedModel);
    if (refused) toast.error(refused);
    setSaved(!refused);
  };

  if (loadFailed) return <StepLoadFailed onRetry={() => setLoadTry((n) => n + 1)} />;

  return (
    <div className="space-y-4">
      <p className="scard__desc">
        The <strong className="text-ui/90">technique trainer</strong> turns repeated work into techniques your agents can reuse.
      </p>

      <div>
        <label className="flabel" htmlFor="trainer-name">Name</label>
        <input id="trainer-name" type="text" value={trainerName} onChange={(e) => { setTrainerName(e.target.value); setSaved(false); }}
          placeholder="e.g. Coach" className="finput" />
      </div>

      {models.length > 0 && (
        <div>
          <label className="flabel" htmlFor="trainer-model">Model</label>
          <select id="trainer-model" value={selectedModel} onChange={(e) => { setSelectedModel(e.target.value); setSaved(false); }}
            className="finput field--select">
            {models.map((m) => <AgentModelOption key={m.id} model={m} label={labelOf(m) + freeMark(m)} />)}
          </select>
          <p className="fhelp">A capable model works best: it writes detailed instructions.</p>
        </div>
      )}

      <button onClick={handleSave} disabled={saved || !trainerName.trim()} className="btn btn--primary">
        {saved ? '\u2713 Saved' : 'Save'}
      </button>
    </div>
  );
};

// ── Dreamer ──

export const DreamerStep = ({ onReady }: { onReady?: (ready: boolean) => void }) => {
  const labelOf = useModelLabel();
  const toast = useToast();
  const [models, setModels] = useState<Model[]>([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [dreamTime, setDreamTime] = useState('03:00');
  const [saved, setSaved] = useState(false);

  const [loadFailed, setLoadFailed] = useState(false);
  const [loadTry, setLoadTry] = useState(0);

  useEffect(() => { onReady?.(saved); }, [saved, onReady]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [modelsRes, cfgRes] = await Promise.all([
        api.getModels(),
        api.getDreamingConfig(),
      ]);
      if (cancelled) return;
      // A failed read of the saved settings is not "nothing saved": nothing here may be saved from it.
      if (!(cfgRes.ok)) { setLoadFailed(true); return; }
      setLoadFailed(false);
      const enabledModels = modelsRes.ok ? modelsRes.data.filter(isListedAgentModel) : [];
      setModels(enabledModels);
      const cfg = cfgRes.ok ? cfgRes.data : null;
      // Default to a Sonnet-class model, else the cheapest the server accepts for an agent
      const sonnet = enabledModels.find((m: Model) => m.apiModelId.includes('sonnet'));
      setSelectedModel(cfg?.modelId || sonnet?.id || await defaultRoleModel(enabledModels));
      if (cfg?.dreamTime) setDreamTime(cfg.dreamTime);
      // An existing dreamer config (a model was chosen) → step through freely.
      if (cfg?.modelId) setSaved(true);
    })();
    return () => { cancelled = true; };
  }, [loadTry]);

  const handleSave = async () => {
    const r = await api.updateDreamingConfig({ modelId: selectedModel || undefined, dreamTime });
    if (!r.ok) toast.error(r.error ?? 'The Dreamer settings could not be saved.');   // the server's refusal, never "saved"
    setSaved(r.ok);
  };

  if (loadFailed) return <StepLoadFailed onRetry={() => setLoadTry((n) => n + 1)} />;

  return (
    <div className="space-y-4">
      <p className="scard__desc">
        Each night the <strong className="text-ui/90">Dreamer</strong> reads the day's conversations and saves what matters to the Vault, so your agents do not forget it.
      </p>

      <div>
        <label className="flabel" htmlFor="dreamer-model">Model</label>
        {models.length > 0 && (
          <select id="dreamer-model" value={selectedModel} onChange={(e) => { setSelectedModel(e.target.value); setSaved(false); }}
            className="finput field--select">
            {models.map((m) => <AgentModelOption key={m.id} model={m} label={labelOf(m) + freeMark(m)} />)}
          </select>
        )}
        <p className="fhelp">It runs every night, so cost counts. A mid-size model such as Sonnet works well.</p>
      </div>

      <div>
        <label className="flabel" htmlFor="dreamer-time">Time</label>
        <input id="dreamer-time" type="time" value={dreamTime} onChange={(e) => { setDreamTime(e.target.value); setSaved(false); }}
          className="finput" />
        <p className="fhelp">Pick a time when you are not using the Dojo.</p>
      </div>

      <button onClick={handleSave} disabled={saved} className="btn btn--primary">
        {saved ? '\u2713 Saved' : 'Save'}
      </button>
    </div>
  );
};

// ── iMessage ──

export const IMessageStep = ({ onReady }: { onReady?: (ready: boolean) => void }) => {
  const [setUp, setSetUp] = useState(false);   // set up before, or saved in this visit
  const [dirty, setDirty] = useState(false);   // an edit the card has not saved yet
  const [sending, setSending] = useState(false);
  const [welcome, setWelcome] = useState<{ ok: boolean; text: string } | null>(null);

  // Next is open once the step is set up, and shut again while there is an unsaved edit.
  useEffect(() => { onReady?.(setUp && !dirty); }, [setUp, dirty, onReady]);

  // After a save that landed: an enabled bridge sends its welcome text to prove it works; a text that did not go says so.
  const afterSave = async (enabled: boolean, primary: string) => {
    setSetUp(true);
    if (!enabled) { setWelcome({ ok: true, text: 'iMessage is off.' }); return; }
    if (!primary) { setWelcome({ ok: true, text: 'Saved. No sender is starred as you, so no welcome message was sent.' }); return; }
    setWelcome(null);
    setSending(true);
    const result = await api.request('/system/imessage/welcome', { method: 'POST', body: JSON.stringify({ recipient: primary }) });
    setSending(false);
    setWelcome(result.ok
      ? { ok: true, text: 'iMessage is set up. Check your phone for a welcome message.' }
      : { ok: false, text: `iMessage saved, but the welcome message did not send: ${result.error}. ${AUTOMATION_SEND_HINT}` });
  };

  return (
    <div className="space-y-4">
      <p className="scard__desc">
        Text your main agent from your phone and get its alerts by iMessage. Needs Full Disk Access.
      </p>
      <IMBridgeSettings
        onLoaded={setSetUp}
        onSaved={(enabled, primary) => { void afterSave(enabled, primary); }}
        onDirtyChange={setDirty}
        saveDisabled={sending}
        saveLabel={(on) => (sending ? 'Sending...' : on ? 'Save and test' : 'Leave off')}
      />
      {welcome && (welcome.ok
        ? <div role="status" className="note--ok">{welcome.text}</div>
        : <div role="alert" className="note--bad">{welcome.text}</div>)}
    </div>
  );
};

// ── Google Workspace ──

export const WorkspaceStep = () => {
  const [connected, setConnected] = useState(false);
  const [email, setEmail] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

  useEffect(() => {
    api.request<{ connected: boolean; email: string | null }>('/google/status').then(data => {
      if (data.ok && data.data.connected) {
        setConnected(true);
        setEmail(data.data.email);
        setSaved(true);
      }
    });
  }, []);

  // Poll while connecting (user is in browser doing OAuth)
  useEffect(() => {
    if (!connecting) return;
    const interval = setInterval(async () => {
      const data = await api.request<{ connected: boolean; email: string | null }>('/google/status');
      if (data.ok && data.data.connected) {
        setConnected(true);
        setEmail(data.data.email);
        setConnecting(false);
        setSaved(true);
      }
    }, 3000);
    return () => clearInterval(interval);
  }, [connecting]);

  const handleConnect = async () => {
    setConnecting(true);
    setError(null);
    const result = await api.request<{ authUrl: string }>('/google/connect', { method: 'POST' });
    if (result.ok) {
      window.open(result.data.authUrl, '_blank', 'width=600,height=700');
    } else {
      setError(result.error);
      setConnecting(false);
    }
  };

  if (connected) {
    return (
      <div className="space-y-4">
        <p className="scard__desc">Your agents can use Gmail, Calendar, Drive, Docs, Sheets and Slides.</p>
        <div className="note--ok break-words">{'\u2713'} Connected as <strong>{email}</strong></div>
      </div>
    );
  }

  if (saved) {
    return (
      <div className="space-y-4">
        <p className="scard__desc">Connect Google so your agents can use Gmail, Calendar, Drive, Docs, Sheets and Slides.</p>
        <p className="note--info">Skipped. You can connect later in Settings.</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <p className="scard__desc">
        Connect Google so your agents can use Gmail, Calendar, Drive, Docs, Sheets and Slides.
        Your main agent gets full access; other agents can only read.
      </p>

      <div className="flex flex-wrap gap-2">
        <button onClick={handleConnect} disabled={connecting} className="btn btn--primary">
          {connecting ? 'Waiting for sign-in...' : 'Sign in with Google'}
        </button>
        <button onClick={() => setSaved(true)} className="btn">Skip</button>
      </div>

      {connecting && (
        <div className="flex items-center gap-3">
          <p className="fhelp">Finish signing in in the window that opened.</p>
          <button onClick={() => setConnecting(false)} className="btn btn--sm">Cancel</button>
        </div>
      )}

      {error && <div className="note--bad" role="alert">{error}</div>}
    </div>
  );
};

// ── Web Search ──

export const WebSearchStep = ({ onReady }: { onReady?: (ready: boolean) => void }) => {
  const [provider, setProvider] = useState('brave');
  const [apiKey, setApiKey] = useState('');
  const [saved, setSaved] = useState(false);
  const [hasExistingKey, setHasExistingKey] = useState(false);

  useEffect(() => { onReady?.(saved); }, [saved, onReady]);
  const [validating, setValidating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Hydrate from existing search config. The key is a secret (never echoed), but
  // hasKey tells us it's configured, so pre-fill the provider and mark ready so you
  // can step through without re-entering the key.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await api.getSearchConfig();
      if (cancelled || !res.ok) return;
      if (res.data.provider) setProvider(res.data.provider);
      if (res.data.hasKey) { setSaved(true); setHasExistingKey(true); }
    })();
    return () => { cancelled = true; };
  }, []);

  const handleSave = async () => {
    if (!apiKey.trim()) {
      // Skip: no key provided
      setSaved(true);
      return;
    }

    setValidating(true);
    setError(null);

    const valResult = await api.validateSearchKey(provider, apiKey.trim());
    if (valResult.ok && valResult.data.valid) {
      const stored = await api.setSearchConfig(provider, apiKey.trim());
      if (stored.ok) setSaved(true);
      else setError(`The key works but could not be saved: ${stored.error}`);
    } else {
      setError('That key did not work. Check it and try again.');
    }
    setValidating(false);
  };

  return (
    <div className="space-y-4">
      <p className="scard__desc">
        Lets your agents search the web. It needs a Brave Search API key; there is a free tier at brave.com/search/api.
        You can add it later in Settings.
      </p>

      <div>
        <label className="flabel" htmlFor="search-provider">Search provider</label>
        <select id="search-provider" value={provider} onChange={(e) => { setProvider(e.target.value); setSaved(false); }}
          className="finput field--select">
          <option value="brave">Brave Search</option>
        </select>
      </div>

      <div>
        <label className="flabel" htmlFor="search-key">API key (optional)</label>
        <input id="search-key" type="password" value={apiKey} onChange={(e) => { setApiKey(e.target.value); setSaved(false); }}
          placeholder="BSA..." className="finput" />
        {hasExistingKey && !apiKey.trim() && <p className="fhelp">A key is already saved. Enter a new one to replace it.</p>}
      </div>

      {error && <div className="note--bad" role="alert">{error}</div>}

      <button onClick={handleSave} disabled={validating || saved} className="btn btn--primary">
        {validating ? 'Checking...' : saved ? (!hasExistingKey && !apiKey.trim() ? '\u2713 Skipped' : '\u2713 Saved') : apiKey.trim() ? 'Validate & save' : 'Skip for now'}
      </button>
    </div>
  );
};

// ── Complete ──

const CompleteStep = () => {
  const [showTutorial, setShowTutorial] = useState(false);

  return (
    <div className="text-center space-y-4">
      <h3 className="text-xl font-semibold text-ui">You're all set!</h3>
      <p className="scard__desc">New to the Dojo? Take a short tour.</p>
      <div>
        <button type="button" onClick={() => setShowTutorial(true)} className="btn dojo3-tut-open">
          Show me around
        </button>
      </div>
      <p className="fhelp">
        Click <strong className="text-ui/90">Enter</strong>, then tap a suggestion in your first chat.
        A tap sends one normal message; a suggestion that sets up a routine then runs on its own schedule, and each run costs a message.
      </p>
      {showTutorial && <DojoTutorial onClose={() => setShowTutorial(false)} />}
    </div>
  );
};
