// ── Settings → The Providers tab: the provider list, the add/edit forms and the patience fields.

import { useState, useEffect, type FormEvent, useRef, type MutableRefObject } from 'react';
import type { Provider, EditProviderRequest } from '@dojo/shared';
import * as api from '../../lib/api';
import { useToast } from '../../hooks/useToast';
import {
  numberEditsFor, numInput,
  THROUGHPUT_MIN_TOK_PER_SEC, THROUGHPUT_MAX_TOK_PER_SEC,
} from '../../lib/provider-edits';
import { AgentSdkSetup } from './PlatformTab';
import { Button, Cards, Field, LoadFailed, Loading, Menu, Note, Question, Select, Icon } from '../ui';


export const ProvidersTab = () => {
  const toast = useToast();
  const [providers, setProviders] = useState<Provider[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);

  const loadProviders = async () => {
    const result = await api.getProviders();
    if (result.ok) setProviders(result.data);
    setLoadError(result.ok ? null : result.error);
    setLoading(false);
  };

  useEffect(() => {
    loadProviders();
  }, []);

  const [syncing, setSyncing] = useState<string | null>(null);
  // One provider is open for editing at a time. Held here rather than inside the row so
  // that opening a second edit closes the first, instead of leaving two half-typed forms.
  const [editingId, setEditingId] = useState<string | null>(null);

  // The provider whose delete is being asked about, with what the question says.
  const [asking, setAsking] = useState<{ id: string; ask: string } | null>(null);

  const askDelete = async (id: string) => {
    const modelsResult = await api.getModels();
    const providerModelIds = modelsResult.ok
      ? (modelsResult.data as Array<{ id: string; providerId: string }>).filter(m => m.providerId === id).map(m => m.id)
      : [];

    let warning = 'Delete this provider and its models?';
    if (providerModelIds.length > 0) {
      const usage = await api.checkModelUsage(providerModelIds);
      if (usage.ok && usage.data.usages.length > 0) {
        const affected = usage.data.usages.flatMap(u => u.usedBy.map((a: { name: string }) => a.name));
        const unique = [...new Set(affected)];
        warning += ` Used by ${unique.join(', ')}. They move to the cheapest other model.`;
      }
    }

    setAsking({ id, ask: warning });
  };

  const handleDelete = async (id: string) => {
    setAsking(null);
    const result = await api.deleteProvider(id);
    if (result.ok) {
      setProviders((prev) => prev.filter((p) => p.id !== id));
    } else {
      toast.error(result.error ?? 'The provider could not be deleted.');
    }
  };

  const handleSyncModels = async (id: string) => {
    setSyncing(id);
    try {
      const result = await api.validateProvider(id);
      if (!result.ok) toast.error(result.error ?? 'The sync did not work.');
      else await loadProviders();
    } finally {
      setSyncing(null);
    }
  };

  if (loading) return <Loading />;

  return (
    <>
      {loadError !== null
        ? <LoadFailed what="the providers" error={loadError} onRetry={() => void loadProviders()} />
        : providers.length === 0 && <p className="t-desc mt-1.5">No providers yet. Add one to start.</p>}
      <Cards>
          {providers.map((provider) => (
            <div key={provider.id} className="card">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 break-words">
                <h3 className="t-title">{provider.name}</h3>
                <p className="t-desc mt-1.5">
                  {/* 'none' is a real stored auth type (Ollama, local servers): it reads "No key". */}
                  {provider.type} &middot; {provider.authType === 'agent-sdk' ? 'Claude subscription' : provider.authType === 'oauth' ? 'OAuth' : provider.authType === 'none' ? 'No key' : 'API key'}
                  {' · '}{provider.isValidated ? 'connected' : 'not connected'}
                  {(provider.firstChunkTimeoutMs !== null || provider.streamIdleTimeoutMs !== null) && (
                    <span>
                      {' '}· waits {[
                        provider.firstChunkTimeoutMs !== null && `${msToSecInput(provider.firstChunkTimeoutMs)}s for the first word`,
                        provider.streamIdleTimeoutMs !== null && `${msToSecInput(provider.streamIdleTimeoutMs)}s during an answer`,
                      ].filter(Boolean).join(', ')}
                    </span>
                  )}
                </p>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <Button small onClick={() => setEditingId(editingId === provider.id ? null : provider.id)} aria-expanded={editingId === provider.id}>
                  {editingId === provider.id ? 'Close' : 'Edit'}
                </Button>
                <Button small busy={syncing === provider.id} onClick={() => handleSyncModels(provider.id)}>Sync Models and Pricing</Button>
                <Menu label={`More for ${provider.name}`} small items={[{ label: 'Delete', danger: true, onPick: () => askDelete(provider.id) }]} />
              </div>
            </div>
            {asking?.id === provider.id && <Question ask={asking.ask} yes="Delete" onYes={() => handleDelete(provider.id)} onCancel={() => setAsking(null)} />}
            {/* The edit exists because this box is already a provider: changing its name, its
                URL or one timeout should not mean delete and re-add. */}
            {editingId === provider.id && (
              <ProviderEditForm
                provider={provider}
                onSaved={() => { loadProviders(); setEditingId(null); }}
                onWritten={() => { loadProviders(); }}
                onCancel={() => setEditingId(null)}
              />
            )}
            </div>
          ))}

      {showAdd && (
        <AddProviderForm
          onAdded={() => {
            loadProviders();
            setShowAdd(false);
          }}
          onCreated={() => { loadProviders(); }}
          onCancel={() => setShowAdd(false)}
        />
      )}
      </Cards>
      {!showAdd && <Button kind="main" className="mt-7" onClick={() => setShowAdd(true)}>Add provider</Button>}
    </>
  );
};

