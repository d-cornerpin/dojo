import { useState } from 'react';
import type { VaultEntry } from '../lib/api';
import * as api from '../lib/api';
import { useToast } from '../hooks/useToast';
import { formatRelative } from '../lib/dates';
import { Button, Note, Question } from './ui';

// FU-2: render an entry's source citation compactly for the meta row. Returns
// null for a missing/malformed citation so the row shows nothing. File paths
// collapse to the file name; URLs show as-is.
function formatCitation(citation: string | null): string | null {
  if (!citation) return null;
  try {
    const c = JSON.parse(citation) as { kind?: string; ref?: string; page?: number; section?: string };
    if (!c || typeof c.ref !== 'string' || c.ref.length === 0) return null;
    let ref = c.ref;
    if (c.kind === 'file') {
      const seg = ref.split(/[\\/]/).filter(Boolean).pop();
      if (seg) ref = seg;
    }
    let s = ref;
    if (typeof c.page === 'number' && Number.isFinite(c.page)) s += ` p.${c.page}`;
    if (typeof c.section === 'string' && c.section.trim().length > 0) s += ` (${c.section.trim()})`;
    return s;
  } catch {
    return null;
  }
}

// Whether the owner stands behind a memory is the source's answer, not the author's.
const isOwners = (entry: VaultEntry) => entry.source === 'owner' || entry.source === 'manual';

// The one person-facing label of a memory's origin. First match wins.
function whoSaved(entry: VaultEntry): string {
  // A row whose author is `manual` carries no agent's name, or the old "Dashboard".
  const name = entry.agentId === 'manual' ? 'an agent' : entry.agentName ?? 'an agent';
  if (isOwners(entry)) return entry.source === 'owner' ? 'From you' : 'You wrote this';
  if (entry.source === 'outside') return `${name} noted this after reading something from outside`;
  if (entry.source === 'squad_share') return `Shared by ${name} with its group`;
  return `Noted by ${name}`;
}

interface VaultEntryCardProps {
  entry: VaultEntry;
  onUpdated: () => void;
  onDeleted: () => void;
}

