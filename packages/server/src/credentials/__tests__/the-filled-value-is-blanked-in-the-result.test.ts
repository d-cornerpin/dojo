// A value the Dojo filled into a command is blanked in what the command printed and in the audit row.

import { describe, it, expect, vi } from 'vitest';
import { scratchDojo, MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const VALUE = 'zq9-plain-printed-value-42';
const dojo = await scratchDojo('cred-blanked');

describe('the filled value is blanked in the result', () => {
  it('an echo of the key shows the blank, the rest as printed', async () => {
    await dojo.text(MAIN, 'credential_add', { service_name: 'printer', description: 'a test key', credentials: { token: VALUE } });
    const out = await dojo.text(MAIN, 'shell', { script: "echo 'the key is {{cred:printer.token}}'" });
    expect(out).toContain('the key is <redacted-credential>');
    expect(out).not.toContain(VALUE);
    const { getDb } = await import('../../db/connection.js');
    const audit = JSON.stringify(getDb().prepare('SELECT target, detail FROM audit_log').all());
    expect(audit).not.toContain(VALUE);
  });
});
