// A share keeps working whatever its files are called: the address the page or the link spells is percent-encoded,
// the file on disk is not. Entry points: createPublicShare, then the public route.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPublicShare } from '../../services/public-share.js';
import { createServer } from '../server.js';

let app: ReturnType<typeof createServer>['app'];
let dir: string;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'share-names-'));
  app = createServer().app;
});
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const file = (rel: string, body: string): string => {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
  return p;
};
const fetched = async (url: string): Promise<[number, string]> => {
  const res = await app.request(new URL(url).href);
  return [res.status, await res.text()];
};

describe('names with spaces and accents in a share', () => {
  it('a page finds a picture whose address it writes percent-encoded, and keeps the address as written', async () => {
    file('one/my photo.png', 'photo');
    file('one/café #2.png', 'cafe');
    const page = file('one/page.html', '<img src="my%20photo.png"><img src="caf%C3%A9%20%232.png">');
    const share = createPublicShare({ sourcePath: page });
    expect(share.inlinedAssets).toMatchObject({ copied: 2, notFound: 0 });
    const [status, html] = await fetched(share.url);
    expect(status).toBe(200);
    expect(html).toBe('<img src="my%20photo.png"><img src="caf%C3%A9%20%232.png">');
    expect(await fetched(new URL('my%20photo.png', share.url).href)).toEqual([200, 'photo']);
    expect(await fetched(new URL('caf%C3%A9%20%232.png', share.url).href)).toEqual([200, 'cafe']);
  });

  it('a folder share links the entry that was asked for, under its own name', async () => {
    file('two/index.html', 'top');
    file('two/my docs/My Page.html', 'inner');
    for (const entryFilename of ['my docs/My Page.html', path.join(dir, 'two/my docs/My Page.html')]) {
      const share = createPublicShare({ sourcePath: path.join(dir, 'two'), entryFilename });
      expect(share.url.endsWith('/my%20docs/My%20Page.html')).toBe(true);
      expect(await fetched(share.url)).toEqual([200, 'inner']);
    }
    expect(() => createPublicShare({ sourcePath: path.join(dir, 'two'), entryFilename: '../one/page.html' })).toThrow(/was not shared/);
  });

  it('answers 400 for an address that is not validly encoded', async () => {
    expect((await app.request('/share/demo/%E0%A4%A')).status).toBe(400);
  });
});
