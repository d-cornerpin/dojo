// Run history for a task, with each run's model cost, a page at a time (`before` is the oldest run number
// the caller holds; `hasOlder` says a further page exists).

import { Hono } from 'hono';
import { z } from 'zod';
import { listOccurrenceRuns, RUN_PAGE } from '../../work/occurrence-runs.js';

export const taskRunsRouter = new Hono();

const PageSchema = z.object({ before: z.coerce.number().int().positive().optional() });

taskRunsRouter.get('/tasks/:taskId/runs', (c) => {
  const query = PageSchema.safeParse(c.req.query());
  if (!query.success) return c.json({ ok: false, error: 'before must be a run number' }, 400);
  const runs = listOccurrenceRuns(c.req.param('taskId'), query.data.before, RUN_PAGE + 1);
  return c.json({ ok: true, data: runs.slice(0, RUN_PAGE), hasOlder: runs.length > RUN_PAGE });
});
