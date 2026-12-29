import { expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getBrowser } from '../site-snapshot.js';
import * as browser from '../../services/chromium.js';
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

it.skipIf(process.platform === 'win32')('ends a browser launch that never answers', async () => {
  const stub = path.join(os.tmpdir(), 'launch-' + process.pid);
  fs.writeFileSync(stub, '#!/bin/sh\nexec sleep 40\n', { mode: 0o700 });
  const spy = vi.spyOn(browser, 'launchOptions').mockResolvedValue({ executablePath: stub, args: [] });
  const start = Date.now();
  try {
    await expect(getBrowser()).rejects.toThrow(/timeout/i);
    expect(Date.now() - start).toBeLessThan(19000);
  } finally { spy.mockRestore(); fs.unlinkSync(stub); }
}, 23000);
