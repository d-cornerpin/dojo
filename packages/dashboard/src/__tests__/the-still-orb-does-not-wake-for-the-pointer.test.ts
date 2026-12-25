import { describe, it, expect, afterEach } from 'vitest';
import { run, seen, startOrb, stopOrb } from './helpers/orb-engine';

afterEach(stopOrb);

describe('the still orb', () => {
  it.each([['the pointer moves', false], ['a job runs', true]])('does not redraw while %s', (_what, job) => {
    const engine = startOrb();
    engine.setQuality('static');
    if (job) engine.startTask('image');
    run(3);
    seen.draws = 0;
    for (let i = 0; i < 20; i++) {
      if (!job) window.dispatchEvent(new Event('pointermove'));
      run(0.1);
    }
    expect(seen.draws).toBe(0);
    engine.setState('muted');
    run(.2);
    expect(seen.draws).toBe(1);
    engine.setState('muted');
    run(.2);
    expect(seen.draws).toBe(1);
  });
});
