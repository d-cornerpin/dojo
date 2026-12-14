// The Access panel's own routes: the catalog it draws from (tool groups, presets, channel-group coupling)
// and the preview of one action.

import { Hono } from 'hono';
import { z } from 'zod';
import { TOOL_CATEGORIES } from '../../tools/categories.js';
import { ACCESS_PRESETS, channelToolGroupMap } from '../../agent/access/presets.js';
import { listTechniques } from '../../techniques/store.js';
import { firstRefusal } from '../../agent/tools/call-checks.js';
import { holdKindFor } from '../../agent/destructive-gate.js';
import { isPrimaryAgent } from '../../config/platform.js';
import { getDb } from '../../db/connection.js';

export const accessRouter = new Hono();

accessRouter.get('/catalog', (c) => {
  return c.json({
    ok: true,
    data: {
      // `tools` is a count only; the panel shows the number beside each group name.
      categories: TOOL_CATEGORIES.map((cat) => ({ label: cat.label, tools: cat.tools.length })),
      presets: ACCESS_PRESETS.map((p) => ({
        id: p.id, label: p.label, description: p.description, grants: p.grants,
      })),
      channelGroups: channelToolGroupMap(),
      // Techniques ride this route so the grant and equip controls are drawn from one list.
      techniques: listTechniques({ state: 'published' }).map((t) => ({ id: t.id, name: t.name })),
    },
  });
});

const TryBody = z.object({ action: z.enum(['read', 'write', 'run', 'web']), target: z.string().min(1) });

// What the engine would do with one action of this agent, by its SAVED settings. It only asks: nothing runs, is audited or is held.
accessRouter.post('/try/:agentId', async (c) => {
  const agentId = c.req.param('agentId');
  if (isPrimaryAgent(agentId)) return c.json({ ok: false, error: 'the main agent is not limited' }, 400);
  if (!getDb().prepare('SELECT 1 FROM agents WHERE id = ?').get(agentId)) return c.json({ ok: false, error: 'no such agent' }, 404);
  const body = TryBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ ok: false, error: 'action must be read, write, run or web, with a target' }, 400);
  const { action, target } = body.data;
  const [name, args]: [string, Record<string, unknown>] = action === 'read' ? ['file_read', { path: target }]
    : action === 'write' ? ['file_write', { path: target, content: '' }]
    : action === 'run' ? ['shell', { script: target }]
    : ['web_fetch', { url: /^[a-z][a-z0-9+.-]*:\/\//i.test(target) ? target : `https://${target}` }];
  const { refusal } = await firstRefusal(agentId, name, args);
  if (refusal) return c.json({ ok: true, data: { outcome: 'refused', reason: refusal.audit?.reason ?? refusal.content } });
  const held = (await holdKindFor(agentId, name, args)) !== null;
  return c.json({ ok: true, data: { outcome: held ? 'held' : 'runs', reason: held ? 'would wait for approval before it runs' : null } });
});
