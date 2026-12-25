// The site of a saved login is a public address: later replies keep it, while the login's other fields stay hidden.
import { describe, it, expect, vi } from 'vitest';
import { scratchDojo, MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const dojo = await scratchDojo('cred-public-site');
const { fillCredentialNames, noteDeclaredSecretsFromToolCalls, redactAssistantBlocksForPersist } = await import('../secret-fields.js');
const reply = (text: string): string => (redactAssistantBlocksForPersist(MAIN, [{ type: 'text', text }])[0] as unknown as { text: string }).text;

describe('the site of a saved login', () => {
  it('stays in a reply after the login is saved and after its name is filled in a call', async () => {
    const call = { service_name: 'shop', credentials: { password: 'zq9-secret-value', site: 'shop.example.com' } };
    noteDeclaredSecretsFromToolCalls(MAIN, [{ name: 'credential_add', arguments: call }]);
    await dojo.text(MAIN, 'credential_add', call);
    const filled = fillCredentialNames(MAIN, 'shell', { script: 'open {{cred:shop.site}}' });
    expect(filled.args.script).toBe('open shop.example.com');
    expect(reply('See https://shop.example.com, not zq9-secret-value')).toBe('See https://shop.example.com, not <redacted-credential>');
  });
});
