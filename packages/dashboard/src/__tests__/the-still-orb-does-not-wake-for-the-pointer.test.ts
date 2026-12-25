// With the orb set to still, moving the pointer does not put it back to full-speed drawing.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createOrbEngine } from '../components/orb/dojoOrbEngine';

let draws = 0;
const stub: unknown = new Proxy(() => {}, {
  apply: () => stub,
  get: (_t, key) => (key === Symbol.toPrimitive ? () => 0 : key === 'data' ? new Uint8ClampedArray(4) : stub),
  set: () => true,
});
const gl = new Proxy({} as Record<string, unknown>, {
  get: (_t, key: string) => {
    if (key === 'drawArrays') return () => { draws += 1; };
    if (key === 'getShaderParameter' || key === 'getProgramParameter') return () => true;
    return stub;
  },
});
const real = HTMLCanvasElement.prototype.getContext;
afterEach(() => { HTMLCanvasElement.prototype.getContext = real; vi.useRealTimers(); });

describe('the still orb', () => {
  it('draws at its slow rate while the pointer moves', () => {
    vi.useFakeTimers({ toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout'] });
    HTMLCanvasElement.prototype.getContext = ((kind: string) => (kind === 'webgl' ? gl : stub)) as never;
    const engine = createOrbEngine({
      canvas: document.createElement('canvas'), bgImg: document.createElement('img'), stageEl: document.body,
    });
    engine.setQuality('static');
    vi.advanceTimersByTime(3000);
    draws = 0;
    for (let i = 0; i < 20; i++) {
      window.dispatchEvent(new Event('pointermove'));
      vi.advanceTimersByTime(100);
    }
    engine.destroy();
    expect(draws).toBeGreaterThan(0);
    expect(draws).toBeLessThan(30);
  });
});
