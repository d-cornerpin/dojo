import { Hono, type MiddlewareHandler } from 'hono';
import { compress } from 'hono/compress';
import { serveStatic } from '@hono/node-server/serve-static';
import { createNodeWebSocket } from '@hono/node-ws';
import { ZodError } from 'zod';
import fs from 'node:fs';
import path from 'node:path';
import { insideFolder } from '../techniques/technique-folder.js';
import { DISPLAY_CSP } from '../services/canvas-html.js';
import { authMiddleware, requestToken } from './middleware/auth.js';
import { browserRouter } from './routes/browser.js';
import { authRouter } from './routes/auth.js';
import { configRouter } from './routes/config.js';
import { setupRouter } from './routes/setup.js';
import { chatRouter } from './routes/chat.js';
import { interAgentRouter } from './routes/interagent.js';
import { filesRouter } from './routes/files.js';
import { activityRouter } from './routes/activity.js';
import { uploadRouter, fileResponse } from './routes/upload.js';
import { agentsRouter } from './routes/agents.js';
import { accessRouter } from './routes/access.js';
import { systemRouter } from './routes/system.js';
import { memoryRouter } from './routes/memory.js';
import { trackerRouter } from './routes/tracker.js';
import { routerRouter } from './routes/router.js';
import { screenShareRouter } from './routes/screen-share.js';
import { canvasRouter } from './routes/canvas.js';
import { createVncBridge } from '../screen-share/bridge.js';
import { costsRouter } from './routes/costs.js';
import { servicesRouter } from './routes/services.js';
import { techniquesRouter } from './routes/techniques.js';
import { setupDepsRouter } from './routes/setup-deps.js';
import { groupsRouter } from './routes/groups.js';
import { taskRunsRouter } from './routes/task-runs.js';
import { vaultRouter } from './routes/vault.js';
import { updateRouter } from './routes/update.js';
import { googleRouter } from './routes/google.js';
import { microsoftRouter } from './routes/microsoft.js';
import { plaudRouter } from './routes/plaud.js';
import { githubRouter } from './routes/github.js';
import { reportsRouter } from './routes/reports.js';
import { credentialsRouter } from './routes/credentials.js';
import { contactsRouter } from './routes/contacts.js';
import { twilioRouter } from './routes/twilio.js';
import { migrationRouter } from './routes/migration.js';
import { healerRouter } from './routes/healer.js';
import { invalidBody } from './routes/route-failure.js';
import { verifyAndTrackClient, removeClient, handleClientMessage } from './ws.js';
import { screenWork } from '../screen-share/work.js';
import { verifyAndOpenVoiceSession, closeVoiceSession, handleVoiceMessage } from '../voice/voice-ws.js';
import {
  handleVoiceStreamOpen,
  handleVoiceStreamMessage,
  handleVoiceStreamClose,
} from '../twilio/voice-stream.js';
import { voiceAssetsRouter } from '../voice/voice-assets.js';
import { voiceRouter } from '../voice/voice-routes.js';
import { getConfigValue } from '../config/config-value.js';
import { getPrimaryAgentId, getPMAgentId } from '../config/platform.js';
import { getDb } from '../db/connection.js';
import { createLogger } from '../logger.js';

const logger = createLogger('server');

// Shared Hono env type for all routes
export type AppEnv = {
  Variables: {
    userId: string;
  };
};

