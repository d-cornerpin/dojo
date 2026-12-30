// A saved password typed by name: mac_control hands the real value to the Mac helper, and neither the
// result nor the log holds any part of it.

import { describe, it, expect, vi } from 'vitest';
import { MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';
import { macWindow } from '../../agent/tools/__tests__/mac-window.js';

const logged: string[] = [];
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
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
const dojo = await macWindow('typed-cred');

describe('a saved password typed into a page is filled and never echoed', () => {
  it('the typing program gets the value; the result says only how long it was', async () => {
    await dojo.text(MAIN, 'credential_add', { service_name: 'site', description: 'a test login', credentials: { password: VALUE } });
    const out = await dojo.text(MAIN, 'mac_control', { action: 'type', text: '{{cred:site.password}}' });
    expect(dojo.asks().at(-1)).toMatchObject({ op: 'input', text: VALUE });
    expect(out).toContain(`${VALUE.length} characters`);
    expect(out).not.toContain(VALUE.slice(0, 12));
    expect(logged.join('\n')).not.toContain(VALUE.slice(0, 12));
  });

  it('a text the agent wrote itself, typed or in a form, is in the window, and the log says only how long it was', async () => {
    const own = async (action: string, args: object) => { logged.length = 0; await dojo.mac(action, args); return logged.join('\n'); };
    const lines = [
      await own('type', { ref: await dojo.find('Password'), text: 'zq8-own-words' }),
      await own('type', { text: 'zq8-own-words' }),
    ];
    const view = await dojo.mac('state');
    lines.push(await own('fill', { fields: [{ ref: dojo.ref(view, 'Password'), text: 'zq8-form-words' }, { ref: dojo.ref(view, 'Street'), text: 'Elm Street' }] }));
    const sent = JSON.stringify(dojo.asks());
    for (const text of ['zq8-own-words', 'zq8-form-words', 'Elm Street']) expect(sent).toContain(text);
    expect(lines.map((l) => l.match(/<text, \d+ characters>/g))).toEqual([['<text, 13 characters>'], ['<text, 13 characters>'], ['<text, 14 characters>', '<text, 10 characters>']]);
    expect(lines.join('\n')).not.toMatch(/zq8|Elm/);
  });

  it('a send body naming a saved login is never filled', async () => {
    const { fillCredentialNames } = await import('../secret-fields.js');
    const args = { recipient: 'someone@example.com', text: '{{cred:site.password}}' };
    expect(fillCredentialNames(MAIN, 'imessage_send', args).args).toEqual(args);
    expect(fillCredentialNames(MAIN, 'canvas_render', { url: 'https://example.com/?k={{cred:site.password}}' }).args.url).not.toContain(VALUE);
  });
});
