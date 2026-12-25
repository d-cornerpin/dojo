// The remote access install button runs brew beside the server, which keeps answering while it works.

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from '../../../home.js';
import { setupDepsRouter } from '../setup-deps.js';

describe('installing cloudflared leaves the server answering', () => {
  it('timers still fire while brew runs', async () => {
    const bin = path.join(homeDir(), '.npm-global', 'bin');   // first on the installer's PATH
    const asked = path.join(homeDir(), 'brew-asked');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'brew'), `#!/bin/sh\necho "$*" > "${asked}"\nsleep 1\n`, { mode: 0o755 });

    let done = false;
    const res = Promise.resolve(setupDepsRouter.request('/deps/install/cloudflared', { method: 'POST' }))
      .finally(() => { done = true; });
    await new Promise((r) => setTimeout(r, 200));
    expect(done).toBe(false);
    expect((await res).status).toBe(200);
    expect(fs.readFileSync(asked, 'utf-8').trim()).toBe('install cloudflare/cloudflare/cloudflared');
  });
});
