import { Question } from './Question';
import { useState, useEffect, useCallback } from 'react';
import * as api from '../lib/api';
import { formatDate } from '../lib/dates';
import { useWebSocket } from '../hooks/useWebSocket';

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

  const severityIcon = (s: string) => {
    if (s === 'critical') return '🔴';
    if (s === 'warning') return '🟠';
    return '🔵';
  };

  return (
    <div className="mb-6">
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
        className="flex flex-wrap items-center justify-between gap-2 w-full text-left"
      >
        <span className="group__title">Healer</span>
        {pendingCount > 0 && (
          <span className="pill pill--draft">{pendingCount} {pendingCount === 1 ? 'suggestion' : 'suggestions'} for you</span>
        )}
        <span className="text-tertiary text-xs ml-auto" aria-hidden="true">{expanded ? '▲' : '▼'}</span>
      </button>

      {expanded && (
        <div className="mt-3 space-y-3">
          {/* Pending proposals */}
          {pendingProposals.length > 0 && (
            <div className="space-y-2">
              {answerError && <p className="note--bad">{answerError}</p>}
              {pendingProposals.map(p => (
                <div key={p.id} className="tile break-words">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <span>{severityIcon(p.severity)}</span>
                        <span className="text-sm font-medium">{p.title}</span>
                      </div>
                      <p className="text-xs text-secondary mb-1">{p.description}</p>
                      {p.category !== 'destructive_action' && (
                        <p className="text-xs">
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
                            <p className="text-[10px] text-tertiary mb-0.5">Evidence:</p>
                            <ul className="list-disc list-inside space-y-0.5">
                              {bullets.map((b, i) => (
                                <li key={i} className="text-[11px] text-secondary">{b}</li>
                              ))}
                            </ul>
                          </div>
                        );
                      })()}
                      <p className="text-[10px] text-tertiary mt-1">
                        Flagged {formatDate(p.created_at)}
                        {p.confidence !== null && <span> · {p.confidence}% sure</span>}
                      </p>
                    </div>
                  </div>

                  {denyingId === p.id ? (
                    <Question className="mt-2 space-y-2" onCancel={() => { setDenyingId(null); setDenyNote(''); }}>
                      <input
                        type="text"
                        value={denyNote}
                        onChange={(e) => setDenyNote(e.target.value)}
                        placeholder="What you'd rather do (optional)"
                        aria-label="What you'd rather do"
                        className="finput w-full"
                        autoFocus
                      />
                      <div className="flex flex-wrap gap-2">
                        <button type="button" className="btn btn--sm" onClick={() => { setDenyingId(null); setDenyNote(''); }}>
                          Cancel
                        </button>
                        <button type="button" className="btn btn--sm btn--danger" onClick={() => handleDeny(p.id)} disabled={resolving === p.id}>
                          {resolving === p.id ? 'Denying...' : 'Confirm deny'}
                        </button>
                      </div>
                    </Question>
                  ) : (
                    <div className="flex flex-wrap gap-2 mt-2">
                      <button type="button" className="btn btn--sm btn--primary" onClick={() => handleApprove(p.id)} disabled={resolving === p.id}>
                        {resolving === p.id ? 'Approving...' : 'Approve'}
                      </button>
                      <button type="button" className="btn btn--sm" onClick={() => handleDeny(p.id)}>
                        Deny
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Resolved proposals, three states: approved + applied is green "Applied";
              approved + not yet applied is amber "Approved - waiting"; denied is coral "Denied". */}
          {resolvedProposals.length > 0 && (
            <div className="space-y-1">
              <p className="flabel">Earlier suggestions</p>
              {resolvedProposals.map(p => {
                const isApplied = p.status === 'approved' && !!p.applied_at;
                const isApprovedPending = p.status === 'approved' && !p.applied_at;
                const isDenied = p.status === 'denied';
                const isAutoResolved = p.status === 'auto_resolved';
                const iconColor = isApplied || isAutoResolved ? 'text-cp-teal'
                  : isApprovedPending ? 'text-cp-amber'
                  : isDenied ? 'text-cp-coral'
                  : 'text-tertiary';
                const icon = isApplied ? '✓'
                  : isAutoResolved ? '✓'
                  : isApprovedPending ? '⋯'
                  : isDenied ? '✗'
                  : '○';
                const label = isApplied ? 'applied'
                  : isAutoResolved ? 'resolved on its own'
                  : isApprovedPending ? 'approved, waiting on Healer'
                  : p.status;
                // Show resolved-at if we have one, otherwise created-at.
                const stamp = p.resolved_at ?? p.created_at;
                return (
                  <div key={p.id} className="flex flex-wrap items-baseline gap-2 text-xs text-secondary py-1">
                    <span className={iconColor}>{icon}</span>
                    <span className="flex-1 min-w-0 break-words">{p.title}</span>
                    <span className="text-tertiary">({label})</span>
                    <span className="text-tertiary text-[10px] shrink-0">{formatDate(stamp)}</span>
                  </div>
                );
              })}
            </div>
          )}

          {/* Recent Healer action timeline: a scrollable log so the owner can see what the
              Healer has been doing over time, not just the most recent handful. */}
          {recentActions.length > 0 && (
            <div className="space-y-1">
              <p className="flabel">
                Done on its own {recentActions.length >= 50 && <span className="text-tertiary">(last 50)</span>}
              </p>
              <div className="max-h-64 overflow-y-auto pr-1 space-y-0.5">
                {recentActions.map(a => (
                  <div key={a.id} className="flex items-baseline gap-2 text-xs py-1">
                    <span title={a.result ?? ''} className={a.result === 'success' ? 'text-cp-teal' : a.result === 'failed' ? 'text-cp-coral' : 'text-cp-amber'}>
                      {a.result === 'success' ? '✓' : a.result === 'failed' ? '✗' : '~'}
                    </span>
                    <span className="text-secondary flex-1 min-w-0 break-words">{a.description}</span>
                    <span className="text-tertiary text-[10px] shrink-0">{formatDate(a.created_at)}</span>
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
