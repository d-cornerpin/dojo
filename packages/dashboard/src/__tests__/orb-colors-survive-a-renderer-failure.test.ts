import { afterEach, expect, it, vi } from 'vitest';
import { glass, mark, run, startOrb, stopOrb } from './helpers/orb-engine';

afterEach(stopOrb);

it('keeps hue zero, the alert and the job when no canvas is available', () => {
  const orb = startOrb();
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
  orb.setQuality('static');
  orb.setHue(0);
  orb.startTask('image');
  orb.setState('listening');
  orb.setEnv(.7);
  orb.setAlert(1);
  orb.setNoteGlyph('alert');
  run(.1);
  expect(glass().hasAttribute('data-painted')).toBe(false);
  expect(glass().style.getPropertyValue('--orb-hue')).toBe('0');
  expect(glass().dataset.rim).toBe('error');
  expect(glass().dataset.state).toBe('listening');
  expect(mark()).toBe('alert');
  orb.setAlert(0);
  orb.setNoteGlyph(null);
  run(.1);
  expect(mark()).toBe('image');
  expect(glass().style.getPropertyValue('--orb-hue')).toBe('0');
  orb.setHue(Number.NaN);
  run(.1);
  expect(glass().style.getPropertyValue('--orb-hue')).toBe('194');
});
