// A film or a sound is handed out in the parts a player asks for, at all three doors that serve files, and a file
// too big to be read whole still opens. Entry points: the public share route and the upload router.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { homeDir } from '../../home.js';

const db = new Database(':memory:');
db.exec('CREATE TABLE shared_files (id TEXT PRIMARY KEY, agent_id TEXT, file_path TEXT, filename TEXT, mime_type TEXT, size INTEGER)');
vi.mock('../../db/connection.js', () => ({ getDb: () => db }));

const { createPublicShare } = await import('../../services/public-share.js');
const { uploadRouter } = await import('../routes/upload.js');
const { createServer } = await import('../server.js');

let app: ReturnType<typeof createServer>['app'];
let dir: string;
let share: string;
const HUGE = 2 ** 31 + 5;

beforeAll(() => {
  app = createServer().app;
  dir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'film-'));
  const film = path.join(dir, 'film.mp4');
  fs.writeFileSync(film, '0123456789');
  share = new URL(createPublicShare({ sourcePath: film }).url).pathname;
  db.prepare('INSERT INTO shared_files VALUES (?, ?, ?, ?, ?, ?)').run('film', 'a', film, 'film.mp4', 'video/mp4', 10);
  const uploads = path.join(homeDir(), '.dojo', 'uploads', 'a');
  fs.mkdirSync(uploads, { recursive: true });
  fs.copyFileSync(film, path.join(uploads, 'film.mp4'));
});
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const doors = (): Array<(headers: Record<string, string>) => Response | Promise<Response>> => [
  (headers) => app.request(share, { headers }),
  (headers) => uploadRouter.request('/download/film', { headers }),
  (headers) => uploadRouter.request('/file/a/film.mp4', { headers }),
];

describe('a film at the three doors', () => {
  it('answers the part asked for, and the whole film when none is', async () => {
    for (const get of doors()) {
      for (const [range, text, at] of [['bytes=2-4', '234', '2-4'], ['bytes=7-', '789', '7-9'], ['bytes=-2', '89', '8-9'], ['bytes=8-99', '89', '8-9']]) {
        const part = await get({ Range: range });
        expect([part.status, part.headers.get('content-range'), await part.text()]).toEqual([206, `bytes ${at}/10`, text]);
        expect(part.headers.get('content-type')).toBe('video/mp4');
      }
      const whole = await get({});
      expect([whole.status, whole.headers.get('accept-ranges'), await whole.text()]).toEqual([200, 'bytes', '0123456789']);
      const past = await get({ Range: 'bytes=10-' });
      expect([past.status, past.headers.get('content-range')]).toEqual([416, 'bytes */10']);
    }
  });

  it('a shared voice memo is named as sound', async () => {
    const memo = path.join(dir, 'memo.m4a');
    fs.writeFileSync(memo, 'x');
    const res = await app.request(new URL(createPublicShare({ sourcePath: memo }).url).pathname);
    expect(res.headers.get('content-type')).toBe('audio/mp4');
  });

  it('a shared film over 2 GB opens', async () => {
    const small = path.join(dir, 'holiday.mov');
    fs.writeFileSync(small, 'x');
    const made = createPublicShare({ sourcePath: small });
    fs.truncateSync(made.publicPath, HUGE);   // sparse: the size is real, the disk is not filled
    try {
      const part = await app.request(new URL(made.url).pathname, { headers: { Range: 'bytes=-3' } });
      expect(part.status).toBe(206);
      expect((await part.arrayBuffer()).byteLength).toBe(3);
    } finally {
      fs.rmSync(path.dirname(made.publicPath), { recursive: true, force: true });
    }
  });
});
