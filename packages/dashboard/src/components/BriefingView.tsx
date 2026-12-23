import { useState, useEffect } from 'react';
import type { Briefing } from '@dojo/shared';
import * as api from '../lib/api';
import { formatDate } from '../lib/dates';
import { useGuardedLoad } from '../lib/load-guard';
import { Button, Note } from './ui';

interface BriefingViewProps {
  agentId: string;
}

export const BriefingView = ({ agentId }: BriefingViewProps) => {
  // A failed read is not "none yet", and an answer for another agent is dropped.
  const load = useGuardedLoad<Briefing | null>(agentId, async (id) => api.getBriefing(id));
  const briefing = load.canSave(agentId) ? load.data : null;
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editContent, setEditContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [regenerating, setRegenerating] = useState(false);

  useEffect(() => { setEditing(false); setError(null); }, [agentId]);

  const handleSave = async () => {
    if (!briefing || !load.canSave(agentId)) return;
    setSaving(true);
    const result = await api.updateBriefing(agentId, editContent, briefing.id);
    if (result.ok) {
      setEditing(false);
      load.reload();
    } else {
      setError(result.error);
      load.reload();
    }
    setSaving(false);
  };

  const handleRegenerate = async () => {
    if (!load.canSave(agentId)) return;
    if (briefing?.editedByOwner && !window.confirm('You edited this briefing by hand. Regenerating replaces your edits. Continue?')) return;
    setRegenerating(true);
    setError(null);
    const result = await api.regenerateBriefing(agentId);
    if (result.ok) {
      load.adopt(result.data);
    } else {
      setError(result.error);
    }
    setRegenerating(false);
  };

  if (load.status === 'loading') return <p className="p-4 text-center t-desc mt-1.5">Loading...</p>;

  if (load.status === 'failed') {
    return (
      <Note kind="error" className="mb-3">
        Could not load the briefing. Nothing has been replaced.{' '}
        <Button small onClick={load.reload}>Retry</Button>
      </Note>
    );
  }

  if (!briefing) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3">
        <p className="t-desc mt-1.5">No briefing yet.</p>
        {error && <Note kind="error" className="mb-3">{error}</Note>}
        <Button kind="main" small busy={regenerating} onClick={handleRegenerate}>Generate briefing</Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-hair">
        <div>
          <h3 className="t-title mb-1.5">Morning briefing</h3>
          <p className="t-desc mt-1.5">Written {formatDate(briefing.generatedAt)}</p>
        </div>
        <div className="flex items-center gap-2">
          {!editing && (
            <Button small onClick={() => { setEditContent(briefing.content); setEditing(true); }}>Edit</Button>
          )}
          <Button small busy={regenerating} onClick={handleRegenerate}>Regenerate</Button>
        </div>
      </div>

      {error && <Note kind="error" className="mb-3">{error}</Note>}

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4">
        {editing ? (
          <div className="space-y-2">
            <textarea
              value={editContent}
              onChange={(e) => setEditContent(e.target.value)}
              className="w-full h-96 resize-y"
            />
            <div className="flex gap-2">
              <Button small onClick={() => setEditing(false)}>Cancel</Button>
              <Button kind="main" small busy={saving} onClick={handleSave}>Save</Button>
            </div>
          </div>
        ) : (
          <pre className="t-body text-ink whitespace-pre-wrap break-words">
            {briefing.content}
          </pre>
        )}
      </div>
    </div>
  );
};
