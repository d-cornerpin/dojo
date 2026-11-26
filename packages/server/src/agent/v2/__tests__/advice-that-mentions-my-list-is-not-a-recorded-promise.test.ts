// A phrase like "on my list" counts as a claim that a promise was recorded only as a state ("is on my
// list"); advice that merely names the list or the board is not a claim.
import { describe, it, expect } from 'vitest';
import { detectRecordedCommitmentClaim } from '../recorded-commitment.js';

const claimed = (responseText: string): boolean => detectRecordedCommitmentClaim({ responseText }).claimed;

describe('advice that mentions my list is not a recorded promise', () => {
  it('advice that names the list or the board is not a claim', () => {
    expect(claimed("Worth confirming she carries her own EpiPen if she has one, since that's not something to rely on my list for.")).toBe(false);
    expect(claimed("Don't rely on the board for that, check the calendar.")).toBe(false);
  });
  it('the phrase as a state still carries the claim', () => {
    expect(claimed('Done, the dentist reminder is on my list.')).toBe(true);
    expect(claimed("It's on the books.")).toBe(true);
    expect(claimed('Your two items are both on my list and open.')).toBe(true);
    expect(claimed('I put it on my list.')).toBe(true);
    expect(claimed('That is on my list now.')).toBe(true);
  });
});
