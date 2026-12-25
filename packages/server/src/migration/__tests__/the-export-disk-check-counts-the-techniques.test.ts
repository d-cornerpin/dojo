// The export stages everything it moves, so its free-space check counts the techniques and custom voices.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from '../../home.js';

vi.mock('../../update/disk-preflight.js', async (orig) => ({ ...(await orig<object>()), freeBytesAt: () => 0 }));
vi.mock('../../db/connection.js', () => ({ getDb: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

import { createExport } from '../export.js';

describe('an export without room', () => {
  it('asks for four times what it moves, techniques and custom voices included', async () => {
    for (const file of ['techniques/a/model.bin', 'voice/custom/v.bin']) {
      const at = path.join(homeDir(), '.dojo', file);
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, Buffer.alloc(262_144));
    }
    await expect(createExport('password-for-test')).rejects.toThrow(/needs about 2 MB/);
  });
});
