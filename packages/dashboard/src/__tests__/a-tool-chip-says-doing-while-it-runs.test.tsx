// A tool chip says what is going on while its tool runs, and what was done once it is done.

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ToolBadgeGroup, type ToolChipData } from '../components/ToolBadge';

const chip = (name: string, running: boolean): ToolChipData => ({ key: name, name, label: name, input: {}, running, result: running ? undefined : 'ok' });

describe('a tool chip', () => {
  it('says "creating an image" while the tool runs and "created an image" when it is done', () => {
    const { rerender } = render(<ToolBadgeGroup items={[]} chips={[chip('image_create', true)]} />);
    expect(screen.getByText('creating an image')).toBeTruthy();
    rerender(<ToolBadgeGroup items={[]} chips={[chip('image_create', false)]} />);
    expect(screen.getByText('created an image')).toBeTruthy();
  });

  it('says so for a tool with no words of its own too', () => {
    render(<ToolBadgeGroup items={[]} chips={[chip('memory_grep', true)]} />);
    expect(screen.getByText('running memory grep')).toBeTruthy();
  });
});
