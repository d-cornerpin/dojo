// Filling an imported technique's blank saves the value as a saved login and writes the login's name into
// the technique's files, so the technique folder never holds the value.

import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scratchDojo, MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';

const sent = vi.hoisted(() => vi.fn());
vi.mock('../../gateway/ws.js', () => ({ broadcast: sent, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));

const VALUE = 'zq9-plain-imported-value-42';
const dojo = await scratchDojo('placeholder-login');

describe('filling a technique placeholder stores a saved login, not the value', () => {
  it('the file gets the name and the value is in the store', async () => {
    const { createTechnique } = await import('../store.js');
    const { getDb } = await import('../../db/connection.js');
    const t = createTechnique({ name: 'weather-report', displayName: 'Weather report', description: 'd', instructions: '# T\nbody', validateReferences: false } as never);
    getDb().prepare("UPDATE techniques SET state = 'needs_setup' WHERE id = ?").run(t.id);
    fs.writeFileSync(path.join(t.directoryPath, 'run.md'), 'curl -H "key: {{NEEDS_FROM_USER:WEATHER_KEY}}" https://example.com');
    fs.writeFileSync(path.join(t.directoryPath, 'IMPORT_MANIFEST.json'), JSON.stringify({ placeholders: [{ label: 'WEATHER_KEY', hint: 'h', files: ['run.md'] }] }));

    const out = await dojo.text(MAIN, 'technique_set_placeholder', { technique: t.id, label: 'WEATHER_KEY', value: VALUE });
    expect(out).toContain('WEATHER_KEY');
    // An open training mat reloads on this and shows the filled text.
    expect(sent).toHaveBeenLastCalledWith({ type: 'technique:updated', data: { id: t.id, name: t.name, version: t.version } });
    const file = fs.readFileSync(path.join(t.directoryPath, 'run.md'), 'utf-8');
    expect(file).not.toContain(VALUE);
    const name = file.match(/\{\{cred:([^.}]+)\.([^}]+)\}\}/);
    expect(name).not.toBeNull();
    const { getCredentialByService } = await import('../../credentials/store.js');
    expect(getCredentialByService(name![1], null)?.credentials[name![2]]).toBe(VALUE);

    // A corrected value is saved too, and the reply says so.
    const again = await dojo.text(MAIN, 'technique_set_placeholder', { technique: t.id, label: 'WEATHER_KEY', value: `${VALUE}-fixed` });
    expect(again).toContain('the saved login was updated');
    expect(getCredentialByService(name![1], null)?.credentials[name![2]]).toBe(`${VALUE}-fixed`);
  });
});
