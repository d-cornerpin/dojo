import { useEffect, useState } from 'react';
import * as api from '../lib/api';
import { useToast } from '../hooks/useToast';
import { formatDate } from '../lib/dates';

// The Credentials tab: each saved login's name and use. Values stay hidden until "Show" asks the server.

export const CredentialsPanel = () => {
  const [credentials, setCredentials] = useState<api.CredentialSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<Record<string, Record<string, unknown>>>({});
  const [revealing, setRevealing] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const toast = useToast();

  const load = async () => {
    setLoading(true);
    const result = await api.listCredentials();
    if (result.ok) { setCredentials(result.data.credentials); setLoadError(null); }
    else setLoadError(result.error ?? 'unknown');
    setLoading(false);
  };
  useEffect(() => { load(); }, []);

  /** Decrypt into local state unless it is already there. Returns the values. */
  const ensureRevealed = async (id: string): Promise<Record<string, unknown> | null> => {
    if (revealed[id]) return revealed[id];
    setRevealing(id);
    const result = await api.revealCredential(id);
    setRevealing(null);
    if (!result.ok) {
      toast.error(`Reveal failed: ${result.error}`);
      return null;
    }
    const values = result.data?.credentials ?? {};
    setRevealed(r => ({ ...r, [id]: values }));
    return values;
  };

  const handleReveal = async (id: string) => {
    if (revealed[id]) {
      // Toggle off - hide the value.
      setRevealed(r => {
        const copy = { ...r };
        delete copy[id];
        return copy;
      });
      return;
    }
    await ensureRevealed(id);
  };

  // The edit form is a FULL-DOCUMENT editor, so opening it against
  // values that were never loaded binds it to an empty initial state and the next save speaks
  // for fields it never saw. Editing therefore reveals first, always: "never loaded" and
  // "deliberately emptied" are different facts and the form may only ever express the second.
  const handleEdit = async (id: string) => {
    if (editing === id) { setEditing(null); return; }
    const values = await ensureRevealed(id);
    if (values === null) return;
    setEditing(id);
  };

  const handleDelete = async (id: string, serviceName: string) => {
    if (!confirm(`Delete the credential for "${serviceName}"? This cannot be undone.`)) return;
    const result = await api.deleteCredential(id);
    if (!result.ok) {
      toast.error(`Delete failed: ${result.error}`);
      return;
    }
    toast.info(`Deleted "${serviceName}".`);
    setRevealed(r => {
      const copy = { ...r };
      delete copy[id];
      return copy;
    });
    load();
  };

  return (
    <div>
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="scard__title">Credentials</h3>
            <p className="scard__desc">Keys your agents use for other services. Encrypted, and never shown in memory search.</p>
          </div>
          {!showAdd && (
            <button type="button" className="btn btn--sm btn--primary" onClick={() => setShowAdd(true)}>Add credential</button>
          )}
        </div>

        {showAdd && (
          <CredentialEditForm
            mode="create"
            onSaved={() => { setShowAdd(false); load(); }}
            onCancel={() => setShowAdd(false)}
          />
        )}

        {loading && <p className="fhelp">Loading...</p>}

        {!loading && loadError && (
          <div className="note--warn" role="alert">
            Could not load your saved logins, so they can&apos;t be shown right now. Nothing has been changed.{' '}
            <button type="button" className="btn btn--sm" onClick={() => { void load(); }}>Retry</button>
          </div>
        )}

        {!loading && !loadError && credentials.length === 0 && !showAdd && (
          <div className="stub">
            <p className="stub__line">No credentials stored yet. Add one here, or an agent will when you give it a key.</p>
          </div>
        )}

        <div className="space-y-2">
          {credentials.map(c => {
            const isEditing = editing === c.id;
            return (
              <div key={c.id} className="glass-nested rounded-xl p-3 space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-baseline gap-2">
                      <span className="text-sm font-medium text-ui/90 font-mono break-all">{c.service_name}</span>
                      <span className="fhelp">used {c.access_count}×{c.last_accessed_at && `, last ${formatDate(c.last_accessed_at)}`}</span>
                    </div>
                    {c.description && <p className="fhelp">{c.description}</p>}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button type="button" className="btn btn--sm" onClick={() => handleReveal(c.id)} disabled={revealing === c.id}>
                      {revealing === c.id ? '...' : revealed[c.id] ? 'Hide' : 'Show'}
                    </button>
                    <button type="button" className="btn btn--sm" onClick={() => handleEdit(c.id)} disabled={revealing === c.id}>
                      {isEditing ? 'Cancel' : 'Edit'}
                    </button>
                    <button type="button" className="btn btn--sm btn--danger" onClick={() => handleDelete(c.id, c.service_name)}>Delete</button>
                  </div>
                </div>

                {revealed[c.id] && (
                  <div className="bg-ui/[0.04] rounded p-2 font-mono text-xs space-y-1">
                    {Object.entries(revealed[c.id]).map(([k, v]) => (
                      <div key={k}>
                        <span className="text-ui/40">{k}:</span>{' '}
                        <span className="text-ui/90 break-all">{typeof v === 'string' ? v : JSON.stringify(v)}</span>
                      </div>
                    ))}
                  </div>
                )}

                {isEditing && (
                  <CredentialEditForm
                    mode="edit"
                    initial={{ service_name: c.service_name, description: c.description ?? '', credentials: revealed[c.id] ?? {} }}
                    credentialId={c.id}
                    onSaved={() => { setEditing(null); load(); }}
                    onCancel={() => setEditing(null)}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

interface CredentialEditFormProps {
  mode: 'create' | 'edit';
  initial?: { service_name: string; description: string; credentials: Record<string, unknown> };
  credentialId?: string;
  onSaved: () => void;
  onCancel: () => void;
}

// Add and edit: one name and value row per field.
const CredentialEditForm = ({ mode, initial, credentialId, onSaved, onCancel }: CredentialEditFormProps) => {
  const toast = useToast();
  const [serviceName, setServiceName] = useState(initial?.service_name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [fields, setFields] = useState<Array<{ key: string; value: string }>>(() => {
    const init = initial?.credentials ?? {};
    const entries = Object.entries(init).map(([k, v]) => ({ key: k, value: typeof v === 'string' ? v : JSON.stringify(v) }));
    return entries.length > 0 ? entries : [{ key: 'api_key', value: '' }];
  });
  const [saving, setSaving] = useState(false);

  const updateField = (i: number, key: 'key' | 'value', val: string) => {
    setFields(f => f.map((row, idx) => idx === i ? { ...row, [key]: val } : row));
  };
  const addField = () => setFields(f => [...f, { key: '', value: '' }]);
  const removeField = (i: number) => setFields(f => f.filter((_, idx) => idx !== i));

  const handleSave = async () => {
    setSaving(true);
    const credentials: Record<string, unknown> = {};
    for (const { key, value } of fields) {
      const k = key.trim();
      if (!k) continue;
      credentials[k] = value;
    }
    if (Object.keys(credentials).length === 0) {
      toast.error('Fill in at least one field.');
      setSaving(false);
      return;
    }
    // Clear protocol: the server MERGES a credentials patch, so a field the owner removed
    // here has to say so out loud. `null` is that sentinel and JSON carries it;
    // `undefined` would be dropped by `JSON.stringify`, turning a deliberate clear into a no-op.
    if (mode === 'edit') {
      for (const k of Object.keys(initial?.credentials ?? {})) {
        if (!(k in credentials)) credentials[k] = null;
      }
    }
    const result = mode === 'create'
      ? await api.createCredential({ service_name: serviceName.trim(), credentials, description: description.trim() || null })
      : await api.updateCredentialApi(credentialId!, { credentials, description: description.trim() });
    setSaving(false);
    if (!result.ok) {
      toast.error(`Save failed: ${result.error}`);
      return;
    }
    toast.info(mode === 'create' ? 'Credential added.' : 'Credential updated.');
    onSaved();
  };

  return (
    <div className="glass-nested rounded-xl p-3 space-y-3">
      {mode === 'create' && (
        <label className="block">
          <span className="flabel">Service name</span>
          <input
            type="text"
            value={serviceName}
            onChange={(e) => setServiceName(e.target.value)}
            placeholder="e.g. openweather"
            className="finput font-mono"
          />
        </label>
      )}
      <label className="block">
        <span className="flabel">Description</span>
        <input
          type="text"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="What is it for?"
          className="finput"
        />
      </label>
      <div className="space-y-1">
        <span className="flabel">Fields</span>
        {fields.map((row, i) => (
          <div key={i} className="flex gap-2 items-center">
            <input
              type="text"
              value={row.key}
              onChange={(e) => updateField(i, 'key', e.target.value)}
              placeholder="Name, e.g. api_key"
              aria-label="Field name"
              className="finput font-mono flex-1 min-w-0"
            />
            <input
              type="password"
              autoComplete="new-password"
              value={row.value}
              onChange={(e) => updateField(i, 'value', e.target.value)}
              placeholder="Value"
              aria-label="Field value"
              className="finput font-mono flex-1 min-w-0"
            />
            {fields.length > 1 && (
              <button type="button" className="btn btn--sm" onClick={() => removeField(i)} aria-label="Remove field">×</button>
            )}
          </div>
        ))}
        <button type="button" className="link" onClick={addField}>Add field</button>
      </div>
      <div className="flex gap-2">
        <button type="button" className="btn btn--sm" onClick={onCancel}>Cancel</button>
        <button type="button" className="btn btn--sm btn--primary" onClick={handleSave} disabled={saving || (mode === 'create' && !serviceName.trim())}>
          {saving ? 'Saving...' : 'Save'}
        </button>
      </div>
    </div>
  );
};
