import { useState, useEffect } from 'react';
import type { AgentDetail } from '@dojo/shared';
import * as api from '../lib/api';
import { useToast } from '../hooks/useToast';
import { Button } from './ui';

// How long this agent may show no sign of work at all before the owner is told it went silent.
// Empty means the 2-hour default; a known-slow agent can be given longer, with no upper limit.
export const DEFAULT_QUIET_MINUTES = 120;

export const QuietTimeCard = ({ agent, onUpdated }: { agent: AgentDetail; onUpdated: () => void }) => {
  const [value, setValue] = useState(agent.silentWindowMinutes == null ? '' : String(agent.silentWindowMinutes));
  const [saving, setSaving] = useState(false);
  const toast = useToast();

  useEffect(() => {
    setValue(agent.silentWindowMinutes == null ? '' : String(agent.silentWindowMinutes));
  }, [agent.silentWindowMinutes]);

  const save = async () => {
    const trimmed = value.trim();
    const minutes = trimmed === '' ? null : Number(trimmed);
    if (minutes !== null && (!Number.isInteger(minutes) || minutes < 1)) {
      toast.error('Enter a whole number of minutes (1 or more), or leave it empty for 2 hours.');
      return;
    }
    setSaving(true);
    const result = await api.updateAgentConfig(agent.id, { silentWindowMinutes: minutes });
    setSaving(false);
    if (result.ok) {
      toast.success(minutes === null ? 'Quiet time back to the 2-hour default' : `Quiet time set to ${minutes} minutes`);
      onUpdated();
    } else {
      toast.error(result.error || 'Could not save the quiet time.');
    }
  };

  return (
    <div className="card">
      <div className="t-title mb-3">Long jobs</div>
      <label className="t-field block mb-1.5" htmlFor={`quiet-${agent.id}`}>Quiet time before you are told</label>
      <div className="flex items-center gap-2">
        <input
          id={`quiet-${agent.id}`}
          type="number"
          min={1}
          step={1}
          placeholder={String(DEFAULT_QUIET_MINUTES)}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <span className="t-desc">minutes</span>
        <Button small busy={saving} onClick={save}>Save</Button>
      </div>
      <p className="t-desc mt-1.5">Without a sign of work for this long, the agent counts as silent. Empty means 2 hours.</p>
    </div>
  );
};
