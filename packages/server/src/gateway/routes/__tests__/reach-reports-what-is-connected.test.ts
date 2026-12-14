import { describe, it, expect, beforeEach, vi } from 'vitest';

const { listChannelStatuses, listIntegrationStatuses, getChannelCapabilities } = vi.hoisted(() => ({
  listChannelStatuses: vi.fn(),
  listIntegrationStatuses: vi.fn(),
  getChannelCapabilities: vi.fn(),
}));

vi.mock('../../../services/capability-registry.js', () => ({
  listChannelStatuses,
  listIntegrationStatuses,
  getChannelCapabilities,
}));

import { servicesRouter } from '../services.js';

const channels = [{ name: 'email', displayName: 'Email', configured: true, inboundLive: true }];
const integrations = [{ name: 'google', configured: true, connected: true }];

beforeEach(() => {
  listChannelStatuses.mockReset();
  listIntegrationStatuses.mockReset();
  getChannelCapabilities.mockReset();
  listChannelStatuses.mockImplementation(() => channels);
  listIntegrationStatuses.mockImplementation(() => integrations);
});

describe('GET /reach reports what is connected', () => {
  it('answers with the channel and integration statuses from the registry', async () => {
    const res = await servicesRouter.request('/reach');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, data: { channels, integrations } });
  });

  it('answers 500 with ok false and no stack text when the registry throws', async () => {
    listChannelStatuses.mockImplementation(() => { throw new Error('registry read failed'); });
    const res = await servicesRouter.request('/reach');
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(JSON.stringify(body)).not.toMatch(/at\s+\S+\s+\(/);
  });

  it('never reads the channel capabilities that carry addresses', async () => {
    await servicesRouter.request('/reach');
    expect(getChannelCapabilities).not.toHaveBeenCalled();
  });
});
