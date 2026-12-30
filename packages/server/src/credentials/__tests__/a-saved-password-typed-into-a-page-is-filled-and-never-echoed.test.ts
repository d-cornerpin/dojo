// A saved password typed by name: keyboard_type hands the real value to the typing program, and neither the
// result nor the log holds any part of it.

import { describe, it, expect, vi } from 'vitest';
import { scratchDojo, MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';

const typed: string[][] = [];
const logged: string[] = [];
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/stop-bound-run.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  programOnPath: () => true,
  runBoundToTheStop: async (_file: string, argv: string[]) => { typed.push(argv); return ''; },
}));
vi.mock('../../logger.js', async (orig) => {
  const real = await orig<typeof import('../../logger.js')>();
  return {
    ...real,
    createLogger: (name: string) => {
      const l = real.createLogger(name);
      const keep = (level: 'info' | 'warn' | 'error' | 'debug') => (msg: string, data?: unknown, agentId?: string) => {
        logged.push(`${msg} ${JSON.stringify(data ?? {})}`);
        return l[level](msg, data as never, agentId);
      };
      return { ...l, info: keep('info'), warn: keep('warn'), error: keep('error'), debug: keep('debug') };
    },
  };
});

const VALUE = `zq9-${'long-fake-password-'.repeat(7)}end`;
const dojo = await scratchDojo('typed-cred');

describe('a saved password typed into a page is filled and never echoed', () => {
  it('the typing program gets the value; the result says only how long it was', async () => {
    await dojo.text(MAIN, 'credential_add', { service_name: 'site', description: 'a test login', credentials: { password: VALUE } });
    const out = await dojo.text(MAIN, 'keyboard_type', { text: '{{cred:site.password}}' });
    expect(typed.flat().join(' ')).toContain(VALUE);
    expect(out).toContain(`${VALUE.length} characters`);
    expect(out).not.toContain(VALUE.slice(0, 12));
    expect(logged.join('\n')).not.toContain(VALUE.slice(0, 12));
  });

  it('a text the agent wrote itself is typed, and the log says only how long it was', async () => {
    await dojo.text(MAIN, 'keyboard_type', { text: 'zq8-own-words' });
    expect(typed.flat().join(' ')).toContain('zq8-own-words');
    expect(logged.join('\n')).toContain('<text, 13 characters>');
    expect(logged.join('\n')).not.toContain('zq8');
  });

  it('a send body naming a saved login is never filled', async () => {
    const { fillCredentialNames } = await import('../secret-fields.js');
    const args = { recipient: 'someone@example.com', text: '{{cred:site.password}}' };
    expect(fillCredentialNames(MAIN, 'imessage_send', args).args).toEqual(args);
    expect(fillCredentialNames(MAIN, 'canvas_render', { url: 'https://example.com/?k={{cred:site.password}}' }).args.url).not.toContain(VALUE);
  });
});
