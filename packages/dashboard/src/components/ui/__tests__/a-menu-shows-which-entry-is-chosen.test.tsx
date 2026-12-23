import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Menu } from '..';

describe('a menu that picks one of several', () => {
  it('marks the chosen entry, starts there, and keeps the actions below a line apart', () => {
    const onPick = () => {};
    render(
      <Menu label="Project" items={[
        { label: 'All', onPick, on: false },
        { label: 'Party', onPick, on: true },
        { label: 'New project', onPick, line: true },
      ]} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Project' }));

    const chosen = screen.getByRole('menuitemradio', { checked: true });
    expect(chosen.textContent).toBe('Party');
    expect(document.activeElement).toBe(chosen);
    expect(screen.getByRole('separator').nextElementSibling).toBe(screen.getByRole('menuitem', { name: 'New project' }));
  });
});
