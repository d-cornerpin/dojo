// The file input forgets its value, so choosing the same file again is a change.
import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';

vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
  request: vi.fn(async () => ({ ok: false, error: 'Invalid export file' })),
}));
vi.mock('../hooks/useWebSocket', () => ({ useWebSocket: () => ({ subscribe: () => () => {} }) }));

import { ImportWizard } from '../components/ImportWizard';

describe('the import file input', () => {
  it('is cleared after a file is taken', () => {
    const { container } = render(<ImportWizard />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const cleared = vi.fn();
    Object.defineProperty(input, 'value', { set: cleared, get: () => 'C:\\fakepath\\dojo-export.zip' });
    fireEvent.change(input, { target: { files: [new File(['x'], 'dojo-export.zip')] } });
    expect(cleared).toHaveBeenCalledWith('');
  });
});
