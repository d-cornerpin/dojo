// ── The Dojo's two standard local models: their state, read from the server ──
//
// Shown on the setup screen (progress while they install themselves; no choice) and in the Ollama
// card under Settings → Dojo (with a Repair button). The tags are the server's: the dashboard
// names neither model itself (`services/local-standard.ts` is the only place they are written).

import { useState, useEffect, useCallback } from 'react';
import { request } from '../../lib/api';
import { Button, Note } from '../ui';

export interface StandardModelsState {
  decision: 'installed' | 'missing' | 'pulling';
  writer: 'installed' | 'missing' | 'pulling';
  ollama: 'running' | 'stopped' | 'absent';
  residentBytes: number;
  note: string;
  tags: { decision: string; writer: string };
  lines: string[];
}

const POLL_MS = 1000;
const isPulling = (s: StandardModelsState | null): boolean => !!s && (s.decision === 'pulling' || s.writer === 'pulling');

export const StandardModels = ({ repair, onState }: { repair?: boolean; onState?: (s: StandardModelsState) => void }) => {
  const [state, setState] = useState<StandardModelsState | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await request<StandardModelsState>('/setup/ollama/standard');
    if (!r.ok) { setError(r.error); return; }
    if (!r.data?.tags) return;   // an older server without the route: nothing to show
    setState(r.data); setError(null); onState?.(r.data);
  }, [onState]);

  useEffect(() => { void load(); }, [load]);
  // Poll while an install is running, so the progress lines move, and while a model is missing that no
  // install has tried yet (setup starts it a moment after this mounts). Once an attempt has left lines,
  // polling stops: the server retries by itself whenever Ollama answers, and Repair asks it now.
  const awaitingFirstAttempt = !!state && state.lines.length === 0 && state.ollama === 'running'
    && (state.decision === 'missing' || state.writer === 'missing');
  useEffect(() => {
    if (!isPulling(state) && !awaitingFirstAttempt) return;
    const t = setInterval(() => { void load(); }, POLL_MS);
    return () => clearInterval(t);
  }, [state, load, awaitingFirstAttempt]);

  const startRepair = async () => {
    const r = await request('/setup/ollama/standard', { method: 'POST' });
    if (!r.ok) setError(r.error);
    setTimeout(() => { void load(); }, POLL_MS);
  };

  if (error) return <Note kind="error" className="mb-3">{error}</Note>;
  if (!state) return <div className="t-desc mt-1.5">Checking the Dojo's own models...</div>;

  const word = (s: StandardModelsState['decision']): string => (s === 'pulling' ? 'installing' : s);
  const needsRepair = state.ollama === 'running' && !isPulling(state) && (state.decision === 'missing' || state.writer === 'missing');

  return (
    <div className="space-y-1.5">
      <div className="t-desc mt-1.5 break-words">
        {`Dojo's own models: ${state.tags.decision} (decision): ${word(state.decision)}; ${state.tags.writer} (writer): ${word(state.writer)}`}
      </div>
      {state.lines.map((line) => <div key={line} className="t-desc mt-1.5 break-words">{line}</div>)}
      <div className="t-desc mt-1.5">{state.note}</div>
      {repair && needsRepair && (
        <Button kind="main" small onClick={startRepair}>Repair</Button>
      )}
    </div>
  );
};
