import { useState, useEffect } from 'react';
import type { Briefing } from '@dojo/shared';
import * as api from '../lib/api';
import { formatDate } from '../lib/dates';
import { useGuardedLoad } from '../lib/load-guard';
import { Button, Loading, Note, Question } from './ui';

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
  const [base, setBase] = useState('');   // the stored text the edit started from
  const [saving, setSaving] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [asking, setAsking] = useState(false);

  useEffect(() => { setEditing(false); setError(null); setAsking(false); }, [agentId]);

  // The stored text moved under the draft: it is shown, and saving over it is the owner's explicit choice.
  const moved = !!briefing && briefing.content !== base;

  const handleSave = async () => {
    if (!briefing || !load.canSave(agentId)) return;
    setSaving(true);
    setError(null);
    const result = await api.updateBriefing(agentId, editContent, briefing.content);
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
    setAsking(false);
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

  if (load.status === 'loading') return <Loading />;

  if (load.status === 'failed') {
    return (
      <Note kind="error" className="p-4">
        Could not load the briefing. Nothing has been replaced.{' '}
        <button type="button" className="link" onClick={load.reload}>Retry</button>
      </Note>
    );
  }

  if (!briefing) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3">
        <p className="t-desc">No briefing yet.</p>
        {error && <Note kind="error">{error}</Note>}
        <Button kind="main" small busy={regenerating} onClick={handleRegenerate}>Generate briefing</Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-hair">
        <p className="t-desc">Written {formatDate(briefing.generatedAt)}</p>
        <div className="flex items-center gap-2">
          {!editing && (
            <Button kind="word" small onClick={() => { setEditContent(briefing.content); setBase(briefing.content); setEditing(true); }}>Edit</Button>
          )}
          <Button small busy={regenerating} onClick={() => { if (briefing.editedByOwner) setAsking(true); else void handleRegenerate(); }}>Regenerate</Button>
        </div>
        {asking && (
          <Question ask="You edited this briefing by hand. Regenerating replaces your edits." yes="Yes, regenerate"
            onYes={() => void handleRegenerate()} onCancel={() => setAsking(false)} />
        )}
      </div>

      {error && <Note kind="error" className="mx-4 mt-3">{error}</Note>}

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4">
        {editing ? (
          <div className="space-y-2">
            <textarea
              value={editContent}
              onChange={(e) => setEditContent(e.target.value)}
              aria-label="Briefing"
              className="w-full h-96 resize-y"
            />
            <div className="flex justify-end gap-2">
              <Button kind="word" small onClick={() => setEditing(false)}>Cancel</Button>
              <Button kind="main" small busy={saving} onClick={handleSave}>{moved ? 'Save over it' : 'Save'}</Button>
            </div>
            {moved && (
              <>
                <Note kind="error">The briefing changed while you were editing. It now reads:</Note>
                <pre className="t-body text-ink whitespace-pre-wrap break-words">{briefing.content}</pre>
              </>
            )}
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
