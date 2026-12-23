// A panel opened from another panel says where it came from and links back there.

import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { PanelHead } from '../components/PanelHead';

describe('the panel header', () => {
  it('goes back to the panel it was opened from', () => {
    render(
      <MemoryRouter initialEntries={['/agents/a1']}>
        <Routes>
          <Route path="/agents/a1" element={<PanelHead title="Pantry Helper" back={{ to: '/agents', label: 'Agents' }} />} />
          <Route path="/agents" element={<PanelHead title="Agents" />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('link', { name: /Back to Agents/ }));
    expect(screen.getByRole('heading', { name: 'Agents' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Back to/ })).toBeNull();
  });
});
