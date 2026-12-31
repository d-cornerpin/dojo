// The Mac's sign-in is entered once in Settings, Security: the card says whether it is saved and never shows it, and a view that has none says where to enter it.
import { beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FakeRfb } from './helpers/fake-rfb';

vi.mock('@novnc/novnc/core/rfb.js', async () => ({ default: (await import('./helpers/fake-rfb')).FakeRfb }));
vi.mock('../components/RightDockProvider', () => ({ useRightDock: () => ({ close: vi.fn() }) }));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ logout: vi.fn() }) }));
vi.mock('../lib/api', () => ({ getActivity: async () => ({ ok: true, data: { items: [] } }), getDataExits: async () => ({ ok: true, data: [] }), listCredentials: async () => ({ ok: true, data: { count: 0, credentials: [] } }), getScreenShareStatus: vi.fn(), getMacAccount: vi.fn(), saveMacAccount: vi.fn(), removeMacAccount: vi.fn(), getSavedVncPassword: vi.fn() }));

import * as api from '../lib/api';
import { ScreenShareSettings } from '../components/ScreenSharePanel';
import { SecurityTab } from '../components/settings/SecurityTab';
import { ScreenShareViewer } from '../components/ScreenShareViewer';

const status = (macSignIn: api.MacSignIn) => {
  vi.mocked(api.getMacAccount).mockResolvedValue({ ok: true, data: { enabled: true, macSignIn } });
  vi.mocked(api.getScreenShareStatus).mockResolvedValue({ ok: true, data: { enabled: true, managedByDojo: true, running: true, restartStrands: null } });
};
const fields = () => [screen.getByLabelText('Mac user name'), screen.getByLabelText('Mac password')] as HTMLInputElement[];
beforeEach(() => { vi.clearAllMocks(); FakeRfb.reset(); });

it('saves the sign-in, empties the fields and says so; Remove forgets it', async () => {
  status('none');
  render(<SecurityTab />);
  await screen.findByText('Not saved');
  expect(screen.queryByText('Remove')).toBeNull();
  fireEvent.change(fields()[0], { target: { value: 'casey-example' } });
  fireEvent.change(fields()[1], { target: { value: 'Right-Horse-7' } });
  vi.mocked(api.saveMacAccount).mockResolvedValue({ ok: true, data: { macSignIn: 'saved' } });
  status('saved');
  fireEvent.click(screen.getByText('Save'));
  await screen.findByText('Saved');
  expect(api.saveMacAccount).toHaveBeenCalledWith('casey-example', 'Right-Horse-7');
  expect(api.getScreenShareStatus).not.toHaveBeenCalled();   // the card never runs the whole screen-sharing check
  expect(fields().map(f => f.value)).toEqual(['', '']);

  vi.mocked(api.removeMacAccount).mockResolvedValue({ ok: true, data: { macSignIn: 'none' } });
  status('none');
  await waitFor(() => expect(screen.getByText('Remove').closest('button')!.disabled).toBe(false));
  fireEvent.click(screen.getByText('Remove'));
  await screen.findByText('Not saved');
});

it.each([[false, 1], [true, 0]])('before he types it warns only on a page that is not secure, and Save still works (secure: %s)', async (secure, lines) => {
  vi.stubGlobal('isSecureContext', secure);
  status('none');
  vi.mocked(api.saveMacAccount).mockResolvedValue({ ok: true, data: { macSignIn: 'saved' } });
  render(<SecurityTab />);
  await screen.findByText('Not saved');
  expect(screen.queryAllByText(/crosses your network unprotected/)).toHaveLength(lines);
  fireEvent.change(fields()[0], { target: { value: 'casey-example' } });
  fireEvent.change(fields()[1], { target: { value: 'Right-Horse-7' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(api.saveMacAccount).toHaveBeenCalledWith('casey-example', 'Right-Horse-7'));
  vi.unstubAllGlobals();
});

it('can be removed while screen sharing is off', async () => {
  vi.mocked(api.getMacAccount).mockResolvedValue({ ok: true, data: { enabled: false, macSignIn: 'saved' } });
  render(<SecurityTab />);
  expect(await screen.findByText('Remove')).toBeTruthy();
  expect(screen.getByText(/Not used now: Screen Sharing is off/)).toBeTruthy();
});

it('stands in the Security tab only: the Screen Sharing card says where', async () => {
  status('none');
  render(<ScreenShareSettings />);
  expect(await screen.findByText(/sign-in in the Security tab/)).toBeTruthy();
  expect(screen.queryByLabelText('Mac password')).toBeNull();
});

it('says that the Mac refused it, and why a save was refused', async () => {
  status('refused');
  render(<SecurityTab />);
  await screen.findByText('Refused by the Mac');
  fireEvent.change(fields()[0], { target: { value: 'casey-example' } });
  fireEvent.change(fields()[1], { target: { value: 'x' } });
  vi.mocked(api.saveMacAccount).mockResolvedValue({ ok: false, error: 'box down' });
  fireEvent.click(screen.getByText('Save'));
  expect(await screen.findByText('box down')).toBeTruthy();
});

it.each([
  ['none', /Save the Mac's sign-in in Settings, Security to/],
  ['refused', /The Mac refused the saved sign-in\. Enter it again in Settings, Security to/],
] as const)('a view with the sign-in %s says so and still takes the screen-sharing password', async (state, line) => {
  vi.mocked(api.getSavedVncPassword).mockResolvedValue({ ok: true, data: { password: null, macSignIn: state } });
  render(<ScreenShareViewer />);
  await waitFor(() => expect(FakeRfb.instances).toHaveLength(1));
  act(() => FakeRfb.last.fire('credentialsrequired', { types: ['password'] }));
  expect(screen.getByText(line)).toBeTruthy();
  expect(screen.getByLabelText('VNC password')).toBeTruthy();
  act(() => FakeRfb.last.fire('connect'));
  expect(screen.getByText(line).textContent).toMatch(/login screen/);
});
