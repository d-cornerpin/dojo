// A press beside an open page closes it. One on the agent's name and meter or on a waiting report does not, and
// neither does one while the shade fades: then the browser gives every press to the root element.
import { expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { show } from './helpers/room';

it('keeps the page for the header and the fade, and closes it for the rest', () => {
  const { container } = show('/settings');
  const report = document.body.appendChild(document.createElement('aside'));
  report.className = 'report-preview';
  for (const place of [document.documentElement, container.querySelector('.room-agent')!, report]) {
    fireEvent.pointerDown(place);
    expect(screen.getByText('/settings')).toBeTruthy();
  }
  report.remove();
  fireEvent.pointerDown(document.body);
  expect(screen.queryByText('/settings')).toBeNull();
});
