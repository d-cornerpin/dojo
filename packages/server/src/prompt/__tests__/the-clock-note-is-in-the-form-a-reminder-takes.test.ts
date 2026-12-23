// The clock note shows the Mac's own time the way a reminder time is written, so a copied date is the local one.
import { describe, it, expect, afterAll, vi } from 'vitest';
import { renderCurrentTimeMessage } from '../assembler.js';

const ORIGINAL_TZ = process.env.TZ;
afterAll(() => {
  vi.useRealTimers();
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

describe('the clock note is in the form a reminder takes', () => {
  it('late in the evening it gives the Mac\'s date and time, not the UTC one', () => {
    process.env.TZ = 'America/Los_Angeles';
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-23T07:55:00Z'));
    const note = renderCurrentTimeMessage();
    expect(note).toContain('2026-12-22T23:55');
    expect(note).not.toContain('2026-12-23T07:55');
  });
});
