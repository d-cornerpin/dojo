// An iPhone zooms into any field under 16 px: on a phone the message box and the fields are that large.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import { ToastProvider } from '../hooks/useToast';
import { Dojo3Composer } from '../components/Dojo3Composer';
import { loadStyles } from './helpers/styles';

// happy-dom settles a media query as the sheet goes in, so each width gets a page of its own. It reads a comma list
// of queries as "all of them", so the page is also low enough for the phone rule's second half.
function sizeAt(width: number) {
  window.happyDOM.setViewport({ width, height: 500 });
  document.head.innerHTML = '';
  loadStyles();
  // happy-dom cannot size text from the stylesheet's variable, so the box's own size is stood in at the box's weight.
  document.head.insertAdjacentHTML('beforeend', '<style>.dojo3-stage .composer__input { font-size: 15px; }</style>');
  render(<ToastProvider><div className="dojo3-stage"><Dojo3Composer agentId="primary" onSend={() => {}} /></div></ToastProvider>);
  return getComputedStyle(screen.getByRole('textbox')).fontSize;
}

describe('the message box on a phone', () => {
  afterEach(cleanup);

  it('has 16 px type', () => {
    expect(sizeAt(390)).toBe('16px');
  });

  it('keeps its own size on a wider screen', () => {
    expect(sizeAt(1200)).toBe('15px');
  });
});
