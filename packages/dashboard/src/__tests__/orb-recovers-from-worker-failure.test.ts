import { afterEach, expect, it, vi } from 'vitest';
import { glass, mark, run, seen, startOrb, stopOrb } from './helpers/orb-engine';

afterEach(stopOrb);

it('replaces a transferred canvas and keeps the running job on a worker crash', () => {
  const worker = { terminate: vi.fn(), postMessage: vi.fn(), onerror: () => {} };
  vi.stubGlobal('Worker', class { constructor() { return worker; } });
  const orb = startOrb();
  const canvas = glass().querySelector('canvas')!;
  Object.defineProperty(canvas, 'transferControlToOffscreen', { value: () => ({}) });
  orb.startTask('video');
  run(.2);
  expect(worker.postMessage).toHaveBeenCalled();
  worker.onerror();
  run(.2);
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(glass().querySelector('canvas')).not.toBe(canvas);
  expect(mark()).toBe('video');
  expect(seen.draws).toBeGreaterThan(1);
});
