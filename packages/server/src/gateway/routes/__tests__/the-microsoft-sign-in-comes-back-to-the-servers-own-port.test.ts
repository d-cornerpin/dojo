// The sign-in's return address is the server's own: its port is the one the server listens on.
import { describe, it, expect, vi } from 'vitest';

const buildAuthUrl = vi.fn(() => ({ authUrl: 'https://login.example.com', state: 's' }));
vi.mock('../../../microsoft/auth.js', async (orig) => ({ ...(await orig<typeof import('../../../microsoft/auth.js')>()), buildAuthUrl }));
vi.mock('../../../microsoft/accounts.js', async (orig) => ({ ...(await orig<typeof import('../../../microsoft/accounts.js')>()), getPrimaryMicrosoftAccount: () => null }));

const { microsoftRouter } = await import('../microsoft.js');

describe('POST /connect', () => {
  it('names DOJO_PORT in the return address', async () => {
    vi.stubEnv('DOJO_PORT', '4567');
    const res = await microsoftRouter.request('/connect?slot=user', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(buildAuthUrl).toHaveBeenCalledWith('http://localhost:4567/api/microsoft/callback', expect.anything());
    vi.unstubAllEnvs();
  });
});
