import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { ActivityItem, Project, ProjectDetail, Task, AgentDetail } from '@dojo/shared';
import type { WsEvent, TrackerTaskUpdatedEvent, TrackerProjectUpdatedEvent, TrackerRowDeletedEvent } from '@dojo/shared';
import * as api from '../lib/api';
import { useWebSocket } from '../hooks/useWebSocket';
import { useToast } from '../hooks/useToast';
import { useActivity } from '../components/ActivityProvider';
import { askedBy } from '../lib/channel-display';
import { cardMover } from './tracker-card-move';
import { DropPlace, KanbanBoard } from '../components/KanbanBoard';
import { doneOfTotal } from '../lib/project-progress';
import { FINISHED_COLUMNS, LIVE_COLUMNS, COLUMN_WORDS, columnKeyForStatus, type KanbanColumnKey } from '../lib/task-status';
import { PanelHead } from '../components/PanelHead';
import { TaskDetailPanel } from '../components/TaskDetails';
import { CreateProjectModal, CloseProjectModal } from '../components/ProjectDialogs';
import { CreateTaskModal } from '../components/NewTask';
import { Button, LoadFailed, Loading, Menu, Question, Icon, Row } from '../components/ui';

const isFinished = (t: Task): boolean => (FINISHED_COLUMNS as readonly (KanbanColumnKey | null)[]).includes(columnKeyForStatus(t.status));
/** What waits on the owner, from Activity's own list; nothing when nothing does. */
function Yours() {
  const activity = useActivity();
  const navigate = useNavigate();
  const [items, setItems] = useState<ActivityItem[]>([]);
  useEffect(() => { void api.getActivity('yours', '').then((r) => { if (r.ok) setItems(r.data.items); }); }, [activity]);
  if (!items.length) return null;
  return (
    <section aria-label="Yours" className="mb-6">
      <h3 className="t-label">Yours</h3>
      {items.flatMap((i) => i.asks!.questions.map((q, n) => <Row key={`${i.id}-${n}`} name={q} help={`${i.agentName} · ${askedBy(i.asks!.channel)}`}
        control={<Button small aria-label={`Open ${q}`} onClick={() => navigate(`/activity?open=${encodeURIComponent(i.id)}`)}>Open</Button>} />))}
    </section>
  );
}

const ENDED: readonly Project['status'][] = ['complete', 'cancelled', 'fallen'];

