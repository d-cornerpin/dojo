// A kept file name can hold '#', '%' or '?': the picture's address carries them as part of the name.
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AttachmentChips } from '../components/AttachmentChips';

describe('a chat picture named "Scan #3 50%.jpg"', () => {
  it('is asked for by its whole name', () => {
    render(<AttachmentChips attachments={[{ fileId: 'f1', filename: 'Scan #3 50%.jpg', mimeType: 'image/jpeg', size: 1, path: '/u/uploads/agent-1/9_Scan #3 50%.jpg', category: 'image' }]} />);
    const src = screen.getByRole('img').getAttribute('src')!;
    expect(decodeURIComponent(src)).toBe('/api/upload/file/agent-1/9_Scan #3 50%.jpg');
    expect(src).not.toMatch(/[#?]/);
  });
});
