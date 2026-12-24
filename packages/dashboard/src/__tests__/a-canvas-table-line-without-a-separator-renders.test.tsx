// A canvas document with a lone `|...|` line, or a one-column table, renders instead of freezing the tab.
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { CanvasMarkdown } from '../components/CanvasMarkdown';

describe('a canvas table line renders', () => {
  it('draws a row with no separator under it as text', () => {
    const { container } = render(<CanvasMarkdown content={'| a | b |\nafter'} />);
    expect(container.textContent).toContain('| a | b |');
    expect(container.textContent).toContain('after');
  });

  it('draws a one-column table as a table', () => {
    const { container } = render(<CanvasMarkdown content={'| only |\n|---|\n| 1 |'} />);
    expect(container.querySelector('th')?.textContent).toBe('only');
    expect(container.querySelector('td')?.textContent).toBe('1');
  });
});