export const Tracker = () => {
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [agents, setAgents] = useState<AgentDetail[]>([]);
  const [params] = useSearchParams();
  const [selectedProjectId, setSelectedProjectId] = useState<string>(params.get('project') || 'all');
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [showFinished, setShowFinished] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [loading, setLoading] = useState(true);
  const [showCreateProject, setShowCreateProject] = useState(false);
  const [showCreateTask, setShowCreateTask] = useState(false);
  // The question before a project is deleted; the server may ask a second one, in its own words.
  const [askDelete, setAskDelete] = useState<{ id: string; ask: string; force: boolean } | null>(null);
  const [closeProjectModalOpen, setCloseProjectModalOpen] = useState(false);
  const { subscribe, reconnectCount } = useWebSocket();
  const toast = useToast();

  // Switching projects while a load is in flight would otherwise let the old
  // fetch answer last and redraw the board for a project that was left. Each
  // run stamps itself and bails once a newer run has started.
  const latestLoad = useRef(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [projectCounts, setProjectCounts] = useState<ProjectDetail['taskCounts'] | null>(null);

  // The selected project's counts over all its tasks, not only the page the board holds.
  const refreshCounts = useCallback(async () => {
    if (selectedProjectId === 'all') { setProjectCounts(null); return; }
    const mine = latestLoad.current;
    const r = await api.getProject(selectedProjectId);
    if (mine !== latestLoad.current) return;
    if (!r.ok && r.status === 404) {
      toast.error('That project no longer exists.');
      setSelectedProjectId('all');
      return;
    }
    setProjectCounts(r.ok ? r.data.taskCounts ?? null : null);
  }, [selectedProjectId, toast.error]);

  const loadData = useCallback(async () => {
    const mine = ++latestLoad.current;
    const [projectsResult, agentsResult] = await Promise.all([
      api.getProjects(),
      api.getAgents(),
    ]);
    if (mine !== latestLoad.current) return;

    if (projectsResult.ok) setProjects(projectsResult.data);
    if (agentsResult.ok) setAgents(agentsResult.data);

    // Load tasks based on selected project
    const filter = selectedProjectId !== 'all' ? { projectId: selectedProjectId } : undefined;
    const tasksResult = await api.getTasks(filter);
    if (mine !== latestLoad.current) return;
    if (tasksResult.ok) { setTasks(tasksResult.data); setLoadError(null); setClosedHasOlder(tasksResult.closedHasOlder === true); }
    else { setTasks([]); setLoadError(tasksResult.error); setClosedHasOlder(false); }
    refreshCounts();

    setLoading(false);
  }, [selectedProjectId, refreshCounts]);

  // Finished tasks come a page at a time; the older page is asked for with the
  // oldest finished task the board holds, so nothing older is fetched unasked.
  const [closedHasOlder, setClosedHasOlder] = useState(false);
  const loadingOlder = useRef(false);
  const showOlderFinished = useCallback(async () => {
    if (loadingOlder.current) return;
    const finished = tasks.filter((t) => isFinished(t) && t.completedAt);
    const oldest = finished.reduce<Task | null>((o, t) => (!o || `${t.completedAt}|${t.id}` < `${o.completedAt}|${o.id}` ? t : o), null);
    if (!oldest?.completedAt) { setClosedHasOlder(false); return; }
    loadingOlder.current = true;
    const mine = latestLoad.current;
    const filter = selectedProjectId !== 'all' ? { projectId: selectedProjectId } : {};
    const result = await api.getTasks({ ...filter, closedBefore: oldest.completedAt, closedBeforeId: oldest.id });
    loadingOlder.current = false;
    if (mine !== latestLoad.current || !result.ok) return;   // a failed page says nothing: the button stays to retry
    setTasks((prev) => [...prev, ...result.data.filter((t) => !prev.some((p) => p.id === t.id))]);
    setClosedHasOlder(result.closedHasOlder === true);
  }, [tasks, selectedProjectId]);

  useEffect(() => {
    loadData();
  }, [loadData, reconnectCount]); // a reconnect re-asks (frames sent in the gap are gone); silent

  // WebSocket subscriptions
  // The subscriptions must not re-fire when the filter changes, so the task
  // handler below reads the current filter through this ref.
  const selectedProjectIdRef = useRef(selectedProjectId);
  selectedProjectIdRef.current = selectedProjectId;
  const refreshCountsRef = useRef(refreshCounts);
  refreshCountsRef.current = refreshCounts;
  useEffect(() => {
    const unsubTask = subscribe('tracker:task_updated', (event: WsEvent) => {
      const e = event as TrackerTaskUpdatedEvent;
      // Guard against a missing/partial payload. The canonical emitters send a
      // full task row under data:, but a drifted emitter could send an empty or
      // partial one; ignore it rather than throw (which the WS dispatch would
      // otherwise swallow, freezing the card until a manual reload).
      if (!e.data || !e.data.id) {
        console.warn('[Tracker] tracker:task_updated missing data payload; ignoring', event);
        return;
      }
      // A frame carries the task's own project; the board only shows the
      // selected one. A foreign task already on the board has just been moved
      // away, it leaves. One not yet held is not this board's news at all.
      const sel = selectedProjectIdRef.current;
      const belongs = sel === 'all' || e.data.projectId === sel;
      if (belongs && sel !== 'all') refreshCountsRef.current();
      setTasks((prev) => {
        const idx = prev.findIndex((t) => t.id === e.data.id);
        if (idx >= 0) {
          if (!belongs) return prev.filter((t) => t.id !== e.data.id);
          const updated = [...prev];
          updated[idx] = e.data;
          return updated;
        }
        return belongs ? [...prev, e.data] : prev;
      });
    });

    const unsubProject = subscribe('tracker:project_updated', (event: WsEvent) => {
      const e = event as TrackerProjectUpdatedEvent;
      setProjects((prev) => {
        const idx = prev.findIndex((p) => p.id === e.data.id);
        if (idx >= 0) {
          const updated = [...prev];
          updated[idx] = e.data;
          return updated;
        }
        return [...prev, e.data];
      });
    });

    const unsubDeleted = subscribe('tracker:row_deleted', (event: WsEvent) => {
      const { id } = (event as TrackerRowDeletedEvent).data;
      setProjects((prev) => prev.filter((p) => p.id !== id));
      setTasks((prev) => prev.filter((t) => t.id !== id && t.projectId !== id));
      setSelectedProjectId((sel) => (sel === id ? 'all' : sel));
      refreshCountsRef.current();
    });

    // A helper made while the page is open joins the list; only the agents are read again, so paged tasks stay.
    const unsubAgentCreated = subscribe('agent:created', () => {
      void api.getAgents().then((r) => { if (r.ok) setAgents(r.data); });
    });

    // Track agent working status in real-time so task card animations
    // reflect whether the assigned agent is ACTUALLY working right now.
    const unsubAgentStatus = subscribe('agent:status', (event: WsEvent) => {
      const e = event as { agentId: string; status: string };
      setAgents((prev) => prev.map(a =>
        a.id === e.agentId ? { ...a, status: e.status as AgentDetail['status'] } : a
      ));
    });

    return () => {
      unsubTask();
      unsubProject();
      unsubDeleted();
      unsubAgentCreated();
      unsubAgentStatus();
    };
  }, [subscribe]);

  const move = cardMover(tasks, setTasks, toast.error, (taskId) => {
    setOpenTaskId(taskId);
    // The field is there once the card has opened.
    setTimeout(() => document.querySelector<HTMLElement>('.card--open input')?.focus());
  });
  // A card that leaves the board on its drop is gone before the browser can say that the drag ended.
  const drop = (taskId: string, column: KanbanColumnKey) => { setDragging(false); void move(taskId, column); };

  const deleteProject = async () => {
    if (!askDelete) return;
    const { id, force } = askDelete;
    const res = await api.deleteProject(id, force);
    // The answer may come after another project was chosen: it speaks of the one that was asked about.
    const chosen = selectedProjectIdRef.current === id;
    // Tasks being worked on: the server names them and he may go on.
    if (!res.ok && res.status === 409 && !force) {
      if (chosen) setAskDelete({ id, ask: res.error, force: true });
      return;
    }
    setAskDelete((q) => (q?.id === id ? null : q));
    if (!res.ok) return toast.error(res.error || 'The project could not be deleted.');
    if (!chosen) return;
    setSelectedProjectId('all');
    loadData();
  };

  const openTask = tasks.find((t) => t.id === openTaskId);

  // The picker lists every project that has not ended; one that ends while it is chosen keeps its name.
  const liveProjects = projects.filter((p) => !ENDED.includes(p.status));

  if (loading) return <><PanelHead title="Tracker" /><Loading /></>;

  const project = projects.find((p) => p.id === selectedProjectId);
  const progress = projectCounts && doneOfTotal(projectCounts);
  const finishedCount = tasks.filter(isFinished).length;
  const pick = (id: string) => { setSelectedProjectId(id); setAskDelete(null); };

  return (
    <>
      <PanelHead title="Tracker" meta={
        <span className="flex items-center gap-3">
          <Menu kind="word" label="Project" items={[
            { label: 'All projects', on: !project, onPick: () => pick('all') },
            ...liveProjects.map((p) => ({ label: p.title, on: p.id === selectedProjectId, onPick: () => pick(p.id) })),
            { label: 'New project', line: true, onPick: () => setShowCreateProject(true) },
            ...(project ? [
              { label: 'Close this project', onPick: () => setCloseProjectModalOpen(true) },
              { label: 'Delete this project', danger: true, onPick: () => setAskDelete({ id: project.id, ask: 'Delete this project and all its tasks?', force: false }) },
            ] : []),
          ]}>
            <span className="truncate py-1 max-w-[42vw] md:max-w-[260px]">{project?.title ?? 'All projects'}</span><Icon name="down" small />
          </Menu>
          {progress && <span className="whitespace-nowrap">{progress.done} of {progress.total} done</span>}
        </span>
      }>
        {dragging ? (showFinished ? LIVE_COLUMNS : FINISHED_COLUMNS).map((column) => (
          <DropPlace key={column} column={column} className="kdrop t-label" onDrop={drop}>{COLUMN_WORDS[column]}</DropPlace>
        )) : (
          <Button kind="word" onClick={() => { setShowFinished(!showFinished); setOpenTaskId(null); }}>
            {showFinished ? <><Icon name="back" small /> Board</> : <><Icon name="check" small /> Finished {finishedCount}{closedHasOlder && '+'}</>}
          </Button>
        )}
        <Button kind="main" onClick={() => setShowCreateTask(true)}><Icon name="plus" small /> New task</Button>
      </PanelHead>
      {loadError && <div className="mb-4"><LoadFailed what="the tasks" error={loadError} onRetry={loadData} /></div>}
      {!loadError && !tasks.some((t) => isFinished(t) === showFinished) && <div className="empty mb-4">{showFinished ? 'Nothing finished yet.' : 'No open tasks.'}</div>}
      {askDelete && (
        <div className="mb-6">
          <Question ask={askDelete.ask} yes="Yes, delete" onYes={deleteProject} onCancel={() => setAskDelete(null)} />
        </div>
      )}

      <Yours />
      <KanbanBoard
        columns={showFinished ? FINISHED_COLUMNS : LIVE_COLUMNS}
        tasks={tasks}
        agents={agents}
        openTaskId={openTaskId}
        onToggle={(id) => { setOpenTaskId(id === openTaskId ? null : id); setShowDetails(false); }}
        onDetails={() => setShowDetails(true)}
        onChanged={loadData}
        onMove={drop}
        onDrag={setDragging}
        onShowOlder={showFinished && closedHasOlder ? showOlderFinished : undefined}
      />

      {openTask && showDetails && (
        <TaskDetailPanel task={openTask} agents={agents} allTasks={tasks} onClose={() => setShowDetails(false)} onUpdate={loadData} />
      )}

      {/* Create Project Modal */}
      {showCreateProject && (
        <CreateProjectModal
          onClose={() => setShowCreateProject(false)}
          onCreate={loadData}
          agents={agents}
        />
      )}

      {/* Create Task Modal */}
      {showCreateTask && (
        <CreateTaskModal
          onClose={() => setShowCreateTask(false)}
          onCreate={loadData}
          agents={agents}
          projects={liveProjects}
        />
      )}

      {/* Close Project Modal */}
      {closeProjectModalOpen && selectedProjectId !== 'all' && (
        <CloseProjectModal
          projectId={selectedProjectId}
          projectTitle={project?.title ?? 'this project'}
          openTasks={tasks.filter((t) => !isFinished(t)).map((t) => t.title)}
          onClose={() => setCloseProjectModalOpen(false)}
          onClosed={() => {
            setCloseProjectModalOpen(false);
            loadData();
          }}
        />
      )}
    </>
  );
};
