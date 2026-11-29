import { describe, it, expect } from 'vitest';
import { cleanEmailAddress } from '../owner-mailboxes.js';

describe('an owner address is cleaned to one bare email, or none', () => {
  it('keeps an email-shaped entry lowercased and trimmed, and drops the rest', () => {
    expect(['Owner@Example.com', ' owner@example.com ', '+12025550110', '', null, undefined, 'not an email', 'a@b', 'x@y.test'].map(cleanEmailAddress))
      .toEqual(['owner@example.com', 'owner@example.com', null, null, null, null, null, null, 'x@y.test']);
  });

  it('rejects a display-name form and a comma-joined list', () => {
    expect(cleanEmailAddress('Auntie Florist <auntie@example.com>')).toBeNull();
    expect(cleanEmailAddress('a@example.com, b@example.com')).toBeNull();
  });

  it('keeps near-miss addresses distinct (no fuzzy matching), a tagged local part and a multi-label domain', () => {
    expect(cleanEmailAddress('own-er@example.com')).toBe('own-er@example.com');
    expect(cleanEmailAddress('first.last+tag@sub.mail.example.com')).toBe('first.last+tag@sub.mail.example.com');
  });

  it('skips a non-string slipped in by mistake without throwing', () => {
    expect(cleanEmailAddress(42)).toBeNull();
    expect(cleanEmailAddress('  ')).toBeNull();
  });
});
