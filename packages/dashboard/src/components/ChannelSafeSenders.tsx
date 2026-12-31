import { useRef, useState } from 'react';
import { addressesMatch } from '@dojo/shared';
import { useDraft } from '../hooks/useDraft';
import { AddForm } from './AddForm';
import * as api from '../lib/api';
import { useGuardedLoad } from '../lib/load-guard';
import { ownerChanged, removeOwnerQuestion } from '../lib/owner-star';
import { Button, Field, Icon, Loading, Note, Question, Row, Select, Saved, LoadFailed } from './ui';

// Per-channel safe-sender list (Gmail, Outlook, Teams, texts, calls), saved whole with each person's sharing level.

export type SharingLevel = 'open_book' | 'dont_overshare' | 'cautious' | 'project_only';

// Shape matches packages/server/src/services/safe-senders.ts SafeSender.
export interface SafeSender {
  address: string;
  name: string;
  description?: string;
  is_primary: boolean;
  sharing_level: SharingLevel;
  /** This contact is another AI agent, not a person. */
  is_agent?: boolean;
}

export const SHARING_LEVEL_LABELS: Record<SharingLevel, string> = {
  open_book: 'Open Book',
  dont_overshare: "Don't Over-Share",
  cautious: 'Be Cautious',
  project_only: 'Project Only',
};

export const SHARING_LEVEL_HINTS: Record<SharingLevel, string> = {
  open_book: 'Shares freely, as with you, but only your own words change the Dojo.',
  dont_overshare: 'Share what is asked; do not volunteer extra details.',
  cautious: 'Answer only what is asked, briefly, and keep personal answers general.',
  project_only: 'Discuss only the specific project this contact is on.',
};

export const isSharingLevel = (v: unknown): v is SharingLevel =>
  v === 'open_book' || v === 'dont_overshare' || v === 'cautious' || v === 'project_only';

/** A mail list's words by mailbox kind: the agent answers on its own mailbox, and is only woken on the owner's. */
export const mailListWords = (kind: 'agent' | 'user'): { description: string; emptyNote?: string } => kind === 'agent'
  ? { description: 'Your agent answers these people on its own. Each account has its own list.' }
  : {
    description: 'Mail from these people wakes your agent. It never answers them on its own. Each account has its own list.',
    emptyNote: 'Nobody is on the list, so only mail from you wakes your agent.',
  };

// The note is the project's name, so Project Only without one leaves the agent no project to hold to.
export const lacksProject = (s: { is_primary: boolean; sharing_level: SharingLevel; description?: string }): boolean =>
  !s.is_primary && s.sharing_level === 'project_only' && !s.description;
export const lacksProjectError = (s: { name: string; address: string }): string =>
  `"${s.name || s.address}" is Project Only but has no description. Name the project, or change the sharing level.`;

// Reads the stored list, object or legacy bare-address entries (the first bare one is the owner). Null when
// a stored value cannot be read as a list, so "unreadable" is never mistaken for "empty" and saved over.
export function parseSenders(raw: string | null | undefined): SafeSender[] | null {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.flatMap((item, idx): SafeSender[] => {
      const bare = typeof item === 'string';
      const address = bare ? item.trim() : typeof item?.address === 'string' ? item.address.trim() : '';
      if (!address) return [];
      const is_primary = bare ? idx === 0 : item.is_primary === true;
      return [{
        address,
        name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : address,
        description: typeof item.description === 'string' && item.description.trim() ? item.description.trim() : undefined,
        is_primary,
        sharing_level: isSharingLevel(item.sharing_level) ? item.sharing_level : (is_primary ? 'open_book' : 'dont_overshare'),
        is_agent: typeof item.is_agent === 'boolean' ? item.is_agent : undefined,
      }];
    });
  } catch {
    return null;
  }
}

/** Whether the list already holds this contact, however the address is written. */
export const isListed = (list: ReadonlyArray<{ address: string }>, address: string): boolean =>
  list.some((s) => addressesMatch(s.address, address));

