// A window released while the save before it is still on its way is saved too, so the slider never shows a value
// the server does not hold.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import * as api from '../lib/api';
import { RouterWindowSection } from '../components/settings/RouterWindowSection';

afterEach(() => { vi.clearAllMocks(); });

const win = { tokens: 64000, floorTokens: 64000, floorModelName: 'model-a', minTokens: 16000, minAgentName: null, unmeasuredAgentNames: [] };
const slider = () => screen.getByRole('slider', { name: 'Context window for automatic choice' }) as HTMLInputElement;
const release = (value: string) => { fireEvent.change(slider(), { target: { value } }); fireEvent.mouseUp(slider()); };

describe('the router window slider, moved back before the first save answered', () => {
  it('sends the latest position when the first answer arrives, and ends on what the server holds', async () => {
    const answers: Array<() => void> = [];
    vi.mocked(api).setSetting.mockImplementation(() => new Promise((resolve) => { answers.push(() => resolve({ ok: true, data: undefined } as never)); }));
    render(<RouterWindowSection routerWindow={win} />);

    release('32000');
    release('64000');
    expect(vi.mocked(api).setSetting).toHaveBeenCalledTimes(1);
    await act(async () => { answers[0](); });

    await waitFor(() => expect(vi.mocked(api).setSetting).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api).setSetting).toHaveBeenLastCalledWith('router.context_window', '');
    await act(async () => { answers[1](); });
    expect(slider().value).toBe('64000');
  });
});
