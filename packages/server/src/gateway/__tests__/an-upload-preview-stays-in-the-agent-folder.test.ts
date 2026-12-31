import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from '../../home.js';
import { uploadRouter } from '../routes/upload.js';

const dojo = (): string => path.join(homeDir(), '.dojo');
const OUT = '..%2F..%2Fescaped';

/** One file through the real doors: start, then its one piece. */
async function send(agentId: string, name: string, type: string, body: string | Uint8Array): Promise<Response> {
  const start = await uploadRouter.request(`/start/${agentId}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ filename: name, mimeType: type, size: body.length }),
  });
  const { uploadId } = ((await start.json()) as { data: { uploadId: string } }).data;
  return uploadRouter.request(`/chunk/${agentId}/${uploadId}/0`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: body as BodyInit });
}

describe('the upload routes stay inside the upload folder', () => {
  it('an upload and a preview still work', async () => {
    const up = await send('agent-1', 'note.txt', 'text/plain', 'hello');
    expect(up.status).toBe(200);
    const stored = ((await up.json()) as { data: { path: string } }).data.path;
    expect(await (await uploadRouter.request(`/file/agent-1/${path.basename(stored)}`)).text()).toBe('hello');
  });

  it('an encoded traversal in agentId is refused on the write route and on the preview, and nothing is written outside', async () => {
    const two = await uploadRouter.request(`/start/${OUT}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ filename: 'x.bin', size: 1 }),
    });
    const three = await uploadRouter.request(`/file/${OUT}/x.txt`);
    expect([two.status, three.status]).toEqual([400, 400]);
    expect(fs.existsSync(path.join(dojo(), 'escaped'))).toBe(false);
  });

  it('an encoded traversal in the file name, and a link that points out of the folder, are not served', async () => {
    const dir = path.join(dojo(), 'uploads', 'agent-2');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dojo(), 'keys-stand-in.txt'), 'SECRET');
    fs.symlinkSync(path.join(dojo(), 'keys-stand-in.txt'), path.join(dir, 'link.txt'));
    const a = await uploadRouter.request('/file/agent-2/..%2F..%2Fkeys-stand-in.txt');
    const b = await uploadRouter.request('/file/agent-2/link.txt');
    expect([a.status, b.status]).toEqual([400, 400]);
    expect(await b.text()).not.toContain('SECRET');
  });
});
