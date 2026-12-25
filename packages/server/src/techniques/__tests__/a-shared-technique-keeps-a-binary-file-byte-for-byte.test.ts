// A file in a shared technique that is not UTF-8 text travels byte for byte, whatever its extension.

import { describe, it, expect, vi } from 'vitest';
import unzipper from 'unzipper';
import fs from 'node:fs';
import path from 'node:path';
import { scratchDojo } from '../../agent/tools/__tests__/scratch-dojo.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));

await scratchDojo('share-binary');

describe('a shared technique keeps a binary file whole', () => {
  it('a photo with an extension the list does not know comes out unchanged', async () => {
    const { createTechnique } = await import('../store.js');
    const { exportTechnique } = await import('../share-export.js');
    const bytes = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0xff, 0xd8, 0x80, 0xfe]);
    const t = createTechnique({ name: 'photo-kit', displayName: 'Photo kit', description: 'd', instructions: '# T\nbody', validateReferences: false } as never);
    fs.writeFileSync(path.join(t.directoryPath, 'shot.heic'), bytes);

    const chunks: Buffer[] = [];
    for await (const c of (await exportTechnique(t.id)).stream) chunks.push(Buffer.from(c));
    const zip = await unzipper.Open.buffer(Buffer.concat(chunks));
    const entry = zip.files.find((f) => f.path.endsWith('shot.heic'))!;
    expect((await entry.buffer()).equals(bytes)).toBe(true);
  });
});
