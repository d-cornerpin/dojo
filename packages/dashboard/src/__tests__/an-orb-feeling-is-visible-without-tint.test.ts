import { afterEach, expect, it } from 'vitest';
import { glass, run, startOrb, stopOrb } from './helpers/orb-engine';

afterEach(stopOrb);

it.each(['mad', 'sympathetic', 'waiting', 'joyous', 'sheepish'] as const)('gives %s its own sign at hue zero', mood => {
  const engine = startOrb();
  engine.setHue(0);
  engine.setEmotion(mood);
  run(.1);
  const showing = () => Array.from(glass().querySelectorAll<SVGElement>('[data-feeling]'))
    .filter(path => path.style.opacity === '1').map(path => path.dataset.feeling);
  expect(showing()).toEqual([mood]);
  engine.setState('listening');
  run(.1);
  expect(showing()).toEqual([]);
});
