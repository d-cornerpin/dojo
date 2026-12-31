import { useState, useEffect, useCallback } from 'react';
import * as api from '../lib/api';
import { useWebSocket } from '../hooks/useWebSocket';
import { Button, Note, Question, Icon, Pick, useFold, When } from './ui';

function ActionNote({ text }: { text: string }) {
  const { fold } = useFold();
  return (
    <Pick className="flex-1 min-w-0 break-words text-ink-2" aria-expanded={fold.open} onClick={fold.onToggle}>
      <span className={fold.open ? 'block' : 'line-clamp-2'}>{text}</span>
    </Pick>
  );
}

export const HealerVitals = () => {
  const { subscribe } = useWebSocket();
  const [proposals, setProposals] = useState<api.HealerProposal[]>([]);
  const [actions, setActions] = useState<api.HealerAction[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState(true);
  const [denyingId, setDenyingId] = useState<string | null>(null);
  const [denyNote, setDenyNote] = useState('');
  const [resolving, setResolving] = useState<string | null>(null);
  // A refusal or offline answer to approve/deny shows in place: this card has no toast hook.
  const [answerError, setAnswerError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [proposalsResult, actionsResult] = await Promise.all([
      api.getHealerProposals(),
      api.getHealerActions(),
    ]);
    if (proposalsResult.ok) setProposals(proposalsResult.data);
    if (actionsResult.ok) setActions(actionsResult.data);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // A filed or just-resolved Healer proposal is broadcast as healer:proposal. Re-run the
  // full load() on the event: rare, so an authoritative refetch is cheap and merges nothing.
  useEffect(() => {
    const unsub = subscribe('healer:proposal', (event) => {
      if (event.type !== 'healer:proposal') return;
      void load();
    });
    return () => { unsub(); };
  }, [subscribe, load]);

  const handleApprove = async (id: string) => {
    setResolving(id);
    setAnswerError(null);
    const result = await api.resolveHealerProposal(id, 'approve');
    if (result.ok) {
      setProposals(prev => prev.map(p => p.id === id ? { ...p, status: 'approved' } : p));
    } else {
      setAnswerError(result.error);
    }
    setResolving(null);
  };

  const handleDeny = async (id: string) => {
    if (denyingId !== id) {
      setDenyingId(id);
      setDenyNote('');
      return;
    }
    setResolving(id);
    setAnswerError(null);
    const result = await api.resolveHealerProposal(id, 'deny', denyNote || undefined);
    if (result.ok) {
      setProposals(prev => prev.map(p => p.id === id ? { ...p, status: 'denied', user_note: denyNote || null } : p));
      // Only a kept decision closes the box; a failed one must not throw the
      // owner's note away with the request that failed to carry it.
      setDenyingId(null);
      setDenyNote('');
    } else {
      setAnswerError(result.error);
    }
    setResolving(null);
  };

  const pendingCount = proposals.filter(p => p.status === 'pending').length;
  // Show the last 50 actions in a scrollable timeline.
  const recentActions = actions.slice(0, 50);
  const pendingProposals = proposals.filter(p => p.status === 'pending');
  const resolvedProposals = proposals.filter(p => p.status !== 'pending').slice(0, 5);

  if (loading) return null;
  if (pendingCount === 0 && actions.length === 0) return null;

  const severityDot = (s: string) => (s === 'critical' ? 'dot--error' : s === 'warning' ? 'dot--warn' : 'dot--busy');

  return (
    <div>
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
        className="flex flex-wrap items-center gap-2 w-full text-left"
      >
        <span className="t-label">Healer</span>
        {pendingCount > 0 && (
          <span className="badge badge--warn">{pendingCount} {pendingCount === 1 ? 'suggestion' : 'suggestions'} for you</span>
        )}
        <Icon name={expanded ? 'down' : 'right'} small className="text-ink-4" />
      </button>

      {expanded && (
        <div className="mt-3 space-y-3">
          {/* Pending proposals */}
          {pendingProposals.length > 0 && (
            <div className="space-y-2">
              {answerError && <Note kind="error" className="mb-3">{answerError}</Note>}
              {pendingProposals.map(p => (
                <div key={p.id} className="card break-words">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <span className={`dot ${severityDot(p.severity)}`} />
                        <span className="t-field">{p.title}</span>
                      </div>
                      <p className="t-desc text-ink-2 mb-1">{p.description}</p>
                      {p.category !== 'destructive_action' && (
                        <p className="t-desc">
                          <strong>Suggested fix:</strong> {p.proposed_fix}
                        </p>
                      )}
                      {(() => {
                        if (!p.evidence_json) return null;
                        let bullets: string[] = [];
                        try {
                          const parsed = JSON.parse(p.evidence_json);
                          if (Array.isArray(parsed)) bullets = parsed.filter((b: unknown) => typeof b === 'string');
                        } catch { return null; }
                        if (bullets.length === 0) return null;
                        return (
                          <div className="mt-2">
                            <p className="t-desc text-ink-4 mb-0.5">Evidence:</p>
                            <ul className="list-disc list-inside space-y-0.5">
                              {bullets.map((b, i) => (
                                <li key={i} className="t-desc text-ink-2">{b}</li>
                              ))}
                            </ul>
                          </div>
                        );
                      })()}
                      <p className="t-desc text-ink-4 mt-1">
                        Flagged <When at={p.created_at} />
                        {p.confidence !== null && <span> · {p.confidence}% sure</span>}
                      </p>
                    </div>
                  </div>

                  {denyingId === p.id ? (
                    <Question ask="Deny this?" yes="Confirm deny" busy={resolving === p.id} onYes={() => handleDeny(p.id)} onCancel={() => { setDenyingId(null); setDenyNote(''); }}>
                      <input
                        type="text"
                        value={denyNote}
                        onChange={(e) => setDenyNote(e.target.value)}
                        placeholder="What you'd rather do (optional)"
                        aria-label="What you'd rather do"
                        className="w-full"
                        autoFocus
                      />
                    </Question>
                  ) : (
                    <div className="flex flex-wrap gap-2 mt-2">
                      <Button kind="main" small busy={resolving === p.id} onClick={() => handleApprove(p.id)}>Approve</Button>
                      <Button small onClick={() => handleDeny(p.id)}>
                        Deny
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Resolved proposals, six states: applied or resolved on its own (green), approved and
              waiting (amber), denied or failed (coral), expired unanswered (grey). A failed one says why. */}
          {resolvedProposals.length > 0 && (
            <div className="space-y-1">
              <p className="t-label mb-1.5">Earlier suggestions</p>
              {resolvedProposals.map(p => {
                const isApplied = p.status === 'approved' && !!p.applied_at;
                const isApprovedPending = p.status === 'approved' && !p.applied_at;
                const isDenied = p.status === 'denied';
                const isAutoResolved = p.status === 'auto_resolved';
                const isFailed = p.status === 'failed';
                const iconColor = isApplied || isAutoResolved ? 'text-good-ink'
                  : isApprovedPending ? 'text-warn-ink'
                  : isDenied || isFailed ? 'text-error-ink'
                  : 'text-ink-4';
                const icon = isApplied || isAutoResolved ? 'check' : isApprovedPending ? 'more' : isDenied || isFailed ? 'x' : 'minus';
                const label = isApplied ? 'applied'
                  : isAutoResolved ? 'resolved on its own'
                  : isApprovedPending ? 'approved, waiting on Healer'
                  : p.status === 'expired' ? 'expired, unanswered'
                  : p.status;
                // Show resolved-at if we have one, otherwise created-at.
                const stamp = p.resolved_at ?? p.created_at;
                return (
                  <div key={p.id} className="flex flex-wrap items-baseline gap-2 t-desc text-ink-2 py-1">
                    <Icon name={icon} small className={iconColor} />
                    <span className="flex-1 min-w-0 break-words">{p.title}</span>
                    <span className="text-ink-4">({label})</span>
                    <span className="text-ink-4 t-desc shrink-0"><When at={stamp} /></span>
                    {isFailed && p.result_summary && <span className="basis-full break-words">{p.result_summary}</span>}
                  </div>
                );
              })}
            </div>
          )}

          {/* Recent Healer action timeline: a scrollable log so the owner can see what the
              Healer has been doing over time, not just the most recent handful. */}
          {recentActions.length > 0 && (
            <div className="space-y-1">
              <p className="t-label mb-1.5">
                Done on its own {recentActions.length >= 50 && <span className="text-ink-4">(last 50)</span>}
              </p>
              <div className="max-h-64 overflow-y-auto pr-1 space-y-0.5">
                {recentActions.map(a => (
                  <div key={a.id} className="healer-entry t-desc">
                    <span data-tip={a.result ?? ''} className={a.result === 'success' ? 'text-good-ink' : a.result === 'failed' ? 'text-error-ink' : 'text-warn-ink'}>
                      <Icon name={a.result === 'success' ? 'check' : a.result === 'failed' ? 'x' : 'minus'} small />
                    </span>
                    <ActionNote text={a.description} />
                    <span className="text-ink-4 t-desc shrink-0"><When at={a.created_at} /></span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
