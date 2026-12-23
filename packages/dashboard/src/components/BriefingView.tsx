import { useState, useEffect } from 'react';
import type { Briefing } from '@dojo/shared';
import * as api from '../lib/api';
import { formatDate } from '../lib/dates';
import { useGuardedLoad } from '../lib/load-guard';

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

  if (load.status === 'loading') return <p className="p-4 text-center fhelp">Loading...</p>;

  if (load.status === 'failed') {
    return (
      <div className="note--bad" role="alert">
        Could not load the briefing. Nothing has been replaced.{' '}
        <button type="button" className="btn btn--sm" onClick={load.reload}>Retry</button>
      </div>
    );
  }

  if (!briefing) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3">
        <p className="fhelp">No briefing yet.</p>
        {error && <p className="note--bad">{error}</p>}
        <button type="button" className="btn btn--sm btn--primary" onClick={handleRegenerate} disabled={regenerating}>
          {regenerating ? 'Generating...' : 'Generate briefing'}
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-ui/[0.06]">
        <div>
          <h3 className="scard__title">Morning briefing</h3>
          <p className="fhelp">Written {formatDate(briefing.generatedAt)}</p>
        </div>
        <div className="flex items-center gap-2">
          {!editing && (
            <button type="button" className="btn btn--sm" onClick={() => { setEditContent(briefing.content); setEditing(true); }}>Edit</button>
          )}
          <button type="button" className="btn btn--sm" onClick={handleRegenerate} disabled={regenerating}>
            {regenerating ? 'Regenerating...' : 'Regenerate'}
          </button>
        </div>
      </div>

      {error && <div className="note--bad">{error}</div>}

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4">
        {editing ? (
          <div className="space-y-2">
            <textarea
              value={editContent}
              onChange={(e) => setEditContent(e.target.value)}
              className="glass-textarea w-full h-96 font-mono resize-y"
            />
            <div className="flex gap-2">
              <button type="button" className="btn btn--sm" onClick={() => setEditing(false)}>Cancel</button>
              <button type="button" className="btn btn--sm btn--primary" onClick={handleSave} disabled={saving}>
                {saving ? 'Saving...' : 'Save'}
              </button>
            </div>
          </div>
        ) : (
          <pre className="text-sm text-ui/90 whitespace-pre-wrap break-words font-mono leading-relaxed">
            {briefing.content}
          </pre>
        )}
      </div>
    </div>
  );
};
