import { Question } from './Question';
import { useState, useEffect, useCallback } from 'react';
import type { SummaryDetail as SummaryDetailType } from '@dojo/shared';
import * as api from '../lib/api';
import { parseUtc } from '../lib/dates';

interface SummaryDetailProps {
  summaryId: string;
  agentId: string;
  onDeleted: () => void;
  onUpdated: () => void;
  onSelect: (id: string) => void;
}

export const SummaryDetail = ({
  summaryId,
  agentId,
  onDeleted,
  onUpdated,
  onSelect,
}: SummaryDetailProps) => {
  const [detail, setDetail] = useState<SummaryDetailType | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // A failed load blanks the panel; a failed save or delete must keep the editor and its words.
  const [actionError, setActionError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editContent, setEditContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    setActionError(null);
    const result = await api.getSummaryDetail(agentId, summaryId);
    if (result.ok) {
      setDetail(result.data);
    } else {
      setError(result.error);
    }
    setLoading(false);
  }, [agentId, summaryId]);

  useEffect(() => {
    loadDetail();
    setEditing(false);
    setShowDeleteConfirm(false);
  }, [loadDetail]);

  const handleSave = async () => {
    if (!detail) return;
    setActionError(null);
    setSaving(true);
    const result = await api.updateSummary(agentId, summaryId, editContent);
    if (result.ok) {
      setDetail(result.data);
      setEditing(false);
      onUpdated();
    } else {
      setActionError(result.error);
    }
    setSaving(false);
  };

  const handleDelete = async () => {
    setActionError(null);
    setDeleting(true);
    const result = await api.deleteSummary(agentId, summaryId);
    if (result.ok) {
      onDeleted();
    } else {
      setActionError(result.error);
    }
    setDeleting(false);
    setShowDeleteConfirm(false);
  };

  if (loading) return <p className="p-4 text-center fhelp">Loading...</p>;

  if (error) {
    return (
      <div className="note--bad" role="alert">
        Could not load this summary: {error}. Nothing was changed.{' '}
        <button type="button" className="btn btn--sm" onClick={loadDetail}>Retry</button>
      </div>
    );
  }

  if (!detail) return null;

  const fmtDate = (d: string) => {
    const parsed = parseUtc(d);
    if (!parsed) return '';
    return parsed.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  return (
    <div className="flex flex-col h-full">
      <div className="relative flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-ui/[0.06]">
        <div className="flex items-center gap-2">
          <span className="scard__title">Depth {detail.depth}</span>
          <span className="tag">{detail.kind}</span>
        </div>
        <div className="flex items-center gap-2">
          {!editing && (
            <button type="button" className="btn btn--sm" onClick={() => { setEditContent(detail.content); setEditing(true); }}>Edit</button>
          )}
          <button type="button" className="btn btn--sm btn--danger" onClick={() => setShowDeleteConfirm(true)}>Delete</button>
        </div>
        {showDeleteConfirm && (
          <Question className="card-confirm" onCancel={() => setShowDeleteConfirm(false)}>
            Delete this summary?
            <button type="button" className="btn btn--sm" onClick={() => setShowDeleteConfirm(false)}>Cancel</button>
            <button type="button" className="btn btn--sm btn--danger" onClick={handleDelete} disabled={deleting}>
              {deleting ? 'Deleting...' : 'Yes, delete'}
            </button>
          </Question>
        )}
      </div>

      {actionError && <div className="note--bad">{actionError}</div>}

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {editing ? (
          <div className="space-y-2">
            <textarea
              value={editContent}
              onChange={(e) => setEditContent(e.target.value)}
              className="glass-textarea w-full h-64 font-mono resize-y"
            />
            <div className="flex gap-2">
              <button type="button" className="btn btn--sm" onClick={() => setEditing(false)}>Cancel</button>
              <button type="button" className="btn btn--sm btn--primary" onClick={handleSave} disabled={saving}>
                {saving ? 'Saving...' : 'Save'}
              </button>
            </div>
          </div>
        ) : (
          <pre className="text-sm text-ui/90 whitespace-pre-wrap break-words font-mono leading-relaxed">{detail.content}</pre>
        )}

        <p className="fhelp">
          {fmtDate(detail.earliestAt)} to {fmtDate(detail.latestAt)} · made {fmtDate(detail.createdAt)}
          {detail.sourceMessageIds.length > 0 && ` · from ${detail.sourceMessageIds.length} messages`}
        </p>

        {([['Parents', detail.parentIds], ['Children', detail.childIds]] as const).map(([title, ids]) => ids.length > 0 && (
          <div key={title}>
            <h4 className="flabel">{title}</h4>
            <div className="flex flex-wrap gap-1.5">
              {ids.map((id) => (
                <button key={id} type="button" className="btn btn--sm font-mono" onClick={() => onSelect(id)}>{id.slice(0, 8)}...</button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
