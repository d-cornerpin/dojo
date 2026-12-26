// A card that opens by itself is open from its first painting, so a press in that first moment holds.
import { describe, it, expect, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { Row, useFold } from '../components/ui/Row';

const Card = () => <Row name="Account" {...useFold(true).fold}>Reconnect</Row>;

describe('a card that opens by itself', () => {
  it('stays closed when pressed the moment it appears', async () => {
    // Outside `act`, which would run every effect before the press.
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
    const host = document.body.appendChild(document.createElement('div'));
    const head = new Promise<HTMLButtonElement>((done) => {
      new MutationObserver((_, watch) => {
        const button = host.querySelector('button');
        if (button) { watch.disconnect(); done(button); }
      }).observe(host, { childList: true, subtree: true });
    });
    const root = createRoot(host);
    root.render(<Card />);
    const button = await head;
    button.click();
    await new Promise((done) => setTimeout(done, 20));
    expect(button.getAttribute('aria-expanded')).toBe('false');
    root.unmount();
  });
});