export const SharingLevelSelect = ({ value, onChange, disabled, label = 'Sharing level' }: {
  value: SharingLevel; onChange: (level: SharingLevel) => void; disabled?: boolean; label?: string;
}) => (
  <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as SharingLevel)} disabled={disabled} data-tip={SHARING_LEVEL_HINTS[value]}>
    {Object.entries(SHARING_LEVEL_LABELS).map(([k, text]) => <option key={k} value={k}>{text}</option>)}
  </Select>
);

export interface ChannelSafeSendersProps {
  /** Config key the list is stored under (e.g., `gmail_approved_senders`). */
  configKey: string;
  /** Channel name for the section heading (e.g., "Gmail", "Outlook", "Teams"). */
  channelLabel: string;
  /** Help text describing what the list does for this channel. */
  description: string;
  /** Placeholder text for the address input (e.g., "name@example.com"). */
  addressPlaceholder: string;
  /** For a list whose words differ from a mail list's; each has a default built from the channel name. */
  title?: string;
  emptyNote?: string;
  addLabel?: string;
  addressLabel?: string;
}

export const ChannelSafeSenders = ({
  configKey,
  channelLabel,
  description,
  addressPlaceholder,
  title = `Safe ${channelLabel} senders`,
  emptyNote = `List is empty, so your agent won't auto-reply to anyone on ${channelLabel}.`,
  addLabel = `Add safe ${channelLabel.toLowerCase()} sender`,
  addressLabel = 'Address',
}: ChannelSafeSendersProps) => {
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<SafeSender | null>(null);   // the owner entry, while asked about
  const [opened, setOpened] = useState<string | null>(null);
  const [newAddress, setNewAddress] = useDraft(`${configKey}:address`, '');
  const [newName, setNewName] = useDraft(`${configKey}:name`, '');
  const [newDescription, setNewDescription] = useDraft(`${configKey}:description`, '');
  const [newSharingLevel, setNewSharingLevel] = useDraft<SharingLevel>(`${configKey}:level`, 'dont_overshare');
  const busy = useRef(false);

  // The shared load guard (lib/load-guard.ts): the list and the exact stored text it came from. A failed or
  // unreadable load is "failed", never an empty list; every edit is built on the last good value.
  const load = useGuardedLoad<{ list: SafeSender[]; raw: string | null }>(configKey, async (key) => {
    const res = await api.getSetting(key);
    if (!res.ok) return res;
    const raw = res.data.value ?? null;
    const parsed = parseSenders(raw);
    return parsed === null ? { ok: false as const, error: 'The saved list could not be read.' } : { ok: true as const, data: { list: parsed, raw } };
  });
  const loading = load.status === 'loading';
  const loadFailed = load.status === 'failed';
  const senders = load.data?.list ?? [];

  // `edit` receives the last good list and returns the new one. True when it was saved.
  const persist = async (edit: (current: SafeSender[]) => SafeSender[]): Promise<boolean> => {
    if (busy.current || !load.canSave(configKey) || !load.data) return false;
    const next = edit(load.data.list);
    // Only the entry being added or changed: one already stored without a note does not block other edits.
    const unnamed = next.find((s) => lacksProject(s) && !load.data?.list.includes(s));
    if (unnamed) { setError(lacksProjectError(unnamed)); return false; }
    busy.current = true;
    setSaving(true);
    setError(null);
    const text = JSON.stringify(next);
    const res = await api.setSetting(configKey, text, load.data.raw, { ownerChange: ownerChanged(load.data.list, next) });
    setSaving(false);
    busy.current = false;
    if (res.ok) {
      const raw = res.data.value;   // as the server wrote it: a phone number is saved in one form
      load.adopt({ list: parseSenders(raw) ?? next, raw });
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } else {
      // The server refuses a save built on an out-of-date list; show its plain message and
      // bring in the list as it is now, leaving the form and what was typed in it on screen.
      void load.refresh();
      setError(res.error || 'Failed to save');
    }
    return res.ok;
  };

  const clearForm = () => {
    setNewAddress('');
    setNewName('');
    setNewDescription('');
    setNewSharingLevel('dont_overshare');
    setError(null);
  };

  const handleAdd = async (): Promise<boolean> => {
    const address = newAddress.trim();
    if (isListed(senders, address)) {
      setError(`"${address}" is already on the list`);
      return false;
    }
    const entry: SafeSender = {
      address,
      name: newName.trim() || address,
      description: newDescription.trim() || undefined,
      is_primary: false,
      sharing_level: newSharingLevel,
    };
    const added = await persist((current) => [...current, entry]);
    if (added) clearForm();
    return added;
  };

  const remove = async (address: string) => {
    setRemoving(null);
    await persist((current) => current.filter((s) => s.address !== address));
  };

  const change = async (address: string, patch: Partial<SafeSender>) => {
    await persist((current) => current.map((s) => s.address === address ? { ...s, ...patch } : s));
  };

  if (loading) return <Loading />;

  const heading = <span className="t-label">{title}</span>;

  if (loadFailed) {
    return (
      <div className="border-t border-hair pt-3 space-y-2">
        {heading}
        <LoadFailed what={`your ${channelLabel} safe senders, so they can't be edited right now. Your saved list has not been changed`} onRetry={load.reload} />
      </div>
    );
  }

  const field = (label: string, value: string, set: (v: string) => void, placeholder: string) => (
    <Field label={label}>
      <input type="text" value={value} onChange={(e) => set(e.target.value)} placeholder={placeholder} />
    </Field>
  );

  return (
    <div className="border-t border-hair pt-3 flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        {heading}
        {saving ? <Loading inline label="Saving..." /> : saved && <Saved />}
      </div>
      <p className="t-desc">
        {senders.length === 0 ? emptyNote : description}
      </p>

      {senders.length > 0 && (
        <div className="[overflow-wrap:anywhere]">
          {senders.map((s) => (
            <Row
              key={s.address}
              name={s.name}
              help={[s.address !== s.name && s.address, s.description, SHARING_LEVEL_LABELS[s.sharing_level]].filter(Boolean).join(' \u00b7 ')}
              open={opened === s.address || removing?.address === s.address}
              onToggle={() => setOpened(opened === s.address ? null : s.address)}
              control={
                <Button kind="icon" small tip={`Remove ${s.name}`} disabled={saving}
                  onClick={() => (s.is_primary ? setRemoving(s) : void remove(s.address))}><Icon name="x" small /></Button>
              }
            >
              <Field label="Note">
                <input type="text" defaultValue={s.description ?? ''} placeholder="e.g. spouse, or the project"
                  onBlur={(e) => {
                    const description = e.target.value.trim() || undefined;
                    if (description !== s.description) void change(s.address, { description });
                  }} />
              </Field>
              <Field label="Sharing level" help={SHARING_LEVEL_HINTS[s.sharing_level]}>
                <SharingLevelSelect
                  label={`Sharing level for ${s.name}`}
                  value={s.sharing_level}
                  onChange={(level) => void change(s.address, { sharing_level: level })}
                  disabled={saving}
                />
              </Field>
              {removing?.address === s.address && (
                <Question ask={removeOwnerQuestion(s.name)} yes="Remove" onYes={() => void remove(s.address)} onCancel={() => setRemoving(null)} />
              )}
            </Row>
          ))}
        </div>
      )}

      <AddForm label={addLabel} ready={!!newAddress.trim()} busy={saving} onAdd={handleAdd} onCancel={clearForm}>
        {field(addressLabel, newAddress, setNewAddress, addressPlaceholder)}
        {field('Display name (optional)', newName, setNewName, 'Their name')}
        {field('Note (optional)', newDescription, setNewDescription, 'e.g. spouse, business partner')}
        <Field label="Sharing level" help={SHARING_LEVEL_HINTS[newSharingLevel]}>
          <SharingLevelSelect value={newSharingLevel} onChange={setNewSharingLevel} />
        </Field>
      </AddForm>
      {error && <Note kind="error">{error}</Note>}
    </div>
  );
};
