// The Screen Sharing card warns when a restart would stop this Mac at the login window, and says nothing
// when a restart logs in by itself or it cannot be told.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../lib/api', () => ({
  getScreenShareStatus: vi.fn(),
  enableScreenShare: vi.fn(),
  disableScreenShare: vi.fn(),
}));

import * as api from '../lib/api';
import { ScreenShareSettings } from '../components/ScreenSharePanel';

const WARNING = /stops at the login window/;

const showCard = async (restartStrands: boolean | null) => {
  vi.mocked(api.getScreenShareStatus).mockResolvedValue(
    { ok: true, data: { enabled: false, managedByDojo: false, running: false, restartStrands } } as never,
  );
  render(<ScreenShareSettings />);
  await screen.findByText('Screen Sharing');
};

beforeEach(() => { vi.mocked(api.getScreenShareStatus).mockReset(); });

describe('the Screen Sharing card and a restart', () => {
  it('warns when a restart would strand the Mac', async () => {
    await showCard(true);
    expect(screen.getByText(WARNING)).toBeTruthy();
  });

  it('says nothing when a restart logs in by itself', async () => {
    await showCard(false);
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  it('says nothing when it cannot be told', async () => {
    await showCard(null);
    expect(screen.queryByText(WARNING)).toBeNull();
  });
});
