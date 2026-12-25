import { createElement } from 'react';
import { render } from '@testing-library/react';
import { vi } from 'vitest';
import { DojoOrb } from '../../components/orb/DojoOrb';
import { OrbProvider } from '../../components/orb/OrbProvider';
import * as engine from '../../components/orb/engine';

export const seen = { draws: 0, centers: 0 };
export const run = (seconds: number) => vi.advanceTimersByTime(seconds * 1000);
export const glass = () => document.querySelector<HTMLElement>('.dojo3-orb-glass-wrap')!;
export const mark = () => Array.from(glass().querySelectorAll<SVGElement>('[data-mark]'))
  .find(el => el.style.display !== 'none')?.dataset.mark;

let unmount: () => void;

export function startOrb() {
  vi.useFakeTimers({ toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] });
  const context = new Proxy({ drawImage() {} }, {
    get: (_, key) => {
      if (key === 'translate') return (x: number, y: number) => { if (x === 64 && y === 64) seen.centers++; };
      if (key === 'clearRect') return () => { seen.draws++; };
      return () => ({ addColorStop() {} });
    },
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as CanvasRenderingContext2D);
  const create = vi.spyOn(engine, 'createOrbEngine');
  unmount = render(createElement(OrbProvider, { children: createElement(DojoOrb, { quality: 'full' }) })).unmount;
  seen.draws = 0;
  return create.mock.results[0].value as ReturnType<typeof engine.createOrbEngine>;
}

export function stopOrb() {
  unmount();
  vi.useRealTimers();
}
