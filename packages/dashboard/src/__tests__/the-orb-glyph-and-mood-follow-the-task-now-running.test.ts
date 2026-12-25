// A task that takes over from another shows its own glyph, and a task's sign never brings a mood with it.
// Read off what the engine hands the shader, frame by frame.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { OrbEngine } from '../components/orb/dojoOrbEngine';
import { run, seen, startOrb, stopOrb } from './helpers/orb-engine';

let engine: OrbEngine;
beforeEach(() => { engine = startOrb(); });
afterEach(stopOrb);

describe('the sign of a task', () => {
  it('swaps to the new glyph when another task takes over', () => {
    engine.startTask('image');
    run(2);
    expect(seen.uniforms.u_taskIcon).toBe(0);
    engine.startTask('video');
    run(2);
    expect(seen.uniforms.u_taskIcon).toBe(3);
    expect(seen.uniforms.u_taskAmt).toBeGreaterThan(0.9);
  });

  it('is only a moon for the Dreamer: the orb does not doze', () => {
    engine.startTask('dreamer');
    run(3);
    expect(seen.uniforms.u_taskIcon).toBe(5);
    expect(seen.uniforms.u_shapeDroop).toBe(0);
  });
});
