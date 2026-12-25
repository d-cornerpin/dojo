// The voice capsule is mounted while voice is off; its End button must never start a session.

import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, act } from '@testing-library/react';
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import * as api from '../lib/api';
import { ToastProvider } from '../hooks/useToast';
import { Dojo3Composer } from '../components/Dojo3Composer';

describe('the closed voice capsule', () => {
  it('starts nothing when its End button is pressed with voice off', async () => {
    render(
      <ToastProvider>
        <div className="dojo3-stage"><Dojo3Composer agentId="primary" onSend={() => {}} /></div>
      </ToastProvider>,
    );
    const end = document.querySelector('.voice-capsule__end') as HTMLElement;
    await act(async () => { fireEvent.click(end); });
    expect(vi.mocked(api).getVoiceModels).not.toHaveBeenCalled();
  });
});
