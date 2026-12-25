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
import { useEdited } from '../../hooks/useDraft';
import { AgentModelOption } from '../AgentModelOption';
import { Button, Cards, Field, FoldCard, Loading, Note, Question, Select, Saved } from '../ui';

type DreamingConfig = Awaited<ReturnType<typeof api.getDreamingConfig>> extends infer R ? (R extends { ok: true; data: infer D } ? D : never) : never;

export const DreamingTab = () => {
  // The schedule is read before it is shown: a failed read must not appear as 03:00, because Save
  // writes whatever is on screen over the real schedule.
  const load = useGuardedLoad<DreamingConfig>('dreaming', () => api.getDreamingConfig());
  if (load.status === 'loading') return <Loading className="card" />;
  if (load.status === 'failed') {
    return (
      <Note kind="error">
        Could not load the dreaming settings, so it can&apos;t be changed right now. Nothing has been changed.{' '}
        <Button small onClick={load.reload}>Retry</Button>
      </Note>
    );
  }
  return <DreamingEditor config={load.data!} refresh={load.refresh} />;
};

const DreamingEditor = ({ config, refresh }: { config: DreamingConfig; refresh: () => Promise<void> }) => {
  const toast = useToast();
  const [models, setModels] = useState<Model[]>([]);
  const [dreamModelId, setDreamModelId] = useEdited('dreaming:model', config.modelId ?? 'auto');
  const [dreamTime, setDreamTime] = useEdited('dreaming:time', config.dreamTime);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [lastDream, setLastDream] = useState<api.DreamReport | null>(null);
  const [running, setRunning] = useState(false);
  const [asking, setAsking] = useState(false);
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
    setSaveFailed(false);
    const result = await api.updateDreamingConfig({
      modelId: dreamModelId,
      dreamTime,
    });
    if (result.ok) {
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      await refresh();
    } else {
      setSaveFailed(true);
      toast.error(result.error ?? 'The Dreaming settings could not be saved.');
    }
    setSaving(false);
  };

  const handleRunNow = async () => {
    if (running) return;
    setAsking(false);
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

  const storedModelId = config.modelId ?? 'auto';
  const modelName = storedModelId === 'auto' ? 'Auto (Smart Router)' : models.find((m) => m.id === storedModelId)?.name;
  const unsaved = dreamModelId !== storedModelId || dreamTime !== config.dreamTime;

  return (
    <Cards>
      <FoldCard
        name="Dreaming"
        needs={saveFailed || runStatus.kind === 'err'}
        closed={<p className="t-desc">Every night at {config.dreamTime}{modelName && ` · ${modelName}`}</p>}
      >
        <div className="space-y-4" data-unsaved={unsaved}>
        <p className="t-desc">Turns each day&apos;s chats into long-term memory, overnight.</p>

        <Field label="Dreamer model">
          <Select value={dreamModelId} onChange={(e) => setDreamModelId(e.target.value)}>
            <option value="auto">Auto (Smart Router)</option>
            {models.map((m) => <AgentModelOption key={m.id} model={m} label={`${m.name} (${m.apiModelId})`} />)}
          </Select>
        </Field>

        <Field label="Dream time">
          <input
            type="time"
            value={dreamTime}
            onChange={(e) => setDreamTime(e.target.value)}
          />
        </Field>

        <div className="flex items-center gap-2 flex-wrap">
          <Button kind="main" small busy={saving} onClick={handleSave}>Save</Button>
          <Button small busy={running} onClick={() => setAsking(true)}>Run now</Button>
          {saved && <Saved />}
          {asking && <Question ask="Start Dreaming now? It reads every chat it has not processed yet." yes="Start" safe onYes={handleRunNow} onCancel={() => setAsking(false)} />}
        </div>
        {runStatus.kind === 'ok' && <Note kind="good" >{runStatus.message}</Note>}
        {runStatus.kind === 'err' && <Note kind="error" >{runStatus.message}</Note>}

        {/* Last dream report: inside the Dreamer panel, not its own card. */}
        {lastDream && (
          <div className="border-t border-hair pt-3 space-y-2">
            <div className="t-label mb-1.5">Last dream</div>
            <p className="t-desc mt-1.5">
              {formatDate(lastDream.createdAt)}
              {lastDream.durationMs && ` (${(lastDream.durationMs / 1000).toFixed(1)}s)`}
            </p>
            <pre className="well t-body text-ink-2 whitespace-pre-wrap break-words p-2">
              {lastDream.reportText ?? 'No report text'}
            </pre>
          </div>
        )}
        </div>
      </FoldCard>
      <HealerCard models={models} />
    </Cards>
  );
};
