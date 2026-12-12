import { useState } from 'react';
import type { VaultEntry } from '../lib/api';
import * as api from '../lib/api';
import { useToast } from '../hooks/useToast';
import { formatRelative } from '../lib/dates';

// Map the seven real vault entry types onto the three tbadge variants the
// prototype ships (fact / procedure / event). Procedures and events keep
// their own chips; everything else (fact, preference, decision,
// relationship, note) reads as the indigo "fact" chip.
export const TBADGE_BY_TYPE: Record<string, string> = {
  fact: 'tbadge--fact',
  preference: 'tbadge--fact',
  decision: 'tbadge--fact',
  relationship: 'tbadge--fact',
  note: 'tbadge--fact',
  procedure: 'tbadge--procedure',
  event: 'tbadge--event',
};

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

// The one person-facing label of a memory's origin. First match wins.
function whoSaved(entry: VaultEntry): string {
  const name = entry.agentName ?? 'an agent';
  if (entry.source === 'owner') return 'From you';
  if (entry.agentId === 'manual') return 'You wrote this';
  if (entry.source === 'outside') return `${name} noted this after reading something from outside`;
  if (entry.source === 'squad_share') return `Shared by ${name} with its group`;
  return `Noted by ${name}`;
}

interface VaultEntryCardProps {
  entry: VaultEntry;
  // Stagger index for the entrance animation (--ci on .anim).
  index?: number;
  onUpdated: () => void;
  onDeleted: () => void;
}

export const VaultEntryCard = ({ entry, index = 0, onUpdated, onDeleted }: VaultEntryCardProps) => {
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

  const handleTogglePin = async () => {
    const res = await api.updateVaultEntry(entry.id, { pin: !entry.isPinned });
    if (!res.ok) {
      toast.error(res.error || 'That change could not be saved.');
      return;
    }
    onUpdated();
  };

  const handleTogglePermanent = async () => {
    const res = await api.updateVaultEntry(entry.id, { permanent: !entry.isPermanent });
    if (!res.ok) {
      toast.error(res.error || 'That change could not be saved.');
      return;
    }
    onUpdated();
  };

  const handleMarkObsolete = async () => {
    if (!confirm('Mark this entry as obsolete?')) return;
    const res = await api.markVaultEntryObsolete(entry.id, 'Marked obsolete from dashboard');
    if (!res.ok) {
      toast.error(res.error || 'That change could not be saved.');
      return;
    }
    onUpdated();
  };

  // Keeping a memory makes it the owner's own, so the card's origin label changes.
  const handleKeep = async () => {
    const res = await api.updateVaultEntry(entry.id, { keep: true });
    if (!res.ok) {
      toast.error(res.error || 'That change could not be saved.');
      return;
    }
    onUpdated();
  };

  // A hidden memory comes back as a live memory, counted used once by the server.
  const handleRestore = async () => {
    const res = await api.restoreVaultEntry(entry.id);
    if (!res.ok) {
      toast.error(res.error || 'That change could not be saved.');
      return;
    }
    onUpdated();
  };

  const handleDelete = async () => {
    if (!confirm('Permanently delete this entry?')) return;
    setDeleting(true);
    const res = await api.deleteVaultEntry(entry.id);
    if (!res.ok) {
      setDeleting(false);
      toast.error(res.error || 'That change could not be saved.');
      return;
    }
    onDeleted();
  };

  const tbadge = TBADGE_BY_TYPE[entry.type] ?? 'tbadge--fact';
  const ago = formatRelative(entry.createdAt);
  const citation = formatCitation(entry.citation);
  // Pinned and permanent rows get the trailing Perm pill and the matching
  // padding reservation (.vrow--pinned).
  const flagged = entry.isPinned || entry.isPermanent;
  // Delete belongs to both action rows; one button, two branches.
  const deleteButton = (
    <button type="button" className="btn btn--sm" onClick={handleDelete} disabled={deleting}>
      Delete
    </button>
  );
  // A memory the owner has not stood behind yet can be kept.
  const keepButton = entry.source !== 'owner' && entry.agentId !== 'manual' ? (
    <button type="button" className="btn btn--sm" onClick={handleKeep}>Keep</button>
  ) : null;

  return (
    <article
      className={`tile vrow anim${flagged ? ' vrow--pinned' : ''}`}
      style={{ '--ci': `${index * 40}ms`, cursor: 'pointer' } as React.CSSProperties}
      onClick={() => setExpanded(!expanded)}
    >
      <span className={`tbadge ${tbadge}`}>{entry.type}</span>

      <div className="vrow__body">
        {editing ? (
          // Typing or clicking the editor must never collapse the card.
          <div onClick={(e) => e.stopPropagation()}>
            <textarea value={draft} onChange={(e) => { setDraft(e.target.value); setEditError(null); }} className="glass-textarea w-full h-40 resize-y" />
            {editError && <p role="alert" className="text-xs mt-2" style={{ color: 'var(--dojo3-rust)' }}>{editError}</p>}
            <div className="tagrow">
              <button type="button" className="btn btn--sm" onClick={closeEditor}>Cancel</button>
              <button type="button" className="btn btn--sm btn--primary" onClick={handleSave} disabled={saving || !draft.trim() || draft === entry.content}>Save</button>
            </div>
          </div>
        ) : (
          <div className="vrow__text" style={expanded ? { display: 'block', WebkitLineClamp: 'unset' } : undefined}>
            {entry.content}
          </div>
        )}

        <div className="vrow__meta">
          <span>{whoSaved(entry)}</span>
          <span>{ago}</span>
          <span>conf: {(entry.confidence * 100).toFixed(0)}%</span>
          {entry.retrievalCount > 0 && <span>used {entry.retrievalCount}x</span>}
          {entry.isObsolete && (
            <span>{entry.supersededBy ? 'replaced by a newer memory' : `hidden ${formatRelative(entry.updatedAt)}`}</span>
          )}
          {citation && <span title={entry.citation ?? undefined}>source: {citation}</span>}
        </div>

        {entry.tags.length > 0 && (
          <div className="tagrow">
            {entry.tags.map((tag) => (
              <span key={tag} className="tag">{tag}</span>
            ))}
          </div>
        )}

        {expanded && (
          <div
            className="tagrow"
            style={{ marginTop: 12, gap: 8 }}
            onClick={(e) => e.stopPropagation()}
          >
            {entry.isObsolete ? (
              // A hidden memory is restored or deleted; the live actions do not apply.
              <>
                <button type="button" className="btn btn--sm" onClick={handleRestore}>Bring back</button>
                {deleteButton}
              </>
            ) : (
              <>
                {keepButton}
                <button type="button" className="btn btn--sm" onClick={openEditor}>Edit</button>
                <button type="button" className="btn btn--sm" onClick={handleTogglePin}>
                  {entry.isPinned ? 'Unpin' : 'Pin'}
                </button>
                <button type="button" className="btn btn--sm" onClick={handleTogglePermanent}>
                  {entry.isPermanent ? 'Unpermanent' : 'Permanent'}
                </button>
                <button type="button" className="btn btn--sm" onClick={handleMarkObsolete}>
                  Obsolete
                </button>
                {deleteButton}
              </>
            )}
          </div>
        )}
      </div>

      {flagged && <span className="pill pill--ok">Perm</span>}
    </article>
  );
};
