import { beam, cos, rand, sin, TAU } from './paint';

export function paintSky(canvas: HTMLCanvasElement, orb: DOMRect, light: boolean) {
  const bounds = canvas.getBoundingClientRect();
  const w = bounds.width, h = bounds.height;
  const cx = orb.x - bounds.x + orb.width / 2, cy = orb.y - bounds.y + orb.height / 2;
  const px = Math.min(devicePixelRatio || 1, 1.5);
  canvas.width = w * px;
  canvas.height = h * px;
  const c = canvas.getContext('2d');
  if (!c || !w || !h || orb.width <= 48) return;
  c.scale(px, px);
  const r = rand(93), radius = Math.min(w * .48, h * .69);
  if (!light) {
    beam(c, cx, cy, radius, radius, '#093568', .32);
    beam(c, cx * .64, cy * .82, radius * .65, radius * .71, '#0a647f', .16);
    beam(c, cx * 1.13, cy * 1.22, radius * .73, radius * .69, '#3d226b', .2);
  }
  const scale = w < 760 ? .58 : 1;
  c.fillStyle = light ? '#2b579c' : '#b5ddff';
  for (let i = 0; i < 870; i++) {
    const a = r() * TAU, d = Math.sqrt(r()) * radius * 1.15, s = r();
    c.globalAlpha = (.09 + s ** 7 * .68) * Math.max(0, 1 - d / (radius * 1.3));
    c.beginPath();
    c.arc(cx + d * cos(a), cy + d * sin(a), (.35 + s ** 8 * 1.06) * scale, 0, TAU);
    c.fill();
  }
  const u = orb.width;
  c.translate(cx, cy);
  c.rotate(-.32);
  c.strokeStyle = light ? '#49708c' : '#94d6f8';
  c.lineWidth = .58;
  for (const [i, alpha] of [.21, .1, .055, .065].entries()) {
    c.globalAlpha = alpha;
    c.beginPath();
    c.ellipse(0, 0, u * (.87 + i * .25), u * (.34 + i * .13), 0, 0, TAU);
    c.stroke();
  }
  for (let i = 0; i < 210; i++) {
    const a = r() * TAU, y = r() - .5;
    c.globalAlpha = r() * .43;
    c.fillRect(cos(a) * u * .87 + y * 4, sin(a) * u * .34 + y * 5, r() * 1.4, r() * 1.4);
  }
}
