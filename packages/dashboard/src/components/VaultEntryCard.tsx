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

  // Runs one change; a refusal shows its reason, a success refreshes the list.
  const save = async (pending: Promise<{ ok: boolean; error?: string }>) => {
    const res = await pending;
    if (!res.ok) toast.error(res.error || 'That change could not be saved.');
    else onUpdated();
  };

  const handleTogglePin = () => save(api.updateVaultEntry(entry.id, { pin: !entry.isPinned }));
  const handleTogglePermanent = () => save(api.updateVaultEntry(entry.id, { permanent: !entry.isPermanent }));

  const handleMarkObsolete = () => {
    if (!confirm('Mark this memory out of date? Search will no longer find it.')) return;
    return save(api.markVaultEntryObsolete(entry.id, 'Marked obsolete from dashboard'));
  };

  // Keeping a memory makes it the owner's own, so the card's origin label changes.
  const handleKeep = () => save(api.updateVaultEntry(entry.id, { keep: true }));

  // A hidden memory comes back as a live memory, counted used once by the server.
  const handleRestore = () => save(api.restoreVaultEntry(entry.id));

  const handleDelete = async () => {
    if (!confirm('Delete this memory for good?')) return;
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
  // Delete belongs to both action rows; one button, two branches.
  const deleteButton = (
    <button type="button" className="btn btn--sm btn--danger" onClick={handleDelete} disabled={deleting}>
      Delete
    </button>
  );
  // A memory the owner has not stood behind yet can be kept.
  const keepButton = !isOwners(entry) ? (
    <button type="button" className="btn btn--sm" onClick={handleKeep}>Keep</button>
  ) : null;

  return (
    <article
      className="tile vrow anim"
      tabIndex={0}
      aria-expanded={expanded}
      onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) setExpanded(!expanded); }}
      style={{ '--ci': `${index * 40}ms`, cursor: 'pointer' } as React.CSSProperties}
      onClick={() => setExpanded(!expanded)}
    >
      <span className={`tbadge ${tbadge}`}>{entry.type}</span>

      <div className="vrow__body">
        {editing ? (
          // Typing or clicking the editor must never collapse the card.
          <div onClick={(e) => e.stopPropagation()}>
            <textarea value={draft} onChange={(e) => { setDraft(e.target.value); setEditError(null); }} className="glass-textarea w-full h-40 resize-y" />
            {editError && <p role="alert" className="note--bad">{editError}</p>}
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
          <span>{(entry.confidence * 100).toFixed(0)}% sure</span>
          {(entry.isPinned || entry.isPermanent) && <span className="pill pill--ok">{entry.isPinned ? 'Pinned' : 'Permanent'}</span>}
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
                  {entry.isPermanent ? 'Not permanent' : 'Permanent'}
                </button>
                <button type="button" className="btn btn--sm" onClick={handleMarkObsolete}>
                  Out of date
                </button>
                {deleteButton}
              </>
            )}
          </div>
        )}
      </div>
    </article>
  );
};
