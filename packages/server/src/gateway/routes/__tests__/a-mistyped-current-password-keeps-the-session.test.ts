// The dashboard signs out on a 401, so a wrong current password on a valid session answers 400.

import { describe, it, expect, vi } from 'vitest';
import bcrypt from 'bcrypt';

const { setDashboardPassword } = vi.hoisted(() => ({ setDashboardPassword: vi.fn() }));
vi.mock('../../../config/loader.js', async (orig) => ({
  ...(await orig<typeof import('../../../config/loader.js')>()),
  getDashboardPasswordHash: () => bcrypt.hashSync('right-password', 4),
  setDashboardPassword,
}));

import { authRouter } from '../auth.js';

describe('a mistyped current password', () => {
  it('is a 400 with the reason, and nothing changes', async () => {
    const res = await authRouter.request('/change-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ currentPassword: 'wrong-password', newPassword: 'another-password' }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: 'Current password is incorrect' });
    expect(setDashboardPassword).not.toHaveBeenCalled();
  });
});
