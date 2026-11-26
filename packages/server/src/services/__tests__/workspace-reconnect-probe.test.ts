// The reconnect probe's first sweep re-tests a benched account, and a failure inside it is logged.
// No real provider is contacted: both auth modules are mocked and the logger is captured.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const log = vi.hoisted(() => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));
vi.mock('../../logger.js', () => ({
  createLogger: () => log.logger,
}));

const ms = vi.hoisted(() => ({
  listReconnectableMicrosoftAccounts: vi.fn(),
  attemptMicrosoftReconnect: vi.fn(),
}));
vi.mock('../../microsoft/auth.js', () => ({
  listReconnectableMicrosoftAccounts: ms.listReconnectableMicrosoftAccounts,
  attemptMicrosoftReconnect: ms.attemptMicrosoftReconnect,
}));

const google = vi.hoisted(() => ({
  listReconnectableGoogleAccounts: vi.fn(),
  attemptGoogleReconnect: vi.fn(),
}));
vi.mock('../../google/auth.js', () => ({
  listReconnectableGoogleAccounts: google.listReconnectableGoogleAccounts,
  attemptGoogleReconnect: google.attemptGoogleReconnect,
}));

const FIRST = 5 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  ms.listReconnectableMicrosoftAccounts.mockReturnValue([{ id: 'ms1' }]);
  google.listReconnectableGoogleAccounts.mockReturnValue([]);
  ms.attemptMicrosoftReconnect.mockResolvedValue('reconnected');
  google.attemptGoogleReconnect.mockResolvedValue('reconnected');
});

afterEach(() => {
  vi.useRealTimers();
});

// Each case loads a fresh module, so no running probe carries over.
async function freshStart(): Promise<void> {
  vi.resetModules();
  (await import('../workspace-reconnect-probe.js')).startWorkspaceReconnectProbe();
}

describe('workspace reconnect probe', () => {
  it('the first sweep re-tests a benched Microsoft account', async () => {
    await freshStart();
    await vi.advanceTimersByTimeAsync(FIRST);
    expect(ms.attemptMicrosoftReconnect).toHaveBeenCalledTimes(1);
  });

  it('a throwing list is logged, not swallowed', async () => {
    ms.listReconnectableMicrosoftAccounts.mockImplementation(() => { throw new Error('boom'); });
    await freshStart();
    await vi.advanceTimersByTimeAsync(FIRST);
    const errCalls = log.logger.error.mock.calls;
    expect(errCalls.length).toBeGreaterThan(0);
    expect(JSON.stringify(errCalls)).toContain('boom');
  });
});