// Dialects a MANUAL endpoint can declare it behaves like; the values are the
// capability-contract profile ids, and the create route validates against the same list.
const BEHAVES_LIKE_CHOICES = [
  {
    value: 'generic-openai-compatible',
    label: 'Generic OpenAI-compatible',
    hint: 'Pick this unless your model is listed below.',
  },
  {
    value: 'deepseek-native',
    label: 'DeepSeek (e.g. a local DeepSeek V4)',
    hint: 'For DeepSeek models you run yourself.',
  },
  {
    value: 'openrouter-proxy',
    label: 'OpenRouter-style proxy',
    hint: 'For a gateway in front of other models.',
  },
] as const;

// Response patience bounds, restated from the server's own (`agent/stream-patience.ts`) in
// the unit the field is typed in: seconds in the form, milliseconds in the column.
const PATIENCE_MIN_SEC = 10;
const PATIENCE_MAX_SEC = 30 * 60;

/** Typed seconds → milliseconds for the wire. `''` is "declare nothing" (null). */
type PatienceParse = { ok: true; ms: number | null } | { ok: false; error: string };
const parsePatienceSeconds = (raw: string, label: string): PatienceParse => {
  const trimmed = raw.trim();
  if (trimmed === '') return { ok: true, ms: null };
  const n = Number(trimmed);
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    return { ok: false, error: `${label} must be a whole number of seconds` };
  }
  if (n < PATIENCE_MIN_SEC || n > PATIENCE_MAX_SEC) {
    return { ok: false, error: `${label} must be between ${PATIENCE_MIN_SEC} seconds and ${PATIENCE_MAX_SEC / 60} minutes` };
  }
  return { ok: true, ms: n * 1000 };
};

const msToSecInput = (ms: number | null): string => (ms === null ? '' : String(Math.round(ms / 1000)));

