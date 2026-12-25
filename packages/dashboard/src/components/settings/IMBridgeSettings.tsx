// Settings > Channels: the iMessage card (approved senders and sharing levels).

import { useDraft } from '../../hooks/useDraft';
import { useState, useEffect, useRef, useCallback, type MutableRefObject } from 'react';
import { fullDiskAccessInstructions, fullDiskAccessWhy, FULL_DISK_ACCESS_VERIFY } from '@dojo/shared';
import * as api from '../../lib/api';
import { ownerChanged, removeOwnerQuestion } from '../../lib/owner-star';
import { isEnterNotComposing } from '../../lib/enter-key';
import { SharingLevelSelect, isSharingLevel, SHARING_LEVEL_HINTS, SHARING_LEVEL_LABELS, type SharingLevel } from '../ChannelSafeSenders';
import { AddForm } from '../AddForm';
import { Button, Check, Field, FoldCard, Icon, Loading, LoadFailed, Note, Question, Row, Saved, Switch } from '../ui';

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

export const IMBridgeSettings = ({ onSaved, onDirtyChange, saveRef, saveLabel = () => 'Save', sending = false }: {
  onSaved?: (enabled: boolean, primaryAddress: string) => void;
  onDirtyChange?: (dirty: boolean, enabled: boolean) => void;
  saveRef?: MutableRefObject<() => Promise<boolean>>;   // lets the setup wizard's Next save
  saveLabel?: (enabled: boolean) => string | null;   // null: no button
  sending?: boolean;
} = {}) => {
  const hooks = useRef({ onSaved, onDirtyChange });
  hooks.current = { onSaved, onDirtyChange };
  const cleanSnapshot = useRef(JSON.stringify({ enabled: false, senders: [] }));   // the switch and list as loaded or last saved: any difference is an unsaved edit
  const [enabled, setEnabled] = useState(false);
  const [permissions, setPermissions] = useState<Record<string, string> | null>(null);   // null until the server answers
  const [senders, setSenders] = useState<SafeSender[]>([]);
  const [newAddress, setNewAddress] = useDraft('imessage-add:address', '');
  const [newName, setNewName] = useDraft('imessage-add:name', '');
  const [newDescription, setNewDescription] = useDraft('imessage-add:description', '');
  const [newSharingLevel, setNewSharingLevel] = useDraft<SharingLevel>('imessage-add:level', 'dont_overshare');
  const [newIsAgent, setNewIsAgent] = useDraft<boolean>('imessage-add:agent', false);
  // The list as typed and not yet saved, with the stored text it was built on.
  const [typed, setTyped] = useDraft<{ senders: SafeSender[]; base: string | null } | undefined>('imessage:senders', undefined);
  const typedRef = useRef(typed);
  typedRef.current = typed;
  const [openSender, setOpenSender] = useState<string | null>(null);   // the address whose entry is opened
  const [removing, setRemoving] = useState<string | null>(null);   // the owner's address, while asked about
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  // The exact stored list text the editor was built on; the save names it so the server can refuse a stale one.
  const baseRaw = useRef<string | null>(null);
  const baseList = useRef<SafeSender[]>([]);   // the list as loaded or last saved: who the owner was

  // `added` and `keepSwitch`: the senders and the unsaved switch of a refused save, kept beside what is stored now.
  const load = useCallback(async (added: SafeSender[] = [], keepSwitch = false) => {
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

      if (!keepSwitch && enabledResult.data.value) {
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
      const owned = loaded.some(s => s.is_primary);
      // Typed on an earlier visit: the whole list if the stored one stands, else the senders it added.
      const kept = typedRef.current;
      const had = kept?.base ? parseSenders(kept.base) : [];
      const mine = added.length > 0 ? added : (kept?.senders ?? []).filter(a => !had.some(s => s.address === a.address));
      setSenders(kept && added.length === 0 && kept.base === baseRaw.current ? kept.senders : [...loaded, ...mine.filter(a => !loaded.some(s => s.address === a.address))
        .map(a => (owned && a.is_primary ? { ...a, is_primary: false, sharing_level: 'dont_overshare' as const } : a))]);
      cleanSnapshot.current = JSON.stringify({ enabled: enabledResult.data.value === 'true', senders: loaded });
      setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (loading || loadFailed) return;
    hooks.current.onDirtyChange?.(JSON.stringify({ enabled, senders }) !== cleanSnapshot.current, enabled);
    const stored = JSON.stringify((JSON.parse(cleanSnapshot.current) as { senders: SafeSender[] }).senders);
    setTyped(JSON.stringify(senders) === stored ? undefined : { senders, base: baseRaw.current });
  }, [enabled, senders, loading, loadFailed, saving, setTyped]);

  const handleSave = async (): Promise<boolean> => {
    setSaving(true);
    setSaved(false);
    setError(null);

    if (enabled && senders.length === 0) {
      setError('Add at least one approved sender');
      setSaving(false);
      return false;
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
      return false;
    }
    const primary = normalized.find(s => s.is_primary);
    // Only a switch moved here is saved: it may have been turned off elsewhere while this page stood open.
    const switchMoved = enabled !== (JSON.parse(cleanSnapshot.current) as { enabled: boolean }).enabled;

    // The list goes first, built on the text that was loaded. If the server says it moved, nothing else is written.
    const listText = JSON.stringify(normalized);
    const listResult = await api.setSetting('imessage_approved_senders', listText, baseRaw.current, { ownerChange: ownerChanged(baseList.current, normalized) });
    if (!listResult.ok) {
      setError(listResult.error || 'Failed to save settings');
      setSaving(false);
      await load(normalized.filter(s => !baseList.current.some(b => b.address === s.address)), switchMoved);
      return false;
    }
    baseRaw.current = listText;
    baseList.current = normalized.map(s => ({ ...s }));
    const results = await Promise.all([
      ...(switchMoved ? [api.setSetting('imessage_enabled', enabled ? 'true' : 'false')] : []),
      // Legacy fields stay in sync until every reader goes through the bridge
      // helpers, so older code paths and tools that read them directly keep working.
      api.setSetting('imessage_recipient', primary?.address ?? ''),
      api.setSetting('imessage_default_sender', primary?.address ?? ''),
    ]);

    const stored = results.every(r => r.ok);
    if (stored) {
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      cleanSnapshot.current = JSON.stringify({ enabled, senders });
      hooks.current.onSaved?.(enabled, primary?.address ?? '');
    } else {
      setError(results.find(r => !r.ok)?.error || 'Failed to save settings');
    }
    setSaving(false);
    return stored;
  };

  const clearForm = () => {
    setNewAddress('');
    setNewName('');
    setNewDescription('');
    setNewSharingLevel('dont_overshare');
    setNewIsAgent(false);
    setError(null);
  };

  const addSender = (): boolean => {
    const address = newAddress.trim();
    if (!address) return false;
    if (senders.some(s => s.address === address)) {
      setError(`"${address}" is already in the list`);
      return false;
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
    clearForm();
    return true;
  };

  // The switch on the card's head acts at once; with nobody on the list yet it waits for the first sender and Save.
  const turn = async (on: boolean) => {
    setError(null);
    if (!on || baseList.current.length > 0) {
      const result = await api.setSetting('imessage_enabled', on ? 'true' : 'false');
      if (!result.ok) { setError(result.error); return; }
      cleanSnapshot.current = JSON.stringify({ ...JSON.parse(cleanSnapshot.current), enabled: on });
    }
    setEnabled(on);
  };

  // The owner entry is removed only on purpose, and the star does not pass to anyone else.
  const removeSender = (address: string) => {
    setRemoving(null);
    setSenders(senders.filter(s => s.address !== address));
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

  // Editing marks the entry opened, so one held open only by what it lacks does not close as that is filled in.
  const change = (index: number, patch: Partial<SafeSender>) => {
    setOpenSender(senders[index].address);
    setSenders(senders.map((s, i) => i === index ? { ...s, ...patch } : s));
  };

  if (saveRef) saveRef.current = handleSave;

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
    <div data-tip="For another AI agent, like a family member's assistant. Your agent skips the automatic 'on it' texts and courtesy replies.">
      <Check label="This contact is an AI agent, not a person" checked={checked} onChange={set} />
    </div>
  );

  const dirty = JSON.stringify({ enabled, senders }) !== cleanSnapshot.current;
  const label = saveLabel(enabled);

  const nobody = enabled && senders.length === 0;
  const diskMissing = enabled && permissions !== null && permissions.full_disk !== 'granted';
  const alerts = !loading && (nobody || diskMissing) && <>
    {nobody && <Note kind="warn">iMessage is on, but nobody can reach it until you add a sender.</Note>}
    {diskMissing && (
      <Note kind="warn">
        {fullDiskAccessWhy()} {fullDiskAccessInstructions(permissions.serverExecPath)} {FULL_DISK_ACCESS_VERIFY}
      </Note>
    )}
  </>;
  const failed = loadFailed && (
    <LoadFailed what="your approved senders, so they can't be edited right now. Your saved list has not been changed" onRetry={() => { void load(); }} />
  );

  const form = !loading && !loadFailed && (
    <div className="space-y-3" data-unsaved={dirty}>
      {enabled && (
        <div className="flex flex-col gap-2">
          <span className="t-label">Approved senders</span>
          <p className="t-desc">Only these people and agents can message your Dojo. Star yourself.</p>

          <div className="[overflow-wrap:anywhere]">
            {senders.map((sender, i) => {
              const named = sender.name !== sender.address;
              const scopeMissing = !sender.is_primary && sender.sharing_level === 'project_only' && !sender.description;
              // An entry the save would refuse stays open.
              const open = openSender === sender.address || scopeMissing || removing === sender.address;
              const level = sender.is_primary ? 'open_book' : sender.sharing_level;
              return (
                <Row
                  key={sender.address}
                  name={sender.name || sender.address}
                  help={[named && sender.address, SHARING_LEVEL_LABELS[level]].filter(Boolean).join(' \u00b7 ')}
                  open={open}
                  onToggle={() => setOpenSender(open ? null : sender.address)}
                  control={<>
                    <Button kind="icon" small tip={sender.is_primary ? 'Primary user (you)' : 'Set as primary user'} onClick={() => setPrimary(i)}>
                      <Icon name="star" solid={sender.is_primary} className={sender.is_primary ? 'text-warn' : ''} />
                    </Button>
                    <Button kind="icon" small tip={`Remove ${sender.name}`}
                      onClick={() => (sender.is_primary ? setRemoving(sender.address) : removeSender(sender.address))}><Icon name="x" small /></Button>
                  </>}
                >
                  {textField('Display name', named ? sender.name : '', (v) => change(i, { name: v }), 'Their name')}
                  {textField('Who they are', sender.description ?? '', (v) => change(i, { description: v.trim() ? v : undefined }), 'e.g. spouse, teammate')}
                  <Field label="Sharing level" help={sender.is_primary ? 'You are always Open Book. Star someone else to change this.' : SHARING_LEVEL_HINTS[level]}>
                    <SharingLevelSelect
                      label={`Sharing level for ${sender.name || sender.address}`}
                      value={level}
                      onChange={(next) => change(i, { sharing_level: next })}
                      disabled={sender.is_primary}
                    />
                  </Field>
                  {scopeMissing && <Note kind="warn">Project Only needs a description that names the project.</Note>}
                  {!sender.is_primary && agentCheck(sender.is_agent === true, (v) => change(i, { is_agent: v }))}
                  {removing === sender.address && (
                    <Question ask={removeOwnerQuestion(sender.name || sender.address)} yes="Remove"
                      onYes={() => removeSender(sender.address)} onCancel={() => setRemoving(null)} />
                  )}
                </Row>
              );
            })}
          </div>

          <AddForm label="Add sender" submit="Add sender" ready={!!newAddress.trim()} onAdd={addSender} onCancel={clearForm}>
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
            {textField('Who they are', newDescription, setNewDescription, 'e.g. spouse, teammate')}
            {senders.length > 0 ? (
              <>
                <Field label="Sharing level" help={SHARING_LEVEL_HINTS[newSharingLevel]}>
                  <SharingLevelSelect value={newSharingLevel} onChange={setNewSharingLevel} />
                </Field>
                {agentCheck(newIsAgent, setNewIsAgent)}
              </>
            ) : (
              <p className="t-desc">The first sender is you, at Open Book.</p>
            )}
          </AddForm>
        </div>
      )}

      {error && <Note kind="error">{error}</Note>}

      <div className="flex items-center gap-2">
        {/* The page's main button only while there is something to save. */}
        {label && <Button kind={dirty ? 'main' : 'quiet'} busy={saving || sending} onClick={handleSave}>{label}</Button>}
        {saved && <Saved />}
      </div>
    </div>
  );

  // In setup the page's own title names it, and its Next saves the tick.
  if (onSaved) {
    if (loading) return null;
    return (
      <div className="card space-y-3">
        {failed || <Check label="Enable iMessage Bridge" checked={enabled} onChange={setEnabled} />}
        {!loadFailed && alerts}
        {form}
      </div>
    );
  }
  return (
    <FoldCard
      name="iMessage Bridge"
      needs={failed || alerts || !!error}
      control={loading ? <Loading inline /> : !loadFailed && <Switch label="Enable iMessage Bridge" on={enabled} onChange={(on) => void turn(on)} />}
      closed={form && enabled && senders.length > 0 && <p className="t-desc">{senders.length} approved {senders.length === 1 ? 'sender' : 'senders'}</p>}
    >
      {form}
    </FoldCard>
  );
};
