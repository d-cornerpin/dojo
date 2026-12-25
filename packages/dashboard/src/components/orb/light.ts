import { beam, cos, fade, loop, PI, sin, TAU, type C } from './paint';
import type { Motion } from './motion';
import type { Ink } from './palette';

const dots = Array.from({ length: 62 }, (_, j) => [j * 2.399, (j * 17) % 57 / 57, .65 + .48 * sin(j * 34)]);
// Both bands share a sampling grid. Update the two travelling offsets once per column.
function samples(steps: number) {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const u = i / steps;
    return { x: u * 422 - 211, f: u * TAU, mid: sin(u * PI), drift: 0, spread: 0 };
  });
}

const bands = [
  ['#38a9ff', '#5fffe5', '#efffff', '#73baff', '#ad9eff'],
  ['#939aff', '#60caff', '#f5c3ff', '#ac90ff', '#c1f1ff'],
];

// The live canvas keeps its own clock. Changing pose never restarts a wave.
export function lightLayer(c: C, color: Ink, lite: boolean, day: boolean) {
  const grid = samples(lite ? 20 : 28);
  const threads = bands.map(stops => fade(c, -198, 0, 198, 0, stops.map(color)));
  const voice = fade(c, -194, 0, 194, 0, ['#8eccff00', '#69e6ff', '#efffff', '#cca8ff', '#9980ff00'].map(color));
  const blue = color('#26cbff'), violet = color('#9578ff');
  return (m: Motion) => {
    const { t, speak, listen, level, s, hit } = m;
    const x = m.x * 12 - 48 * m.turn, y = m.y * 9 + 35 * m.turn - 42 * m.joy - 11 * listen + 12 * m.dim + m.write * 3;
    c.save();
    loop(c, 199.5);
    c.clip();
    c.rotate(-.29 + .27 * sin(.83 * t) + m.spin + .11 * m.x);
    for (const point of grid) {
      point.drift = 13 * sin(point.f * .6 + t * .32);
      point.spread = sin(point.f * 1.1 + t * .67);
    }
    threads.forEach((thread, i) => wave(c, m, thread, i, lite ? 14 : 28, x, y, grid));
    c.restore();
    c.save();
    loop(c, 199.5);
    c.clip();
    motes(c, m, lite);
    const heat = hit * .15 + speak * .14 + m.think * .1 + m.hover * .12;
    beam(c, -43 + sin(t * .86) * 60 + x, -24 + 35 * cos(t) + y, 145, 96, blue, .12 + listen * .22 + heat);
    beam(c, 42 + x, 41 + y + sin(t) * 12, 130, 76, violet, .19 + level * .24);
    if (listen > .02) rings(c, m);
    if (speak > .02) speech(c, m, voice, lite ? 3 : 6);
    if (s.task === 'image') beam(c, 0, 8, 204, 175, '#ff9a64', .7);
    if (hit > .02) beam(c, x * 8, y * 7, 145, 145, '#91ceff', hit * .6);
    if (m.joy > .01) {
      const rise = m.joy * (s.still ? 1 : .85 + .15 * sin(t * 4));
      beam(c, 0, 82 - 158 * rise, 54 + 145 * rise, 90, '#aaffec', rise * .75);
      beam(c, 0, 74 - 168 * rise, 32 + 147 * rise, 32, '#fff5bb', rise * .6);
    }
    if (m.mint > .01) beam(c, 0, -54, 188, 176, '#77ffbf', m.mint * (.78 + .22 * sin(t * 3)));
    c.restore();
    rim(c, m, day);
  };
}

function wave(c: C, m: Motion, thread: CanvasGradient, band: number, n: number, cx: number, cy: number, grid: ReturnType<typeof samples>) {
  const { t, level, think, s } = m;
  const amplitude = (1 - .57 * m.dim) * (43 + 13 * m.listen + level * 36 + 10 * m.hit) * m.height;
  const turn = sin(t * .69 + band);
  const phase = band ? 1.04 - t * (s.mood === 'confused' ? 1.52 : .62) : -.54 + t * .79;
  const light = (1 - .58 * m.speak - .49 * m.listen) * (band ? .82 : 1.12);
  const twist = think * .58;
  const fan = think * 158 + m.joy * 106;
  const center = cy + band * 26 - 13;
  c.save();
  if (band) c.rotate(-.28 + .36 * sin(t * .71));
  c.strokeStyle = thread;
  for (let j = 0; j < n; j++) {
    const v = j / (n - 1) - .5, w = v * 1.52;
    const strong = !j || j === n - 1 || j === n / 2;
    const primary = phase + w * (1 + turn * .45);
    const secondary = v * 2.7 - t * 1.18;
    c.beginPath();
    for (const { x, f, mid, spread, drift } of grid) {
      const y = sin(f + primary) * amplitude + cos(f * 1.67 + secondary) * 16
        + v * (56 + 25 * turn) * spread + drift
        + (level ? level * 32 * sin(f * 2.72 - m.voice * 2.1 + w) * mid : 0)
        + fan * mid * v + center;
      if (!twist) { c.lineTo(x + cx * mid, y); continue; }
      const a = twist * Math.max(0, 1 - Math.sqrt(x * x + y * y) / 232);
      const ca = cos(a), sa = sin(a);
      c.lineTo(x * ca - y * sa + cx * mid, x * sa + y * ca);
    }
    c.globalAlpha = (strong ? .39 : n === 14 ? .17 : .102) * light * (1 + .54 * m.joy - .39 * m.turn);
    c.lineWidth = j === n / 2 ? 1.6 : .88;
    c.stroke();
  }
  c.restore();
}

