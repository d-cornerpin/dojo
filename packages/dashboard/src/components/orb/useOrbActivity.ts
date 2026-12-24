import { useCallback, useEffect, useRef } from 'react';
import { useWebSocket } from '../../hooks/useWebSocket';
import { getProject, getProjects, listActiveGenerationJobs, type GenJobDto } from '../../lib/api';
import { doneOfTotal } from '../../lib/project-progress';
import { engineRoleOf, loadEngineRoleIds } from '../../lib/engine-role-ids';
import { useOrbReconnectRecovery } from './useOrbReconnectRecovery';
import { useDojoOrb } from './OrbProvider';
import type { OrbTaskName } from './dojoOrbEngine';

// Drives the orb's task indicator from real engine work: one task at a time,
// a spinning glyph plus a progress line for measured jobs. Media jobs outrank
// engine sequences, which outrank the viewed agent's active project; chat:error nudges the orb to a "confused" demeanor.
// Jobs: refetch on generation_job:update / video_job:update (events are rare,
// the list is authoritative). Sequences: engine:activity + agent:status.

import type { EngineItem } from './useOrbReconnectRecovery';
type EngineKind = EngineItem['kind'];

function jobToTask(kind: GenJobDto['kind']): OrbTaskName {
  return kind === 'music' ? 'song' : kind;
}

/** The orb speaks for the agent on screen, so a per-agent memory task
 *  (compaction with an agentId) shows only while that agent is viewed. */
function shownFor(item: EngineItem, viewedAgentId: string | undefined): boolean {
  return item.kind !== 'compaction' || !item.agentId || item.agentId === viewedAgentId;
}

export function useOrbActivity(viewedAgentId?: string, agentWorking?: boolean): void {
  const dojoOrb = useDojoOrb();
  const workingRef = useRef(agentWorking);
  workingRef.current = agentWorking;
  const viewedRef = useRef(viewedAgentId);
  viewedRef.current = viewedAgentId;
  const { subscribe, reconnectCount } = useWebSocket();
  const jobsRef = useRef<GenJobDto[]>([]);
  const engineRef = useRef<EngineItem[]>([]);
  const projectRef = useRef<{ progress: number } | null>(null);
  const currentRef = useRef<{ name: OrbTaskName; progress: number } | null>(null);

  const sync = useCallback(() => {
    const job = jobsRef.current[0];
    const eng = engineRef.current.find((it) => shownFor(it, viewedRef.current));
    const proj = workingRef.current ? projectRef.current : null;
    // GenJobDto carries no percentage, so jobs run as an indeterminate sweep;
    // dreamer/healer ignore the progress line by design (ambient demeanor).
    const next = job ? { name: jobToTask(job.kind), progress: -1 }
      : eng ? { name: eng.kind, progress: -1 }
      : proj ? { name: 'project' as const, progress: proj.progress } : null;
    const cur = currentRef.current;
    if (next?.name === cur?.name && next?.progress === cur?.progress) return;
    if (next) {
      dojoOrb.startTask(next.name, { progress: next.progress });
    } else {
      dojoOrb.endTask();
    }
    currentRef.current = next;
  }, [dojoOrb]);

  // The newest of the viewed agent's active projects with a step it is working on, filled to its done share.
  const latestProject = useRef(0);
  const loadProject = useCallback(async () => {
    const mine = ++latestProject.current;
    const list = await getProjects('active');
    if (mine !== latestProject.current || !list.ok) return;
    const agent = viewedRef.current;
    let next: { progress: number } | null = null;
    for (const p of list.data.filter((it) => it.workerId === agent).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
      const d = await getProject(p.id);
      if (mine !== latestProject.current || !d.ok) return;
      if (!d.data.tasks.some((t) => t.assignedTo === agent && t.status === 'in_progress' && !t.hold && !t.isPaused)) continue;
      const { done, total } = doneOfTotal(d.data.taskCounts);
      next = { progress: done / total };
      break;
    }
    projectRef.current = next;
    sync();
  }, [sync]);

  // Another agent on screen, or this one starting or stopping: the project is read again.
  useEffect(() => { sync(); void loadProject(); }, [viewedAgentId, agentWorking, sync, loadProject]);

  // A new orb engine (or a remount) has no task running: forget what the old one was told.
  useEffect(() => () => { currentRef.current = null; }, [dojoOrb]);

  // Latest-issued wins: an older list landing late must not overwrite a newer one.
  const latestRefetch = useRef(0);
  const refetch = useCallback(async () => {
    const mine = ++latestRefetch.current;
    void loadProject();
    const r = await listActiveGenerationJobs();
    if (mine !== latestRefetch.current) return;
    if (r.ok) jobsRef.current = r.data;
    sync();
  }, [sync, loadProject]);

  useOrbReconnectRecovery(reconnectCount, engineRef, sync, refetch);

  // Which agents are the Dreamer and the Healer is a setting; a failed read is asked again on a reconnect.
  useEffect(() => { void loadEngineRoleIds(); }, [reconnectCount]);

  useEffect(() => {
    void refetch();

    const unsubGen = subscribe('generation_job:update', () => { void refetch(); });
    const unsubVideo = subscribe('video_job:update', () => { void refetch(); });
    const unsubTask = subscribe('tracker:task_updated', () => { void loadProject(); });
    const unsubProject = subscribe('tracker:project_updated', () => { void loadProject(); });

    const unsubEngine = subscribe('engine:activity', (event) => {
      if (event.type !== 'engine:activity') return;
      const d = event.data;
      if (d.phase === 'start') {
        if (!engineRef.current.some((it) => it.id === d.id)) {
          engineRef.current = [...engineRef.current, { id: d.id, kind: d.kind, agentId: d.agentId }];
        }
      } else {
        engineRef.current = engineRef.current.filter((it) => it.id !== d.id);
      }
      sync();
    });

    const unsubStatus = subscribe('agent:status', (event) => {
      if (event.type !== 'agent:status') return;
      const kind: EngineKind | null = engineRoleOf(event.agentId);
      if (!kind) return;
      const id = event.agentId;
      if (event.status === 'working') {
        if (!engineRef.current.some((it) => it.id === id)) {
          engineRef.current = [...engineRef.current, { id, kind }];
        }
      } else {
        engineRef.current = engineRef.current.filter((it) => it.id !== id);
      }
      sync();
    });

    const unsubErr = subscribe('chat:error', () => { dojoOrb.setEmotion('confused'); });

    return () => { unsubGen(); unsubVideo(); unsubTask(); unsubProject(); unsubEngine(); unsubStatus(); unsubErr(); };
  }, [subscribe, refetch, loadProject, sync, dojoOrb]);
}
