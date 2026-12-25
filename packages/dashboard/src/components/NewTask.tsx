import { useState } from 'react';
import type { Project, AgentDetail } from '@dojo/shared';
import * as api from '../lib/api';
import { TaskScheduleForm, DEFAULT_SCHEDULE, scheduleBody, type ScheduleConfig } from './TaskScheduleForm';
import { STARTER_ROUTINES, starterSchedule } from './StarterRoutines';
import { useActiveAgent } from './ActiveAgentProvider';
import { Button, Dialog, Field, Note, Select } from './ui';

/** Who a new task goes to. Nothing picked is the main agent, so that is the name shown. */
export const AssigneeSelect = ({ agents, value, onChange, label, className }: {
  agents: AgentDetail[]; value: string; onChange: (id: string) => void; label: string; className?: string;
}) => {
  const { primaryId, primaryName } = useActiveAgent();
  const listed = agents.filter(a => a.status !== 'terminated' && a.agentType !== 'archived');
  const main = listed.find(a => a.id === primaryId);
  return (
    <Select value={value || (main?.id ?? '')} onChange={(e) => onChange(e.target.value)} aria-label={label} className={className}>
      {!main && <option value="">{primaryName || 'Main agent'}</option>}
      {listed.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
    </Select>
  );
};

export const CreateTaskModal = ({
  onClose,
  onCreate,
  agents,
  projects,
}: {
  onClose: () => void;
  onCreate: () => void;
  agents: AgentDetail[];
  projects: Project[];
}) => {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState('normal');
  const [assignedTo, setAssignedTo] = useState('');
  const [projectId, setProjectId] = useState('');
  const [schedule, setSchedule] = useState<ScheduleConfig>(DEFAULT_SCHEDULE);
  const [starterNo, setStarterNo] = useState(0);
  const [scheduling, setScheduling] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCreate = async () => {
    if (!title.trim()) return;
    if (scheduling && !schedule.scheduledStart) return setError('Pick when it starts, or switch scheduling off.');
    setSaving(true);
    setError(null);

    const taskData: Record<string, unknown> = {
      title: title.trim(),
      description: description.trim() || undefined,
      priority,
      assignedTo: assignedTo || undefined,
      projectId: projectId || undefined,
    };

    // Add schedule data if enabled. Half a repeat rule is sent as it is, for the server to refuse.
    if (schedule.scheduledStart) taskData.scheduled_start = schedule.scheduledStart;
    if (schedule.repeatUnit) Object.assign(taskData, scheduleBody(schedule));

    const result = await api.createTask(taskData as unknown as Parameters<typeof api.createTask>[0]);
    if (result.ok) {
      onCreate();
      onClose();
    } else {
      setError(result.error);
    }
    setSaving(false);
  };

  return (
    <Dialog title="New task" size="wide" locked={saving} onClose={onClose}>
        {error && <Note kind="error" className="mb-4">{error}</Note>}

        <div className="space-y-4">
          <div>
            <label className="t-field block mb-1.5">Start from</label>
            <div className="flex flex-wrap gap-1.5">
              {STARTER_ROUTINES.filter((s) => s.schedule).map((s) => (
                <Button small key={s.label} onClick={() => {
                    setTitle(s.title);
                    setDescription(s.description);
                    setSchedule(starterSchedule(s));
                    setStarterNo((n) => n + 1);
                  }}>
                  {s.label}
                </Button>
              ))}
            </div>
          </div>

          <Field label="Title">
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Task title" aria-label="Title"
            autoFocus />
          </Field>

          <Field label="Description">
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What needs to be done..." aria-label="Description"
            rows={3} />
          </Field>

          <div className="flex gap-3">
            <Field label="Priority" className="flex-1">
              <Select value={priority} onChange={(e) => setPriority(e.target.value)} aria-label="Priority">
                <option value="high">High</option>
                <option value="normal">Normal</option>
                <option value="low">Low</option>
              </Select>
            </Field>
            <Field label="Assign to" className="flex-1">
              <AssigneeSelect agents={agents} value={assignedTo} onChange={setAssignedTo} label="Assign to" />
            </Field>
          </div>

          {projects.length > 0 && (
            <Field label="Project">
              <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Project">
                <option value="">No project</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
              </Select>
            </Field>
          )}

          {/* The key remounts the form on a starter pick so its switches re-read the value. */}
          <TaskScheduleForm key={starterNo} value={schedule} onChange={setSchedule} onEnabled={setScheduling} />
        </div>

        <div className="flex gap-3 justify-end mt-6">
          <Button kind="word" onClick={onClose}>Cancel</Button>
          <Button kind="main" busy={saving} onClick={handleCreate} disabled={saving || !title.trim()}>Create task</Button>
        </div>
    </Dialog>
  );
};
