// Turning "Open web pages" back on with no website list typed chooses "Any website"; a typed list is kept.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ReachManifestItems } from '../components/AccessManifest';
import { readLegacyAccess, buildLegacyAccess, type LegacyAccess } from '../lib/manifest-edits';

const offState = (): LegacyAccess => readLegacyAccess(
  { network_domains: 'none', system_control: [] },
  { allow: [], deny: ['web_search', 'web_fetch', 'web_browse'] },
  false,
  null,
);

function clickBrowse(state: LegacyAccess): LegacyAccess {
  const onChange = vi.fn();
  render(<ReachManifestItems state={state} onChange={onChange} editable note="" />);
  fireEvent.click(screen.getByRole('switch', { name: 'Open web pages' }));
  expect(onChange).toHaveBeenCalledTimes(1);
  return onChange.mock.calls[0][0] as LegacyAccess;
}

describe('turning browsing back on opens any website', () => {
  it('with no list typed, on means any website', () => {
    const next = clickBrowse(offState());
    expect(next).toEqual(expect.objectContaining({ browseOn: true, domainsAll: true }));
    expect(buildLegacyAccess(next).permissions.network_domains).toBe('*');
  });

  it('a typed list is kept', () => {
    const next = clickBrowse({ ...offState(), domainsList: 'github.com' });
    expect(next).toEqual(expect.objectContaining({ browseOn: true, domainsAll: false }));
    expect(buildLegacyAccess(next).permissions.network_domains).toEqual(['github.com']);
  });

  it('turning it off still saves no websites', () => {
    const next = clickBrowse({ ...offState(), browseOn: true, domainsAll: true });
    expect(next).toEqual(expect.objectContaining({ browseOn: false }));
    expect(buildLegacyAccess(next).permissions.network_domains).toBe('none');
  });
});
