// A core module can be the first thing a fresh process imports: no module-scope read of another module's
// value meets that module mid-initialization inside an import cycle. A vitest worker already holds the
// graph, so each module is imported in a fresh child through the repo's own `tsx`.
import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** `packages/server/src/work/__tests__` → the repo root. */
const REPO_ROOT = path.resolve(HERE, '..', '..', '..', '..', '..');
const TSX = path.join(REPO_ROOT, 'node_modules', '.bin', 'tsx');
const SERVER_SRC = path.resolve(HERE, '..', '..');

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

/** Every module reachable from the core roots by relative value imports. */
function coreGraph(): string[] {
  const seen = new Set<string>();
  const stack = CORE_ROOTS.map((r) => path.join(SERVER_SRC, r));
  while (stack.length) {
    const cur = stack.pop()!;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const n of relativeValueImports(cur)) stack.push(n);
  }
  return [...seen].sort();
}

/** The modules that sit in an import cycle (Tarjan's strongly connected components of size two or more). Only
 *  these can meet another module mid-initialization, whichever module a process imports first. */
function cycleMembers(graph: string[]): string[] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const members: string[] = [];
  const visit = (v: string): void => {
    index.set(v, index.size);
    low.set(v, index.get(v)!);
    stack.push(v);
    for (const w of relativeValueImports(v)) {
      if (!index.has(w)) { visit(w); low.set(v, Math.min(low.get(v)!, low.get(w)!)); }
      else if (stack.includes(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) !== index.get(v)) return;
    const component = stack.splice(stack.indexOf(v));
    if (component.length > 1) members.push(...component);
  };
  for (const v of graph) if (!index.has(v)) visit(v);
  return members.sort();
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

const CORE_ROOTS = ['memory/assembler.ts', 'scheduler/runner.ts'];

// The census: every module in an import cycle of the core graph, each imported first in a fresh process.
describe('every module in an import cycle of the core graph loads when imported first', () => {
  it('none of them throws', async () => {
    const graph = coreGraph();
    expect(graph.length, 'the core graph is enumerated').toBeGreaterThan(400);
    const members = cycleMembers(graph);
    expect(members, 'the assembler sits in a cycle').toContain(path.join(SERVER_SRC, 'memory', 'assembler.ts'));
    const roots = CORE_ROOTS.map((r) => path.join(SERVER_SRC, r));   // a root outside every cycle is probed too
    const throwers = await censusOfFirstImportThrows([...new Set([...members, ...roots])]);
    expect([...throwers].map(([m, e]) => `${m} :: ${e}`).sort()).toEqual([]);
  }, 900_000);
});
