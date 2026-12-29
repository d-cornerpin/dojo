// A file sent in raw pieces ends as exactly the bytes that were sent, or is refused: never doubled, reordered or short.
import { afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { uploadRouter } from '../routes/upload.js';
import { UPLOAD_DIR } from '../upload-store.js';

const app = new Hono();
app.route('/api/upload', uploadRouter);
const dir = path.join(UPLOAD_DIR, 'bytes');
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); fs.rmSync(dir, { recursive: true, force: true }); });

const open = (size: unknown) => app.request('/api/upload/start/bytes', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename: 'p.bin', size }),
});
const start = async (size: number): Promise<string> => (await (await open(size)).json()).data.uploadId;
let last: Response;
const put = async (id: string, index: number, body: BodyInit) => (last = await app.request(`/api/upload/chunk/bytes/${id}/${index}`, {
  method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body, duplex: 'half',
} as RequestInit)).status;
/** The stored file named by the answer to the last piece. */
const finished = async () => fs.readFileSync((await last.json()).data.path, 'utf8');
const part = () => path.join(dir, fs.readdirSync(dir).find((n) => n.endsWith('~part'))!);

it('refuses a piece sent again and a piece out of turn', async () => {
  const id = await start(6);
  expect(await put(id, 1, 'cd')).toBe(409);
  expect(await put(id, 0, 'ab')).toBe(200);
  expect(await put(id, 0, 'ab')).toBe(409);
  expect(await put(id, 2, 'ef')).toBe(409);
  expect(await put(id, 1, 'cdef')).toBe(200);
  expect(await finished()).toBe('abcdef');
});

it('is stored only when every declared byte is there, and takes nothing after that', async () => {
  const id = await start(4);
  await put(id, 0, 'ab');
  expect((await last.json()).data.path).toBeUndefined();
  expect(path.basename(part())).toMatch(/~part$/);
  await put(id, 1, 'cd');
  expect(await finished()).toBe('abcd');
  expect(await put(id, 2, '')).toBe(404);
});

it.each(['grew', 'shrank'])('refuses to add to an unfinished file that %s under it, however often it is asked', async (how) => {
  const id = await start(4);
  await put(id, 0, 'ab');
  fs.writeFileSync(part(), how === 'grew' ? 'abZ' : 'a');
  expect(await put(id, 1, 'cd')).toBe(500);
  expect(await put(id, 1, 'cd')).toBe(500);
});

it.each(['first', 'second'])('cuts back a half-written %s write when the disk is full, and takes the piece again', async (which) => {
  const id = await start(6);
  await put(id, 0, 'ab');
  const probe = await fs.promises.open(part(), 'r+');
  const proto = Object.getPrototypeOf(probe) as { write: (...a: unknown[]) => Promise<unknown> };
  await probe.close();
  const write = proto.write;
  let calls = 0;
  const spy = vi.spyOn(proto, 'write').mockImplementation(async function (this: unknown, ...a: unknown[]) {
    if (++calls < (which === 'first' ? 1 : 2)) return write.apply(this, a);
    await write.call(this, a[0], a[1], 1, a[3]);
    throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
  });
  const pieces = () => new ReadableStream({ start(x) { x.enqueue(Buffer.from('cd')); x.enqueue(Buffer.from('ef')); x.close(); } });
  expect(await put(id, 1, pieces())).toBe(500);
  expect(fs.readFileSync(part(), 'utf8')).toBe('ab');
  spy.mockRestore();
  expect(await put(id, 1, pieces())).toBe(200);
  expect(await finished()).toBe('abcdef');
});

it('writes on when the disk takes only part of a write', async () => {
  const id = await start(6);
  const probe = await fs.promises.open(part(), 'r+');
  const proto = Object.getPrototypeOf(probe) as { write: (...a: unknown[]) => Promise<unknown> };
  await probe.close();
  const write = proto.write;
  vi.spyOn(proto, 'write').mockImplementation(function (this: unknown, ...a: unknown[]) { return write.call(this, a[0], a[1], 1, a[3]); });
  expect(await put(id, 0, 'abcdef')).toBe(200);
  expect(await finished()).toBe('abcdef');
});

it('keeps an upload whose piece has been arriving for over an hour', async () => {
  const id = await start(2);
  let c!: ReadableStreamDefaultController;
  const arriving = put(id, 0, new ReadableStream({ start(x) { c = x; } }));
  await new Promise((r) => setTimeout(r, 20));
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * 60 * 60 * 1000);
  await start(1);
  vi.restoreAllMocks();
  c.enqueue(Buffer.from('ab')); c.close();
  expect(await arriving).toBe(200);
  expect(await finished()).toBe('ab');
});

it.each([-1, 1.5, '4', null])('refuses a declared size of %s', async (size) => {
  expect((await open(size)).status).toBe(400);
});

it('never follows a part replaced by a link', async () => {
  const id = await start(4);
  const p = part(), target = path.join(dir, 'target');
  fs.renameSync(p, target); fs.symlinkSync(target, p);
  expect(await put(id, 0, 'abcd')).toBe(500);
  expect(fs.statSync(target).size).toBe(0);
});
it('checks the actual length after the last write', async () => {
  const id = await start(4);
  const file = await fs.promises.open(part(), 'r+');
  const proto = Object.getPrototypeOf(file);
  await file.close();
  vi.spyOn(proto, 'write').mockResolvedValueOnce({ bytesWritten: 4 });
  expect(await put(id, 0, 'abcd')).toBe(500);
  expect(await put(id, 0, 'abcd')).toBe(200);
  expect(await finished()).toBe('abcd');
});
it('sends small files in one request and cleans up a short final body', async () => {
  const send = (s: string) => app.request('/api/upload/start/bytes', { method: 'POST', body: s,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Dojo-File': encodeURIComponent(JSON.stringify({filename:'café.txt',size:3})) } });
  expect((await send('ab')).ok).toBe(false);
  expect(fs.readdirSync(dir)).toEqual([]);
  const res = await send('abc');
  expect(fs.readFileSync((await res.json()).data.path, 'utf8')).toBe('abc');
  expect((await (await app.request('/api/upload/bytes',{ method: 'POST' })).json()).error).toMatch(/reload/i);
});

it('checks the path again between close and rename',async () => {
  const id = await start(4), file = part();
  const real = fs.lstatSync;
  vi.spyOn(fs,'lstatSync').mockImplementationOnce(name => {
    if(name === file) fs.appendFileSync(file,'x');
    return real(name);
  });
  expect(await put(id,0,'abcd')).toBe(500);
  expect(fs.existsSync(file)).toBe(true);
});
it('stops accepting the rest of an oversized stream',async () => {
  const cancel = vi.fn();
  const body = new ReadableStream({start(c){ c.enqueue(Buffer.from('abc')); },cancel});
  expect(await put(await start(2),0,body)).toBe(400);
  expect(cancel).toHaveBeenCalledOnce();
});
