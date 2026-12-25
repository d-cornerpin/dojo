import { afterEach, expect, it, vi } from 'vitest';
import { glass, run, startOrb, stopOrb } from './helpers/orb-engine';

afterEach(stopOrb);

it('keeps a measured job in the compact glass without inventing a fraction for the next one', () => {
  const engine = startOrb();
  vi.spyOn(glass(), 'getBoundingClientRect').mockReturnValue(new DOMRect(12, 12, 28, 28));
  window.dispatchEvent(new Event('resize'));
  engine.startTask('image', { progress: .63 });
  run(.4);
  expect(glass().dataset.compact).toBe('true');
  const meter = glass().querySelector('[role="progressbar"]')!;
  expect(meter.getAttribute('aria-hidden')).toBe('false');
  expect(meter.getAttribute('aria-valuenow')).toBe('63');
  engine.startTask('audio');
  run(.1);
  expect(meter.getAttribute('aria-valuenow')).toBeNull();
  expect(glass().querySelector('[role="img"]')?.getAttribute('aria-label')).toContain('Creating audio');
});
