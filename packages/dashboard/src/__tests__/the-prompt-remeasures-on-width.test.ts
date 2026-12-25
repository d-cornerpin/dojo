import { expect, it, vi } from 'vitest';
import { watchPrompt } from '../lib/measure';

it('reacts only to a new width and releases the observer', () => {
  let notify!: () => void;
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) { notify = cb; }
    observe() {}
    disconnect = disconnect;
  });
  const field = document.createElement('textarea');
  const fit = vi.fn();
  const dispose = watchPrompt(field, fit);
  notify();
  Object.defineProperty(field, 'clientWidth', { value: 300 });
  notify();
  notify();
  expect(fit).toHaveBeenCalledTimes(1);
  dispose();
  expect(disconnect).toHaveBeenCalledOnce();
});
