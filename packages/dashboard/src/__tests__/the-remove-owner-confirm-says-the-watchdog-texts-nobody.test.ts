import { describe, it, expect } from 'vitest';
import { removeOwnerQuestion } from '../lib/owner-star';

describe('removing the owner from a sender list', () => {
  it('the question says that with no owner marked the watchdog will text nobody', () => {
    const text = removeOwnerQuestion('Patron');
    expect(text).toMatch(/no owner/i);
    expect(text).toMatch(/watchdog will text nobody/i);
  });
});
