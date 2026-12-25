import { moods, Signals } from './motion';
import { Portrait } from './portrait';
import type { OrbEngine, OrbEmotionName, OrbTaskName, OrbTaskOpts } from './types';

class Engine implements OrbEngine {
  private s = new Signals('full');
  private impulse = 0;
  private portrait: Portrait;
  private frameId = 0;
  private layout = true;
  private dirty = true;
  private destroyed = false;
  private paused = false;
  private expiry?: number;
  private cleanup: () => void;

  constructor(root: HTMLElement, sky: HTMLCanvasElement, stage: HTMLElement, private onActivity?: (value: string) => void) {
    this.portrait = new Portrait(root, sky, this.s, this.resize);
    this.cleanup = this.observe(root, stage);
    this.request();
  }

  private request() {
    if (!this.frameId && !this.destroyed && !this.paused && !document.hidden) this.frameId = requestAnimationFrame(this.draw);
  }

  private draw = () => {
    this.frameId = 0;
    if (this.destroyed || document.hidden) return;
    if (this.layout) {
      const changed = this.portrait.layout();
      if (changed) this.dirty = true;
      else if (!this.dirty && this.s.still) {
        this.layout = false;
        return;
      }
    }
    if (this.dirty) {
      this.portrait.update();
      const s = this.s;
      this.onActivity?.(s.task || s.away ? s.activity : s.voiceStatus);
    }
    this.portrait.paint(this.impulse);
    this.layout = this.dirty = false;
    this.impulse = 0;
  };

  private press(gain: number) {
    if (this.s.still || document.hidden) return;
    this.impulse = Math.max(this.impulse, gain);
    this.request();
  }

  private change<K extends keyof Signals>(key: K, value: Signals[K]) {
    if (this.s[key] === value) return;
    this.s[key] = value;
    this.dirty = true;
    this.request();
  }

  private observe(root: HTMLElement, stage: HTMLElement) {
    const controller = new AbortController();
    const opts = { signal: controller.signal, passive: true };
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const reduce = () => this.change('reduced', media.matches);
    reduce();
    media.addEventListener?.('change', reduce);
    this.visibility(root, stage, opts.signal);
    const resize = new ResizeObserver(this.resize);
    resize.observe(root);
    resize.observe(stage);
    const theme = new MutationObserver(this.resize);
    theme.observe(document.documentElement, { attributeFilter: ['data-theme'] });
    window.addEventListener('resize', this.resize, opts);
    window.addEventListener('pointermove', e => {
      if (this.s.still || document.hidden || e.pointerType === 'touch') return;
      this.s.px = 2 * e.clientX / innerWidth - 1;
      this.s.py = 2 * e.clientY / innerHeight - 1;
      this.request();
    }, opts);
    const hit = stage.querySelector('.dojo3-orb-hit');
    hit?.addEventListener('pointerenter', () => { this.pointer('hover', true); }, opts);
    hit?.addEventListener('pointerleave', () => { this.pointer('hover', false); }, opts);
    hit?.addEventListener('pointerdown', () => this.press(.72), opts);
    hit?.addEventListener('click', e => { if (!(e as MouseEvent).detail) this.press(.72); }, opts);
    stage.addEventListener('focusin', e => {
      this.pointer('writing', e.target instanceof Element && e.target.matches('.composer__input'));
    }, opts);
    stage.addEventListener('focusout', () => { this.pointer('writing', false); }, opts);
    return () => {
      controller.abort();
      media.removeEventListener?.('change', reduce);
      resize.disconnect();
      theme.disconnect();
    };
  }

  private visibility(root: HTMLElement, stage: HTMLElement, signal: AbortSignal) {
    let inside = true;
    const check = () => {
      const style = getComputedStyle(root);
      const paused = document.hidden || !inside || style.visibility === 'hidden' || style.display === 'none'
        || style.opacity === '0' || !!root.closest('[hidden]');
      if (paused === this.paused) return;
      this.paused = paused;
      stage.classList.toggle('orb-paused', paused);
      if (this.frameId) cancelAnimationFrame(this.frameId);
      this.frameId = 0;
      if (paused) this.portrait.hide();
      else {
        this.dirty = true;
        this.resize();
      }
    };
    const observer = new IntersectionObserver(entries => {
      inside = entries[entries.length - 1].isIntersecting;
      check();
    });
    observer.observe(root);
    const attrs = new MutationObserver(check);
    for (const el of new Set([root, stage, root.closest('.dojo3-stage')])) {
      if (el) attrs.observe(el, { attributeFilter: ['hidden', 'class', 'style'] });
    }
    document.addEventListener('visibilitychange', check, { signal });
    window.addEventListener('resize', check, { signal });
    root.addEventListener('transitionend', check, { signal });
    signal.addEventListener('abort', () => { observer.disconnect(); attrs.disconnect(); });
    check();
  }

  private pointer(key: 'hover' | 'writing', on: boolean) {
    this.s[key] = on;
    if (!this.s.still) this.request();
  }

  resize = () => {
    this.layout = true;
    this.request();
  };

  setState: OrbEngine['setState'] = name => this.change('state', name);
  setRest: OrbEngine['setRest'] = name => this.change('rest', name);
  setQuality: OrbEngine['setQuality'] = quality => this.change('quality', quality);
  setNoteGlyph: OrbEngine['setNoteGlyph'] = name => this.change('note', name);
  setAlert: OrbEngine['setAlert'] = level => this.change('alert', level);
  setHue: OrbEngine['setHue'] = hue => {
    this.change('hue', hue !== null && hue >= 0 && hue <= 360 ? hue : 194);
  };
  setEnv: OrbEngine['setEnv'] = level => {
    this.s.env = level === null || !Number.isFinite(level) ? null : Math.max(0, Math.min(1, level));
    if (!this.s.still && (this.s.state === 'speaking' || this.s.state === 'listening')) this.request();
  };
  pulse() { this.press(1); }

  setEmotion(name: OrbEmotionName | null | 'none') {
    window.clearTimeout(this.expiry);
    const next = name === 'none' ? null : name;
    this.change('emotion', next);
    if (!next) return;
    const mood = moods[next];
    if (mood.impulse) this.press(mood.impulse);
    this.expiry = window.setTimeout(() => this.change('emotion', null), mood.duration);
  }

  startTask(name: OrbTaskName, { progress }: OrbTaskOpts = {}) {
    this.change('task', name);
    const known = progress !== undefined && progress >= 0 && progress <= 1;
    this.change('progress', known && !this.s.ambient ? progress : null);
  }

  endTask(name?: OrbTaskName) {
    if (name && this.s.task !== name) return;
    this.change('task', null);
    this.change('progress', null);
  }

  destroy() {
    this.destroyed = true;
    window.clearTimeout(this.expiry);
    if (this.frameId) cancelAnimationFrame(this.frameId);
    this.portrait.destroy();
    this.cleanup();
  }
}

export function createOrbEngine(root: HTMLElement, sky: HTMLCanvasElement, stage: HTMLElement, onActivity?: (value: string) => void): OrbEngine {
  return new Engine(root, sky, stage, onActivity);
}
