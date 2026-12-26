// The server takes a socket's session cookie only from the page of the host the browser addressed, so the dev proxy
// has to name that host on a socket upgrade: the Host that came, or the one a proxy in front already forwarded.
import { createServer as createBackend, request, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createServer } from 'vite';
import { describe, it, expect, afterAll } from 'vitest';

let seen: IncomingHttpHeaders = {};
const backend = createBackend().on('upgrade', (req, socket) => {
  seen = req.headers;
  socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
});
await new Promise<void>((done) => backend.listen(0, '127.0.0.1', done));
// Vitest runs a package from its own folder.
const root = process.cwd();
const vite = await createServer({
  root,
  configFile: `${root}/vite.config.ts`,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { port: 0, host: '127.0.0.1', proxy: { '/api': { target: `http://127.0.0.1:${(backend.address() as AddressInfo).port}` } } },
});
await vite.listen();
afterAll(async () => { await vite.close(); backend.close(); });

function upgrade(headers: Record<string, string>): Promise<IncomingHttpHeaders> {
  const { port } = vite.httpServer!.address() as AddressInfo;
  return new Promise((done, fail) => {
    request({ host: '127.0.0.1', port, path: '/api/ws', headers: { Connection: 'Upgrade', Upgrade: 'websocket', ...headers } })
      .on('response', () => done(seen))
      .on('error', fail)
      .end();
  });
}

describe('a socket through the dev proxy', () => {
  it('names the host the browser addressed', async () => {
    expect((await upgrade({ Host: 'dojo.tunnel.example' }))['x-forwarded-host']).toBe('dojo.tunnel.example');
    expect((await upgrade({ Host: 'localhost:3001', 'X-Forwarded-Host': 'box.example' }))['x-forwarded-host']).toBe('box.example');
  });
});
