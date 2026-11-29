// The watchdog never texts the first entry of a list just because the owner left the star off on purpose.
import { describe, it, expect } from 'vitest';
import { chooseOwnerRecipient } from '../../../../../watchdog/src/owner-recipient.js';

const list = (...a: Array<[string, boolean?]>) => a.map(([address, is_primary]) => ({ address, is_primary }));

describe('chooseOwnerRecipient', () => {
  it('the starred entry is the owner', () => {
    expect(chooseOwnerRecipient(list(['+13035550100'], ['+15055550100', true]), null)).toBe('+15055550100');
  });
  it('a list with no star has no owner: nobody is texted', () => {
    expect(chooseOwnerRecipient(list(['+13035550100'], ['+15055550100']), null)).toBe('');
  });
  it('the owner\'s own legacy default-sender designation still wins when it is an approved sender', () => {
    expect(chooseOwnerRecipient(list(['+13035550100'], ['+15055550100', true]), '(555) 0001'.replace(/.*/, '+13035550100'))).toBe('+13035550100');
  });
  it('a legacy key naming someone who is not approved is ignored', () => {
    expect(chooseOwnerRecipient(list(['+13035550100', true]), '+12025550120')).toBe('+13035550100');
    expect(chooseOwnerRecipient(list(['+13035550100']), '+12025550120')).toBe('');
  });
  it('an empty list texts nobody', () => {
    expect(chooseOwnerRecipient([], '+13035550100')).toBe('');
  });
});
