// A text that comes in, a number an agent wants to text, a send looked up later and a contact card all give the same
// answer to "is this that person's number", however it is written.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as w from '../../services/__tests__/mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());

import '../../db/migrations.js';
import { senderWakes, getTwilioSmsSafeSenders } from '../../services/channel-safe-senders.js';
import { recipientIdsMatch } from '../../agent/recipient-identity.js';
import { resolveRecipient } from '../../twilio/approved-number.js';
import { executeContactRemember } from '../tools.js';

const doors: Record<string, (saved: string, written: string) => boolean> = {
  'a text that comes in': (_saved, written) => senderWakes('sms', null, written),
  'a text or call that goes out': (_saved, written) => resolveRecipient(getTwilioSmsSafeSenders(), written) !== null,
  'a send looked up later': (saved, written) => recipientIdsMatch(written, saved),
  'a contact card': (saved, written) => {
    executeContactRemember('a1', { display_name: 'Pat Example', phones: [saved] });
    executeContactRemember('a1', { display_name: 'Pat Example', phones: [written] });
    return w.rows('SELECT id FROM contacts').length === 1;
  },
};

beforeEach(async () => { await w.freshWorld(); });

describe.each(Object.entries(doors))('%s', (_door, same) => {
  const holds = (saved: string, written: string): boolean => {
    w.world.db!.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('twilio_sms_approved_senders', ?)")
      .run(JSON.stringify([{ address: saved, name: 'Pat Example', is_primary: false }]));
    return same(saved, written);
  };

  it.each([
    ['(202) 555-0110', '+12025550110'],
    ['+1 202-555-0110', '2025550110'],
    ['12025550110', '+1 (202) 555-0110'],
    ['+447700900123', '00 44 7700 900123'],
    ['+447700900123', '07700 900123'],
    ['7700900123', '+447700900123'],
    ['01 202 555 0110', '+12025550110'],
  ])('%s and %s are one person', (saved, written) => {
    expect(holds(saved, written)).toBe(true);
  });

  it.each([
    ['+12025550110', '+12025550111'],
    ['+12025550110', '5550110'],
  ])('%s and %s are two people', (saved, written) => {
    expect(holds(saved, written)).toBe(false);
  });
});
