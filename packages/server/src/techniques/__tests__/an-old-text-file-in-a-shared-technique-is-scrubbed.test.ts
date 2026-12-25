// A text file that is not UTF-8 is searched for secrets too, and keeps its other bytes, also when the
// blank is filled in on the receiving side.

import { describe, it, expect, vi } from 'vitest';
import unzipper from 'unzipper';
import fs from 'node:fs';
import path from 'node:path';
import { scratchDojo } from '../../agent/tools/__tests__/scratch-dojo.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));
// The setup half runs inside a tool call; here it is called straight, on the real disk.
vi.mock('../../agent/effects/fs.js', async () => ({ ...await import('node:fs') }));

await scratchDojo('share-latin1');

describe('an old text file in a shared technique', () => {
  it('has its password blanked and filled again with every other byte as it was', async () => {
    const { createTechnique } = await import('../store.js');
    const { exportTechnique } = await import('../share-export.js');
    const { applyPlaceholderToTechnique } = await import('../import-setup.js');
    const script = (password: string) => Buffer.from(`# caf\xe9 backup\r\nDB_PASSWORD=${password}\r\n`, 'latin1');
    const t = createTechnique({ name: 'old-kit', displayName: 'Old kit', description: 'd', instructions: '# T\nbody', validateReferences: false } as never);
    fs.writeFileSync(path.join(t.directoryPath, 'run.sh'), script('Zq81mmKt40pLw'));

    const chunks: Buffer[] = [];
    for await (const c of (await exportTechnique(t.id)).stream) chunks.push(Buffer.from(c));
    const zip = await unzipper.Open.buffer(Buffer.concat(chunks));
    const shipped = await zip.files.find((f) => f.path.endsWith('run.sh'))!.buffer();
    expect(shipped.equals(script('{{NEEDS_FROM_USER:DB_PASSWORD}}'))).toBe(true);
    const readme = (await zip.files.find((f) => f.path === 'README.md')!.buffer()).toString('utf-8');
    expect(readme).not.toContain('could not be checked');

    const file = (name: string) => path.join(t.directoryPath, name);
    fs.writeFileSync(file('run.sh'), shipped);
    fs.writeFileSync(file('note.txt'), 'café {{NEEDS_FROM_USER:WORD}}');
    fs.writeFileSync(file('IMPORT_MANIFEST.json'), JSON.stringify({
      placeholders: [{ label: 'DB_PASSWORD', hint: 'h', files: ['run.sh'] }, { label: 'WORD', hint: 'h', files: ['note.txt'] }],
    }));
    expect(applyPlaceholderToTechnique(t.directoryPath, 'DB_PASSWORD', 'n3wPassw0rd')).toBe(1);
    expect(applyPlaceholderToTechnique(t.directoryPath, 'WORD', 'née')).toBe(1);
    expect(fs.readFileSync(file('run.sh')).equals(script('n3wPassw0rd'))).toBe(true);
    expect(fs.readFileSync(file('note.txt')).equals(Buffer.from('café née'))).toBe(true);
  });
});
