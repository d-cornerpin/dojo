// A stand-in for Ollama's scheduler (v0.40.25, server/sched.go): one load at a time, a lifetime kept per runner and
// changed only by a request that names one, eviction of the shortest lifetime first, a load thrown away when its
// client hangs up. `minuteMs` shortens the keep-alive clock only; loads run in real time.
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Spec { bytes: number; loadMs: number; runMs?: number }
interface Runner { tag: string; bytes: number; life: number; ref: number; timer?: NodeJS.Timeout }
interface Want { tag: string; life: number | undefined; gone: () => boolean; onGone: (f: () => void) => void; got: () => void; lost: () => void }

export class StandIn {
  loaded = new Map<string, Runner>();
  log: string[] = [];
  bodies: Array<{ path: string; body: any; ms?: number; status?: number }> = [];
  loads: Record<string, number> = {};
  thrownAway: Record<string, number> = {};
  evicted: string[] = [];
  private queue: Want[] = []; private busy = false;
  private server!: http.Server; url = '';
  private t0 = Date.now();
  constructor(readonly specs: Record<string, Spec>, readonly room = Infinity, readonly minuteMs = 60_000, readonly defaultLife = 5) {}
  private note(s: string): void { this.log.push(`${((Date.now() - this.t0) / 1000).toFixed(2)}s ${s}`); }
  free(): number { return this.room - [...this.loaded.values()].reduce((n, r) => n + r.bytes, 0); }
  /** keep_alive in minutes; Infinity for a negative one; undefined when the request names none. */
  private life(v: unknown): number | undefined {
    if (v === undefined || v === null) return undefined;
    if (typeof v === 'number') return v < 0 ? Infinity : v / 60;
    const m = /^(-?\d+)([hms])$/.exec(String(v))!;
    return Number(m[1]) < 0 ? Infinity : Number(m[1]) * (m[2] === 'h' ? 60 : m[2] === 'm' ? 1 : 1 / 60);
  }
  preload(tag: string, life: number): void { const r: Runner = { tag, bytes: this.specs[tag].bytes, life, ref: 0 }; this.loaded.set(tag, r); this.arm(r); }
  private arm(r: Runner): void {
    clearTimeout(r.timer);
    if (r.life !== Infinity) r.timer = setTimeout(() => { if (r.ref === 0 && this.loaded.get(r.tag) === r) { this.loaded.delete(r.tag); this.note(`${r.tag} left after its lifetime`); } }, r.life * this.minuteMs);
  }
  private use(r: Runner, life: number | undefined): void { r.ref++; clearTimeout(r.timer); if (life !== undefined) r.life = life; }   // sched.go:543 useLoadedRunner
  done(tag: string): void { const r = this.loaded.get(tag); if (r) { r.ref--; if (r.ref === 0) this.arm(r); } }
  private runner(w: Want): void {
    const r = this.loaded.get(w.tag);
    if (r) { this.use(r, w.life); w.got(); return; }
    this.queue.push(w); void this.serve();
  }
  private async serve(): Promise<void> {   // sched.go:286 processPending
    if (this.busy) return; this.busy = true;
    try {
      for (let w = this.queue.shift(); w; w = this.queue.shift()) {
        if (w.gone()) { w.lost(); continue; }
        const now = this.loaded.get(w.tag);
        if (now) { this.use(now, w.life); w.got(); continue; }
        const spec = this.specs[w.tag];
        while (this.loaded.size > 0 && spec.bytes > this.free() * 0.8) {   // sched.go:614, findRunnerToUnload
          const idle = [...this.loaded.values()].sort((a, b) => a.life - b.life || a.tag.localeCompare(b.tag));
          const out = idle.find((r) => r.ref === 0);
          if (!out) { await new Promise((r) => setTimeout(r, 10)); continue; }
          clearTimeout(out.timer); this.loaded.delete(out.tag); this.evicted.push(out.tag); this.note(`${out.tag} evicted for ${w.tag}`);
        }
        this.loads[w.tag] = (this.loads[w.tag] ?? 0) + 1; this.note(`${w.tag} loads`);
        const cut = await new Promise<boolean>((resolve) => { const t = setTimeout(() => resolve(false), spec.loadMs); w.onGone(() => { clearTimeout(t); resolve(true); }); });
        if (cut) { this.thrownAway[w.tag] = (this.thrownAway[w.tag] ?? 0) + 1; this.note(`${w.tag} load thrown away`); w.lost(); continue; }   // llm/llama_server.go:1495
        const r: Runner = { tag: w.tag, bytes: spec.bytes, life: w.life ?? this.defaultLife, ref: 0 };
        this.loaded.set(w.tag, r); this.note(`${w.tag} ready`); this.use(r, undefined); w.got();
      }
    } finally { this.busy = false; }
  }
  /** `port` 0 takes any free one; a taken port rejects. */
  async start(port = 0): Promise<void> {
    this.server = http.createServer((req, res) => {
      let raw = ''; req.on('data', (c) => { raw += String(c); }); req.on('end', () => {
        const path = req.url ?? ''; const body = raw ? JSON.parse(raw) : {};
        const json = (o: unknown): void => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
        if (path === '/api/tags') return json({ models: Object.entries(this.specs).map(([name, s]) => ({ name, size: s.bytes })) });
        if (path === '/api/ps') return json({ models: [...this.loaded.values()].map((r) => ({ name: r.tag, size: r.bytes })) });
        if (!this.specs[body.model]) { res.writeHead(404); res.end('{}'); return; }
        const entry: { path: string; body: any; ms?: number } = { path, body }; this.bodies.push(entry); const at = Date.now();
        let closed = false; const ends: Array<() => void> = [];
        res.on('close', () => { if (!res.writableEnded) { closed = true; ends.forEach((f) => f()); } });
        this.runner({
          tag: body.model, life: this.life(body.keep_alive), gone: () => closed, onGone: (f) => { ends.push(f); }, lost: () => { /* its client is gone */ },
          got: () => { setTimeout(() => {
            this.done(body.model); entry.ms = Date.now() - at; if (closed) return;
            if (path === '/api/chat') { res.writeHead(200, { 'content-type': 'application/x-ndjson' }); res.end(`${JSON.stringify({ message: { role: 'assistant', content: 'I am sorting the photos' } })}\n${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 3, eval_count: 4 })}\n`); return; }
            if (path === '/v1/systemone') return json({ answers: Object.fromEntries(Object.keys(body.questions).map((k) => [k, { noul: 0.9 }])), usage: { input_tokens: 10 } });
            return json({ embedding: Array(768).fill(0.1) });
          }, this.specs[body.model].runMs ?? 20); },
        });
      });
    });
    await new Promise<void>((r, taken) => { this.server.once('error', taken); this.server.listen(port, '127.0.0.1', r); });
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  async stop(): Promise<void> { for (const r of this.loaded.values()) clearTimeout(r.timer); this.server.closeAllConnections(); await new Promise<void>((r) => this.server.close(() => r())); }
}
