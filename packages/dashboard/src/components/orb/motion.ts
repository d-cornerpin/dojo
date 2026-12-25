import type { OrbEmotionName, OrbQuality, OrbStateName, OrbTaskName } from './types';
import { cos, sin, PI, type C } from './paint';

interface Mood {
  duration: number;
  impulse?: number;
  speed?: number;
  height?: number;
  squash?: number;
  lift?: number;
  lean?: number;
  tint?: number;
  glow?: number;
}

export const moods: Record<OrbEmotionName, Mood> = {
  startled: { duration: 1750, impulse: 1, squash: .03, height: 1.45 },
  joyous: { duration: 3100, height: 1.4, speed: 1.3, lift: 7 },
  excited: { duration: 2900, height: 1.5, speed: 1.6, lift: 3, impulse: .5 },
  success: { duration: 2400, lift: 9, glow: .55 },
  working: { duration: 3400, speed: 1.2, height: .85 },
  calm: { duration: 3900, speed: .6, height: .58 },
  sleepy: { duration: 3800, height: .3, lift: -7, squash: .08 },
  mad: { duration: 2500, height: .7, speed: 1.8, squash: .02 },
  confused: { duration: 2900, height: 1.1 },
  sheepish: { duration: 2800, lift: -8, height: .58, lean: -.4 },
  curious: { duration: 3200, lift: 4, lean: 2 },
  sympathetic: { duration: 3300, speed: .5, height: .6, tint: 15 },
  waiting: { duration: 3900, speed: .6, height: .72 },
  alert: { duration: 3000 },
};

export class Signals {
  state: OrbStateName = 'idle';
  rest: OrbEmotionName | null = null;
  emotion: OrbEmotionName | null = null;
  task: OrbTaskName | null = null;
  progress: number | null = null;
  note: string | null = null;
  alert = 0;
  hue = 194;
  env: number | null = null;
  px = 0;
  py = 0;
  hover = false;
  writing = false;
  reduced = false;
  compact = false;
  constructor(public quality: OrbQuality) {}

  get mood() {
    return this.emotion ?? (this.state === 'idle' && !this.task ? this.rest : null);
  }
  get style(): Partial<Mood> { return this.mood ? moods[this.mood] : {}; }
  get muted() { return this.state === 'muted'; }
  get away() { return this.state === 'idle' && this.mood === 'sleepy' && !this.task; }
  get ambient() { return this.task === 'dreamer' || this.task === 'healer'; }
  get job() { return this.ambient ? null : this.task; }
  get mark() {
    return this.note ?? (this.mood === 'alert' ? 'alert' : this.muted ? 'muted' : this.job);
  }
  get rim() { return this.alert || (this.mood === 'alert' ? .5 : 0); }
  get frozen() { return this.reduced || this.compact || this.quality === 'static'; }
  get voiceStatus() {
    return { idle: 'Ready', listening: 'Listening', speaking: 'Speaking', muted: 'Microphone muted', thinking: 'Thinking' }[this.state];
  }
  get activity() {
    const job = { image: 'Creating an image', song: 'Composing a song', audio: 'Creating audio',
      video: 'Creating a video', compaction: 'Summarizing the conversation', project: 'Working on a project',
      healer: 'Checking system health', dreamer: 'Organizing memories' };
    return this.task ? job[this.task] : this.away ? 'Away' : this.mood && this.state === 'idle'
      ? 'Feeling ' + this.mood : this.voiceStatus;
  }
  get description() {
    const voice = this.task && this.state !== 'idle' && this.state !== 'thinking' ? this.voiceStatus : '';
    const note = this.rim || this.note === 'alert' ? 'Needs attention' : this.note === 'check' ? 'Update received' : '';
    return [this.activity, voice, note].filter(Boolean).join('. ');
  }
  get still() { return this.frozen || this.away; }
  get shift() {
    const red = (540 - this.hue) % 360 - 180;
    const tint = this.mood === 'mad' ? red * .78 : this.style.tint ?? 0;
    return this.hue - 194 + tint;
  }
  get rate() {
    if (this.frozen) return 0;
    const lite = this.quality === 'lite';
    // Any slower while it thinks, and the threads are seen to step.
    if (!this.muted && (this.state !== 'idle' || this.job || this.hover || this.writing || this.emotion)) return lite ? 15 : 30;
    return lite ? 8 : 20;
  }
}

