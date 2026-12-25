import { it, expect, afterEach } from 'vitest';
import { glass, run, startOrb, stopOrb } from './helpers/orb-engine';

afterEach(stopOrb);
const mood = () => glass().dataset.mood;

it('returns to the current resting mood after a startle and wakes when the owner returns', () => {
  const engine = startOrb();
  engine.setRest('sleepy');
  run(4);
  expect(mood()).toBe('sleepy');
  expect(glass().dataset.motion).toBe('still');
  engine.setEmotion('startled');
  run(1.5);
  expect(mood()).toBe('startled');
  run(5);
  expect(mood()).toBe('sleepy');
  engine.setEmotion(null);
  run(2);
  expect(mood()).toBe('sleepy');
  engine.setRest(null);
  run(1);
  expect(mood()).toBe('');
});

it.each(['working', 'waiting', 'sleepy'] as const)('ends a passing %s, but keeps a resting one', name => {
  const engine = startOrb();
  engine.setEmotion(name);
  run(1);
  expect(mood()).toBe(name);
  run(4);
  expect(mood()).toBe('');
  engine.setRest(name);
  engine.setEmotion('joyous');
  run(6);
  expect(mood()).toBe(name);
});
