// A viewer whose page is closed or whose line is cut sends no letting go itself: the relay sends it to the Mac before it hangs up.
import { afterEach, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';

const mac = vi.hoisted(() => ({ port: 0 }));
vi.mock('node:net', async (orig) => {
  const { default: net } = await orig<{ default: typeof import('node:net') }>();
  return { default: { ...net, connect: () => net.connect(mac.port, '127.0.0.1') } };
});
vi.mock('jsonwebtoken', () => ({ default: { verify: () => ({ userId: 'admin' }) } }));
vi.mock('../manager.js', () => ({ isScreenShareEnabled: () => true }));

import net from 'node:net';
import { closeViewers, createVncBridge } from '../bridge.js';

let server: net.Server;
afterEach(() => server.close());

const key = (down: number, sym: number) => Buffer.from([4, down, 0, 0, 0, 0, sym >> 8, sym & 255]);
const pointer = (mask: number) => Buffer.from([5, mask, 1, 2, 3, 4]);

/** What the stand-in Mac heard from the viewer's messages until the relay hung up, while its picture keeps coming. */
async function heard(messages: Buffer[], goAway: (bridge: ReturnType<typeof createVncBridge>) => void): Promise<Buffer> {
  const parts: Buffer[] = [];
  let hungUp = () => {};
  const ended = new Promise<void>(resolve => { hungUp = resolve; });
  server = net.createServer(socket => {
    const picture = setInterval(() => socket.write(Buffer.alloc(20_000)), 2);
    socket.on('data', d => parts.push(d));
    socket.on('error', () => { /* cut off */ });
    socket.on('close', () => { clearInterval(picture); hungUp(); });
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  mac.port = (server.address() as AddressInfo).port;
  const bridge = createVncBridge('token');
  bridge.open({ send: vi.fn(), close: vi.fn() } as never);
  for (const m of messages) bridge.message(m);
  await vi.waitFor(() => expect(Buffer.concat(parts).length).toBe(Buffer.concat(messages).length));
  goAway(bridge);
  await ended;
  return Buffer.concat(parts);
}

it.each([
  ['the page is closed', (b: ReturnType<typeof createVncBridge>) => b.close()],
  ['the line fails', (b: ReturnType<typeof createVncBridge>) => b.error(new Error('cut'))],
  ['the Dojo cuts it', () => closeViewers('off')],
])('%s: what is still held is let go, what was let go is not touched', async (_name, goAway) => {
  const sent = [key(1, 0xffe1), key(1, 0x61), key(0, 0x61), pointer(1)];
  expect(await heard(sent, goAway)).toEqual(Buffer.concat([...sent, key(0, 0xffe1), pointer(0)]));
});

it('a viewer that holds nothing adds nothing', async () => {
  const sent = [key(1, 0x61), key(0, 0x61), pointer(1), pointer(0)];
  expect(await heard(sent, b => b.close())).toEqual(Buffer.concat(sent));
});