/** The two fields, shared by the add form and the per-provider editor so they cannot drift. */
const PatienceFields = ({
  firstChunkSec, idleSec, onFirstChunk, onIdle, disabled,
}: {
  firstChunkSec: string; idleSec: string;
  onFirstChunk: (v: string) => void; onIdle: (v: string) => void; disabled?: boolean;
}) => (
  <>
    <div className="fgrid">
      <Field label="Wait for the first word" help="Seconds. Raise it if long messages fail on your own machine.">
        <input
          type="number" step="1" min={PATIENCE_MIN_SEC} max={PATIENCE_MAX_SEC}
          placeholder="standard"
          value={firstChunkSec}
          onChange={(e) => onFirstChunk(e.target.value)}
          disabled={disabled}
          className="disabled:opacity-60"
        />
      </Field>
      <Field label="Wait during an answer" help="Seconds of silence allowed once an answer has started.">
        <input
          type="number" step="1" min={PATIENCE_MIN_SEC} max={PATIENCE_MAX_SEC}
          placeholder="standard"
          value={idleSec}
          onChange={(e) => onIdle(e.target.value)}
          disabled={disabled}
          className="disabled:opacity-60"
        />
      </Field>
    </div>
    <p className="t-desc mt-1.5">
      Blank uses the standard wait (90 and 60 seconds online, 300 and 300 for a server you run). Allowed: {PATIENCE_MIN_SEC} seconds to {PATIENCE_MAX_SEC / 60} minutes.
    </p>
  </>
);

