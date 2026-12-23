// Settings > Channels: the iMessage card (approved senders and sharing levels).

import { useState, useEffect, useRef, useCallback } from 'react';
import { fullDiskAccessInstructions, fullDiskAccessWhy, FULL_DISK_ACCESS_VERIFY } from '@dojo/shared';
import * as api from '../../lib/api';
import { ownerChanged, confirmRemoveOwner } from '../../lib/owner-star';
import { isEnterNotComposing } from '../../lib/enter-key';
import { SharingLevelSelect, SHARING_LEVEL_HINTS, type SharingLevel } from '../ChannelSafeSenders';
import { Button, Field, Icon, Note, SwitchRow } from '../ui';


// Shape matches packages/server/src/services/imessage-bridge.ts SafeSender.
// Duplicated rather than imported to keep the dashboard build standalone.
interface SafeSender {
  address: string;
  name: string;
  description?: string;
  is_primary: boolean;
  sharing_level: SharingLevel;
  /** This contact is another AI agent, not a person. The engine skips
   *  work-acks and damps content-free courtesy volleys toward it. */
  is_agent?: boolean;
}

const isSharingLevel = (v: unknown): v is SharingLevel =>
  v === 'open_book' || v === 'dont_overshare' || v === 'cautious' || v === 'project_only';

// A stored value that is not a JSON list cannot be told apart from "empty" by `parseSenders`, so
// the load checks it here first: an unreadable list is never edited or saved over.
const isReadableList = (raw: string | null | undefined): boolean => {
  if (!raw) return true;
  try { return Array.isArray(JSON.parse(raw)); } catch { return false; }
};

// Accept both the legacy string[] shape (older installs) and the new object
// shape so reading an unmigrated config doesn't lose data.
const parseSenders = (raw: string | undefined): SafeSender[] => {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item, idx): SafeSender[] => {
      if (typeof item === 'string') {
        const addr = item.trim();
        if (!addr) return [];
        const isPrimary = idx === 0;
        return [{
          address: addr,
          name: addr,
          description: undefined,
          is_primary: isPrimary,
          sharing_level: isPrimary ? 'open_book' : 'dont_overshare',
        }];
      }
      if (item && typeof item === 'object' && typeof item.address === 'string' && item.address.trim()) {
        const isPrimary = item.is_primary === true;
        return [{
          address: item.address.trim(),
          name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : item.address.trim(),
          description: typeof item.description === 'string' && item.description.trim() ? item.description.trim() : undefined,
          is_primary: isPrimary,
          sharing_level: isSharingLevel(item.sharing_level) ? item.sharing_level : (isPrimary ? 'open_book' : 'dont_overshare'),
          is_agent: item.is_agent === true,
        }];
      }
      return [];
    });
  } catch {
    return [];
  }
};

