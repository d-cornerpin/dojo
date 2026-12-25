import { useEffect, useState } from 'react';
import * as api from '../lib/api';
import { useToast } from '../hooks/useToast';
import { formatDate } from '../lib/dates';
import { Button, Field, Icon, Loading, Menu, Note, Question, Row } from './ui';

// The Credentials tab: each saved login's name and use. Values stay hidden until "Show" asks the server.

export const CredentialsPanel = () => {
  const [credentials, setCredentials] = useState<api.CredentialSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<Record<string, Record<string, unknown>>>({});
  const [revealing, setRevealing] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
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

  const forget = (id: string) => setRevealed(r => {
    const copy = { ...r };
    delete copy[id];
    return copy;
  });

  const handleReveal = async (id: string) => {
    if (revealed[id]) { forget(id); return; }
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
    setDeleting(null);
    const result = await api.deleteCredential(id);
    if (!result.ok) {
      toast.error(`Delete failed: ${result.error}`);
      return;
    }
    toast.info(`Deleted "${serviceName}".`);
    forget(id);
    load();
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <p className="t-desc flex-1">Keys your agents use for other services. Encrypted, and never shown in memory search.</p>
        {!showAdd && <Button kind="main" onClick={() => setShowAdd(true)}>Add credential</Button>}
      </div>

      {showAdd && (
        <div className="card">
          <CredentialEditForm
            mode="create"
            onSaved={() => { setShowAdd(false); load(); }}
            onCancel={() => setShowAdd(false)}
          />
        </div>
      )}

      {loading && credentials.length === 0 && <Loading />}

      {!loading && loadError && (
        <Note kind="warn" role="alert">
          Could not load your saved logins, so they can&apos;t be shown right now. Nothing has been changed.{' '}
          <button type="button" className="link" onClick={() => { void load(); }}>Retry</button>
        </Note>
      )}

      {!loading && !loadError && credentials.length === 0 && !showAdd && (
        <div className="empty">
          <p>No credentials stored yet. Add one here, or an agent will when you give it a key.</p>
        </div>
      )}

      {credentials.length > 0 && (
        <div className="card py-1 break-words">
          {credentials.map(c => {
            const used = `used ${c.access_count}×${c.last_accessed_at ? `, last ${formatDate(c.last_accessed_at)}` : ''}`;
            const values = revealed[c.id];
            return (
              <Row
                key={c.id}
                name={c.service_name}
                help={[c.description, used].filter(Boolean).join(' · ')}
                control={
                  <div className="flex items-center gap-1 shrink-0">
                    <Button small busy={revealing === c.id} onClick={() => handleReveal(c.id)}>{values ? 'Hide' : 'Show'}</Button>
                    <Menu small label={`More for ${c.service_name}`} disabled={revealing === c.id} items={[
                      { label: 'Edit', onPick: () => void handleEdit(c.id) },
                      { label: 'Delete', danger: true, onPick: () => setDeleting(c.id) },
                    ]} />
                  </div>
                }
              >
                {values && (
                  <div className="well p-2 t-value space-y-1">
                    {Object.entries(values).map(([k, v]) => (
                      <div key={k}>
                        <span className="text-ink-3">{k}:</span>{' '}
                        <span className="text-ink break-all">{typeof v === 'string' ? v : JSON.stringify(v)}</span>
                      </div>
                    ))}
                  </div>
                )}
                {editing === c.id && (
                  <CredentialEditForm
                    mode="edit"
                    initial={{ service_name: c.service_name, description: c.description ?? '', credentials: values ?? {} }}
                    credentialId={c.id}
                    onSaved={() => { forget(c.id); setEditing(null); load(); }}
                    onCancel={() => setEditing(null)}
                  />
                )}
                {deleting === c.id && (
                  <Question ask={`Delete the credential for "${c.service_name}"? This cannot be undone.`} yes="Yes, delete"
                    onYes={() => void handleDelete(c.id, c.service_name)} onCancel={() => setDeleting(null)} />
                )}
              </Row>
            );
          })}
        </div>
      )}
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
  // The fields as the form opened: only what differs from them is sent, so a key changed elsewhere meanwhile stays.
  const [openedWith] = useState<Record<string, string>>(() => Object.fromEntries(
    Object.entries(initial?.credentials ?? {}).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)])));
  const [fields, setFields] = useState<Array<{ key: string; value: string }>>(() => {
    const entries = Object.entries(openedWith).map(([key, value]) => ({ key, value }));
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
    const newDescription = description.trim();
    // Clear protocol: the server MERGES a credentials patch, so a field the owner removed
    // here has to say so out loud. `null` is that sentinel and JSON carries it;
    // `undefined` would be dropped by `JSON.stringify`, turning a deliberate clear into a no-op.
    if (mode === 'edit') {
      for (const [k, v] of Object.entries(openedWith)) {
        if (!(k in credentials)) credentials[k] = null;
        else if (credentials[k] === v) delete credentials[k];
      }
    }
    const result = mode === 'create'
      ? await api.createCredential({ service_name: serviceName.trim(), credentials, description: newDescription || null })
      : await api.updateCredentialApi(credentialId!, { credentials, description: newDescription === initial?.description ? undefined : newDescription });
    setSaving(false);
    if (!result.ok) {
      toast.error(`Save failed: ${result.error}`);
      return;
    }
    toast.info(mode === 'create' ? 'Credential added.' : 'Credential updated.');
    onSaved();
  };

  return (
    <div className="space-y-3">
      {mode === 'create' && (
        <Field label="Service name">
          <input
            type="text"
            value={serviceName}
            onChange={(e) => setServiceName(e.target.value)}
            placeholder="e.g. openweather"
            className="t-value"
          />
        </Field>
      )}
      <Field label="Description">
        <input
          type="text"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="What is it for?"
        />
      </Field>
      <div className="space-y-1">
        <span className="t-field block">Fields</span>
        {fields.map((row, i) => (
          <div key={i} className="flex gap-2 items-center">
            <input
              type="text"
              value={row.key}
              onChange={(e) => updateField(i, 'key', e.target.value)}
              placeholder="Name, e.g. api_key"
              aria-label="Field name"
              className="t-value flex-1 min-w-0"
            />
            <input
              type="password"
              autoComplete="new-password"
              value={row.value}
              onChange={(e) => updateField(i, 'value', e.target.value)}
              placeholder="Value"
              aria-label="Field value"
              className="t-value flex-1 min-w-0"
            />
            {fields.length > 1 && (
              <Button kind="icon" small tip="Remove field" onClick={() => removeField(i)}><Icon name="x" small /></Button>
            )}
          </div>
        ))}
        <button type="button" className="link" onClick={addField}>Add field</button>
      </div>
      <div className="flex justify-end gap-2">
        <Button kind="word" small onClick={onCancel}>Cancel</Button>
        <Button kind="main" small busy={saving} onClick={handleSave} disabled={mode === 'create' && !serviceName.trim()}>Save</Button>
      </div>
    </div>
  );
};
