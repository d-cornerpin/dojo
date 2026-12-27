// A named tunnel with its token already saved: turning it on sends the typed address, and never an empty one.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const server = vi.hoisted(() => ({ mode: 'named', url: null as string | null, sent: [] as Array<[string, unknown]> }));

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    request: vi.fn(async (path: string, init?: { body?: string }) => {
      if (path !== '/system/tunnel') {
        server.sent.push([path, init?.body ? JSON.parse(init.body) : null]);
        return { ok: true, data: {} };
      }
      return { ok: true, data: {
        enabled: false, mode: server.mode, status: 'disabled', url: server.url,
        error: null, startedAt: null, cloudflaredInstalled: true,
      } };
    }),
  });
});

import { RemoteAccessSettings } from '../components/settings/RemoteAccessSettings';

const turnOn = async (): Promise<void> => {
  fireEvent.click(screen.getByRole('switch', { name: 'Remote access' }));
  await waitFor(() => expect(server.sent.map(([path]) => path)).toContain('/system/tunnel/enable'));
};

beforeEach(() => { server.sent = []; });

describe('turning a named tunnel on without typing a token', () => {
  it('saves the address he typed first', async () => {
    server.mode = 'named';
    server.url = 'https://old.example.com';
    render(<RemoteAccessSettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remote access' }));
    fireEvent.change(await screen.findByDisplayValue('https://old.example.com'), { target: { value: 'https://new.example.com' } });
    await turnOn();
    expect(server.sent).toEqual([
      ['/system/tunnel/named-url', { url: 'https://new.example.com' }],
      ['/system/tunnel/enable', { mode: 'named' }],
    ]);
  });

  it('leaves the stored address alone when the field is empty', async () => {
    server.mode = 'quick';
    server.url = null;
    render(<RemoteAccessSettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remote access' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Named' }));
    await turnOn();
    expect(server.sent).toEqual([['/system/tunnel/enable', { mode: 'named' }]]);
  });
});
