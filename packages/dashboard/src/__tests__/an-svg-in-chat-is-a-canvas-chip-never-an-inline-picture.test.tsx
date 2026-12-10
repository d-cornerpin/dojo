// A delivered SVG shows as an "Open in canvas" chip that opens the guarded download door, beside its PNG preview
// card. No SVG is ever drawn in the chat itself, also one that arrives without the canvas mark.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const open = vi.hoisted(() => vi.fn());
vi.mock('../components/RightDockProvider', () => ({ useRightDock: () => ({ open }) }));

import { AttachmentChips } from '../components/AttachmentChips';

const svg = { fileId: 'shared-1', filename: 'fox-logo-12345678.svg', mimeType: 'image/svg+xml', size: 90, path: '/uploads/a1/fox-logo-12345678.svg', category: 'text', openInCanvas: true };
const png = { fileId: 'p1', filename: 'fox-logo-12345678-2.png', mimeType: 'image/png', size: 70, path: '/uploads/a1/fox-logo-12345678-2.png', category: 'image' };
const svgSrcs = (c: HTMLElement) => [...c.querySelectorAll('img, iframe, object, embed')].filter((e) => /\.svg|shared-1/.test(e.getAttribute('src') ?? ''));

describe('an svg in chat is a canvas chip, never an inline picture', () => {
  it('the chip opens the download door; the preview is a picture card; no SVG is drawn', () => {
    const { container } = render(<AttachmentChips variant="media" attachments={[svg, png]} />);
    fireEvent.click(screen.getByRole('button', { name: /Open in canvas/ }));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ kind: 'canvas', url: '/api/upload/download/shared-1?inline=1' }));
    expect(screen.getByRole('button', { name: `Open ${png.filename}` })).toBeTruthy();
    expect(svgSrcs(container)).toEqual([]);
  });

  it('an SVG without the canvas mark is a plain file chip', () => {
    const { container } = render(<AttachmentChips attachments={[{ ...svg, openInCanvas: undefined }]} />);
    expect(screen.queryByRole('button', { name: /Open in canvas/ })).toBeNull();
    expect(svgSrcs(container)).toEqual([]);
  });
});
