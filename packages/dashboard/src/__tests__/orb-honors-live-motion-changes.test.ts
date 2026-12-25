import { afterEach, expect, it, vi } from 'vitest';
import { glass, run, seen, startOrb, stopOrb } from './helpers/orb-engine';

afterEach(stopOrb);

it('freezes a voice session on a live change and resumes in the chosen quality', () => {
  const media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal('matchMedia', () => media);
  const orb = startOrb();
  orb.setQuality('lite');
  orb.setState('speaking');
  run(.5);
  expect(seen.draws).toBeGreaterThan(1);
  media.matches = true;
  media.dispatchEvent(new Event('change'));
  run(.1);
  seen.draws = 0;
  orb.setEnv(.7);
  orb.pulse();
  run(1);
  expect(seen.draws).toBe(0);
  expect(glass().dataset.motion).toBe('still');
  media.matches = false;
  media.dispatchEvent(new Event('change'));
  run(.5);
  expect(glass().dataset.motion).toBe('lite');
  expect(seen.draws).toBeGreaterThan(1);
});
