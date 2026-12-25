// Seeded glass and fibres share the live layer's 560-unit artboard.
import type { Ink } from './palette';

export type Canvas = HTMLCanvasElement | OffscreenCanvas;
export type C = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export function layer(): Canvas {
  return typeof document === 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
}
export const PI = Math.PI, TAU = PI * 2, sin = Math.sin, cos = Math.cos;
export function rand(init: number) { let n = init; return () => ((n = Math.imul(1664525, n) + 1013904223 >>> 0) / 4294967296); }
export function beam(c: C, x: number, y: number, a: number, b: number, color: string, k: number) {
  c.save();
  c.translate(x, y);
  c.scale(a, b);
  const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
  g.addColorStop(0, color);
  g.addColorStop(0.36, color + "8d");
  g.addColorStop(1, color + "00");
  c.globalAlpha = k;
  c.fillStyle = g;
  c.fillRect(-1, -1, 2, 2);
  c.restore();
}
export function artContext(el: Canvas, size: number): C {
  el.width = el.height = size;
  const c = el.getContext('2d');
  if (!c || !('drawImage' in c)) throw new Error('Canvas unavailable');
  c.translate(size / 2, size / 2);
  c.scale(size / 560, size / 560);
  return c;
}
export function fade(c: C, x: number, y: number, u: number, v: number, stops: string[]) { let g = c.createLinearGradient(x, y, u, v); stops.forEach((color, i) => g.addColorStop(i / (stops.length - 1), color)); return g; }
export function loop(c: C, r: number) { c.beginPath(); c.arc(0, 0, r, 0, TAU); }
export function paintGlass(c: C, p: C, color: Ink) {
  const r = rand(182);
  globe(c, r, color);
  fibres(p, r, color);
  highlights(p, color);
}

function globe(c: C, r: () => number, color: Ink) {
  beam(c, -74, -91, 200, 190, color("#20d6ff"), 0.53);
  beam(c, 80, 80, 200, 200, color("#7555ff"), 0.46);
  loop(c, 200);
  let g = c.createRadialGradient(-62, -107, 6, 0, 0, 202);
  [color("#2287ae"), color("#104875"), color("#092445"), color("#0a1941"), color("#0d3167"), color("#248bb7")].forEach((v, i) => g.addColorStop([0, 0.39, 0.62, 0.82, 0.956, 1][i], v));
  c.fillStyle = g;
  c.fill();
  c.save();
  loop(c, 199);
  c.clip();
  beam(c, 104, 89, 215, 144, color("#6d43da"), 0.68);
  beam(c, -161, -55, 87, 182, color("#2cf8f3"), 0.45);
  beam(c, 97, -136, 80, 120, color("#438fff"), 0.56);
  c.globalCompositeOperation = "screen";
  for (let i = 0; i < 3800; i++) {
    let a = r() * TAU, d = Math.sqrt(r()) * 199;
    let x = cos(a) * d, y = sin(a) * d, u = r();
    c.fillStyle = i % 4 ? color("#8fc9fd") : color("#fbffff");
    c.globalAlpha = u ** 4 * 0.56 + 0.04;
    c.fillRect(x, y, u * 1.15 + 0.1, u * 1.15 + 0.1);
  }
  c.globalAlpha = 1;
  function curve(x: number, y: number, rot: number, k: number, col: string, st: number, sp: number) {
    c.save();
    c.translate(x, y);
    c.rotate(rot);
    c.strokeStyle = col;
    c.lineWidth = k;
    c.beginPath();
    c.ellipse(0, 0, 189, 184, 0, st, sp);
    c.stroke();
    c.restore();
  }
  for (let i = 0; i < 155; i++) {
    let a = r() * TAU;
    c.globalAlpha = r() * 0.23;
    curve((r() - 0.5) * 20, (r() - 0.5) * 18, r() * TAU, 0.24 + r() * 1.1, i % 2 ? color("#b3fffc") : color("#92a0ff"), a, a + r() * 1.1);
  }
  c.globalAlpha = 1;
  const limb = c.createRadialGradient(0, 0, 140, 0, 0, 201);
  for (const [u, col] of [[0, color("#0e6cff00")], [0.66, color("#0076ff2a")], [0.9, color("#92c6ff29")], [0.976, color("#acfaff95")], [1, color("#eefeffed")]] as const)
    limb.addColorStop(u, col);
  loop(c, 200);
  c.fillStyle = limb;
  c.fill();
  beam(c, -102, -156, 111, 56, color("#a2fffa"), 0.62);
  beam(c, 177, 69, 50, 96, color("#9380ff"), 0.8);
  beam(c, -80, 163, 124, 61, color("#196aff"), 0.6);
  c.restore();
  loop(c, 199.4);
  c.lineWidth = 1.4;
  c.strokeStyle = fade(c, -150, -162, 113, 180, [color("#e1ffff"), color("#67e5ff3b"), color("#89b7ff8c"), color("#fef2ff")]);
  c.stroke();
}

