// The number marked default is the one texts and calls go out from.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as w from '../../services/__tests__/mail-world.js';

vi.mock('../../db/connection.js', async () => (await import('../../services/__tests__/mail-world.js')).dbModule());

import '../../db/migrations.js';

const { getDefaultFromNumber, upsertTwilioNumber } = await import('../auth.js');

beforeEach(async () => { await w.freshWorld(); });

describe('the default Twilio number', () => {
  it('follows make default, whatever an old settings column holds', () => {
    w.world.db!.prepare("INSERT OR REPLACE INTO twilio_config (id, default_from_number) VALUES (1, '+18085550199')").run();
    upsertTwilioNumber('+18085550100');
    upsertTwilioNumber('+18085550101', { isDefault: true });
    expect(getDefaultFromNumber()).toBe('+18085550101');
  });
});
