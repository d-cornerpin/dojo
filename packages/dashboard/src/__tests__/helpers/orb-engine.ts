// The real orb engine on a stand-in canvas: what it hands the shader is kept, and its clock is the test's.
import { vi } from 'vitest';
import { createOrbEngine, type OrbEngine } from '../../components/orb/dojoOrbEngine';

/** The number last given to each uniform, and how many frames were drawn. */
export const seen = { uniforms: {} as Record<string, number>, draws: 0 };
export const run = (seconds: number) => vi.advanceTimersByTime(seconds * 1000);

// One stand-in for every canvas and GL call the tests do not read.
const stub: unknown = new Proxy(() => {}, {
  apply: () => stub,
  get: (_t, key) => (key === Symbol.toPrimitive ? () => 0 : key === 'data' ? new Uint8ClampedArray(4) : stub),
  set: () => true,
});
const gl = new Proxy({} as Record<string, unknown>, {
  get: (_t, key: string) => {
    if (key === 'getUniformLocation') return (_p: unknown, name: string) => name;
    if (key === 'uniform1f') return (name: string, value: number) => { seen.uniforms[name] = value; };
    if (key === 'drawArrays') return () => { seen.draws += 1; };
    if (key === 'getShaderParameter' || key === 'getProgramParameter') return () => true;
    return stub;
  },
});
const real = HTMLCanvasElement.prototype.getContext;
let engine: OrbEngine;

export function startOrb(): OrbEngine {
  vi.useFakeTimers({ toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout'] });
  HTMLCanvasElement.prototype.getContext = ((kind: string) => (kind === 'webgl' ? gl : stub)) as never;
  engine = createOrbEngine({
    canvas: document.createElement('canvas'), bgImg: document.createElement('img'), stageEl: document.body,
  });
  return engine;
}

export function stopOrb(): void {
  engine.destroy();
  HTMLCanvasElement.prototype.getContext = real;
  vi.useRealTimers();
}
