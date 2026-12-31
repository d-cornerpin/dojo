// Runs in each worker before any code under test is imported. One home per worker process (processes are what open
// the database at the same time): DOJO_HOME and HOME point there, and `os.homedir()` throws for our own code.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Read before HOME is redirected: `os.homedir()` answers from $HOME on POSIX.
const realHome = os.homedir();

const runRoot = process.env.DOJO_TEST_HOME_ROOT as string;
const workerId = process.env.VITEST_POOL_ID ?? process.env.VITEST_WORKER_ID ?? 'x';
const home = path.join(runRoot, `w${workerId}-${process.pid}`);

fs.mkdirSync(path.join(home, '.dojo'), { recursive: true });

process.env.DOJO_HOME = home;
process.env.HOME = home;
process.env.USERPROFILE = home;

// Our own direct calls throw, so a bypass of `src/home.ts` is loud. Third-party code (it resolves the home at
// module load) gets the scratch home. A test that needs the real one asks `__dojoRealHomedir`.
const realHomedir = (): string => realHome;
(globalThis as Record<string, unknown>).__dojoRealHomedir = realHomedir;

/** Who asks: `src/home.ts` (the one place allowed to), third-party code, or anything else under packages/server. */
function classifyCaller(): 'sanctioned' | 'third-party' | 'banned' {
  const frames = (new Error().stack ?? '').split('\n').slice(2);
  const caller = frames.find((f) => !f.includes('vitest.setup.ts'));
  if (caller === undefined) return 'third-party';
  if (/[/\\]src[/\\]home\.ts/.test(caller)) return 'sanctioned';
  if (!caller.includes('/packages/server/') || caller.includes('/node_modules/')) return 'third-party';
  return 'banned';
}

Object.defineProperty(os, 'homedir', {
  configurable: true,
  writable: true,
  value: function patchedHomedir(): string {
    const who = classifyCaller();
    if (who === 'sanctioned' && process.env.VITEST === undefined) return realHomedir();
    if (who === 'third-party') return home;
    throw new Error(
      'REAL-HOME TRIPWIRE: os.homedir() was called directly during a test run.\n' +
        '  Nothing in packages/server may call it except src/home.ts. Use homeDir() from\n' +
        "  '../home.js' instead: it honours DOJO_HOME, which is how tests get a throwaway\n" +
        "  home instead of writing into the developer's real ~/.dojo.\n" +
        `  This worker's home is ${home}.\n` +
        '  (If you genuinely need the real value in a test: globalThis.__dojoRealHomedir().)',
    );
  },
});

// No test may start a real agent CLI or carry a real credential: keys and session variables are scrubbed, the SDK
// package is mocked to throw, and `vitest.test-nets.cjs` nets child processes and the network.
// Planted attempts: `src/__tests__/no-test-reaches-a-real-agent-cli.test.ts`, `the-test-nets-reach-every-process.test.ts`
// and `no-test-can-run-the-real-imessage-programs.test.ts`.

import { createRequire, syncBuiltinESMExports } from 'node:module';
import http from 'node:http';
import { afterAll, afterEach, vi } from 'vitest';

const SCRUBBED_ENV = /^(CLAUDE_CODE_|CLAUDECODE$|ANTHROPIC_|OPENAI_|OPENROUTER_|DEEPSEEK_|GEMINI_|GOOGLE_API_KEY$|GOOGLE_APPLICATION_CREDENTIALS$|MISTRAL_|GROQ_|XAI_|AWS_ACCESS_KEY_ID$|AWS_SECRET_ACCESS_KEY$|AWS_SESSION_TOKEN$)/;
for (const key of Object.keys(process.env)) {
  if (SCRUBBED_ENV.test(key)) delete process.env[key];
}

const { AGENT_CLI_NET_MESSAGE } = createRequire(import.meta.url)('./vitest.test-nets.cjs') as { AGENT_CLI_NET_MESSAGE: string };

// A test of the in-tree transport scripts `query()` through `globalThis.__scriptedAgentSdk`, never a mock of its own;
// it is reset before every file.
(globalThis as { __scriptedAgentSdk?: unknown }).__scriptedAgentSdk = undefined;
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: (args: unknown) => {
    const script = (globalThis as { __scriptedAgentSdk?: { query?: (a: unknown) => unknown } }).__scriptedAgentSdk;
    if (typeof script?.query === 'function') return script.query(args);
    throw new Error(AGENT_CLI_NET_MESSAGE);
  },
}));

// No test reaches the real launchctl, brew or Ollama app: a test puts its fake in `globalThis.__fakeOllamaHost`
// (`useOllamaHost` in `src/services/__tests__/fake-mac.ts`), reset before every file.
(globalThis as { __fakeOllamaHost?: unknown }).__fakeOllamaHost = undefined;
vi.mock('./src/services/ollama-host.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getOllamaHost: () => (globalThis as { __fakeOllamaHost?: unknown }).__fakeOllamaHost ?? null,
}));

// Real timers a file leaves armed are cleared when it ends, so none fires into a closed test database.
type RealTimers = { setTimeout: typeof setTimeout; setInterval: typeof setInterval; clearTimeout: typeof clearTimeout };
const g = globalThis as typeof globalThis & { __realTimers?: RealTimers };
const real = (g.__realTimers ??= { setTimeout: g.setTimeout, setInterval: g.setInterval, clearTimeout: g.clearTimeout });
const armed = new Set<ReturnType<typeof setTimeout>>();
g.setTimeout = ((fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
  const t = real.setTimeout((...a: unknown[]) => { armed.delete(t); fn(...a); }, ms, ...args);
  armed.add(t);
  return t;
}) as typeof setTimeout;
g.setInterval = ((...a: Parameters<typeof setInterval>) => { const t = real.setInterval(...a); armed.add(t); return t; }) as typeof setInterval;
afterAll(() => { for (const t of armed) real.clearTimeout(t); armed.clear(); });
// After every test, on the real clock: one turn of the event loop, so the runner's messages are read between tests that
// never yield, and the end of every import still loading, so the next test's `vi.resetModules()` cannot cut one in half.
afterEach(() => vi.dynamicImportSettled());

// A test's stub server never closes an idle connection, so a client reusing the socket after a slow step cannot fail.
const createServer = http.createServer;
http.createServer = ((...a: unknown[]) => Object.assign((createServer as (...x: unknown[]) => http.Server)(...a), { keepAliveTimeout: 0 })) as typeof http.createServer;
syncBuiltinESMExports();
