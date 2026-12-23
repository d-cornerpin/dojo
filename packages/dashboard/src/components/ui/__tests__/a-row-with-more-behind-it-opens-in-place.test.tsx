import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { Row, Switch } from '..';

const Mail = () => {
  const [open, setOpen] = useState(false);
  return <Row name="Mail" open={open} onToggle={() => setOpen(!open)} control={<Switch label="Mail on" on={false} onChange={() => {}} />}>Which mailboxes</Row>;
};

describe('a row with more behind it', () => {
  it('opens by its name, and its switch does not open it', () => {
    render(<Mail />);
    fireEvent.click(screen.getByRole('switch', { name: 'Mail on' }));
    expect(screen.queryByText('Which mailboxes')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Mail', expanded: false }));
    expect(screen.getByText('Which mailboxes')).toBeTruthy();
  });
});