export class Motion {
  t = 0;
  spin = 0;
  voice = 0;
  level = 0;
  listen = 0;
  think = 0;
  speak = 0;
  dim = 0;
  mint = 0;
  joy = 0;
  turn = 0;
  x = 0;
  y = 0;
  write = 0;
  hover = 0;
  hit = 0;
  impulse = 0;
  ripple = 1;
  lift = 0;
  squash = 0;
  height = 1;
  constructor(readonly s: Signals) {}

  press(gain: number) {
    if (this.s.still) return;
    this.impulse = Math.max(this.impulse, gain);
    if (gain >= .8) this.ripple = 0;
  }

  advance(dt: number) {
    const { s } = this, style = s.style;
    const k = s.frozen ? 1 : 1 - Math.exp(-dt * 3.1);
    const mix = (from: number, to: number) => from + (to - from) * k;
    const voice = s.state === 'listening' || s.state === 'speaking';
    this.listen = mix(this.listen, s.state === 'listening' ? 1 : 0);
    this.speak = mix(this.speak, Number(s.state === 'speaking'));
    this.think = mix(this.think, s.state === 'thinking' && !s.job ? 1 : s.job && !voice ? .45 : 0);
    this.dim = mix(this.dim, s.away ? 1 : s.task === 'dreamer' ? .7 : s.muted || s.mood === 'sheepish' ? .45 : 0);
    this.joy = mix(this.joy, Number(s.mood === 'joyous'));
    this.turn = mix(this.turn, Number(s.mood === 'sheepish'));
    this.mint = mix(this.mint, s.task === 'healer' ? .3 : style.glow ?? 0);
    this.height = mix(this.height, style.height ?? 1);
    this.lift = mix(this.lift, style.lift ?? 0);
    this.squash = mix(this.squash, style.squash ?? 0);
    const lean = s.still ? 0 : style.lean ?? 1;
    this.x = mix(this.x, s.px * lean);
    this.y = mix(this.y, s.py * lean);
    this.write = mix(this.write, Number(!s.still && s.writing));
    this.hover = mix(this.hover, Number(!s.still && s.hover));
    this.impulse = s.still ? 0 : this.impulse * Math.exp(-dt * 2.4);
    this.hit += (this.impulse - this.hit) * (s.still ? 1 : 1 - Math.exp(-dt * 8));
    if (s.frozen) {
      this.t = 1.2;
      this.spin = this.voice = 0;
      this.ripple = 1;
    } else {
      this.t += dt * (.23 + .77 * this.think + .41 * this.listen + .4 * this.speak + .21 * this.hit)
        * (1 - .82 * this.dim) * (style.speed ?? 1);
      this.spin += dt * this.think * .58;
      this.voice += dt * 2.45;
      this.ripple = Math.min(1, this.ripple + dt / 1.41);
    }
    const beat = .55 + .36 * sin(this.voice) + .09 * sin(this.voice * 1.9);
    const env = s.still ? .78 : s.env ?? beat * this.speak;
    this.level += ((voice ? env : 0) - this.level) * (s.still ? 1 : 1 - Math.exp(-dt * 12));
  }

  pose(c: C) {
    const { t, x, y, write, hit, listen, level, dim, think, hover } = this;
    const dx = x * 3 + 1.25 * sin(t * .85);
    const dy = y * 3 - 2.5 * sin(t * 1.1) - 3 * listen + 3 * write - this.lift - 3 * hover;
    const scale = 1 + .009 * cos(t * 1.29) + .019 * listen + .028 * level - .036 * hit
      - .018 * think + .009 * write - .05 * dim + .025 * hover;
    const stretch = this.squash + .006 * sin(t * 1.9) + hit * .035 + .014 * think * sin(t * 2.3);
    const tilt = -19 * this.turn + x * 1.35 + 1.55 * sin(t * .83) - 3 * write + 5 * dim
      + (this.s.mood === 'confused' ? 3 * cos(t * 2) : 0);
    c.translate(dx * 1.24, dy * 1.24);
    c.rotate(tilt * PI / 180);
    c.scale(scale + stretch * .56, scale - stretch * .68);
  }

  fibres(c: C) {
    c.rotate((sin(this.t * .75) * 19 + this.spin * 38 + this.x * 7 - 24 * this.turn) * PI / 180);
    c.globalAlpha = Math.max(0, .86 + .13 * cos(this.t * .73) - .32 * this.think - .32 * this.dim
      - .46 * this.speak - .38 * this.listen);
  }
}
