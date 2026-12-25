// The link to a shared folder that has no index.html opens: on its one file, or on a list of its files.
// Entry points: createPublicShare, then the public route.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPublicShare } from '../public-share.js';
import { createServer } from '../../gateway/server.js';

let app: ReturnType<typeof createServer>['app'];
let dir: string;

beforeAll(() => {
  app = createServer().app;
  dir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'folder-share-'));
});
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const folder = (name: string, files: string[]): string => {
  for (const rel of files) {
    const p = path.join(dir, name, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, rel);
  }
  return path.join(dir, name);
};
const fetched = async (url: string): Promise<[number, string]> => {
  const res = await app.request(new URL(url).pathname);
  return [res.status, await res.text()];
};

describe('a folder with no start page', () => {
  it('opens on a list whose every line opens its file', async () => {
    const share = createPublicShare({ sourcePath: folder('photos', ['beach day.jpg', 'more/<café>.jpg']) });
    const [status, page] = await fetched(share.url);
    expect(status).toBe(200);
    expect(page).toContain('more/&lt;café&gt;.jpg');
    const links = [...page.matchAll(/href="([^"]*)"/g)].map((m) => new URL(m[1], share.url).href);
    expect(await Promise.all(links.map(fetched))).toEqual([[200, 'beach day.jpg'], [200, 'more/<café>.jpg']]);
  });

  it('opens on the file itself when there is only one', async () => {
    const share = createPublicShare({ sourcePath: folder('one', ['deep/plan.txt', '.git/config', 'deep/.cache/page']) });
    expect(share.url.endsWith('/deep/plan.txt')).toBe(true);
    expect(await fetched(share.url)).toEqual([200, 'deep/plan.txt']);
  });
});