// THE PER-PROVIDER EDITOR. `PATCH /providers/:id` writes only the fields it is given, and this
// form only gives it the fields the user altered; patience keeps its own narrow door and the
// identity fields have theirs, so neither rewrites the other and the user still sees one Save.
const ProviderEditForm = ({ provider, onSaved, onWritten, onCancel }: {
  provider: Provider; onSaved: () => void; onWritten: () => void; onCancel: () => void;
}) => {
  // The pair is offered only where the stream watchdog actually arms: Ollama bounds its call
  // with a single 5-minute fetch timeout and the Agent SDK transport has no watchdog at all.
  const armsTheWatchdog = provider.type !== 'ollama' && provider.authType !== 'agent-sdk';
  // The dialect is only ambiguous behind an OpenAI-compatible URL, which is the whole reason
  // it is declarable here. Anthropic, OpenAI and Ollama each speak one known dialect.
  // Google's picture connection is its own API: changing that means deleting and re-adding it.
  const canDeclareDialect = provider.type === 'openai-compatible' && provider.behavesLike !== 'gemini-api';
  // A provider with no base URL of its own (Anthropic direct) has nothing to point elsewhere.
  const hasEndpoint = provider.type !== 'anthropic' || provider.baseUrl !== null;
  // Ollama takes no key, and the Agent SDK signs in through the CLI rather than a stored one.
  const canRotateKey = provider.type !== 'ollama' && provider.authType !== 'agent-sdk';

  const [name, setName] = useState(provider.name);
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl ?? '');
  // '' is "declare nothing and go back to reading the URL", which is what the column's NULL
  // means; a provider with no stored dialect holds that.
  const [behavesLike, setBehavesLike] = useState(provider.behavesLike ?? '');
  // Never pre-filled: the server does not send the stored key to the client and must not.
  // Blank therefore means KEEP, and the help text under the field says exactly that.
  const [credential, setCredential] = useState('');
  // The fold opens by itself when ANY of the advanced numbers is already set: a value the user
  // cannot see is a value they cannot check, and this fold holds three of them.
  const [showPatience, setShowPatience] = useState(
    provider.firstChunkTimeoutMs !== null || provider.streamIdleTimeoutMs !== null
    || provider.prefillTokensPerSec !== null,
  );
  const [firstChunkSec, setFirstChunkSec] = useState(msToSecInput(provider.firstChunkTimeoutMs));
  const [idleSec, setIdleSec] = useState(msToSecInput(provider.streamIdleTimeoutMs));
  // '' is "say nothing": for reading speed that means "no speed declared".
  const [tokensPerSec, setTokensPerSec] = useState(numInput(provider.prefillTokensPerSec));
  const [status, setStatus] = useState<'idle' | 'saving' | 'validating' | 'valid' | 'invalid'>('idle');
  const [error, setError] = useState<string | null>(null);

  const busy = status === 'saving' || status === 'validating';

  const handleSave = async (): Promise<void> => {
    setError(null);
    if (!name.trim()) { setError('A provider needs a name'); return; }

    const first = parsePatienceSeconds(firstChunkSec, 'The wait for the first word');
    const idle = parsePatienceSeconds(idleSec, 'The wait during an answer');
    // The only-what-moved rule for the narrow-door number, decided in `lib/provider-edits.ts`
    // where it can be argued with in a test rather than only observed in a browser.
    const numbers = numberEditsFor(provider, { tokensPerSec });
    if (!first.ok) { setError(first.error); setShowPatience(true); return; }
    if (!idle.ok) { setError(idle.error); setShowPatience(true); return; }
    if (!numbers.ok) { setError(numbers.error); setShowPatience(true); return; }

    // ONLY WHAT MOVED. This is the client half of the anti-trap: a field the user did not
    // touch is not mentioned, so there is no request in which it could be cleared.
    const edit: EditProviderRequest = {};
    if (name.trim() !== provider.name) edit.name = name.trim();
    if (hasEndpoint && (baseUrl.trim() || null) !== provider.baseUrl) {
      edit.baseUrl = baseUrl.trim() || null;
    }
    if (canDeclareDialect && (behavesLike || null) !== provider.behavesLike) {
      edit.behavesLike = behavesLike || null;
    }
    if (canRotateKey && credential.trim()) edit.credential = credential.trim();

    const patienceMoved = armsTheWatchdog && (
      first.ms !== provider.firstChunkTimeoutMs || idle.ms !== provider.streamIdleTimeoutMs
    );
    // Reading speed has its own narrow door and its own flag, for the patience pair's reason:
    // the server REFUSES the field by name on the identity door, so it can never ride along in
    // `edit`, and a number the user did not touch must not be mentioned to its door: sending an
    // untouched value back is how a blank clears a number nobody meant to clear. An ABSENT key
    // is "do not call this door"; a `null` key is "call it and clear the number".
    const speedMoved = 'prefillTokensPerSec' in numbers.edits;

    // While the last check failed, Save tries the connection again even with nothing to write.
    const retry = status === 'invalid';
    if (Object.keys(edit).length === 0 && !patienceMoved && !speedMoved && !retry) {
      onCancel(); return;
    }
    // An earlier write of this Save may have been accepted, so a refusal reloads the list too.
    const refused = (message: string): void => { setError(message); setStatus(retry ? 'invalid' : 'idle'); onWritten(); };

    setStatus('saving');
    if (patienceMoved) {
      const p = await api.updateProviderResponsePatience(provider.id, {
        firstChunkTimeoutMs: first.ms, streamIdleTimeoutMs: idle.ms,
      });
      if (!p.ok) { refused(p.error); return; }
    }
    if (speedMoved) {
      const s = await api.updateProviderPrefillThroughput(provider.id, numbers.edits.prefillTokensPerSec ?? null);
      if (!s.ok) { refused(s.error); return; }
    }

    let revalidationRequired = retry;
    if (Object.keys(edit).length > 0) {
      const result = await api.updateProvider(provider.id, edit);
      if (!result.ok) { refused(result.error); return; }
      revalidationRequired ||= result.revalidationRequired === true;
    }

    // The badge the server cleared is a claim about a connection nobody has tried yet, so save,
    // then run the EXISTING validate route as a separate call: a write door that reached out to
    // a local box would hold the user's Save open for as long as that box takes to time out.
    if (!revalidationRequired) { onSaved(); return; }
    onWritten();
    setStatus('validating');
    const valResult = await api.validateProvider(provider.id);
    if (valResult.ok && valResult.data.valid) {
      setStatus('valid');
      setTimeout(() => onSaved(), 800);
    } else {
      setStatus('invalid');
      setError(`Saved, but the connection did not answer: ${!valResult.ok ? valResult.error : 'unexpected result'}`);
    }
  };

  return (
    <div className="border-t border-hair pt-3 mt-3 space-y-3">
      <div className="fgrid">
        <Field label="Name">
          <input
            type="text" value={name} onChange={(e) => setName(e.target.value)}
            disabled={busy} className="disabled:opacity-60"
          />
        </Field>
        <Field label="Type" help="To change it, delete and add again.">
          <input type="text" value={provider.type} disabled readOnly className="opacity-60" />
        </Field>
      </div>

      {hasEndpoint && (
        <Field label="Base URL" help="A new address is checked when you save.">
          <input
            type="text" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="http://localhost:8000/v1"
            disabled={busy} className="disabled:opacity-60"
          />
        </Field>
      )}

      {canDeclareDialect && (
        <Field label="Behaves like" help={BEHAVES_LIKE_CHOICES.find(ch => ch.value === behavesLike)?.hint
              ?? 'Right for online services.'}>
          <Select value={behavesLike} onChange={(e) => setBehavesLike(e.target.value)} disabled={busy}>
            <option value="">Decide from the address</option>
            {BEHAVES_LIKE_CHOICES.map(choice => (
              <option key={choice.value} value={choice.value}>{choice.label}</option>
            ))}
          </Select>
        </Field>
      )}

      {canRotateKey && (
        <Field label="API key" help="Your saved key is never shown. Type a new one to replace it.">
          <input
            type="password" value={credential} onChange={(e) => setCredential(e.target.value)}
            placeholder="Leave blank to keep your key"
            disabled={busy} className="disabled:opacity-60"
          />
        </Field>
      )}

      {/* The fold is not gated on `armsTheWatchdog`: every provider has a reading speed, and
          only the PATIENCE PAIR inside keeps that gate, where it still means what it says. */}
      <div>
        <Button small onClick={() => setShowPatience(v => !v)} aria-expanded={showPatience}>
          Speed and patience (advanced) <Icon name={showPatience ? 'down' : 'right'} small />
        </Button>
        {showPatience && (
          <div className="mt-2 space-y-2">
            {armsTheWatchdog && (
              <PatienceFields
                firstChunkSec={firstChunkSec}
                idleSec={idleSec}
                onFirstChunk={setFirstChunkSec}
                onIdle={setIdleSec}
                disabled={busy}
              />
            )}
            <div className="fgrid">
              <Field label="Reading speed" help="Tokens per second. Leave empty unless you know it: too low and agents see less, or cannot run.">
                <input
                  type="number" step="1"
                  min={THROUGHPUT_MIN_TOK_PER_SEC} max={THROUGHPUT_MAX_TOK_PER_SEC}
                  placeholder="not set"
                  value={tokensPerSec}
                  onChange={(e) => setTokensPerSec(e.target.value)}
                  disabled={busy}
                  className="disabled:opacity-60"
                />
              </Field>
            </div>
          </div>
        )}
      </div>

      <div className="flex items-center gap-3">
        <Button kind="main" small busy={status === 'saving' || status === 'validating'} onClick={handleSave} disabled={busy}>Save</Button>
        <Button small onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        {status === 'valid' && <span className="t-desc">Saved and connected</span>}
      </div>
      {error && <Note kind="error">{error}</Note>}
    </div>
  );
};

