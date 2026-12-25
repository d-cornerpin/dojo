import { afterEach, expect, it, vi } from 'vitest';
import { glass, run, seen, startOrb, stopOrb } from './helpers/orb-engine';

afterEach(stopOrb);

it('pauses the compact glass without silencing a warning, then wakes at full size', () => {
  const orb = startOrb();
  const box = vi.spyOn(glass(), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 44, 44));
  orb.setState('thinking');
  run(.2);
  seen.draws = 0;
  orb.setAlert(.5);
  run(1);
  expect(seen.draws).toBe(1);
  expect(glass().dataset.rim).toBe('warning');
  expect(glass().dataset.motion).toBe('still');
  box.mockReturnValue(new DOMRect(0, 0, 288, 288));
  orb.resize();
  run(.5);
  expect(seen.draws).toBeGreaterThan(2);
});