export const IMBridgeSettings = ({ onLoaded, onSaved, onDirtyChange, saveLabel = () => 'Save', saveDisabled = false }: {
  onLoaded?: (setUpBefore: boolean) => void;
  onSaved?: (enabled: boolean, primaryAddress: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
  saveLabel?: (enabled: boolean) => string;
  saveDisabled?: boolean;
} = {}) => {
  const hooks = useRef({ onLoaded, onSaved, onDirtyChange });
  hooks.current = { onLoaded, onSaved, onDirtyChange };
  const cleanSnapshot = useRef('');   // the switch and list as loaded or last saved: any difference is an unsaved edit
  const [enabled, setEnabled] = useState(false);
  const [permissions, setPermissions] = useState<Record<string, string> | null>(null);   // null until the server answers
  const [senders, setSenders] = useState<SafeSender[]>([]);
  const [newAddress, setNewAddress] = useState('');
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newSharingLevel, setNewSharingLevel] = useState<SharingLevel>('dont_overshare');
  const [newIsAgent, setNewIsAgent] = useState(false);
  const [showAddInput, setShowAddInput] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  // The exact stored list text the editor was built on; the save names it so the server can refuse a stale one.
  const baseRaw = useRef<string | null>(null);
  const baseList = useRef<SafeSender[]>([]);   // the list as loaded or last saved: who the owner was

  const load = useCallback(async () => {
      setLoading(true);
      // `permissions/check` reports which Node does the reading and whether it can; only the server knows.
      // No leading `/api`: the door prepends it, so adding it here would 404 the read.
      void api.request<Record<string, string>>('/setup/permissions/check')
        .then(r => setPermissions(r.ok && r.data ? r.data : {}));
      const [enabledResult, sendersResult, defaultResult] = await Promise.all([
        api.getSetting('imessage_enabled'),
        api.getSetting('imessage_approved_senders'),
        api.getSetting('imessage_default_sender'),
      ]);

      // A failed or unreadable read must not look like an empty list: nothing is offered to edit.
      if (!enabledResult.ok || !sendersResult.ok || !isReadableList(sendersResult.data.value)) {
        setLoadFailed(true);
        setLoading(false);
        return;
      }
      setLoadFailed(false);
      baseRaw.current = sendersResult.data.value ?? null;

      if (enabledResult.ok && enabledResult.data.value) {
        setEnabled(enabledResult.data.value === 'true');
      }

      // Only saved safe-sender records load: the legacy `imessage_recipient` field usually
      // holds the AGENT's own address, and promoting it would label the agent as the owner.
      const loaded: SafeSender[] = sendersResult.ok && sendersResult.data.value
        ? parseSenders(sendersResult.data.value)
        : [];

      // With no starred record, the legacy default key's matching record takes the star, best-effort.
      if (loaded.length > 0 && !loaded.some(s => s.is_primary)) {
        const legacyDefault = defaultResult.ok ? defaultResult.data.value : '';
        const idx = legacyDefault ? loaded.findIndex(s => s.address === legacyDefault) : -1;
        if (idx >= 0) loaded[idx].is_primary = true;
        // Otherwise the list has no owner and stays that way: the star never lands on the first entry on its own.
      }
      baseList.current = loaded.map(s => ({ ...s }));
      setSenders(loaded);
      cleanSnapshot.current = JSON.stringify({ enabled: enabledResult.data.value === 'true', senders: loaded });
      hooks.current.onLoaded?.(enabledResult.data.value !== null);
      hooks.current.onDirtyChange?.(false);
      setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!loading && !loadFailed) hooks.current.onDirtyChange?.(JSON.stringify({ enabled, senders }) !== cleanSnapshot.current);
  }, [enabled, senders, loading, loadFailed]);

  const handleSave = async () => {
    setSaving(true);
    setSaved(false);
    setError(null);

    if (enabled && senders.length === 0) {
      setError('Add at least one approved sender');
      setSaving(false);
      return;
    }

    const normalized = senders.map(s => ({ ...s }));
    // (A list with no starred entry is saved with no owner; the star never moves on its own.)
    // Force every primary's sharing_level to open_book at save time: the UI locks the
    // dropdown, but a stale or hand-edited record could arrive with a throttled level.
    for (const s of normalized) {
      if (s.is_primary) s.sharing_level = 'open_book';
    }
    // A Project-Only sender needs a description: the policy text uses it as the project
    // scope, so without one the agent has nothing to enforce against.
    const badProjectOnly = normalized.find(s => !s.is_primary && s.sharing_level === 'project_only' && !s.description);
    if (badProjectOnly) {
      setError(`"${badProjectOnly.name || badProjectOnly.address}" is Project Only but has no description. Name the project, or change the sharing level.`);
      setSaving(false);
      return;
    }
    const primary = normalized.find(s => s.is_primary);

    // The list goes first, built on the text that was loaded. If the server says it moved, nothing else is written.
    const listText = JSON.stringify(normalized);
    const listResult = await api.setSetting('imessage_approved_senders', listText, baseRaw.current, { ownerChange: ownerChanged(baseList.current, normalized) });
    if (!listResult.ok) {
      setError(listResult.error || 'Failed to save settings');
      setSaving(false);
      await load();
      return;
    }
    baseRaw.current = listText;
    baseList.current = normalized.map(s => ({ ...s }));
    const results = await Promise.all([
      api.setSetting('imessage_enabled', enabled ? 'true' : 'false'),
      // Legacy fields stay in sync until every reader goes through the bridge
      // helpers, so older code paths and tools that read them directly keep working.
      api.setSetting('imessage_recipient', primary?.address ?? ''),
      api.setSetting('imessage_default_sender', primary?.address ?? ''),
    ]);

    if (results.every(r => r.ok)) {
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      cleanSnapshot.current = JSON.stringify({ enabled, senders });
      hooks.current.onDirtyChange?.(false);
      hooks.current.onSaved?.(enabled, primary?.address ?? '');
    } else {
      setError(results.find(r => !r.ok)?.error || 'Failed to save settings');
    }
    setSaving(false);
  };

  const addSender = () => {
    const address = newAddress.trim();
    if (!address) return;
    if (senders.some(s => s.address === address)) {
      setError(`"${address}" is already in the list`);
      return;
    }
    const name = newName.trim() || address;
    const description = newDescription.trim() || undefined;
    const isPrimary = senders.length === 0; // first sender is auto-primary
    // The first sender is the owner, so it is open_book whatever the dropdown says;
    // later senders honor the level chosen on the form.
    setSenders([...senders, {
      address,
      name,
      description,
      is_primary: isPrimary,
      // The primary is the owner, a person by definition; the agent flag only
      // ever applies to non-primary senders.
      is_agent: isPrimary ? false : newIsAgent,
      sharing_level: isPrimary ? 'open_book' : newSharingLevel,
    }]);
    setNewAddress('');
    setNewName('');
    setNewDescription('');
    setNewSharingLevel('dont_overshare');
    setNewIsAgent(false);
    setShowAddInput(false);
    setError(null);
  };

  const removeSender = (index: number) => {
    // The owner entry is removed only on purpose, and the star does not pass to anyone else.
    if (senders[index].is_primary && !confirmRemoveOwner(senders[index].name || senders[index].address)) return;
    setSenders(senders.filter((_, i) => i !== index));
  };

  const setPrimary = (index: number) => {
    // When promoting to primary, force sharing_level to open_book so the
    // primary is always treated as the owner. When demoting an old primary,
    // if their level was open_book (the locked default), drop them to
    // dont_overshare since open_book on a non-primary doesn't reflect a
    // deliberate choice.
    setSenders(senders.map((s, i) => {
      if (i === index) return { ...s, is_primary: true, sharing_level: 'open_book' as SharingLevel };
      if (s.is_primary) return { ...s, is_primary: false, sharing_level: s.sharing_level === 'open_book' ? 'dont_overshare' as SharingLevel : s.sharing_level };
      return { ...s, is_primary: false };
    }));
  };

  const updateField = (index: number, field: 'name' | 'description', value: string) => {
    setSenders(senders.map((s, i) => i === index ? { ...s, [field]: field === 'description' && !value.trim() ? undefined : value } : s));
  };

  const setSharingLevel = (index: number, level: SharingLevel) => {
    setSenders(senders.map((s, i) => i === index ? { ...s, sharing_level: level } : s));
  };

  const setIsAgentFlag = (index: number, isAgent: boolean) => {
    setSenders(senders.map((s, i) => i === index ? { ...s, is_agent: isAgent } : s));
  };

  if (loading) return null;

  if (loadFailed) {
    return (
      <div className="card space-y-3">
        <div className="t-title mb-1.5">iMessage Bridge</div>
        <Note kind="error" className="mb-3">
          Could not load your approved senders, so they can&apos;t be edited right now. Your saved list has not been changed.
        </Note>
        <Button small onClick={() => { void load(); }}>Retry</Button>
      </div>
    );
  }

  const textField = (label: string, value: string, set: (v: string) => void, placeholder: string, onEnter?: () => void) => (
    <Field label={label} className="min-w-0">
      <input
        type="text"
        value={value}
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => onEnter && isEnterNotComposing(e) && onEnter()}
        placeholder={placeholder}
      />
    </Field>
  );

  const agentCheck = (checked: boolean, set: (v: boolean) => void) => (
    <label
      className="flex items-center gap-2 cursor-pointer select-none"
      data-tip="For another AI agent, like a family member's assistant. Your agent skips the automatic 'on it' texts and courtesy replies."
    >
      <input type="checkbox" checked={checked} onChange={(e) => set(e.target.checked)} className="shrink-0" />
      <span className="t-desc">This contact is an AI agent, not a person</span>
    </label>
  );

  return (
    <div className="card space-y-3">
      <div>
        <div className="t-title mb-1.5">iMessage Bridge</div>
        <div className="t-desc mb-3.5">Text your agent over iMessage. {fullDiskAccessWhy()}</div>
      </div>

      <SwitchRow name="Enable iMessage Bridge" on={enabled} onChange={setEnabled} />

      {enabled && (
        <div className="space-y-2">
          <span className="t-label block mb-1.5">Approved senders</span>
          <p className="t-desc mt-1.5">Only these people and agents can message your Dojo. Star yourself.</p>

          {senders.map((sender, i) => (
            <div key={i} className="well round-l px-3 py-2 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <Button kind="icon" small tip={sender.is_primary ? 'Primary user (you)' : 'Set as primary user'} onClick={() => setPrimary(i)}>
                    <Icon name="star" solid={sender.is_primary} className={sender.is_primary ? 'text-warn' : ''} />
                  </Button>
                  <span className="t-body text-ink min-w-0 break-words">{sender.address}</span>
                </div>
                <Button kind="icon" small tip={`Remove ${sender.name}`} onClick={() => removeSender(i)} className="ml-2 shrink-0"><Icon name="x" small /></Button>
              </div>
              {textField('Display name', sender.name === sender.address ? '' : sender.name, (v) => updateField(i, 'name', v), 'Their name')}
              {textField('Who they are', sender.description ?? '', (v) => updateField(i, 'description', v), 'e.g. spouse, teammate')}
              <div>
                <span className="t-field block mb-1.5">Sharing level</span>
                <SharingLevelSelect
                  value={sender.is_primary ? 'open_book' : sender.sharing_level}
                  onChange={(level) => setSharingLevel(i, level)}
                  disabled={sender.is_primary}
                />
                <p className="t-desc mt-1.5">
                  {sender.is_primary ? 'You are always Open Book. Star someone else to change this.' : SHARING_LEVEL_HINTS[sender.sharing_level]}
                </p>
                {sender.sharing_level === 'project_only' && !sender.description && !sender.is_primary && (
                  <Note kind="warn" className="mb-3">Project Only needs a description that names the project.</Note>
                )}
              </div>
              {!sender.is_primary && agentCheck(sender.is_agent === true, (v) => setIsAgentFlag(i, v))}
            </div>
          ))}

          {senders.length === 0 && (
            <Note kind="warn" className="mb-3">iMessage is on, but nobody can reach it until you add a sender.</Note>
          )}

          {showAddInput ? (
            <div className="well round-l px-3 py-3 space-y-2">
              <Field label="Phone number or Apple ID">
                <input
                  type="text"
                  value={newAddress}
                  onChange={(e) => setNewAddress(e.target.value)}
                  placeholder="+12025550110 or user@example.com"
                  autoFocus
                />
              </Field>
              {textField('Display name', newName, setNewName, 'Their name')}
              {textField('Who they are', newDescription, setNewDescription, 'e.g. spouse, teammate', addSender)}
              {senders.length > 0 ? (
                <div>
                  <span className="t-field block mb-1.5">Sharing level</span>
                  <SharingLevelSelect value={newSharingLevel} onChange={setNewSharingLevel} />
                  <p className="t-desc mt-1.5">{SHARING_LEVEL_HINTS[newSharingLevel]}</p>
                  {agentCheck(newIsAgent, setNewIsAgent)}
                </div>
              ) : (
                <p className="t-desc mt-1.5">The first sender is you, at Open Book.</p>
              )}
              <div className="flex items-center gap-2">
                <Button small onClick={addSender} disabled={!newAddress.trim()}>Add sender</Button>
                <Button small onClick={() => { setShowAddInput(false); setNewAddress(''); setNewName(''); setNewDescription(''); setNewSharingLevel('dont_overshare'); setNewIsAgent(false); }}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <Button kind="word" small onClick={() => setShowAddInput(true)}><Icon name="plus" small /> Add sender</Button>
          )}
        </div>
      )}

      {error && <Note kind="error" className="mb-3">{error}</Note>}

      <div className="flex items-center gap-2">
        <Button kind="main" busy={saving} onClick={handleSave} disabled={saving || saveDisabled}>{saveLabel(enabled)}</Button>
        {saved && <span className="t-desc">Saved</span>}
      </div>

      {enabled && permissions && permissions.full_disk !== 'granted' && (
        <Note kind="warn" className="mb-3">
          {fullDiskAccessInstructions(permissions.serverExecPath)} {FULL_DISK_ACCESS_VERIFY}
        </Note>
      )}
    </div>
  );
};