const KeyLinks = ({ keys, signup }: { keys: string; signup: string }) => (
  <p className="t-desc mt-1.5">
    <a href={keys} target="_blank" rel="noopener noreferrer" className="link">Get a key <Icon name="external" small /></a> ·{' '}
    <a href={signup} target="_blank" rel="noopener noreferrer" className="link">Sign up <Icon name="external" small /></a>
  </p>
);

/** Adds what is typed in the form; says whether a cloud provider now works, or null when it was not added. */
export type AddTyped = () => Promise<{ cloud: boolean } | null>;

export const AddProviderForm = ({ onAdded, onCreated, onValidated, onCancel, pendingRef }: {
  onAdded: () => void; onCreated?: () => void; onValidated?: (cloud: boolean) => void; onCancel?: () => void;
  pendingRef?: MutableRefObject<AddTyped | null>;   // set while a typed key or address has not been added
}) => {
  const [name, setName] = useState('');
  // The dropdown 'preset' is UI-only: deepseek, openrouter and manual all map to backend type
  // 'openai-compatible' with different default base URLs and seeded catalogs, at submit time.
  const [preset, setPreset] = useState('anthropic');
  const [authType, setAuthType] = useState<'api_key' | 'oauth' | 'agent-sdk'>('api_key');
  const [credential, setCredential] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  // The manual choice declares one and the Google preset declares gemini-api; the rest resolve it from their URL.
  const [behavesLike, setBehavesLike] = useState<string>('generic-openai-compatible');
  // The advanced patience pair: SECONDS in the UI, milliseconds on the wire; empty means
  // "declare nothing", which is what every provider does today.
  const [showPatience, setShowPatience] = useState(false);
  const [firstChunkSec, setFirstChunkSec] = useState('');
  const [idleSec, setIdleSec] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<'idle' | 'saving' | 'validating' | 'valid' | 'invalid'>('idle');

  // The manual choice: the owner types the URL, the key is OPTIONAL (a local
  // ollama / vLLM / LM Studio server usually has none), and the dialect is declared.
  const isManual = preset === 'manual';
  // Only Anthropic has a choice of sign-in; every other type has the one way, whatever was chosen before.
  const signIn = preset === 'anthropic' ? authType : preset === 'ollama' ? 'none' : 'api_key';

  // Translate UI preset → backend (type, default baseUrl, suggested name).
  const presetConfig = (() => {
    switch (preset) {
      case 'anthropic':   return { backendType: 'anthropic',          defaultBaseUrl: undefined,                     suggestedName: 'Anthropic' };
      case 'openai':      return { backendType: 'openai',             defaultBaseUrl: 'https://api.openai.com',      suggestedName: 'OpenAI' };
      case 'openrouter':  return { backendType: 'openai-compatible',  defaultBaseUrl: 'https://openrouter.ai/api',   suggestedName: 'OpenRouter' };
      case 'deepseek':    return { backendType: 'openai-compatible',  defaultBaseUrl: 'https://api.deepseek.com',    suggestedName: 'DeepSeek' };
      case 'google-images': return { backendType: 'openai-compatible', defaultBaseUrl: 'https://generativelanguage.googleapis.com', suggestedName: 'Google (images)' };
      case 'ollama':      return { backendType: 'ollama',             defaultBaseUrl: 'http://localhost:11434',      suggestedName: 'Ollama' };
      case 'manual':      return { backendType: 'openai-compatible',  defaultBaseUrl: undefined,                     suggestedName: 'Local Model' };
      default:            return { backendType: 'anthropic',          defaultBaseUrl: undefined,                     suggestedName: 'Anthropic' };
    }
  })();

  // Autofill the name on a preset change only while it is still blank or a previous preset's
  // suggestion; saves a click for the common case.
  useEffect(() => {
    setName((current) => {
      const isAutoFilled = current === '' ||
        ['Anthropic', 'OpenAI', 'OpenRouter', 'Google (images)', 'DeepSeek', 'Ollama', 'Local Model'].includes(current);
      return isAutoFilled ? presetConfig.suggestedName : current;
    });
  }, [preset, presetConfig.suggestedName]);

  // What the form needs before it will submit: manual asks for a URL instead of a key, the
  // field it cannot guess; the other presets ask for a key.
  const canSubmit = Boolean(name.trim()) && (
    isManual
      ? Boolean(baseUrl.trim())
      : signIn === 'none' || signIn === 'agent-sdk' || Boolean(credential.trim())
  );

  // Only a field on screen counts: what was typed under another type stays out.
  const url = isManual || preset === 'ollama' ? baseUrl.trim() : '';
  const key = isManual || (signIn !== 'none' && signIn !== 'agent-sdk') ? credential.trim() : '';
  const typed = `${preset}|${key}|${url}`;
  const stored = useRef('');   // what the last provider was made from
  const created = useRef(new Set<string>());   // the ids this form made, which a retry may write again

  const add: AddTyped = async () => {
    if (!canSubmit) { setError('Give the provider a name and its key or address.'); return null; }
    setStatus('saving');
    setError(null);

    // A manual endpoint with no key typed DECLARES it has no auth ('none'), which is what lets
    // validation and browsing reach it; a typed key follows the stored-key path like the rest.
    const manualAuthType = credential.trim() ? 'api_key' : 'none';

    // Validated here in the unit the user typed, so the message names seconds rather than
    // the millisecond bound the server would have reported.
    const first = parsePatienceSeconds(isManual ? firstChunkSec : '', 'The wait for the first word');
    const idle = parsePatienceSeconds(isManual ? idleSec : '', 'The wait during an answer');
    if (!first.ok || !idle.ok) {
      setError(!first.ok ? first.error : (idle as { ok: false; error: string }).error);
      setShowPatience(true);
      setStatus('idle');
      return null;
    }

    // The server writes over a provider with the same id: a taken name is refused, a taken id is numbered.
    const called = name.trim();
    const list = await api.getProviders();
    const others = list.ok ? list.data.filter((p) => !created.current.has(p.id)) : [];
    const refused = !list.ok ? list.error
      : others.some((p) => p.name.toLowerCase() === called.toLowerCase()) ? 'That name is already used. Pick another name.' : null;
    if (refused) {
      setError(refused);
      setStatus('idle');
      return null;
    }
    const slug = called.toLowerCase().replace(/[^a-z0-9]/g, '-');
    let id = slug;
    for (let n = 2; others.some((p) => p.id === id); n++) id = `${slug}-${n}`;
    const result = await api.createProvider({
      id,
      name: called,
      type: presetConfig.backendType,
      baseUrl: url || presetConfig.defaultBaseUrl,
      authType: isManual ? manualAuthType : signIn,
      credential: isManual
        ? (credential.trim() || undefined)
        : signIn === 'none' || signIn === 'agent-sdk' ? undefined : credential,
      ...(isManual ? { behavesLike } : preset === 'google-images' ? { behavesLike: 'gemini-api' } : {}),
      // Sent only when actually declared, so an undeclared pair never enters the create body.
      ...(first.ms === null ? {} : { firstChunkTimeoutMs: first.ms }),
      ...(idle.ms === null ? {} : { streamIdleTimeoutMs: idle.ms }),
    });

    if (!result.ok) {
      setError(result.error);
      setStatus('idle');
      return null;
    }
    stored.current = typed;
    created.current.add(id);

    // The provider is stored whether or not the check below passes, so the list
    // learns about it now: a failed check must not leave it invisible.
    onCreated?.();

    setStatus('validating');
    const valResult = await api.validateProvider(id);
    if (valResult.ok && valResult.data.valid) {
      setStatus('valid');
      const cloud = presetConfig.backendType !== 'ollama' && !isManual && preset !== 'google-images';
      onValidated?.(cloud);   // tells a host at once whether a cloud provider now works
      // Brief delay so the user sees the green badge before the form closes
      setTimeout(() => onAdded(), 800);
      return { cloud };
    } else {
      setStatus('invalid');
      const detail = !valResult.ok ? valResult.error : 'Unexpected result';
      setError(`Provider added but validation failed: ${detail}`);
      return null;
    }
  };

  if (pendingRef) pendingRef.current = (key || url) && typed !== stored.current ? add : null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (canSubmit) void add();
  };

  return (
    <form onSubmit={handleSubmit} className="card space-y-3">
      <div className="fgrid">
        <Field label="Name">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="Type">
          <Select value={preset} onChange={(e) => { setPreset(e.target.value); setCredential(''); /* a key is for the service it was typed for */ }}>
            <option value="anthropic">Anthropic</option>
            <option value="openai">OpenAI</option>
            <option value="openrouter">OpenRouter</option>
            <option value="google-images">Google (images)</option>
            <option value="deepseek">DeepSeek</option>
            <option value="ollama">Ollama</option>
            <option value="manual">Manual OpenAI API</option>
          </Select>
        </Field>
      </div>

      {/* The manual choice: a URL the owner types, an optional key, and the dialect declared,
          because none of the three can be guessed from the others. */}
      {isManual && (
        <>
          <Field label="Base URL" help="The address your server shows.">
            <input
              type="text"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="http://localhost:8000/v1"
            />
          </Field>

          <Field label="Behaves like" help={BEHAVES_LIKE_CHOICES.find(ch => ch.value === behavesLike)?.hint}>
            <Select value={behavesLike} onChange={(e) => setBehavesLike(e.target.value)}>
              {BEHAVES_LIKE_CHOICES.map(choice => (
                <option key={choice.value} value={choice.value}>{choice.label}</option>
              ))}
            </Select>
          </Field>

          <Field label="API key (optional)">
            <input
              type="password"
              value={credential}
              onChange={(e) => setCredential(e.target.value)}
              placeholder="Blank if your server needs none"
            />
          </Field>

          {/* Response patience is folded away: the standard bounds are right for almost
              everything, and the fold opens for the one person whose machine they are wrong for. */}
          <div>
            <Button small onClick={() => setShowPatience(v => !v)} aria-expanded={showPatience}>
              Waiting times (advanced) <Icon name={showPatience ? 'down' : 'right'} small />
            </Button>
            {showPatience && (
              <div className="mt-2 space-y-2">
                <PatienceFields
                  firstChunkSec={firstChunkSec}
                  idleSec={idleSec}
                  onFirstChunk={setFirstChunkSec}
                  onIdle={setIdleSec}
                />
              </div>
            )}
          </div>
        </>
      )}

      {preset === 'ollama' && (
        <Field label="Base URL" help="Free, no account. The Dojo installs and updates it on this Mac; for another machine, enter its address.">
          <input
            type="text"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="http://localhost:11434"
          />
        </Field>
      )}

      {preset !== 'ollama' && !isManual && (
        <>
          {preset === 'anthropic' && (
            <Field label="Sign in with">
              <Select value={authType} onChange={(e) => setAuthType(e.target.value as 'api_key' | 'oauth' | 'agent-sdk')}>
                <option value="api_key">API key</option>
                <option value="oauth">OAuth token</option>
                <option value="agent-sdk">Claude subscription</option>
              </Select>
            </Field>
          )}

          {signIn === 'agent-sdk' ? (
            <AgentSdkSetup />
          ) : (
            <div>
              <Field label={signIn === 'oauth' ? 'OAuth token' : 'API key'}>
                <input
                  type="password"
                  value={credential}
                  onChange={(e) => setCredential(e.target.value)}
                  placeholder={preset === 'google-images' ? 'AIza...' : signIn === 'oauth' ? 'sk-ant-oat...' : 'sk-...'}
                />
              </Field>
              {preset === 'anthropic' && signIn !== 'oauth' && (
                <KeyLinks keys="https://console.anthropic.com/settings/keys" signup="https://console.anthropic.com/signup" />
              )}
              {signIn === 'oauth' && (
                <div className="t-desc mt-1.5 space-y-1">
                  <p>Get a token with the Claude Code tool:</p>
                  <p>1. Install it:</p>
                  <code className="well block break-all px-2 py-1 t-desc">curl -fsSL https://claude.ai/install.sh | bash</code>
                  <p>2. Make the token:</p>
                  <code className="well block px-2 py-1 t-desc">claude setup-token</code>
                  <p>
                    3. Paste it above. Needs a Claude{' '}
                    <a href="https://claude.ai/upgrade" target="_blank" rel="noopener noreferrer" className="link">Pro/Max plan <Icon name="external" small /></a>.
                  </p>
                </div>
              )}
              {preset === 'openai' && (
                <KeyLinks keys="https://platform.openai.com/api-keys" signup="https://platform.openai.com/signup" />
              )}
              {preset === 'openrouter' && (
                <KeyLinks keys="https://openrouter.ai/settings/keys" signup="https://openrouter.ai/sign-up" />
              )}
              {preset === 'google-images' && (
                <p className="t-desc mt-1.5">
                  Needs a paid key with billing on. Only makes pictures: in Models, search banana or image.{' '}
                  <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer" className="link">Get a key <Icon name="external" small /></a>
                </p>
              )}
              {preset === 'deepseek' && (
                <KeyLinks keys="https://platform.deepseek.com/api_keys" signup="https://platform.deepseek.com/sign_up" />
              )}
            </div>
          )}
        </>
      )}

      {error && <Note kind="error">{error}</Note>}
      {status === 'valid' && <Note kind="good">Connected</Note>}

      <div className="flex items-center gap-2">
        <Button kind="main" small busy={status === 'saving' || status === 'validating'} disabled={status === 'valid' || !canSubmit} type="submit">Add</Button>
        {onCancel && (
          <Button small onClick={onCancel} disabled={status === 'saving' || status === 'validating'}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
};
