// ── Settings → The Sensei (dreaming) tab. The Healer card it renders is shared with the Models tab and
// lives in `CapabilityModelCards.tsx`.

import { useState, useEffect } from 'react';
import type { Model } from '@dojo/shared';
import * as api from '../../lib/api';
import { formatDate } from '../../lib/dates';
import { HealerCard } from './CapabilityModelCards';
import { isListedAgentModel } from '../../lib/role-models';
import { useGuardedLoad } from '../../lib/load-guard';
import { useToast } from '../../hooks/useToast';
import { AgentModelOption } from '../AgentModelOption';

type DreamingConfig = Awaited<ReturnType<typeof api.getDreamingConfig>> extends infer R ? (R extends { ok: true; data: infer D } ? D : never) : never;

export const DreamingTab = () => {
  // The schedule is read before it is shown: a failed read must not appear as 03:00, because Save
  // writes whatever is on screen over the real schedule.
  const load = useGuardedLoad<DreamingConfig>('dreaming', () => api.getDreamingConfig());
  if (load.status === 'loading') return <div className="tile loading-state">Loading...</div>;
  if (load.status === 'failed') {
    return (
      <div className="note--bad" role="alert">
        Could not load the dreaming settings, so it can&apos;t be changed right now. Nothing has been changed.{' '}
        <button type="button" className="btn btn--sm" onClick={load.reload}>Retry</button>
      </div>
    );
  }
  return <DreamingEditor initial={load.data!} />;
};

const DreamingEditor = ({ initial }: { initial: DreamingConfig }) => {
  const toast = useToast();
  const [models, setModels] = useState<Model[]>([]);
  const [dreamModelId, setDreamModelId] = useState(initial.modelId ?? '');
  const [dreamTime, setDreamTime] = useState(initial.dreamTime);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [lastDream, setLastDream] = useState<api.DreamReport | null>(null);
  const [running, setRunning] = useState(false);
  const [runStatus, setRunStatus] = useState<{ kind: 'ok' | 'err' | 'idle'; message: string }>({ kind: 'idle', message: '' });

  useEffect(() => {
    const load = async () => {
      const [modelsResult, latestResult] = await Promise.all([api.getModels(), api.getLatestDream()]);
      if (modelsResult.ok) setModels(modelsResult.data.filter(isListedAgentModel));
      if (latestResult.ok) setLastDream(latestResult.data);
    };
    load();
  }, []);

  const handleSave = async () => {
    setSaving(true);
    const result = await api.updateDreamingConfig({
      modelId: dreamModelId || undefined,
      dreamTime,
    });
    if (!result.ok) toast.error(result.error ?? 'The Dreaming settings could not be saved.');
    if (result.ok) {
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    }
    setSaving(false);
  };

  const handleRunNow = async () => {
    if (running) return;
    if (!confirm('Start Dreaming now? It reads every chat it has not processed yet.')) return;
    setRunning(true);
    setRunStatus({ kind: 'idle', message: '' });
    const result = await api.triggerDream();
    if (result.ok) {
      setRunStatus({ kind: 'ok', message: result.data.message });
    } else {
      setRunStatus({ kind: 'err', message: result.error || 'Dreaming could not be started.' });
    }
    setRunning(false);
    setTimeout(() => setRunStatus({ kind: 'idle', message: '' }), 6000);
  };

  return (
    <div className="scards">
      <div className="tile space-y-4">
        <div>
          <div className="scard__title">Dreaming</div>
          <p className="scard__desc">Turns each day&apos;s chats into long-term memory, overnight.</p>
        </div>

        <div>
          <label className="flabel">Dreamer model</label>
          <select
            value={dreamModelId}
            onChange={(e) => setDreamModelId(e.target.value)}
            className="finput field--select"
          >
            <option value="">Auto (first Standard tier model)</option>
            {models.map((m) => <AgentModelOption key={m.id} model={m} label={`${m.name} (${m.apiModelId})`} />)}
          </select>
          <div className="fhelp">A Standard tier model works well.</div>
        </div>

        <div>
          <label className="flabel">Dream time</label>
          <input
            type="time"
            value={dreamTime}
            onChange={(e) => setDreamTime(e.target.value)}
            className="finput"
          />
          <div className="fhelp">Default 3:00 AM.</div>
        </div>

        <div className="srow pt-2 flex-wrap">
          <button type="button" onClick={handleSave} disabled={saving} className="btn btn--primary btn--sm">
            {saving ? 'Saving...' : 'Save'}
          </button>
          <button type="button" onClick={handleRunNow} disabled={running} className="btn btn--sm">
            {running ? 'Starting...' : 'Run now'}
          </button>
          {saved && <span className="fhelp">Saved</span>}
        </div>
        {runStatus.kind === 'ok' && <p className="note--ok break-words">{runStatus.message}</p>}
        {runStatus.kind === 'err' && <p className="note--bad break-words">{runStatus.message}</p>}

        {/* Last dream report: inside the Dreamer panel, not its own card. */}
        {lastDream && (
          <div className="border-t border-ui/[0.06] pt-3 space-y-2">
            <div className="flabel">Last dream</div>
            <p className="fhelp">
              {formatDate(lastDream.createdAt)}
              {lastDream.durationMs && ` (${(lastDream.durationMs / 1000).toFixed(1)}s)`}
            </p>
            <pre className="text-xs text-ui/55 whitespace-pre-wrap break-words font-mono bg-ui/[0.03] rounded p-2">
              {lastDream.reportText ?? 'No report text'}
            </pre>
          </div>
        )}
      </div>
      <HealerCard models={models} />
    </div>
  );
};
