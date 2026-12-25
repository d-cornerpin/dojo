// A link to one setting scrolls there at once when the Mac asks for less motion, and glides otherwise.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../components/settings/PlatformTab', () => ({ PlatformTab: () => <div className="card"><span className="t-title">Appearance</span></div> }));

import { Settings } from '../pages/Settings';

afterEach(() => { vi.unstubAllGlobals(); });

describe.each([[true, 'auto'], [false, 'smooth']])('less motion %s', (less, behavior) => {
  it(`scrolls ${behavior}`, () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: less && query.includes('reduce') }));
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    render(<MemoryRouter initialEntries={['/settings?section=appearance']}><Settings /></MemoryRouter>);
    expect(scroll).toHaveBeenCalledWith({ behavior, block: 'start' });
  });
});
