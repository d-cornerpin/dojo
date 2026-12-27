// ════════════════════════════════════════════════════════════════════════════
// THE CHIP IS DRAWN, AND THE TOKEN NEVER REACHES THE PAGE
// (BACKLOG-CAMPAIGN lane 4 item 2, residual MIGRATED OUT OF PROSE).
//
// The engine puts a redacted-credential placeholder where a held value stood; the page draws a chip for it,
// in plain words and in code alike, and never the token.
//
// ── THE FIXTURE PROVES ITSELF ──
// The placeholder's shape belongs to the engine. A test that typed a token which
// had since changed shape would render plain text, draw no chip, and still pass
// its "no token on screen" half — so the fixture is run through the SHIPPED
// recognizer first. A stale fixture fails there, loudly, instead of quietly
// testing nothing.
// ════════════════════════════════════════════════════════════════════════════

import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import {
  splitCredentialPlaceholders,
  CREDENTIAL_CHIP_LABEL, credentialChipTitle,
} from '../lib/credential-placeholder';
import { Markdown } from '../components/Markdown';

/** Does the renderer find a placeholder in this text? (The split is what the chat renders through.) */
const hasCredentialPlaceholder = (text: string): boolean => splitCredentialPlaceholders(text).some((s) => s.kind === 'credential');

const TAGGED = '<redacted-credential:c1>';
const BARE = '<redacted-credential>';

describe('a credential the platform is holding draws a chip', () => {
  it('has a fixture the shipped recognizer still recognizes', () => {
    expect(hasCredentialPlaceholder(TAGGED), 'the tagged placeholder shape changed').toBe(true);
    expect(hasCredentialPlaceholder(BARE), 'the bare placeholder shape changed').toBe(true);
    expect(splitCredentialPlaceholders(`a ${TAGGED} b`).map((s) => s.kind))
      .toEqual(['text', 'credential', 'text']);
  });

  it('draws the chip where the value would have been, and never the token', () => {
    const { container } = render(<Markdown content={`The key is ${TAGGED} — use it.`} />);

    expect(container.textContent).toContain(CREDENTIAL_CHIP_LABEL);
    expect(container.textContent, 'the raw token reached the page').not.toContain('redacted-credential');
    // The surrounding prose survives the split.
    expect(container.textContent).toContain('The key is');
    expect(container.textContent).toContain('— use it.');
  });

  it('names where the value lives, on the chip itself', () => {
    const { container } = render(<Markdown content={`key: ${TAGGED}`} />);
    const chip = container.querySelector('.badge');
    expect(chip).not.toBeNull();
    expect(chip!.getAttribute('data-tip')).toBe(credentialChipTitle('c1'));
  });

  it('draws it for the untagged form too', () => {
    const { container } = render(<Markdown content={`key: ${BARE}`} />);
    expect(container.textContent).toContain(CREDENTIAL_CHIP_LABEL);
    expect(container.textContent).not.toContain('redacted-credential');
    expect(container.querySelector('.badge')!.getAttribute('data-tip')).toBe(credentialChipTitle(null));
  });

  it('draws it inside code and bold too', () => {
    const { container } = render(<Markdown content={`\`key=${TAGGED}\` and **${BARE}**`} />);
    expect(container.querySelectorAll('code .badge, strong .badge')).toHaveLength(2);
    expect(container.textContent).not.toContain('redacted-credential');
  });

  it('draws it where it stands in the address of a written link', () => {
    const { container } = render(<Markdown content={`[Open](https://example.com/?key=${TAGGED})`} />);
    expect(container.querySelectorAll('.badge')).toHaveLength(1);
    expect(container.innerHTML).not.toContain('redacted-credential');
  });

  it('draws one chip per placeholder when a line carries several', () => {
    const { container } = render(<Markdown content={`${TAGGED} and ${BARE} and ${TAGGED}`} />);
    expect(container.querySelectorAll('.badge').length).toBe(3);
    expect(container.textContent).not.toContain('redacted-credential');
  });

  it('leaves ordinary markdown alone — the fast path is still the fast path', () => {
    // ⚠ THIS CLAUSE USED TO NEED A `vi.stubGlobal('fetch', ...)` AND NO LONGER DOES.
    // Rendering a link mounts `components/LinkPreview.tsx`, which called the GLOBAL
    // `fetch` directly — the one component in this package with no door a test could
    // mock — and the network tripwire caught it on the first run. It goes through
    // `lib/api` now (BACKLOG line 31), and that door turns the tripwire's throw into a
    // `{ ok: false }` VALUE, which is exactly the "no preview" case the card is written
    // for. So the tripwire stays armed for this clause and the preview simply does not
    // appear. Put the bare `fetch` back in LinkPreview and this reds.
    const { container } = render(<Markdown content={'**bold** and a [link](https://example.invalid/p)'} />);
    expect(container.querySelector('strong')?.textContent).toBe('bold');
    expect(container.querySelector('a')?.getAttribute('href')).toBe('https://example.invalid/p');
    expect(container.querySelectorAll('.badge').length).toBe(0);
  });
});
