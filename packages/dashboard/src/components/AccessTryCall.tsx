// "What would happen if...?": the owner types one action and the engine answers for this agent's SAVED settings
// with its own checks. Nothing runs.
import { useState } from 'react';
import * as api from '../lib/api';
import type { TryAction } from '../lib/api';
import { Button, Select } from './ui';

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
    <div className="mt-4">
      <div className="t-field mb-2">What would happen if it tried this?</div>
      <div className="flex flex-wrap items-center gap-2">
        <Select className="sm:max-w-[180px]" aria-label="Action to try" value={action} onChange={(e) => { setAction(e.target.value as TryAction); setAnswer(null); }}>
          {ACTIONS.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
        </Select>
        <input
          className="flex-1" aria-label="What to try it on"
          value={target} placeholder={ACTIONS.find((a) => a.value === action)?.placeholder}
          onChange={(e) => { setTarget(e.target.value); setAnswer(null); }}
        />
        <Button small busy={busy} disabled={busy || target.trim() === ''} onClick={tryIt}>Try</Button>
      </div>
      {answer && <div className="t-desc mt-1.5" role="status">{answer}</div>}
      <div className="t-desc mt-1.5">Checks the saved settings only.</div>
    </div>
  );
};
