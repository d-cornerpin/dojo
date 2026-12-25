// The browser's Back button in Settings shows the part the address names.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';

vi.mock('../components/settings/PlatformTab', () => ({ PlatformTab: () => <p>platform part</p> }));
vi.mock('../components/settings/UpdateTab', () => ({ UpdateTab: () => <p>update part</p> }));

import { Settings } from '../pages/Settings';
import { SETTINGS_TABS } from '../lib/settings-tabs';

let back = (): void => undefined;
const Browser = () => { const go = useNavigate(); back = () => go(-1); return null; };

describe('Settings', () => {
  it('goes back to the part before when the browser goes back', () => {
    render(<MemoryRouter initialEntries={['/settings']}><Settings /><Browser /></MemoryRouter>);
    fireEvent.click(screen.getByText(SETTINGS_TABS.find((t) => t.key === 'update')!.label));
    expect(screen.getByText('update part')).toBeTruthy();
    act(() => back());
    expect(screen.getByText('platform part')).toBeTruthy();
    expect(screen.queryByText('update part')).toBeNull();
  });
});
