import { useEffect } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import type { Task } from '@dojo/shared';
import * as api from '../lib/api';
import { useTechniqueSession } from '../components/TechniqueSessionProvider';
import { useRightDock } from '../components/RightDockProvider';
import { TechniqueMatDock } from '../components/TechniqueMatDock';

// The finished task's record the Trainer starts from: its title, then its goal and result when present.
function finishedTaskRecord(t: Task): string {
  const cut = (s: string) => s.slice(0, 2000);
  return [`task ${t.id}: "${cut(t.title)}"`, t.goal && `Goal: ${cut(t.goal)}`, t.result && `Result: ${cut(t.result)}`].filter(Boolean).join('\n');
}

// New/edit technique controller: chat is the surface; mount starts the session + dock, unmount ends both.
// `?task=<id>` starts a new session from that task's record when the task is finished.
export function TechniqueSessionRoute() {
  const { id } = useParams<{ id?: string }>();
  const task = useSearchParams()[0].get('task');
  const { start, end } = useTechniqueSession();
  const { open, close } = useRightDock();

  useEffect(() => {
    let cancelled = false;
    if (!task) start(id ? 'edit' : 'new', id);
    else void api.getTrackerTask(task).then((r) => {
      if (!cancelled) start('new', undefined, r.ok && r.data?.status === 'complete' ? finishedTaskRecord(r.data) : undefined);
    });
    open({ kind: 'panel', title: 'Technique Mat', content: <TechniqueMatDock /> });
    return () => {
      cancelled = true;
      end();
      close();
    };
    // Re-run only when the technique identity or the task it starts from changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, task]);

  return null;
}
