// With the orb set to still, neither the pointer nor a running job puts it back to full-speed drawing.
import { describe, it, expect, afterEach } from 'vitest';
import { run, seen, startOrb, stopOrb } from './helpers/orb-engine';

afterEach(stopOrb);

describe('the still orb', () => {
  it.each([['the pointer moves', false], ['a job runs', true]])('draws at its slow rate while %s', (_what, job) => {
    const engine = startOrb();
    engine.setQuality('static');
    if (job) engine.startTask('image');
    run(3);
    seen.draws = 0;
    for (let i = 0; i < 20; i++) {
      if (!job) window.dispatchEvent(new Event('pointermove'));
      run(0.1);
    }
    expect(seen.draws).toBeGreaterThan(0);
    expect(seen.draws).toBeLessThan(30);
  });
});
