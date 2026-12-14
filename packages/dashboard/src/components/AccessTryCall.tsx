// "What would happen if...?": the owner types one action and the engine answers for this agent's SAVED settings
// with its own checks. Nothing runs.
import { useState } from 'react';
import * as api from '../lib/api';
import type { TryAction } from '../lib/api';

const ACTIONS: Array<{ value: TryAction; label: string; placeholder: string }> = [
  { value: 'read', label: 'Read a file', placeholder: '/path/to/a/file' },
  { value: 'write', label: 'Write a file', placeholder: '/path/to/a/file' },
  { value: 'run', label: 'Run a command', placeholder: 'git status' },
  { value: 'web', label: 'Open a web address', placeholder: 'example.com' },
];

export const AccessTryCall = ({ agentId }: { agentId: string }) => {
  const [action, setAction] = useState<TryAction>('read');
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<string | null>(null);

  const tryIt = async () => {
    setBusy(true);
    const r = await api.tryAgentCall(agentId, action, target.trim());
    setBusy(false);
    setAnswer(!r.ok ? `Could not check: ${r.error}`
      : r.data.outcome === 'runs' ? 'It would run.'
      : r.data.outcome === 'held' ? 'It would wait for approval before it runs.'
      : `It would be refused: ${r.data.reason}`);
  };

  return (
    <div style={{ marginTop: 16 }}>
      <div className="acx-item__name">What would happen if it tried this?</div>
      <div className="srow">
        <select
          className="finput field--select" style={{ width: 'auto' }} aria-label="Action to try"
          value={action} onChange={(e) => { setAction(e.target.value as TryAction); setAnswer(null); }}
        >
          {ACTIONS.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
        </select>
        <input
          className="finput" style={{ width: '100%' }} aria-label="What to try it on"
          value={target} placeholder={ACTIONS.find((a) => a.value === action)?.placeholder}
          onChange={(e) => { setTarget(e.target.value); setAnswer(null); }}
        />
        <button type="button" className="btn btn--sm" disabled={busy || target.trim() === ''} onClick={tryIt}>
          {busy ? 'Checking…' : 'Try'}
        </button>
      </div>
      {answer && <div className="fhelp" role="status">{answer}</div>}
      <div className="fhelp">Checks the saved settings. Save first to try a change.</div>
    </div>
  );
};
