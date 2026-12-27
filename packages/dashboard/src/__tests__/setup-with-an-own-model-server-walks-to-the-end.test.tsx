// Someone whose only service is a model server of his own: Setup never says that he has no model, a reload keeps
// the step, and he comes to the end.
import { it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import { useEffect, type ReactElement } from 'react';

const box = vi.hoisted(() => ({ providers: [] as unknown[], models: [] as unknown[] }));
const request = vi.hoisted(() => vi.fn(async (_path: string) => ({ ok: true, data: {} })));
vi.mock('../lib/door', async () => ({ ...(await vi.importActual<Record<string, unknown>>('../lib/door')), request }));
vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const ok = (data: unknown) => async () => ({ ok: true, data });
  return {
    ...actual, request, getHealth: ok({ db: 'ok' }), getSetting: ok({ value: null }), setSetting: ok({}),
    getIdentity: ok({ content: '' }), updateIdentity: ok({}), generateIdentity: ok({}),
    getDreamingConfig: ok({ modelId: null, dreamTime: '03:00' }), updateDreamingConfig: ok({}), getSearchConfig: ok({ hasKey: false }),
    getProviders: async () => ({ ok: true, data: box.providers }), getModels: async () => ({ ok: true, data: box.models }),
    createProvider: async (p: object) => { box.providers = [{ ...p, isValidated: true }]; return { ok: true, data: p }; },
    validateProvider: ok({ valid: true }), enableModels: ok({}), disableModels: ok({}),
    browseProviderModels: ok([{ apiModelId: 'mine', name: 'Mine', contextWindow: null, inputCostPerM: 0, outputCostPerM: 0 }]),
    addProviderModel: async () => {
      box.models = [{ id: 'mine', providerId: 'home', name: 'Mine', apiModelId: 'mine', isEnabled: true }];
      return { ok: true, data: { id: 'mine' } };
    },
  };
});
vi.mock('../hooks/useWebSocket', () => ({
  useWebSocket: () => ({ subscribe: () => () => {} }), WebSocketProvider: ({ children }: { children: ReactElement }) => children,
}));
vi.mock('../components/orb/DojoOrb', () => ({ DojoOrb: () => null }));
vi.mock('../components/SetupDeps', () => ({
  SetupDeps: ({ onReady }: { onReady?: (r: boolean) => void }) => { useEffect(() => onReady?.(true), [onReady]); return null; },
  SetupPermissions: () => null,
}));
vi.mock('../components/VoiceSetupStep', () => ({ VoiceSetupStep: () => null }));

import { Setup } from '../pages/Setup';

let address = '';
let browser: NavigateFunction;
const Address = () => { browser = useNavigate(); const l = useLocation(); address = l.pathname + l.search; return null; };
const open = (at: string) => render(<MemoryRouter initialEntries={[at]}><Setup /><Address /></MemoryRouter>);
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const title = (name: string) => screen.findByRole('heading', { level: 1, name });
const next = async (to: string) => {
  await waitFor(() => expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(false));
  press('Next');
  await title(to);
};
const type = (label: string, value: string) => fireEvent.change(screen.getAllByLabelText(label).at(-1)!, { target: { value } });

it('walks to the end, over a reload, without being told he has no model', async () => {
  const first = open('/setup');
  press('Begin');
  await next('macOS Permissions');
  await next('AI Providers');
  type('Type', 'manual');
  type('Base URL', 'http://localhost:8000/v1');
  await next('Models');

  await screen.findByText('Search for the models you want.');
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'mine' } });
  press('Search');
  fireEvent.click(await screen.findByRole('button', { name: 'Add & enable' }));
  await screen.findByText('1 model added and enabled.');
  expect(screen.queryByText(/No models match/)).toBeNull();

  await next('Your Profile');
  first.unmount();
  open(address);
  await title('Your Profile');
  type('Your name', 'Alex Example');
  type('About you', 'Short answers, please.');
  await next('Main Agent');
  type('Agent name', 'Scout');
  await next('Project Manager');
  type('Name', 'Tracker');
  await next('Technique Trainer');
  type('Name', 'Coach');
  for (const to of ['Dreamer', 'iMessage', 'Web Search', 'Google Workspace', 'Voice Mode', "You're all set"]) await next(to);
});

it.each([['0', 1], ['99', 15], ['abc', 1]])('step %s in the address is step %i', async (step, shown) => {
  open(`/setup?step=${step}`);
  expect(await screen.findByText(`Step ${shown} of 15`)).toBeTruthy();
});

it("the browser's Back closes the question of the page it leaves", async () => {
  box.providers = []; box.models = [];
  open('/setup');
  press('Begin');
  await next('macOS Permissions');
  await next('AI Providers');
  press('Next');
  await screen.findByText(/Your agents need a model/);
  act(() => browser(-1));
  const heading = await title('macOS Permissions');
  expect(screen.queryByText(/Your agents need a model/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Next' })).toBeTruthy();
  expect(document.activeElement).toBe(heading);
});

it("the browser's Forward leaves the import", async () => {
  open('/setup');
  press('Begin');
  await title('Equip the Dojo');
  act(() => browser(-1));
  fireEvent.click(await screen.findByRole('button', { name: 'Import your Dojo' }));
  await title('Import a Dojo');
  act(() => browser(1));
  await title('Equip the Dojo');
  expect(screen.getByRole('button', { name: 'Next' })).toBeTruthy();
});