function fibres(p: C, r: () => number, color: Ink) {
  // Parametric ribbons are drawn in depth order, then illuminated by fine trails.
  p.save();
  loop(p, 199.5);
  p.clip();
  p.globalCompositeOperation = "lighter";
  const cyan = [color("#105cea"), color("#26ecfb"), color("#c1feff"), color("#4190ff"), color("#8e83ff")], vio = [color("#1bc8ff"), color("#2e5dff"), color("#9d7cff"), color("#fbc4ff"), color("#745cfa")];
  function veil(angle: number, cy: number, bend: number, span: number, twist: number, colors: string[], opacity: number, n: number, phase: number, swirl: number) {
    p.save();
    p.rotate(angle);
    p.strokeStyle = fade(p, -198, 0, 198, 0, colors);
    for (let j = 0; j < n; j++) {
      let a = j / (n - 1), b = a - 0.5, w = r(), offset = (r() - 0.5) * 2;
      p.beginPath();
      for (let i = 0; i <= 136; i++) {
        let t = i / 136, x = t * 440 - 220, arc = sin(t * PI), u = t * TAU + phase;
        let y = cy + sin(u + b * twist) * bend * (0.7 + 0.3 * arc) + span * b * cos(t * PI + phase * 0.6) + sin(2 * u + 0.6 * b) * 9 + offset;
        let nx = x + sin(u + 1.3 * b) * swirl * arc;
        if (!i)
          p.moveTo(nx, y);
        else
          p.lineTo(nx, y);
      }
      p.globalAlpha = opacity * (0.24 + 0.76 * (cos(a * TAU) * 0.5 + 0.5)) * (0.22 + w * w * 1.25);
      p.lineWidth = 0.36 + r() * 0.74;
      if (j % 19 === 0) {
        p.lineWidth = 1.17;
        p.globalAlpha = Math.min(0.8, opacity * 2.2);
      }
      p.stroke();
    }
    p.restore();
  }
  veil(-0.52, 18, 77, 158, 1.3, vio, 0.067, 122, 0.3, 24);
  veil(0.3, -40, 43, 157, 2.6, cyan, 0.066, 126, 1.45, 23);
  veil(-0.32, -54, 64, 68, 0.83, cyan, 0.139, 99, -0.87, 36);
  veil(-0.28, 2, 61, 112, 1.04, cyan, 0.172, 150, -0.77, 37);
  veil(-0.44, 48, 47, 77, -1.4, vio, 0.165, 103, -0.26, 25);
  veil(0.1, 85, 39, 71, 1.79, vio, 0.11, 77, 1.75, 21);
  p.globalAlpha = 1;
  for (let i = 0; i < 1850; i++) {
    let t = r(), x = t * 397 - 198, y = sin(t * TAU - 0.5) * 43 + sin(t * 13) * 9 + (r() + r() + r() - 1.5) * 91 - x * 0.24, u = r();
    p.fillStyle = r() > 0.45 ? color("#9cffff") : color("#dad1ff");
    p.globalAlpha = r() * 0.6;
    p.beginPath();
    p.arc(x, y, 0.22 + u ** 5 * 1.13, 0, TAU);
    p.fill();
  }
  p.restore();
}

function highlights(p: C, color: Ink) {
  const halo = layer();
  halo.width = halo.height = 19;
  const z = halo.getContext("2d");
  if (!z || !('drawImage' in z)) return;
  z.imageSmoothingQuality = 'high';
  z.drawImage(p.canvas, 0, 0, halo.width, halo.height);
  p.save();
  p.imageSmoothingQuality = 'high';
  p.globalAlpha = .92;
  p.drawImage(halo, -280, -280, 560, 560);
  p.restore();
  for (let [x, y, w, t] of [[-134, -145, 22, 1], [-143, -129, 38, 0.64], [187, 69, 20, 0.82], [72, 184, 18, 0.43], [-190, 51, 18, 0.44]]) {
    beam(p, x, y, w, w, color("#7ee9ff"), t);
    beam(p, x, y, w * 0.2, w * 0.2, color("#ffffff"), t);
    p.save();
    p.translate(x, y);
    p.rotate(-0.67);
    beam(p, 0, 0, w * 1.5, 0.84, color("#ddfffe"), t);
    p.restore();
  }
}