export function createServer() {
  const app = new Hono<AppEnv>();
  const { wss, injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });

  // Public file shares, served unauthenticated so anyone with the slug
  // URL can view (this is the whole point of share_publicly). The slug
  // includes a random tag of 122 bits, so URLs are unguessable in practice.
  // We hand-roll the static handler here instead of using serveStatic so
  // we can validate the slug shape and prevent path traversal.
  app.get('/share/:slug/*', async (c) => {
    const { OUT_DIR } = await import('../services/public-share.js');
    const slug = c.req.param('slug');
    if (!/^[a-zA-Z0-9._-]+$/.test(slug)) {
      return c.json({ ok: false, error: 'invalid share slug' }, 400);
    }
    // Hono gives us the rest of the path as `:slug/*`, extract it from the URL.
    const url = new URL(c.req.url);
    const pathname = url.pathname;
    const relMatch = pathname.match(/^\/share\/[^/]+\/(.*)$/);
    let rel: string;
    try {
      rel = decodeURIComponent(relMatch ? relMatch[1] : '');
    } catch {
      return c.json({ ok: false, error: 'invalid path' }, 400);
    }
    // The file must stay inside the shares root after links are resolved, the share's own folder included.
    const resolved = insideFolder(OUT_DIR, `${slug}/${rel || 'index.html'}`);
    if (!resolved) return c.json({ ok: false, error: 'invalid path' }, 400);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      return c.json({ ok: false, error: 'not found' }, 404);
    }
    const ext = path.extname(resolved).toLowerCase();
    const mime: Record<string, string> = {
      '.html': 'text/html; charset=utf-8',
      '.htm':  'text/html; charset=utf-8',
      '.css':  'text/css; charset=utf-8',
      '.js':   'application/javascript; charset=utf-8',
      '.mjs':  'application/javascript; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.txt':  'text/plain; charset=utf-8',
      '.md':   'text/markdown; charset=utf-8',
      '.svg':  'image/svg+xml',
      '.png':  'image/png',
      '.jpg':  'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.gif':  'image/gif',
      '.webp': 'image/webp',
      '.pdf':  'application/pdf',
      '.mp4':  'video/mp4',
      '.mov':  'video/quicktime',
      '.webm': 'video/webm',
      '.mp3':  'audio/mpeg',
      '.wav':  'audio/wav',
      '.m4a':  'audio/mp4',
    };
    return fileResponse(c.req.raw, resolved, {
      'Content-Type': mime[ext] ?? 'application/octet-stream',
      'Cache-Control': 'public, max-age=300',
      // Shares are public, and a sandboxed page fetches its own fonts, modules and data from origin "null".
      'Access-Control-Allow-Origin': '*',
      ...(['.html', '.htm', '.svg'].includes(ext) ? { 'Content-Security-Policy': DISPLAY_CSP } : {}),
    });
  });

  // Auth middleware (skips public paths)
  app.use('/api/*', authMiddleware);

  // WebSocket endpoint
  app.get('/api/ws', upgradeWebSocket((c) => {
    const token = requestToken(c);
    return {
      onOpen: (_event, ws) => {
        const work = verifyAndTrackClient(ws, token) && screenWork();
        if (work) ws.send(JSON.stringify(work));   // it began before this dashboard was open
      },
      onMessage: (event, ws) => {
        if (typeof event.data === 'string') {
          handleClientMessage(ws, event.data);
        }
      },
      onClose: (_event, ws) => {
        removeClient(ws);
      },
      onError: (error, ws) => {
        logger.error('WebSocket error', {
          error: error instanceof Error ? error.message : String(error),
        });
        removeClient(ws);
      },
    };
  }));

  // Screen-share VNC bridge, binary WebSocket piped to local Screen Sharing
  // (TCP 5900). JWT-gated and gated on the feature being enabled; noVNC does the
  // VNC auth handshake (second factor). See screen-share/bridge.ts.
  app.get('/api/screen/vnc', upgradeWebSocket((c) => {
    const token = requestToken(c);
    const bridge = createVncBridge(token);
    return {
      onOpen: (_evt, ws) => bridge.open(ws),
      onMessage: (evt, _ws) => bridge.message(evt.data),
      onClose: (_evt, _ws) => bridge.close(),
      onError: (err, _ws) => bridge.error(err),
    };
  }));

  // Voice mode WebSocket, separate endpoint because it carries binary audio
  // frames in both directions and runs its own per-session state machine.
  app.get('/api/ws/voice', upgradeWebSocket((c) => {
    const token = requestToken(c);
    return {
      onOpen: (_event, ws) => {
        verifyAndOpenVoiceSession(ws, token, new URL(c.req.url, 'http://localhost').searchParams.get('agentId'));
      },
      onMessage: (event, ws) => {
        void handleVoiceMessage(ws, event.data as string | ArrayBuffer | Buffer);
      },
      onClose: (_event, ws) => {
        closeVoiceSession(ws);
      },
      onError: (error, ws) => {
        logger.error('Voice WebSocket error', {
          error: error instanceof Error ? error.message : String(error),
        });
        closeVoiceSession(ws);
      },
    };
  }));

  // Twilio Media Streams WebSocket, Twilio opens this when a call
  // is connected to <Stream>. Carries μ-law audio frames in both
  // directions. Public path (Twilio has no JWT): the handler accepts
  // only a call the signature-verified voice webhook announced.
  app.get('/api/twilio/voice-stream', upgradeWebSocket(() => {
    return {
      onOpen: (_event, ws) => {
        handleVoiceStreamOpen(ws);
      },
      onMessage: (event, ws) => {
        void handleVoiceStreamMessage(ws, event.data as string | ArrayBuffer | Buffer);
      },
      onClose: (_event, ws) => {
        handleVoiceStreamClose(ws);
      },
      onError: (error, ws) => {
        logger.error('Twilio voice-stream WebSocket error', {
          error: error instanceof Error ? error.message : String(error),
        });
        handleVoiceStreamClose(ws);
      },
    };
  }));

  // Rewrite "primary" and "pm" agent ID aliases to actual configured IDs
  // This lets the dashboard use 'primary' as a default before loading the real ID
  app.use('/api/*', async (c, next) => {
    const url = new URL(c.req.url);
    const path = url.pathname;

    // Match patterns like /api/chat/primary/... or /api/agents/primary
    const aliasMatch = path.match(/^\/api\/(chat|agents|memory|interagent|files|upload(?:\/(?:start|chunk|file))?|access\/try|costs\/budget\/agent)\/(primary|pm)(\/.*)?$/);
    if (aliasMatch) {
      const [, segment, alias, rest = ''] = aliasMatch;
      const realId = alias === 'pm' ? getPMAgentId() : getPrimaryAgentId();

      // An agent can be named with one of these words: its own id is served as asked.
      if (realId === alias || getDb().prepare('SELECT 1 FROM agents WHERE id = ?').get(alias)) return next();

      const newPath = `/api/${segment}/${realId}${rest}`;
      const newUrl = new URL(newPath, url.origin);
      newUrl.search = url.search;
      return c.redirect(newUrl.pathname + newUrl.search, 307);
    }

    return next();
  });

  // Mount route groups
  app.route('/api/auth', authRouter);
  app.route('/api/browser', browserRouter);
  app.route('/api/setup', setupRouter);     // /api/setup/status, /api/setup/complete
  app.route('/api/setup', setupDepsRouter); // /api/setup/deps/*, /api/setup/ollama/*, /api/setup/permissions/*
  app.route('/api/config', configRouter); // /api/config/providers/*, /api/config/models/*, /api/config/identity/*
  app.route('/api/chat', chatRouter);     // /api/chat/:agentId/messages
  app.route('/api/interagent', interAgentRouter); // /api/interagent/:agentId, inter-agent lane history
  app.route('/api/upload', uploadRouter); // /api/upload/:agentId, /api/upload/file/:agentId/:filename
  app.route('/api/activity', activityRouter); // /api/activity, /summary, /seen, /greeted
  app.route('/api/files', filesRouter); // /api/files/:agentId, the files the agent made
  app.route('/api/agents', agentsRouter); // /api/agents, /api/agents/:id
  app.route('/api/access', accessRouter); // /api/access/catalog: the Access panel's tool groups + presets
  app.route('/api/memory', memoryRouter); // /api/memory/:agentId/*
  app.route('/api/tracker', trackerRouter); // /api/tracker/projects/*, /api/tracker/tasks/*
  app.route('/api/router', routerRouter);  // /api/router/config, /api/router/test, etc.
  app.route('/api/screen-share', screenShareRouter); // /api/screen-share/status, /enable, /disable
  app.route('/api/canvas', canvasRouter); // GET /api/canvas (restore on mount), POST /api/canvas/status
  app.route('/api/costs', costsRouter);    // /api/costs/summary, /api/costs/budget
  app.route('/api/system', servicesRouter); // /api/system/logs, /api/system/watchers, /api/system/restart, /api/system/watchdog, /api/system/resources, etc.
  app.route('/api/groups', groupsRouter);   // /api/groups, /api/groups/:id
  app.route('/api/techniques', techniquesRouter); // /api/techniques, /api/techniques/:id
  app.route('/api/vault', vaultRouter);     // /api/vault/entries, /api/vault/dream, etc.
  app.route('/api/update', updateRouter);   // /api/update/check, /api/update/apply
  app.route('/api/google', googleRouter);   // /api/google/status, /api/google/connect, etc.
  app.route('/api/microsoft', microsoftRouter); // /api/microsoft/status, /api/microsoft/callback, etc.
  app.route('/api/plaud', plaudRouter);     // /api/plaud/status, /api/plaud/connect, etc.
  app.route('/api/github', githubRouter);   // /api/github/status, /api/github/connect, etc.
  app.route('/api/reports', reportsRouter); // the report preview card, the ONLY door to posting
  app.route('/api/credentials', credentialsRouter); // agent credentials vault CRUD
  app.route('/api/contacts', contactsRouter); // DOJO contacts store CRUD
  app.route('/api/twilio', twilioRouter); // Twilio SMS + Voice (webhooks + config + numbers)
  app.route('/api/migration', migrationRouter); // /api/migration/export, /api/migration/import, etc.
  app.route('/api/healer', healerRouter);   // /api/healer/config, /api/healer/proposals, etc.
  app.route('/api/voice/assets', voiceAssetsRouter); // VAD/ORT static runtime assets
  app.route('/api/voice', voiceRouter);              // voice settings + models + preview
  app.route('/api', taskRunsRouter);        // /api/tasks/:taskId/runs
  app.route('/api', systemRouter);        // /api/health, /api/og-preview

  // In production, serve the built dashboard static files
  if (process.env.NODE_ENV === 'production') {
    const dashboardDist = path.resolve(process.cwd(), 'packages/dashboard/dist');
    if (fs.existsSync(dashboardDist)) {
      // Relative to cwd. Only a file that was found is kept by the browser: a missing one answers with the page below.
      const files = serveStatic({ root: './packages/dashboard/dist' });
      const keptFor = (cache: string): MiddlewareHandler => async (c, next) => {
        const found = await files(c, next);
        if (found instanceof Response) found.headers.set('Cache-Control', cache);
        return found;
      };
      app.use('/assets/*', compress(), keptFor('public, max-age=31536000, immutable'));
      app.use('/fonts/*', keptFor('public, max-age=604800'));
      app.use('/favicon.png', serveStatic({ root: './packages/dashboard/dist', path: '/favicon.png' }));
      app.use('/dojologo.svg', serveStatic({ root: './packages/dashboard/dist', path: '/dojologo.svg' }));
      // Voice mode chimes. Without these explicit handlers, /wake-chime.wav etc. fall through to
      // the SPA fallback, which returns index.html, and the browser fails to decode HTML as audio.
      app.use('/wake-chime.wav', serveStatic({ root: './packages/dashboard/dist', path: '/wake-chime.wav' }));
      app.use('/sleep-chime.wav', serveStatic({ root: './packages/dashboard/dist', path: '/sleep-chime.wav' }));
      app.use('/prompt-sent.wav', serveStatic({ root: './packages/dashboard/dist', path: '/prompt-sent.wav' }));

      // SPA fallback: serve index.html for all non-API routes
      app.get('*', (c) => {
        if (c.req.path.startsWith('/api/')) {
          return c.json({ ok: false, error: 'Not found' }, 404);
        }
        const indexPath = path.join(dashboardDist, 'index.html');
        if (fs.existsSync(indexPath)) {
          // The page names the chosen theme, so no other theme shows while it loads.
          const theme = getConfigValue('theme') ?? '';
          const html = fs.readFileSync(indexPath, 'utf-8');
          return c.html(/^[a-z]+$/.test(theme) ? html.replace('<html', `<html data-theme="${theme}"`) : html);
        }
        return c.json({ ok: false, error: 'Dashboard not found' }, 404);
      });
    }
  }

  // 404 handler
  app.notFound((c) => {
    return c.json({ ok: false, error: 'Not found' }, 404);
  });

  // Global error handler
  app.onError((err, c) => {
    // A failed body validation is a CLIENT error, not a server fault. Routes
    // validate with throwing .parse(), and a non-JSON body throws SyntaxError;
    // both landed here and returned 500, making bad input indistinguishable
    // from an internal failure. Return 400 with the {ok:false} convention so
    // callers can tell the difference. Handles every route centrally.
    if (err instanceof ZodError) {
      return c.json(invalidBody(err), 400);
    }
    if (err instanceof SyntaxError) {
      return c.json({ ok: false, error: 'Invalid request: malformed JSON body' }, 400);
    }
    logger.error('Unhandled error', {
      error: err.message,
      path: c.req.url,
      method: c.req.method,
    });
    return c.json({ ok: false, error: 'Internal server error' }, 500);
  });

  return { app, injectWebSocket, wss };
}
