import { it, expect, afterEach, vi } from 'vitest';
import { mark, run, seen, startOrb, stopOrb } from './helpers/orb-engine';

afterEach(stopOrb);

it('defers even state and size changes until visible, then resumes at the latest state', () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  const engine = startOrb();
  engine.resize();
  engine.setState('listening');
  engine.setState('muted');
  run(.5);
  expect(seen.draws).toBe(0);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event('visibilitychange'));
  run(.5);
  expect(seen.draws).toBeGreaterThan(1);
  expect(mark()).toBe('muted');
  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  seen.draws = 0;
  run(1);
  expect(seen.draws).toBe(0);
});
