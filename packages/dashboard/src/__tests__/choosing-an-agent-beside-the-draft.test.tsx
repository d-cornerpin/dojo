import { expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { button, show, stub } from './helpers/room';

it('fetches only on demand, excludes retired helpers and keeps a deliberate hue of zero', async () => {
  stub.roster.mockResolvedValue({ ok: true, data: [
    { id: 'main', name: 'Desk' }, { id: 'old', name: 'Before', status: 'terminated' },
    { id: 'gone', name: 'Past', agentType: 'archived' },
    { id: 'live', name: 'Workshop coordinator', config: { orbHue: 0 } },
  ] });
  show();
  expect(stub.roster).not.toHaveBeenCalled();
  fireEvent.click(button('Agent: Helper, choose agent'));
  const other = await screen.findByRole('menuitemradio', { name: 'Workshop coordinator' });
  expect(screen.getAllByRole('menuitemradio')).toHaveLength(2);
  fireEvent.click(other);
  expect(stub.select).toHaveBeenCalledWith({ id: 'live', name: 'Workshop coordinator', hue: 0 });
  expect(screen.queryByRole('menu')).toBeNull();
});
