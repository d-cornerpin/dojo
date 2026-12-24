import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Tip } from '..';

const page = (words: string) => <><Tip /><button type="button" data-tip={words}>Attach</button></>;

describe('the tooltip', () => {
  it('says the new words when the control under it changes them', async () => {
    const { rerender } = render(page('Close attachments'));
    fireEvent(screen.getByRole('button'), new MouseEvent('pointerover', { bubbles: true }));
    rerender(page('Attach files'));
    await waitFor(() => expect(screen.getByRole('tooltip').textContent).toBe('Attach files'));
  });
});
