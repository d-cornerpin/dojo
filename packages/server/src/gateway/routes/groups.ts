// ════════════════════════════════════════
// Agent Groups API Routes
// ════════════════════════════════════════

import { Hono } from 'hono';
import { z } from 'zod';
import { createGroup, getGroups, getGroupDetail, updateGroup, findOtherGroupByName, deleteGroup, assignAgentToGroup } from '../../agent/groups.js';
import { SYSTEM_GROUP_ID, SYSTEM_GROUP_NAME } from '../../agent/system-group.js';

export const groupsRouter = new Hono();

/** Why a squad may not take this name, or null; `ownId` is the squad being renamed. */
function nameRefusal(name: string, ownId?: string): { error: string; status: 400 | 409 } | null {
  if (name === '') return { error: 'A squad needs a name.', status: 400 };
  return findOtherGroupByName(name, ownId) ? { error: 'Another squad already has that name.', status: 409 } : null;
}

// POST / (create a group)
groupsRouter.post('/', async (c) => {
  const body = z.object({
    name: z.string().trim(),
    description: z.string().optional(),
    color: z.string().optional(),
  }).parse(await c.req.json());

  const refused = nameRefusal(body.name);
  if (refused) return c.json({ ok: false, error: refused.error }, refused.status);
  const group = createGroup(body.name, body.description ?? null, 'dashboard', body.color);
  return c.json({ ok: true, data: group }, 201);
});

// GET / (list all groups)
groupsRouter.get('/', (c) => {
  return c.json({ ok: true, data: getGroups() });
});

// PUT /:id (update group)
groupsRouter.put('/:id', async (c) => {
  const id = c.req.param('id');
  const body = z.object({
    name: z.string().trim().optional(),
    description: z.string().optional(),
    color: z.string().optional(),
    dreamerIgnore: z.boolean().optional(),
  }).parse(await c.req.json());

  const refused = body.name === undefined ? null : nameRefusal(body.name, id);
  if (refused) return c.json({ ok: false, error: refused.error }, refused.status);

  const updated = updateGroup(id, body);
  if (!updated) return c.json({ ok: false, error: 'Squad not found' }, 404);
  return c.json({ ok: true, data: getGroupDetail(id) });
});

// DELETE /:id (delete group)
groupsRouter.delete('/:id', (c) => {
  const id = c.req.param('id');
  if (id === SYSTEM_GROUP_ID) return c.json({ ok: false, error: `The ${SYSTEM_GROUP_NAME} squad cannot be deleted` }, 403);
  const deleted = deleteGroup(id);
  if (!deleted) return c.json({ ok: false, error: 'Squad not found' }, 404);
  return c.json({ ok: true, data: { deleted: id } });
});

// PUT /agents/:agentId/group (assign agent to group)
groupsRouter.put('/agents/:agentId/group', async (c) => {
  const agentId = c.req.param('agentId');
  const body = z.object({
    group_id: z.string().nullable(),
  }).parse(await c.req.json());

  const result = assignAgentToGroup(agentId, body.group_id);
  if (!result.ok) return c.json({ ok: false, error: result.error }, 403);
  return c.json({ ok: true, data: { agentId, groupId: body.group_id } });
});
