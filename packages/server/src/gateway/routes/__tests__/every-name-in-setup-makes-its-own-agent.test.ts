// @vitest-environment happy-dom
// Setup's own pages against the real routes: whatever the three agents are called, each one is an agent of its
// own, and the main agent's command runs.
import { createElement, type ComponentType } from 'react';
import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Database from 'better-sqlite3';
import { Hono } from 'hono';

const mockDb = vi.hoisted(() => ({ current: null as Database.Database | null }));
vi.mock('../../../db/connection.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getDb: () => mockDb.current! }));
vi.mock('../../ws.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), broadcast: () => {} }));
vi.mock('../../../../../dashboard/src/hooks/useToast', () => ({ useToast: () => ({ error: (m: string) => { throw new Error(m); } }) }));

import { runMigrations } from '../../../db/migrations.js';
import { clearPlatformConfigCache, getPrimaryAgentId, setPlatformConfig } from '../../../config/platform.js';
import { executeTool, toolResultOf } from '../../../agent/tools/index.js';
import { ensurePMAgentRunning } from '../../../tracker/pm-agent.js';
import { ensureTrainerAgentRunning } from '../../../techniques/trainer-agent.js';
import { ensureHealerAgentRunning } from '../../../healer/healer-agent.js';
import { configRouter } from '../config.js';
import { setupDepsRouter } from '../setup-deps.js';
import { agentsRouter } from '../agents.js';
import { PMAgentStep, PrimaryAgentStep, TrainerAgentStep } from '../../../../../dashboard/src/pages/Setup';

const api = new Hono().route('/api/config', configRouter).route('/api/setup', setupDepsRouter).route('/api/agents', agentsRouter);

/** Types the name on one page of Setup and submits it, as Next does. */
const fill = async (Step: ComponentType<{ onSaved: () => void; onReady: (r: boolean) => void }>, label: string, name: string) => {
  const saved = vi.fn(), ready = vi.fn();
  render(createElement(Step, { onSaved: saved, onReady: ready }));
  fireEvent.change(await screen.findByLabelText(label), { target: { value: name } });
  await waitFor(() => expect(ready).toHaveBeenLastCalledWith(true));
  fireEvent.submit(document.querySelector('form')!);
  await waitFor(() => expect(saved).toHaveBeenCalled());
  cleanup();
};

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare('DELETE FROM agents').run();
  clearPlatformConfigCache();
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => api.request(path, init));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); mockDb.current?.close(); clearPlatformConfigCache(); });

it.each([
  ['さくら', 'はなこ', 'ひろし'],
  ['Scout', 'Scout', 'Coach'],
  ['Healer', 'Tracker', 'Coach'],
])('%s, %s and %s', async (main, pm, trainer) => {
  await fill(PrimaryAgentStep as never, 'Agent name', main);
  await fill(PMAgentStep as never, 'Name', pm);
  await fill(TrainerAgentStep as never, 'Name', trainer);
  setPlatformConfig('setup_completed', 'true');
  clearPlatformConfigCache();
  ensurePMAgentRunning();
  ensureTrainerAgentRunning();
  ensureHealerAgentRunning();

  const ran = await executeTool(getPrimaryAgentId(), { id: 'c1', name: 'exec', arguments: { argv: ['echo', 'it ran'] } });
  expect(toolResultOf(ran).content).toContain('it ran');
  const names = (mockDb.current!.prepare('SELECT name FROM agents').all() as Array<{ name: string }>).map((a) => a.name);
  expect(names.sort()).toEqual([main, pm, trainer, 'Healer'].sort());
});
