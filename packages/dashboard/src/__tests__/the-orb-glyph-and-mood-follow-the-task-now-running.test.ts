// A task that takes over from another shows its own glyph, and a memory task's mood does not outlive it.
// Read off what the engine hands the shader, frame by frame.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createOrbEngine, type OrbEngine } from '../components/orb/dojoOrbEngine';

const uniforms: Record<string, number> = {};
// One stand-in for every canvas and GL call the test does not read.
const stub: unknown = new Proxy(() => {}, {
  apply: () => stub,
  get: (_t, key) => (key === Symbol.toPrimitive ? () => 0 : key === 'data' ? new Uint8ClampedArray(4) : stub),
  set: () => true,
});
const gl = new Proxy({} as Record<string, unknown>, {
  get: (_t, key: string) => {
    if (key === 'getUniformLocation') return (_p: unknown, name: string) => name;
    if (key === 'uniform1f') return (name: string, value: number) => { uniforms[name] = value; };
    if (key === 'getShaderParameter' || key === 'getProgramParameter') return () => true;
    return stub;
  },
});

let engine: OrbEngine;
const real = HTMLCanvasElement.prototype.getContext;
const run = (seconds: number) => vi.advanceTimersByTime(seconds * 1000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout'] });
  HTMLCanvasElement.prototype.getContext = ((kind: string) => (kind === 'webgl' ? gl : stub)) as never;
  engine = createOrbEngine({
    canvas: document.createElement('canvas'),
    bgImg: document.createElement('img'),
    stageEl: document.body,
  });
});
afterEach(() => {
  engine.destroy();
  HTMLCanvasElement.prototype.getContext = real;
  vi.useRealTimers();
});

describe('one task taking over from another', () => {
  it('swaps to the new glyph', () => {
    engine.startTask('image');
    run(2);
    expect(uniforms.u_taskIcon).toBe(0);
    engine.startTask('video');
    run(2);
    expect(uniforms.u_taskIcon).toBe(3);
    expect(uniforms.u_taskAmt).toBeGreaterThan(0.9);
  });

  it("releases the Dreamer's sleepy mood", () => {
    engine.startTask('dreamer');
    run(3);
    expect(uniforms.u_shapeDroop).toBeGreaterThan(0.5);
    engine.startTask('image');
    run(3);
    expect(uniforms.u_shapeDroop).toBe(0);
  });
});
