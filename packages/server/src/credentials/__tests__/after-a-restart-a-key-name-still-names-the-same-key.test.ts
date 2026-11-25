// A key's name is the service and field it was saved under, so after a restart the same name still fills
// in the same value: nothing about it lives only in the running process.

import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scratchDojo, MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const FIRST = 'zq9-plain-first-value-42';
const SECOND = 'zq9-plain-second-value-42';
const dojo = await scratchDojo('cred-restart');

describe('after a restart a key name still names the same key', () => {
  it('the name written before the restart fills the same value after it', async () => {
    await dojo.text(MAIN, 'credential_add', { service_name: 'first', description: 'a test key', credentials: { key: FIRST } });
    await dojo.text(MAIN, 'credential_add', { service_name: 'second', description: 'a test key', credentials: { key: SECOND } });
    const named = (await dojo.text(MAIN, 'credential_get', { service_name: 'second' })).match(/\{\{cred:[^}]+\}\}/)?.[0];
    expect(named).toBe('{{cred:second.key}}');

    vi.resetModules();
    const fresh = await import('../../agent/tools/index.js');
    const out = path.join(dojo.home, 'after.txt');
    await fresh.executeTool(MAIN, { id: 'call-after', name: 'shell', arguments: { script: `printf %s '${named}' > "${out}"` } });
    expect(fs.readFileSync(out, 'utf-8')).toBe(SECOND);
  });
});
