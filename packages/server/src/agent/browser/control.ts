import { randomUUID } from 'node:crypto';
import type { Page, Dialog, ElementHandle } from 'playwright';
import { z } from 'zod';
import { BrowserFault, origin } from './observe.js';

// Playwright's own switch: a picture does not wait for a web font that may never arrive.
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1';
export function bounded<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('Timed out')), ms); })]).finally(() => clearTimeout(timer));
}
export const inputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('click'), x: z.number().min(0).max(1), y: z.number().min(0).max(1) }),
  z.object({ kind: z.literal('choose'), value: z.string().max(64), field: z.string().uuid() }),
  z.object({ kind: z.literal('scroll'), dy: z.number().min(-2000).max(2000) }),
  z.object({ kind: z.literal('text'), text: z.string().min(1).max(1024) }),
  z.object({
    kind: z.literal('key'),
    key: z.enum(['Enter', 'Tab', 'Backspace', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Delete']),
  }),
]);
type Input = z.output<typeof inputSchema>;
type Frame = { site: string; jpeg: Buffer; width: number; height: number; seq: number; epoch: number; };
type Viewer = { owner: string; id: string; last: number; page: Page; seq: number; };
export class Control {
  private viewer?: Viewer;
  private last?: { id: string; owner: string; };
  canRecover(owner: string, id: string) {
    return this.paused && this.last?.id === id && this.last.owner === owner;
  }
  private seq = 0;
  private frame?: Frame;
  private epoch = 0;
  private check?: ReturnType<typeof setTimeout>;
  private pending: Promise<unknown> = Promise.resolve();
  paused = false;
  width?: number;
  private questionRef?: Dialog;
  dialog?: { token: string; message: string; type: string; };
  field?: { id: string; type: string; choices?: string[]; };
  private focus?: ElementHandle;
  private paint?: () => void;
  private waiting = new Set<() => void>();
  private notify() {
    for (const fn of [...this.waiting]) fn();
  }
  private forgetField() {
    void this.focus?.dispose().catch(() => { });
    this.focus = undefined;
    this.field = undefined;
  }
  question(q: Dialog) {
    this.questionRef = q;
    this.dialog = { token: randomUUID(), message: q.message(), type: q.type() };
    this.notify();
  }
  dismiss() {
    void this.questionRef?.dismiss().catch(() => { });
    this.questionRef = undefined;
    this.dialog = undefined;
    this.notify();
  }
  async answer(owner: string, id: string, token: string, yes: boolean, text?: string) {
    this.valid(owner, id);
    if (!this.paused || !this.questionRef || token !== this.dialog?.token) throw new BrowserFault('Question changed.');
    const q = this.questionRef;
    this.dialog = undefined;
    this.questionRef = undefined;
    if (yes) await q.accept(text);
    else await q.dismiss();
    this.notify();
    this.paint?.();
  }
  private async captureFocus(p: Page) {
    this.forgetField();
    for (const frame of [...p.frames()].reverse()) {
      const h = await frame.$(':focus').catch(() => null);
      if (!h) continue;
      const meta = await h
        .evaluate((e) => {
          const el = e as unknown as {
            tagName: string;
            type: string;
            isContentEditable: boolean;
            options: { label: string; }[];
          };
          if (el.tagName === 'SELECT')
            return { type: 'select', choices: Array.from(el.options, (o) => o.label.slice(0, 120)).slice(0, 250) };
          if (!['INPUT', 'TEXTAREA'].includes(el.tagName) && !el.isContentEditable) return null;
          return { type: el.type || 'text' };
        })
        .catch(() => null);
      if (!meta) {
        await h.dispose().catch(() => { });
        continue;
      }
      this.focus = h;
      this.field = { id: randomUUID(), ...meta };
      this.notify();
      return;
    }
  }
  async wait(owner: string, id: string, after: number, signal: AbortSignal) {
    const f = this.read(owner, id);
    if (signal.aborted || (f && f.seq > after)) return f;
    if (this.waiting.size >= 3) throw new BrowserFault('A frame request is already outstanding.');
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waiting.delete(done);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, 1500);
      this.waiting.add(done);
      signal.addEventListener('abort', done, { once: true });
    });
    return this.read(owner, id);
  }
  get watching() {
    return !!this.viewer;
  }
  private get live() {
    return this.viewer && Date.now() - this.viewer.last < 14000;
  }
  private valid(owner: string, id: string) {
    if (!this.live || !this.viewer || this.viewer.owner !== owner || this.viewer.id !== id)
      throw new BrowserFault('Viewer expired. Reconnect.');
    this.viewer.last = Date.now();
    return this.viewer;
  }
  async detach() {
    const old = this.viewer;
    this.viewer = undefined;
    this.forgetField();
    this.notify();
    this.frame = undefined;
    clearInterval(this.check);
    if (old) await bounded(old.page.screencast.stop(), 600).catch(() => { });
    await bounded(this.pending, 900).catch(() => { });
  }
  signOut(owner?: string) {
    if (!owner || this.last?.owner === owner) this.last = undefined;
    this.revoke(owner);
  }
  revoke(owner?: string) {
    if (owner && this.last?.owner === owner) this.last = undefined;
    if (!owner || this.viewer?.owner === owner) void this.detach();
  }
  resetGeometry() {
    this.frame = undefined;
    this.epoch++;
    this.forgetField();
    this.notify();
  }
  async attach(page: Page, owner: string, take: boolean, width?: number) {
    if (!take && this.live && this.viewer?.owner !== owner) throw new BrowserFault('Another viewer is connected.');
    if (this.paused && !take) throw new BrowserFault('Resume owner control to continue.');
    if (take) this.paused = true;
    await this.detach();
    this.width = take ? width : undefined;
    if (take && !this.dialog) {
      const size = width ? { width, height: Math.min(850, Math.round(width * 1.45)) } : { width: 1280, height: 800 };
      await bounded(page.setViewportSize(size), 4500);
      this.resetGeometry();
      await bounded(this.captureFocus(page), 1000);
    }
    const viewer = { owner, page, id: randomUUID(), last: Date.now(), seq: 0 };
    this.viewer = viewer;
    this.last = { owner, id: viewer.id };
    try {
      // A window screencast may be shorter than the emulated page. Use it only as a paint signal.
      let reading = false, again = false;
      const capture = this.paint = async () => {
        if (this.viewer !== viewer || this.dialog) return;
        if (reading) { again = true; return; }
        reading = true;
        const size = page.viewportSize(), epoch = this.epoch;
        const jpeg = await page.screenshot({ type: 'jpeg', quality: 65, timeout: 1800 }).catch(() => null);
        if (size && jpeg && viewer === this.viewer && epoch === this.epoch && !this.frame?.jpeg.equals(jpeg)) {
          this.frame = { ...size, epoch, site: origin(page.url()), jpeg, seq: ++this.seq };
          this.notify();
        }
        // Taking a picture is itself a paint signal, so the next one waits.
        setTimeout(() => { reading = false; if (again) { again = false; void capture(); } }, 200).unref();
      };
      await capture();
      await bounded(page.screencast.start({ quality: 15, fps: 5, size: { width: 160, height: 100 }, onFrame: () => { void capture(); } }), 2000);
      if (this.viewer !== viewer) throw new BrowserFault('Disconnected.');
      this.check = setInterval(() => {
        if (!this.live) this.revoke();
      }, 3000);
      this.check.unref();
      return viewer.id;
    } catch (e) {
      if (this.viewer === viewer) await this.detach();
      throw e;
    }
  }
  read(owner: string, id: string) {
    this.valid(owner, id);
    return this.frame;
  }
  async end(owner: string, id: string, resume: boolean) {
    const viewer = this.valid(owner, id);
    await this.detach();
    if (!this.dialog && this.width && !viewer.page.isClosed())
      await bounded(viewer.page.setViewportSize({ width: 1280, height: 800 }), 1500).catch(() => { });
    if (resume) this.paused = false;
  }
  input(owner: string, id: string, epoch: number, seq: number, event: Input) {
    const send = async () => {
      const viewer = this.valid(owner, id),
        f = this.frame;
      if (!this.paused || this.dialog || seq <= viewer.seq) throw new BrowserFault('Refresh the page view.');
      viewer.seq = seq;
      const p = viewer.page;
      if (event.kind === 'click' || event.kind === 'scroll') {
        if (!f || f.epoch !== epoch) throw new BrowserFault('Page moved. Tap again.');
        if (event.kind === 'scroll') await p.mouse.wheel(0, event.dy);
        else {
          await p.mouse.click(Math.min(f.width - 1, event.x * f.width), Math.min(f.height - 1, event.y * f.height));
          if (!this.dialog) await this.captureFocus(p);
        }
        return;
      }
      if (event.kind === 'text') {
        if (epoch !== this.epoch) throw new BrowserFault('Page changed. Check the field.');
        // Re-read focus for each character. OTP sites commonly replace the input or tab forward.
        const target = origin(p.url());
        for (const ch of event.text) {
          if (this.viewer !== viewer || epoch !== this.epoch || target !== origin(p.url())) throw new BrowserFault('Page changed.');
          if (!this.focus || !await this.focus.evaluate(e => e.isConnected && e.matches(':focus')).catch(() => false)) await this.captureFocus(p);
          if (!this.focus || this.field?.type === 'select' || this.viewer !== viewer || epoch !== this.epoch) throw new BrowserFault('Select the field again.');
          const box = this.focus, single = await box.evaluate(e => (e as unknown as { maxLength: number; }).maxLength === 1);
          await p.keyboard.insertText(ch);
          // A one-digit box hands the cursor on in its own time.
          for (let i = 0; single && i < 10 && await box.evaluate(e => e.matches(':focus')).catch(() => false); i++) await p.waitForTimeout(20);
        }
      } else if (event.kind === 'choose') {
        const h = this.focus;
        if (!h || !await h.evaluate(e => e.isConnected && e.matches(':focus')).catch(() => false)) throw new BrowserFault('Select the field again.');
        if (this.field?.id !== event.field) throw new BrowserFault('Select the field again.');
        if (this.field.type === 'select') await h.selectOption({ index: Number(event.value) });
        else await h.fill(event.value);
        this.forgetField();
      } else {
        if (f?.epoch !== epoch) throw new BrowserFault('Page changed. Check the field again.');
        await p.keyboard.press(event.key);
        if (!this.dialog) await this.captureFocus(p);
      }
    };
    // A tap that opened a site question is made; the question waits for its answer.
    const deliver = () => bounded(send(), 5000).catch(e => { if (e instanceof BrowserFault || !this.dialog) throw e; });
    this.pending = this.pending.then(deliver, deliver);
    return this.pending;
  }
}
