import { it, expect, afterEach } from 'vitest';
import { glass, mark, run, startOrb, stopOrb } from './helpers/orb-engine';

afterEach(stopOrb);

it('follows a takeover and ignores the old end, including under a notification', () => {
  const engine = startOrb();
  engine.startTask('image');
  run(.2);
  expect(mark()).toBe('image');
  engine.startTask('video');
  run(.2);
  expect(mark()).toBe('video');
  engine.setNoteGlyph('check');
  engine.endTask('image');
  run(.2);
  expect(mark()).toBe('check');
  engine.setNoteGlyph(null);
  run(.2);
  expect(mark()).toBe('video');
  engine.endTask();
  run(.2);
  expect(mark()).toBeUndefined();
});

it.each(['dreamer', 'healer'] as const)('shows %s only in the status line without changing the mood', name => {
  const engine = startOrb();
  engine.startTask(name);
  run(3);
  expect(mark()).toBe(name);
  expect(glass().querySelector('.orb-status')).toBeTruthy();
  expect(glass().dataset.mood).toBe('');
});
