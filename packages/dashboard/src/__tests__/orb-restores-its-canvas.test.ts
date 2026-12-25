import { afterEach, expect, it, vi } from 'vitest';
import { glass, run, seen, startOrb, stopOrb } from './helpers/orb-engine';

afterEach(stopOrb);

it('centers the still picture again after the canvas loses its transform', () => {
  const orb = startOrb();
  orb.setQuality('static');
  run(.2);
  const canvas = glass().querySelector('canvas')!;
  canvas.dispatchEvent(new Event('contextlost'));
  seen.draws = seen.centers = 0;
  orb.setState('listening');
  run(.2);
  expect(seen.draws).toBe(0);
  canvas.dispatchEvent(new Event('contextrestored'));
  run(.2);
  expect(seen.centers).toBeGreaterThan(0);
  expect(seen.draws).toBe(1);
});

it('rebuilds the sky when restored even at the same size', () => {
  startOrb();
  vi.spyOn(glass(), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 144, 144));
  const sky = document.querySelector<HTMLCanvasElement>('.orb-sky')!;
  vi.spyOn(sky, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 600));
  run(.2);
  const width = sky.width;
  expect(width).toBeGreaterThan(0);
  sky.width = 0;
  sky.dispatchEvent(new Event('contextrestored'));
  run(.2);
  expect(sky.width).toBe(width);
});
