// Run history for a task, with each run's model cost.

import { Hono } from 'hono';
import { listOccurrenceRuns } from '../../work/occurrence-runs.js';

export const taskRunsRouter = new Hono();

taskRunsRouter.get('/tasks/:taskId/runs', (c) => {
  return c.json({ ok: true, data: listOccurrenceRuns(c.req.param('taskId')) });
});
