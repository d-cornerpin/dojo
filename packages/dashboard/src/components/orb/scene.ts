import { Motion, Signals } from './motion';
import { artContext, beam, layer, loop, paintGlass, type Canvas, type C } from './paint';
import { palette } from './palette';
import { lightLayer } from './light';

export interface Snapshot {
  signals: Signals;
  diameter: number;
  impulse: number;
  rim: string;
  day: boolean;
}

export class Scene {
  private s = new Signals('full');
  private m = new Motion(this.s);
  private base = layer();
  private plume = layer();
  private drawLight?: (motion: Motion) => void;
  private art = '';
  private light = '';
  private c?: C;
  private id = 0;
  private last = 0;
  private due = 0;
  private rim = '';
  private day = false;

  private input: Snapshot | null = null;
  private previous?: Canvas;
  private blend = 1;
  private doze = 0;
  private lost = new Set<EventTarget>();
  private listeners = new AbortController();

  constructor(private canvas: Canvas) {
    for (const target of [canvas, this.base, this.plume] as EventTarget[]) {
      const options = { signal: this.listeners.signal };
      target.addEventListener('contextlost', () => {
        this.lost.add(target);
        this.stop();
      }, options);
      target.addEventListener('contextrestored', () => {
        this.lost.delete(target);
        this.art = this.light = '';
        this.previous = undefined;
        this.update(this.input);
      }, options);
    }
  }

  private stop() {
    if (this.id) cancelAnimationFrame(this.id);
    this.id = this.last = this.due = 0;
  }

  destroy() {
    this.stop();
    this.listeners.abort();
  }

  update(input: Snapshot | null) {
    this.input = input;
    if (!input || this.lost.size) return this.stop();
    const away = this.s.away;
    Object.assign(this.s, input.signals);
    this.rim = input.rim;
    this.day = input.day;
    this.m.press(input.impulse);
    this.prepare(input.diameter);
    if (away !== this.s.away) this.doze = 0;
    if (this.s.frozen || (this.s.away && this.doze >= 1)) {
      this.stop();
      this.paint(0);
    } else if (!this.id) this.id = requestAnimationFrame(this.frame);
  }

  private prepare(diameter: number) {
    const lite = this.s.quality === 'lite';
    const shift = this.s.shift;
    const size = Math.max(128, Math.min(lite ? 448 : 840, Math.round(diameter * (lite ? 1.65 : 2.8))));
    const key = [size, shift].join();
    const light = [key, lite, this.day].join();
    if (this.light === light) return;
    this.light = light;
    const color = palette(shift);
    if (this.art !== key) {
      if (this.art && !this.s.still && Number(this.art.split(',')[1]) !== shift) {
        this.previous = layer();
        artContext(this.previous, this.canvas.width).drawImage(this.canvas, -280, -280, 560, 560);
        this.blend = 0;
      }
      this.art = key;
      paintGlass(artContext(this.base, size), artContext(this.plume, size), color);
      this.c = artContext(this.canvas, size);
    }
    if (!this.c) return;
    this.drawLight = lightLayer(this.c, color, lite, this.day);
  }

  private frame = (now: number) => {
    if (now >= this.due - 1) {
      this.paint(this.last ? Math.min(.1, (now - this.last) / 1000) : 1 / 30);
      this.last = now;
      const interval = 1000 / this.s.rate;
      this.due = (this.due && now - this.due < interval ? this.due : now) + interval;
    }
    if (this.s.away && this.doze >= 1) this.stop();
    else this.id = requestAnimationFrame(this.frame);
  };

  private paint(dt: number) {
    const c = this.c, m = this.m;
    if (!c) return;
    if (this.s.away) this.doze += dt;
    m.advance(dt);
    c.clearRect(-280, -280, 560, 560);
    c.save();
    m.pose(c);
    c.drawImage(this.base, -280, -280, 560, 560);
    c.globalCompositeOperation = 'screen';
    if (!this.s.muted) {
      c.save();
      m.fibres(c);
      c.drawImage(this.plume, -280, -280, 560, 560);
      c.restore();
    }
    this.drawLight?.(m);
    if (this.s.task === 'image') beam(c, 69, 68, 153, 122, '#ff7642', .72);
    if (m.turn > .01) {
      c.globalCompositeOperation = 'source-over';
      loop(c, 199);
      c.fillStyle = `rgba(10,19,47,${m.turn * .25})`;
      c.fill();
      c.globalCompositeOperation = 'screen';
    }
    this.lens(c);
    if (this.rim && this.input) {
      c.globalCompositeOperation = 'source-over';
      // A thin ring, never under two pixels, set off from the glass by a gap.
      const [width, gap] = this.s.compact ? [30, 12] : [Math.max(5.5, 800 / this.input.diameter), 4];
      loop(c, 202 + gap + width / 2);
      c.strokeStyle = this.day ? '#ffffffdc' : '#08152fdc';
      c.lineWidth = width + 2 * gap;
      c.stroke();
      c.strokeStyle = this.rim;
      c.lineWidth = width;
      c.stroke();
    }
    c.restore();
    if (this.previous) {
      this.blend = this.s.still ? 1 : Math.min(1, this.blend + dt / .635);
      c.save();
      c.globalAlpha = 1 - this.blend ** 2 * (3 - 2 * this.blend);
      c.drawImage(this.previous, -280, -280, 560, 560);
      c.restore();
      if (this.blend === 1) this.previous = undefined;
    }
  }

  private lens(c: C) {
    c.save();
    loop(c, 199);
    c.clip();
    beam(c, -54, -154, 184, this.day ? 236 : 156, '#c5fdff', this.day ? .58 : .34);
    if (this.day) {
      c.fillStyle = '#90caff33';
      c.fillRect(-200, -200, 400, 400);
    }
    beam(c, 60, 202, 126, 80, '#e0cfff', .28);
    c.rotate(-.47 + this.m.x * .2);
    beam(c, -94, -138, 91, 14, '#efffff', this.day ? .52 : .24);
    c.restore();
  }
}
