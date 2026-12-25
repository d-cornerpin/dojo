// A provider with no success recorded since the server started says that, never "Never".
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ProviderHealth } from '../components/ProviderHealth';

const provider = { id: 'p', name: 'Cloud', healthy: true, lastSuccess: null, errorCount: 0 };

describe('a provider with no success since the restart', () => {
  it('says no calls, or with failures no success', () => {
    render(<ProviderHealth providers={[provider, { ...provider, id: 'q', name: 'Flaky', errorCount: 2 }]} />);
    expect(screen.getByText('No calls since the last restart')).toBeTruthy();
    expect(screen.getByText('No success since the last restart · 2 errors')).toBeTruthy();
  });
});
