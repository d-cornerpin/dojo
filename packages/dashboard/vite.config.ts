import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import type { IncomingMessage } from 'http';
import type { Socket } from 'net';

// Voice-mode runtime assets (silero VAD + onnxruntime-web wasm) are served
// by the dojo backend at /api/voice/assets/. That path is proxied through
// vite to the backend in dev and served by the node process in prod;
// either way it never goes through vite's source-module resolver, which
// is what trips ORT's dynamic .mjs import.

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'suppress-ws-proxy-errors',
      configureServer(server) {
        // Suppress EPIPE/ECONNRESET on all upgrade sockets (both HMR and proxy).
        // This must happen on the httpServer 'upgrade' event to catch sockets
        // before Vite's internal proxy handler logs errors from them.
        server.httpServer?.on('upgrade', (_req: IncomingMessage, socket: Socket) => {
          if (!socket.listenerCount('error')) {
            socket.on('error', () => {});
          }
        });

        // Override Vite's built-in logger to suppress the specific
        // "ws proxy socket error" message that Vite prints internally.
        const origError = server.config.logger.error;
        server.config.logger.error = (msg: string, options?: { error?: Error }) => {
          if (typeof msg === 'string' && (msg.includes('ws proxy') || msg.includes('ECONNREFUSED'))) return;
          origError(msg, options);
        };
      },
    },
  ],
  server: {
    // Bind 0.0.0.0 so the dev dashboard is reachable from other devices on the
    // LAN (open http://<host-LAN-IP>:3000). allowedHosts:true lets the host
    // header through; /api + WS are proxied to the backend on the host machine.
    host: true,
    port: 3000,
    allowedHosts: true as unknown as string[],
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        // xfwd forwards x-forwarded-* headers (host, proto, for, port)
        // through to the backend. Without this, Twilio webhook signature
        // verification fails in dev mode: cloudflared sets
        // x-forwarded-host to the public trycloudflare URL, but Vite
        // drops it on proxy. The server then signs against
        // localhost:3001 instead of the public hostname Twilio used.
        xfwd: true,
        ws: true,
        configure: (proxy) => {
          // Suppress http-proxy errors (ECONNREFUSED before server is up, EPIPE on disconnect)
          proxy.on('error', () => {});
          // Attach error handler to proxy-side WebSocket sockets
          proxy.on('proxyReqWs', (proxyReq, req, socket) => {
            // xfwd sends no host with a socket, and the server knows its own page by it.
            proxyReq.setHeader('X-Forwarded-Host', req.headers['x-forwarded-host'] ?? req.headers.host ?? '');
            if (!socket.listenerCount('error')) {
              (socket as Socket).on('error', () => {});
            }
          });
        },
      },
    },
  },
});
