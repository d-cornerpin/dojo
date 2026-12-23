// Every small "are you sure" hangs from the one Question part, which takes Escape itself:
// the question goes, and the panel around it stays.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { Question } from '../components/ui';
import { useEscape } from '../lib/escape';

const Panel = ({ onClose, children }: { onClose: () => void; children: ReactNode }) => { useEscape(true, onClose, true); return <section>{children}</section>; };
const Row = () => {
  const [asking, setAsking] = useState(false);
  return asking
    ? <Question ask="Delete this squad?" yes="Yes, delete" onYes={() => {}} onCancel={() => setAsking(false)} />
    : <button type="button" onClick={() => setAsking(true)}>Delete</button>;
};

describe('a question inside a panel', () => {
  it('is taken back by Escape, and the panel stays open', () => {
    const closePanel = vi.fn();
    render(<Panel onClose={closePanel}><Row /></Panel>);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByText('Delete this squad?')).toBeNull();
    expect(closePanel).not.toHaveBeenCalled();
  });
});