export const VaultEntryCard = ({ entry, onUpdated, onDeleted }: VaultEntryCardProps) => {
  const [asking, setAsking] = useState<'hide' | 'delete' | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const toast = useToast();

  // The server owns the length and credential checks; its refusal is the only
  // error text the owner reads.
  const handleSave = async () => {
    setSaving(true);
    const res = await api.updateVaultEntry(entry.id, { content: draft });
    setSaving(false);
    if (!res.ok) {
      setEditError(res.error || 'That change could not be saved.');
      return;
    }
    setEditing(false);
    setEditError(null);
    onUpdated();
  };

  const openEditor = () => { setDraft(entry.content); setEditError(null); setEditing(true); };
  const closeEditor = () => { setEditing(false); setEditError(null); };

  // Runs one change; a refusal shows its reason, a success refreshes the list.
  const save = async (pending: Promise<{ ok: boolean; error?: string }>) => {
    const res = await pending;
    if (!res.ok) toast.error(res.error || 'That change could not be saved.');
    else onUpdated();
  };

  const handleTogglePin = () => save(api.updateVaultEntry(entry.id, { pin: !entry.isPinned }));
  const handleTogglePermanent = () => save(api.updateVaultEntry(entry.id, { permanent: !entry.isPermanent }));

  const handleMarkObsolete = () => {
    setAsking(null);
    return save(api.markVaultEntryObsolete(entry.id, 'Marked obsolete from dashboard'));
  };

  // Keeping a memory makes it the owner's own, so the card's origin label changes.
  const handleKeep = () => save(api.updateVaultEntry(entry.id, { keep: true }));

  // A hidden memory comes back as a live memory, counted used once by the server.
  const handleRestore = () => save(api.restoreVaultEntry(entry.id));

  const handleDelete = async () => {
    setAsking(null);
    setDeleting(true);
    const res = await api.deleteVaultEntry(entry.id);
    if (!res.ok) {
      setDeleting(false);
      toast.error(res.error || 'That change could not be saved.');
      return;
    }
    onDeleted();
  };

  const ago = formatRelative(entry.createdAt);
  const citation = formatCitation(entry.citation);
  // Delete belongs to both action rows; one button, two branches.
  const deleteButton = (
    <Button kind="danger" small onClick={() => setAsking('delete')} disabled={deleting}>
      Delete
    </Button>
  );

  return (
    <article
      className="card cursor-pointer"
      tabIndex={0}
      aria-expanded={expanded}
      onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) setExpanded(!expanded); }}
      onClick={() => setExpanded(!expanded)}
    >
      {editing ? (
        // Typing or clicking the editor must never collapse the card.
        <div onClick={(e) => e.stopPropagation()}>
          <textarea value={draft} onChange={(e) => { setDraft(e.target.value); setEditError(null); }} aria-label="Memory" className="w-full h-40 resize-y" />
          {editError && <Note kind="error" className="mt-2">{editError}</Note>}
          <div className="flex justify-end gap-2 mt-2">
            <Button kind="word" small onClick={closeEditor}>Cancel</Button>
            <Button kind="main" small busy={saving} onClick={handleSave} disabled={!draft.trim() || draft === entry.content}>Save</Button>
          </div>
        </div>
      ) : (
        <div className={`t-body break-words ${expanded ? 'whitespace-pre-wrap' : 'line-clamp-2'}`}>{entry.content}</div>
      )}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 mt-2 t-desc">
        <span className="badge">{entry.type}</span>
        {(entry.isPinned || entry.isPermanent) && <span className="badge badge--good">{entry.isPinned ? 'Pinned' : 'Permanent'}</span>}
        <span>{whoSaved(entry)}</span>
        <span>{ago}</span>
        <span>{(entry.confidence * 100).toFixed(0)}% sure</span>
        {entry.retrievalCount > 0 && <span>used {entry.retrievalCount}x</span>}
        {entry.isObsolete && (
          <span>{entry.supersededBy ? 'replaced by a newer memory' : `hidden ${formatRelative(entry.updatedAt)}`}</span>
        )}
        {citation && <span className="min-w-0 max-w-full break-all" data-tip={entry.citation ?? undefined}>source: {citation}</span>}
        {entry.tags.map((tag) => (
          <span key={tag} className="badge badge--own">{tag}</span>
        ))}
      </div>

      {expanded && (
        <div className="flex flex-wrap items-center gap-1 mt-3" onClick={(e) => e.stopPropagation()}>
          {asking ? (
            <Question
              ask={asking === 'delete' ? 'Delete this memory for good?' : 'Mark this memory out of date? Search will no longer find it.'}
              yes={asking === 'delete' ? 'Yes, delete' : 'Yes, mark it'}
              onYes={() => void (asking === 'delete' ? handleDelete() : handleMarkObsolete())}
              onCancel={() => setAsking(null)}
            />
          ) : entry.isObsolete ? (
            // A hidden memory is restored or deleted; the live actions do not apply.
            <>
              <Button small onClick={handleRestore}>Bring back</Button>
              {deleteButton}
            </>
          ) : (
            <>
              {/* A memory the owner has not stood behind yet can be kept. */}
              {!isOwners(entry) && <Button small onClick={handleKeep}>Keep</Button>}
              <Button kind="word" small onClick={openEditor}>Edit</Button>
              <Button kind="word" small onClick={handleTogglePin}>{entry.isPinned ? 'Unpin' : 'Pin'}</Button>
              <Button kind="word" small onClick={handleTogglePermanent}>{entry.isPermanent ? 'Not permanent' : 'Permanent'}</Button>
              <Button kind="word" small onClick={() => setAsking('hide')}>Out of date</Button>
              {deleteButton}
            </>
          )}
        </div>
      )}
    </article>
  );
};
