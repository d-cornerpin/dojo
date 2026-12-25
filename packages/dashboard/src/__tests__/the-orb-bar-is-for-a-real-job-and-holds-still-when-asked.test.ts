// The line under the orb is for real jobs only. Asked for less motion, or set to Static, nothing of a task moves:
// no sweeping bar, no turning sign, no heartbeat; real progress still shows.
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { OrbTaskName } from '../components/orb/types';
import { mark, run, seen, startOrb, stopOrb } from './helpers/orb-engine';

afterEach(stopOrb);
const barOn = () => document.querySelector('.orb-progress')?.classList.contains('is-on') ?? false;

describe('the bar under the orb', () => {
  it.each<OrbTaskName>(['dreamer', 'healer'])('stays away for the %s, also when it takes over from a job', (name) => {
    const engine = startOrb();
    engine.startTask('image');
    run(1);
    expect(barOn()).toBe(true);
    engine.startTask(name);
    run(1);
    expect(barOn()).toBe(false);
  });
});

describe.each(['less motion', 'the Static orb'])('with %s', (how) => {
  const still = () => {
    if (how === 'less motion') vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const engine = startOrb();
    if (how !== 'less motion') engine.setQuality('static');
    return engine;
  };

  it('a job shows its upright sign and no sweeping bar, and real progress shows', () => {
    const engine = still();
    engine.startTask('image');
    run(2);
    expect(mark()).toBe('image');
    expect(barOn()).toBe(false);
    engine.startTask('project', { progress: 0.5 });
    run(1);
    expect(barOn()).toBe(true);
  });

  it('the Healer has no heartbeat', () => {
    still().startTask('healer');
    run(.2);
    seen.draws = 0;
    run(3);
    expect(seen.draws).toBe(0);
  });
});
