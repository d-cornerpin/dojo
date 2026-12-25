// Jumping from one technique page straight to another starts a fresh page: an open "Delete?" for the
// first never stands over the second.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate, type NavigateFunction } from 'react-router-dom';

const request = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', async () => ({ ...await vi.importActual<Record<string, unknown>>('../lib/api'), request }));

import { TechniqueDetail } from '../pages/TechniqueDetail';

const tech = (id: string) => ({ ok: true, data: { id, name: `Name ${id}`, description: '', state: 'published', tags: [], version: 1, files: [] } });

let go: NavigateFunction;
const Jump = () => { go = useNavigate(); return null; };

describe('a technique page', () => {
  it('drops the first technique and its open question when the address names another', async () => {
    request.mockImplementation((path: string) => path === '/techniques/A' ? Promise.resolve(tech('A')) : new Promise(() => {}));
    render(
      <MemoryRouter initialEntries={['/techniques/A']}>
        <Jump />
        <Routes><Route path="techniques/:id" element={<TechniqueDetail />} /></Routes>
      </MemoryRouter>,
    );
    await screen.findByText('Name A');
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByText('Delete'));
    expect(screen.getByRole('button', { name: 'Yes, delete' })).toBeDefined();
    act(() => { void go('/techniques/B'); });
    expect(screen.queryByText('Name A')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Yes, delete' })).toBeNull();
  });
});
