import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { Question } from '..';

describe('a question', () => {
  it('is brought into view when it is asked', () => {
    const into = vi.fn();
    Element.prototype.scrollIntoView = into;
    render(<Question ask="Delete it?" yes="Delete" onYes={() => {}} onCancel={() => {}} />);
    expect(into).toHaveBeenCalledWith({ block: 'nearest' });
  });
});
