import { useState, useEffect, useCallback } from 'react';
import type { WsEvent } from '@dojo/shared';
import * as api from '../lib/api';
import { formatShortDateTime, parseUtc } from '../lib/dates';
import { useWebSocket } from '../hooks/useWebSocket';
import { Note } from './ui';

interface TaskRunHistoryProps {
  taskId: string;
}

// Anything else (skipped, incomplete) is neither done nor an error.
const statusColors: Record<string, string> = { complete: 'badge--good', running: 'badge--warn', failed: 'badge--error' };

export const formatDuration = (start: string | null, end: string | null): string => {
  if (!start || !end) return '--';
  // `startedAt`/`completedAt` are ISO-with-Z while `scheduledFor` is Z-less
  // second-resolution text; `parseUtc` is right for both, so neither can drift.
  const s = parseUtc(start);
  const e = parseUtc(end);
  if (!s || !e) return '--';
  const ms = e.getTime() - s.getTime();
  // A run that ends before it starts (a clock step) has no duration to report;
  // the honest answer is the same `--` a missing timestamp gets, not a sub-second one.
  if (ms < 0) return '--';
  // `floor`, never `round`: rounding prints a number that belongs to the next
  // unit (59.6 s as "60s"). Past an hour the minutes are named, not hidden.
  if (ms < 1000) return '<1s';
  if (ms < 60000) return `${Math.floor(ms / 1000)}s`;
  if (ms < 3600000) return `${Math.floor(ms / 60000)}m`;
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
};

export const TaskRunHistory = ({ taskId }: TaskRunHistoryProps) => {
  const { subscribe } = useWebSocket();
  const [runs, setRuns] = useState<api.TaskRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedRun, setExpandedRun] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const result = await api.getTaskRuns(taskId);
    if (result.ok) setRuns(result.data);
    setError(result.ok ? null : result.error);
    setLoading(false);
  }, [taskId]);

  useEffect(() => { void load(); }, [load]);

  // Live-update when THIS task starts or finishes a scheduled run. Filter to
  // the viewed task so an unrelated task's run doesn't refetch this one.
  useEffect(() => {
    const onRun = (event: WsEvent) => {
      if (event.type !== 'task:run_started' && event.type !== 'task:run_complete') return;
      if (event.data.taskId === taskId) void load();
    };
    const unsubStarted = subscribe('task:run_started', onRun);
    const unsubComplete = subscribe('task:run_complete', onRun);
    return () => { unsubStarted(); unsubComplete(); };
  }, [subscribe, taskId, load]);

  if (loading) return <p className="t-desc mt-1.5">Loading...</p>;
  if (error) {
    return (
      <Note kind="error" className="mb-3">
        Could not load the past runs: {error}{' '}
        <button type="button" className="link" onClick={() => void load()}>Retry</button>
      </Note>
    );
  }
  if (runs.length === 0) return <p className="t-desc mt-1.5">No runs yet</p>;

  return (
    <div className="space-y-1">
      {runs.map((run) => (
        <div key={run.id}>
          <button
            type="button"
            onClick={() => setExpandedRun(expandedRun === run.id ? null : run.id)}
            aria-expanded={expandedRun === run.id}
            className="w-full flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 well round-s text-left t-desc text-ink-2"
          >
            <span className="t-value">#{run.runNumber}</span>
            <span className={`badge ${statusColors[run.status] ?? ''}`}>{run.statusLabel ?? run.status}</span>
            <span>{formatShortDateTime(run.startedAt ?? run.scheduledFor)}</span>
            {run.startedAt && run.completedAt && <span>took {formatDuration(run.startedAt, run.completedAt)}</span>}
            {run.costUsd != null && <span>${run.costUsd.toFixed(2)}</span>}
            {run.unpriced && <span className="text-warn-ink">(set a rate)</span>}
            <span className="min-w-0 break-words">{run.agentName ?? run.assignedTo}</span>
          </button>

          {expandedRun === run.id && (run.resultSummary || run.error) && (
            <div className="ml-4 mb-1 px-3 py-2 well round-s t-desc break-words">
              {run.resultSummary && (
                <div className="text-ink-2 whitespace-pre-wrap">{run.resultSummary}</div>
              )}
              {run.error && (
                <div className="text-error-ink mt-1">{run.error}</div>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
};
