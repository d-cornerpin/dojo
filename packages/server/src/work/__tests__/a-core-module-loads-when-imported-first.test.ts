// A core module can be the first thing a fresh process imports: no module-scope read of another module's
// value meets that module mid-initialization inside an import cycle. A vitest worker already holds the
// graph, so each arm imports its module in a fresh child through the repo's own `tsx`.
import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** `packages/server/src/memory/__tests__` → the repo root. */
const REPO_ROOT = path.resolve(HERE, '..', '..', '..', '..', '..');
const TSX = path.join(REPO_ROOT, 'node_modules', '.bin', 'tsx');
const SERVER_SRC = path.resolve(HERE, '..', '..');

/** Import ONE module first in a fresh ESM process; the child's verdict is `'OK'` or `THROW|<message>`.
 *  Async, so the vitest worker keeps answering the runner while the child boots. */
function importsCleanlyAlone(relFromServerSrc: string): Promise<string> {
  const target = path.join(SERVER_SRC, relFromServerSrc);
  expect(fs.existsSync(target), `${relFromServerSrc} exists`).toBe(true);
  expect(fs.existsSync(TSX), `the repo's own tsx is present at ${TSX}`).toBe(true);
  return new Promise((resolve, reject) => {
    const proc = spawn(TSX, ['-e', `
    import(${JSON.stringify(target)})
      .then(() => console.log('OK'))
      .catch((e) => console.log('THROW|' + (e && e.message ? String(e.message).split('\\n')[0] : String(e))));
  `], { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => { stdout += String(d); });
    proc.stderr.on('data', (d) => { stderr += String(d); });
    const hardStop = setTimeout(() => proc.kill('SIGKILL'), 180_000);
    proc.on('close', () => {
      clearTimeout(hardStop);
      const lines = stdout.trim().split('\n').filter(Boolean);
      const verdict = lines.reverse().find((l) => l === 'OK' || l.startsWith('THROW|'));
      if (!verdict) {
        reject(new Error(`the child printed no verdict for ${relFromServerSrc}\nstdout: ${stdout}\nstderr: ${stderr}`));
        return;
      }
      resolve(verdict);
    });
  });
}

// ── THE GRAPH, AND A POOLED PROBE OVER IT (the census arm below) ────────────────────────────
/** Resolve a `./x.js` specifier written in TypeScript back to the `.ts` file it means. */
function resolveTs(p: string): string | null {
  for (const c of [p, p.replace(/\.js$/, '.ts'), p.replace(/\.js$/, '/index.ts'), `${p}.ts`, `${p}/index.ts`]) {
    if (c.endsWith('.ts') && fs.existsSync(c)) return c;
  }
  return null;
}

const importCache = new Map<string, string[]>();
/** The relative VALUE imports of one module. `import type` is skipped: it is erased at compile
 *  time, so it cannot evaluate anything and cannot take part in a dead zone. */
function relativeValueImports(file: string): string[] {
  const hit = importCache.get(file);
  if (hit) return hit;
  const src = fs.readFileSync(file, 'utf8');
  const out: string[] = [];
  for (const re of [
    /(?:^|\n)\s*(?:import|export)(?!\s+type\b)[^;'"]*?from\s*['"](\.[^'"]+)['"]/g,
    /(?:^|\n)\s*import\s*['"](\.[^'"]+)['"]/g,
  ]) {
    for (const m of src.matchAll(re)) out.push(m[1]);
  }
  const resolved = [...new Set(out.map((r) => resolveTs(path.resolve(path.dirname(file), r))).filter(
    (x): x is string => x !== null))];
  importCache.set(file, resolved);
  return resolved;
}

/** Every module reachable from `memory/assembler.ts` by relative value imports, itself included. */
function assemblerGraph(): string[] {
  const seen = new Set<string>();
  const stack = [path.join(SERVER_SRC, 'memory', 'assembler.ts')];
  while (stack.length) {
    const cur = stack.pop()!;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const n of relativeValueImports(cur)) stack.push(n);
  }
  return [...seen].sort();
}

/** Probe many modules, each FIRST in its own fresh process, a few at a time. Returns the ones
 *  that threw, keyed by their path relative to `src/`, with the first line of the throw. */
async function censusOfFirstImportThrows(modules: string[], concurrency = 12): Promise<Map<string, string>> {
  const throwers = new Map<string, string>();
  const queue = [...modules];
  const child = (target: string) => new Promise<void>((resolve) => {
    const proc = spawn(TSX, ['-e', `import(${JSON.stringify(target)})`
      + `.then(() => console.log('OK'))`
      + `.catch((e) => console.log('THROW|' + String((e && e.message) || e).split(String.fromCharCode(10))[0]))`],
      { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    proc.stdout.on('data', (d) => { out += String(d); });
    const hardStop = setTimeout(() => proc.kill('SIGKILL'), 120_000);
    proc.on('close', () => {
      clearTimeout(hardStop);
      const rel = path.relative(SERVER_SRC, target);
      const verdict = out.trim().split('\n').reverse().find((l) => l === 'OK' || l.startsWith('THROW|'));
      // No verdict at all is NOT silently a pass: the child died without answering.
      if (!verdict) throwers.set(rel, 'no verdict: the child died without answering');
      else if (verdict.startsWith('THROW|')) throwers.set(rel, verdict.slice('THROW|'.length));
      resolve();
    });
  });
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (queue.length) await child(queue.shift()!);
  }));
  return throwers;
}

const CORE_ENTRIES = [
  'memory/assembler.ts', 'memory/message-store.ts', 'work/ask-settlement.ts', 'work/call-off.ts',
  'agent/v2/channel-sender.ts', 'scheduler/runner.ts', 'tracker/pm-agent.ts',
];

describe('a core module loads when imported first', () => {
  for (const entry of CORE_ENTRIES) {
    it(`${entry} initializes when imported first in a fresh process`, async () => {
      expect(await importsCleanlyAlone(entry)).toBe('OK');
    }, 200_000);
  }
});

// The census: every module reachable from `memory/assembler.ts`, each imported first in a fresh process.
describe('every module in the assembler graph loads when imported first', () => {
  it('none of them throws', async () => {
    const graph = assemblerGraph();
    expect(graph.length, 'the assembler graph is enumerated').toBeGreaterThan(400);
    const throwers = await censusOfFirstImportThrows(graph);
    expect([...throwers].map(([m, e]) => `${m} :: ${e}`).sort()).toEqual([]);
  }, 900_000);
});
