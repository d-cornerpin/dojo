// Every mood passes. While the owner is out the orb dozes again after it; otherwise nothing stays.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { OrbEngine } from '../components/orb/dojoOrbEngine';
import { run, seen, startOrb, stopOrb } from './helpers/orb-engine';

let engine: OrbEngine;
beforeEach(() => { engine = startOrb(); });
afterEach(stopOrb);

const droop = () => seen.uniforms.u_shapeDroop;

describe('the mood of the orb', () => {
  it('dozes again after a startle while the owner is out, and wakes when they are back', () => {
    engine.setRest('sleepy');
    run(4);
    expect(droop()).toBeGreaterThan(0.5);
    engine.setEmotion('startled');
    run(1.5);
    expect(droop()).toBeLessThan(0.1);
    run(5);
    expect(droop()).toBeGreaterThan(0.5);
    engine.setEmotion(null);
    run(2);
    expect(droop()).toBeGreaterThan(0.5);
    engine.setRest(null);
    run(1);
    expect(droop()).toBe(0);
  });

  it('ends a busy mood by itself', () => {
    engine.setEmotion('working');
    run(1);
    expect(droop()).toBeGreaterThan(0.3);
    run(4);
    expect(droop()).toBe(0);
  });
});
