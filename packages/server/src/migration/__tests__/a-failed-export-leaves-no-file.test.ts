// An export that fails on its last step removes the unfinished file.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const written: string[] = [];
vi.mock('archiver', async (importOriginal) => {
  const real = (await importOriginal<{ default: typeof import('archiver') }>()).default;
  let zips = 0;
  return {
    default: (...args: Parameters<typeof real>) => {
      const archive = real(...args);
      const pipe = archive.pipe.bind(archive);
      archive.pipe = ((out: fs.WriteStream) => {
        // The second zip of an export is the final file: it fails after its first bytes are on disk.
        if (++zips === 2) { written.push(String(out.path)); out.once('open', () => out.destroy(new Error('disk full'))); }
        return pipe(out);
      }) as typeof archive.pipe;
      return archive;
    },
  };
});
vi.mock('../../db/connection.js', () => ({ getDb: () => ({ backup: async (to: string) => fs.writeFileSync(to, 'db'), prepare: () => ({ all: () => [] }) }) }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../manifest.js', () => ({ generateManifest: async () => ({ contents: {} }) }));

import { createExport } from '../export.js';
import { homeDir } from '../../home.js';

describe('a failed export', () => {
  it('leaves no export file behind', async () => {
    fs.mkdirSync(path.join(homeDir(), '.dojo'), { recursive: true });
    await expect(createExport('password-1')).rejects.toThrow('disk full');
    expect(written[0].startsWith(path.join(os.tmpdir(), 'dojo-export-'))).toBe(true);
    expect(fs.existsSync(written[0])).toBe(false);
  });
});
