// Activity: the owner's list of what the agents brought them, and its two marks. The rule is `services/activity.ts`.
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../server.js';
import { activityItem, activitySummary, listActivity, markAllSeen, markBeforeHim, markGreeted, markOpened } from '../../services/activity.js';
import { returnMac } from '../../agent/browser/handoff.js';
import { doneByOwner } from '../../work/owner-task.js';
import { invalidBody } from './route-failure.js';

export const activityRouter = new Hono<AppEnv>();

const Seq = z.number().int().nonnegative();
const Ids = z.array(z.string().min(1)).max(500);
const SeenSchema = z.union([
  z.object({ ids: Ids }).strict(), z.object({ through: Seq }).strict(), z.object({ onScreen: Ids, live: z.boolean() }).strict(),
]);
const GreetedSchema = z.object({ through: Seq }).strict();
const ListSchema = z.object({
  filter: z.enum(['open', 'all', 'files', 'yours']).default('all'), q: z.string().default(''), before: z.coerce.number().int().positive().nullable().default(null),
});

activityRouter.get('/', (c) => {
  const query = ListSchema.safeParse(c.req.query());
  return query.success ? c.json({ ok: true, data: listActivity(query.data) }) : c.json(invalidBody(query.error), 400);
});

activityRouter.get('/summary', (c) => c.json({ ok: true, data: activitySummary() }));

activityRouter.get('/:id', (c) => {
  const item = activityItem(c.req.param('id'));
  return item ? c.json({ ok: true, data: item }) : c.json({ ok: false, error: 'This message is not in Activity.' }, 404);
});

activityRouter.post('/seen', async (c) => {
  const body = SeenSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json(invalidBody(body.error), 400);
  if ('ids' in body.data) markOpened(body.data.ids);
  else if ('through' in body.data) markAllSeen(body.data.through);
  else markBeforeHim(body.data.onScreen, body.data.live);
  return c.json({ ok: true, data: null });
});

activityRouter.post('/:id/:how{done|return}', async (c) => (await (c.req.param('how') === 'done' ? doneByOwner : returnMac)(c.req.param('id'))
  ? c.json({ ok: true, data: null }) : c.json({ ok: false, error: 'Nothing waits on you at this message any more.' }, 404)));

activityRouter.post('/greeted', async (c) => {
  const body = GreetedSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json(invalidBody(body.error), 400);
  markGreeted(body.data.through);
  return c.json({ ok: true, data: null });
});
