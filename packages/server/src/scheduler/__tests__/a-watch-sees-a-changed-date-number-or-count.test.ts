// A watch ignores only what moves by itself (a time of day, "3 minutes ago"): a date, a number or one of two equal
// lines gone is a change.
import { describe, it, expect } from 'vitest';
import { changedLines } from '../watch.js';

describe('a watch sees a changed date, number or count', () => {
  it('reports them', () => {
    expect(changedLines('Deadline 2027-03-10', 'Deadline 2027-03-12')).toBe('- Deadline 2027-03-10\n+ Deadline 2027-03-12');
    expect(changedLines('Order 1234567890', 'Order 1234567891')).toContain('+ Order 1234567891');
    expect(changedLines('Sold out on Mon', 'Sold out on Tue')).toContain('+ Sold out on Tue');
    expect(changedLines('Seat free\nSeat free', 'Seat free')).toBe('- Seat free');
  });

  it('stays quiet when only the clock moved', () => {
    expect(changedLines('Updated 2027-03-10T09:15:02Z\nposted 3 minutes ago\nOpen until 5:00 PM',
      'Updated 2027-03-10T10:40:59Z\nposted 2 hours ago\nOpen until 5:00 PM')).toBe('');
  });
});
