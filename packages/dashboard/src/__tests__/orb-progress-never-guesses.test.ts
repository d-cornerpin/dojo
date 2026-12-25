import { it, expect, afterEach } from 'vitest';
import { glass, run, startOrb, stopOrb } from './helpers/orb-engine';

afterEach(stopOrb);

it('distinguishes zero from unknown and never carries an old fraction to a new job', () => {
  const engine = startOrb();
  const value = () => glass().querySelector('[role=progressbar]')?.getAttribute('aria-valuenow');
  engine.startTask('project', { progress: 0 });
  run(.1);
  expect(value()).toBe('0');
  engine.startTask('project', { progress: .43 });
  run(.1);
  expect(value()).toBe('43');
  engine.startTask('audio', { progress: -1 });
  run(.1);
  expect(value()).toBeNull();
  engine.startTask('video');
  run(.1);
  expect(value()).toBeNull();
});
