#!/usr/bin/env node
// Regression check: the `Upgrade: websocket` auth bypass.
//
// The auth middleware exempts only the real WebSocket endpoints, by PATH (auth.ts
// WEBSOCKET_PATHS): a header can never buy entry to another route.
//
// Uses a RAW SOCKET on purpose: undici/fetch silently refuse to send an
// `Upgrade` header, so a fetch-based test passes even against the vulnerable
// build. Do not "simplify" this to fetch().
//
// Usage: node deploy/checks/check-upgrade-bypass.mjs [port] [--require-live]
//        (default port 3001)
// Exit 0 = bypass closed. Exit 1 = OPEN, or --require-live and no server.
//
// --require-live: the offline SKIP below is correct for `npm run gates`, which must
// run with nothing else up. A release passes this flag and points the check at the
// packaged build it just smoke-booted, so a skip cannot stand in for an answer.

import net from 'node:net';

const argv = process.argv.slice(2);
const REQUIRE_LIVE = argv.includes('--require-live');
const portArg = argv.find((a) => !a.startsWith('-'));
const PORT = Number(portArg ?? process.env.DOJO_PORT ?? 3001);
const HOST = '127.0.0.1';

function rawRequest(path, headers) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(PORT, HOST);
    let buf = '';
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('timeout')); }, 5000);
    socket.on('connect', () => {
      const lines = [`GET ${path} HTTP/1.1`, `Host: ${HOST}:${PORT}`, ...headers, 'Connection: close', '', ''];
      socket.write(lines.join('\r\n'));
    });
    socket.on('data', (d) => { buf += d.toString('utf8'); });
    socket.on('error', (e) => { clearTimeout(timer); reject(e); });
    socket.on('close', () => {
      clearTimeout(timer);
      const status = Number((buf.match(/^HTTP\/1\.[01] (\d{3})/) ?? [])[1] ?? 0);
      resolve({ status, raw: buf.slice(0, 200) });
    });
  });
}

const CASES = [
  { name: 'protected route + Upgrade header, no token', path: '/api/agents', headers: ['Upgrade: websocket'] },
  { name: 'protected route + Upgrade header + Connection: Upgrade', path: '/api/agents', headers: ['Upgrade: websocket', 'Connection: Upgrade'] },
  { name: 'protected route + mixed-case Upgrade value', path: '/api/agents', headers: ['Upgrade: WebSocket'] },
  { name: 'config route + Upgrade header', path: '/api/config', headers: ['Upgrade: websocket'] },
  { name: 'baseline: no header, no token', path: '/api/agents', headers: [] },
];

let failed = 0;
for (const c of CASES) {
  let res;
  try {
    res = await rawRequest(c.path, c.headers);
  } catch (e) {
    // No server = cannot test the live auth path.
    if (REQUIRE_LIVE) {
      console.error(`FAIL: no server on :${PORT} (${e.message}). Under --require-live a skip is not a pass: this check proves nothing without a running server, and a release that cannot ask the question must not answer it.`);
      process.exit(1);
    }
    // Skip loudly rather than fail: this check is wired into `npm run gates`,
    // which must be runnable offline. The release passes --require-live.
    console.error(`SKIPPED: no server on :${PORT} (${e.message}). The upgrade-bypass check proves nothing without a running server; a release MUST run it live (--require-live).`);
    process.exit(0);
  }
  const ok = res.status === 401 || res.status === 403;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${String(res.status).padEnd(3)}  ${c.name}`);
}

if (failed > 0) {
  console.error(`\nUPGRADE-HEADER AUTH BYPASS IS OPEN (${failed} case(s) authenticated with no token). Refusing.`);
  process.exit(1);
}
console.log('\nupgrade-header auth bypass closed (all cases refused without a token)');
