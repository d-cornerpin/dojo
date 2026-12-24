import { useState, useEffect, useCallback } from 'react';
import type { SummaryDetail as SummaryDetailType } from '@dojo/shared';
import * as api from '../lib/api';
import { parseUtc } from '../lib/dates';
import { Button, Loading, Note, Question, LoadFailed } from './ui';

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

  if (loading) return <Loading />;

  if (error) {
    return <LoadFailed what="this summary" error={error} onRetry={loadDetail} />;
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
      <div className="relative flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-hair">
        <div className="flex items-center gap-2">
          <span className="t-title">Depth {detail.depth}</span>
          <span className="badge">{detail.kind}</span>
        </div>
        <div className="flex items-center gap-2">
          {!editing && (
            <Button kind="word" small onClick={() => { setEditContent(detail.content); setEditing(true); }}>Edit</Button>
          )}
          <Button kind="danger" small onClick={() => setShowDeleteConfirm(true)}>Delete</Button>
        </div>
        {showDeleteConfirm && (
          <Question ask="Delete this summary?" yes="Yes, delete" busy={deleting} onYes={handleDelete} onCancel={() => setShowDeleteConfirm(false)} />
        )}
      </div>

      {actionError && <Note kind="error" className="mx-4 mt-3">{actionError}</Note>}

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {editing ? (
          <div className="space-y-2">
            <textarea
              value={editContent}
              onChange={(e) => setEditContent(e.target.value)}
              aria-label="Summary"
              className="w-full h-64 resize-y"
            />
            <div className="flex justify-end gap-2">
              <Button kind="word" small onClick={() => setEditing(false)}>Cancel</Button>
              <Button kind="main" small busy={saving} onClick={handleSave}>Save</Button>
            </div>
          </div>
        ) : (
          <pre className="t-body text-ink whitespace-pre-wrap break-words">{detail.content}</pre>
        )}

        <p className="t-desc">
          {fmtDate(detail.earliestAt)} to {fmtDate(detail.latestAt)} · made {fmtDate(detail.createdAt)}
          {detail.sourceMessageIds.length > 0 && ` · from ${detail.sourceMessageIds.length} messages`}
        </p>

        {([['Parents', detail.parentIds], ['Children', detail.childIds]] as const).map(([title, ids]) => ids.length > 0 && (
          <div key={title}>
            <h4 className="t-label mb-1.5">{title}</h4>
            <div className="flex flex-wrap gap-1.5">
              {ids.map((id) => (
                <Button small key={id} onClick={() => onSelect(id)}>{id.slice(0, 8)}...</Button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
