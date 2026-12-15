// The new-agent form's Advanced hint says sudo is refused except for an agent holding saved logins.
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { PermissionsEditor } from '../components/PermissionsEditor';
import { readLegacyAccess } from '../lib/manifest-edits';

const openAdvanced = () => {
  render(<PermissionsEditor state={readLegacyAccess(null, null, false, null)} onChange={() => {}} />);
  fireEvent.click(screen.getByText('Advanced (for power users)'));
};

describe('the new-agent form says who may use sudo', () => {
  it('names saved logins as the condition for sudo', () => {
    openAdvanced();
    expect(screen.getByText(/saved logins/)).toBeTruthy();
  });

  it('no longer reads that sudo is always refused', () => {
    openAdvanced();
    expect(screen.queryByText(/always refused rm -rf \/, sudo and chmod 777/)).toBeNull();
  });
});
