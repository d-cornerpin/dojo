// A weekday the code cannot read refuses the whole list, so a repeating reminder never loses a day in silence.

import { describe, it, expect } from 'vitest';
import { trackerHandlers } from '../tracker.js';

const remind = (days: unknown) => trackerHandlers['work_open:reminder']!({
  agentId: 'a1', args: { what: 'water the plants', when: '2099-01-01T09:00', repeat_unit: 'specific_days', repeat_days_of_week: days },
} as never);

describe('a repeat day that cannot be read', () => {
  it('refuses the list even when its other days are fine', async () => {
    for (const days of [['mon', 'wedn'], ['mon', 7], 'mon,wedn']) {
      const out = await remind(days);
      expect(out.isError).toBe(true);
      expect(out.content).toContain('could not be read');
    }
  });
});