function motes(c: C, m: Motion, lite: boolean) {
  const gather = m.s.mood === 'working' ? .4 : m.think * .34;
  c.fillStyle = '#cdedff';
  for (let i = 0; i < dots.length; i += lite ? 2 : 1) {
    const [a, r, z] = dots[i];
    const b = a + sin(.39 * m.t + a) * .26 + m.t * .08 + m.spin * .7;
    const d = 185 * (.25 + r * .75) * (1 - gather);
    c.globalAlpha = (.32 + .26 * sin(m.t * 1.47 + a * 5)) * (1 + .62 * m.hit);
    c.beginPath();
    c.arc(cos(b) * d, sin(b) * d, z + m.hit * .45, 0, TAU);
    c.fill();
  }
}

function rings(c: C, m: Motion) {
  const t = m.t, x = m.x * 20 + 7 * sin(t), y = m.y * 14 - 9 + 4 * cos(t * 1.24);
  c.save();
  for (let j = 0; j < 3; j++) {
    const u = (t * .41 + j / 3) % 1, r = 197 - 176 * u;
    c.save();
    c.translate(u * u * x, u * u * y);
    c.globalAlpha = .8 * m.listen * sin(u * PI) ** .72;
    c.lineWidth = 1.6 + u * 1.8;
    c.strokeStyle = '#86ffe8';
    loop(c, r);
    c.stroke();
    const theta = t * .96 + TAU * j / 3;
    beam(c, r * cos(theta), r * sin(theta), 12, 12, '#baffff', m.listen * sin(u * PI));
    c.restore();
  }
  beam(c, x, y, 82, 82, '#30fbe6', m.listen * .42);
  beam(c, x, y, 13 + m.level * 22, 13 + m.level * 22, '#b5ffff', m.listen * (.71 + .22 * sin(t * 3.1)));
  c.restore();
}

function speech(c: C, m: Motion, gradient: CanvasGradient, n: number) {
  const pitch = m.voice * .97, volume = 22 + m.level * 49;
  c.save();
  c.rotate(-.055 + sin(m.t) * .044);
  c.strokeStyle = gradient;
  for (let j = -n; j <= n; j++) {
    const f = j / n;
    c.beginPath();
    for (let i = 0; i <= 64; i++) {
      const u = i / 32 - 1, mid = 1 - u * u, v = u * 9 + f * 1.2;
      const y = mid * mid * (volume * (.77 * sin(v + pitch) + .34 * cos(v * 1.63 - pitch * .81))
        + f * (17 + m.level * 14) * cos(u * 5 - m.t * .9));
      c.lineTo(u * 194, y);
    }
    c.globalAlpha = m.speak * (j === 0 ? 1 : Math.abs(j) === n ? .65 : .32);
    c.lineWidth = j === 0 ? 4 : 1.9;
    c.stroke();
  }
  beam(c, 0, 0, 176, 42 + m.level * 34, '#ad84ff', m.speak * (.17 + .2 * m.level));
  c.restore();
}

function rim(c: C, m: Motion, day: boolean) {
  const { t, think, ripple } = m;
  c.save();
  c.save();
  if (day) c.globalCompositeOperation = 'source-over';
  if (m.listen > .1 || m.speak > .1) {
    c.lineWidth = 2.5;
    c.globalAlpha = m.listen * .9 + m.speak * (.35 + .3 * sin(t * 2));
    c.strokeStyle = m.listen > m.speak ? (day ? '#148889' : '#60e5ce') : (day ? '#328baf' : '#82cdff');
    c.beginPath();
    c.arc(0, 0, 216 + m.speak * 6 * sin(t * 2), PI * .76, PI * (m.listen > .1 ? 2.24 : 2.76));
    c.stroke();
  }
  if (think > .02) {
    c.globalAlpha = .84 * think;
    c.lineWidth = 2.7;
    for (let j = 0; j < 2; j++) {
      c.strokeStyle = j ? (day ? '#8875c7' : '#e9c0ff') : (day ? '#328baf' : '#aaf8ff');
      const a = m.spin * 2 + PI * j - .65;
      c.beginPath();
      c.arc(0, 0, 211, a, a + 1.5);
      c.stroke();
    }
  }
  c.restore();
  c.save();
  c.rotate((-37 + m.x * 23 + sin(t * .66) * 21 + m.hit * 8) * PI / 180);
  beam(c, 0, -195, 84, 11, '#ecffff', .55);
  beam(c, 0, 196, 56, 8, '#fffaff', .48);
  c.restore();
  const a = -2.16 + .53 * sin(t * .7) + m.x * .38 + m.y * .15 + .15 * m.hit;
  for (let j = 0; j < (m.s.mood === 'curious' ? 3 : 2); j++) {
    const b = a + (j === 2 ? PI / 2 : j * PI) + .15 * j * cos(t);
    const k = (j ? .43 : .72) + .09 * sin(t * 2);
    c.save();
    c.translate(cos(b) * 195, sin(b) * 195);
    c.rotate(b + PI / 2);
    beam(c, 0, 0, 46, 15, j ? '#c5aaff' : '#88eeff', k * .78);
    beam(c, 0, 0, 17, 3, '#edffff', k);
    beam(c, 0, 0, 3.4, 3.4, '#ffffff', .93);
    c.restore();
  }
  if (ripple < 1) {
    const q = ripple * ripple * (3 - 2 * ripple);
    c.globalAlpha = .47 * sin(PI * ripple);
    c.lineWidth = 2;
    c.strokeStyle = '#92edff';
    loop(c, 196 + 30 * q);
    c.stroke();
    beam(c, cos(PI * q - 1.65) * 204, sin(PI * q - 1.65) * 204, 24, 24, '#edffff', sin(PI * ripple));
  }
  c.restore();
}
