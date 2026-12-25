import { afterEach, expect, it } from 'vitest';
import { glass, run, startOrb, stopOrb } from './helpers/orb-engine';

afterEach(stopOrb);

it.each(['joyous', 'sheepish'] as const)('describes %s without showing a stamp on the glass', mood => {
  const orb = startOrb();
  orb.setQuality('static');
  orb.setEmotion(mood);
  run(.1);
  expect(glass().querySelector('[role="img"]')?.getAttribute('aria-label')).toContain(mood);
  expect(glass().querySelectorAll('[data-feeling][style*="opacity: 1"]')).toHaveLength(0);
});
