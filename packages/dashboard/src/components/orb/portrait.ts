import type { Signals } from './motion';
import { paintSky } from './sky';
import { Surface } from './surface';

export class Portrait {
  private globe: HTMLDivElement;
  private bar: HTMLDivElement;
  private marks: SVGSVGElement;
  private skyKey = '';
  private surface?: Surface;
  private day = false;
  private rim = '';
  private diameter = 0;
  private settle?: number;
  private lastBox = '';
  private invalidate = () => { this.skyKey = ''; this.resize(); };

  constructor(private root: HTMLElement, private sky: HTMLCanvasElement, private s: Signals, private resize: () => void) {
    sky.addEventListener('contextrestored', this.invalidate);
    this.globe = this.part('.orb-globe');
    this.bar = this.part('.orb-progress');
    this.marks = this.part('.orb-marks');
  }

  private part<T extends Element>(selector: string) {
    return this.root.querySelector<T>(selector)!;
  }

  layout() {
    const box = this.root.getBoundingClientRect();
    const shape = [box.x, box.y, box.width, this.sky.clientWidth, this.sky.clientHeight].join();
    const compact = box.width > 0 && box.width <= 48;
    const changed = this.s.compact !== compact;
    this.s.compact = compact;
    if (this.lastBox && shape !== this.lastBox) {
      this.lastBox = shape;
      window.clearTimeout(this.settle);
      this.settle = window.setTimeout(() => { this.settle = undefined; this.resize(); }, 110);
      return changed;
    }
    if (this.settle) return changed;
    this.lastBox = shape;
    this.diameter = box.width;
    const light = document.documentElement.dataset.theme === 'daylight'
      || getComputedStyle(document.documentElement).colorScheme === 'light';
    this.day = light;
    const key = [box.x, box.y, box.width, this.sky.clientWidth, this.sky.clientHeight, devicePixelRatio, light].join();
    if (this.skyKey === key) return false;
    this.skyKey = key;
    paintSky(this.sky, box, light);
    return true;
  }

  update() {
    const s = this.s;
    const mark = s.mark ?? (s.ambient ? s.task : null);
    const status = mark === 'dreamer' || mark === 'healer';
    const data = this.root.dataset;
    this.root.style.setProperty('--orb-hue', String(s.hue));
    data.state = s.state;
    data.mood = s.mood ?? '';
    data.task = s.task ?? '';
    data.rim = s.rim >= 1 ? 'error' : s.rim > 0 ? 'warning' : '';
    this.rim = s.rim ? getComputedStyle(this.root).getPropertyValue(s.rim >= 1 ? '--error' : '--warn').trim() : '';
    data.motion = s.still ? 'still' : s.quality;
    data.compact = String(s.compact);
    this.root.toggleAttribute('data-away-ease', s.away && !s.frozen);
    this.globe.setAttribute('aria-label', s.description);
    const line = this.root.parentElement?.querySelector('.room-activity');
    const activity = s.task || s.away ? s.activity : s.voiceStatus;
    if (line && line.textContent !== activity) line.textContent = activity;
    this.marks.classList.toggle('orb-status', status);
    this.marks.querySelectorAll<SVGElement>('[data-mark]').forEach(el => {
      el.style.display = el.dataset.mark === mark ? '' : 'none';
    });
    this.marks.querySelectorAll<SVGElement>('[data-feeling]').forEach(el => {
      el.style.opacity = !mark && s.state === 'idle' && el.dataset.feeling === s.mood ? '1' : '0';
    });
    const ring = this.part<SVGCircleElement>('.orb-fraction');
    ring.style.strokeDasharray = `${s.progress ?? 0} 1`;
    ring.style.visibility = s.progress ? 'visible' : 'hidden';
    this.progress();
  }

  private progress() {
    const { job, progress, still } = this.s;
    const sweep = !!job && !still && progress === null;
    const visible = !!job && (sweep || progress !== null);
    this.bar.classList.toggle('is-on', visible);
    this.bar.classList.toggle('is-indeterminate', sweep);
    this.bar.setAttribute('aria-hidden', String(!visible));
    if (progress === null) this.bar.removeAttribute('aria-valuenow');
    else this.bar.setAttribute('aria-valuenow', String(Math.round(progress * 100)));
    this.bar.style.setProperty('--fraction', String(progress ?? .32));
  }

  paint(impulse: number) {
    this.surface ??= new Surface(this.root);
    this.surface.update({ signals: this.s, diameter: this.diameter, impulse, rim: this.rim, day: this.day });
  }

  hide() { this.surface?.update(null); }
  destroy() {
    window.clearTimeout(this.settle);
    this.sky.removeEventListener('contextrestored', this.invalidate);
    this.surface?.destroy();
  }
}
