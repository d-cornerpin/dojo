// What a person typed and did not save is still there when they come back to the page.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MOST_RESTRICTIVE_GRANTS, type AgentDetail } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return { useToast: () => stub.value };
});

import * as api from '../lib/api';
import { ProfileTab } from '../components/settings/ProfileTab';
import { ChannelSafeSenders } from '../components/ChannelSafeSenders';
import { IMBridgeSettings } from '../components/settings/IMBridgeSettings';
import { AccessPanel } from '../components/AccessPanel';
import { DreamingTab } from '../components/settings/DreamingTab';

const mocked = () => vi.mocked(api);
const show = async (page: JSX.Element) => { let view!: ReturnType<typeof render>; await act(async () => { view = render(page); }); return view; };
const box = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const press = (name: RegExp | string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

beforeEach(() => {
  mocked().getSetting.mockImplementation(async (key: string) =>
    ({ ok: true, data: { key, value: key === 'owner_name' ? 'Nephew' : key === 'imessage_enabled' ? 'true' : null } }) as never);
  mocked().getIdentity.mockResolvedValue({ ok: true, data: { content: 'OLD' } } as never);
  mocked().updateIdentity.mockResolvedValue({ ok: true, data: undefined } as never);
  mocked().request.mockResolvedValue({ ok: true, data: {} } as never);
  mocked().getAccessCatalog.mockResolvedValue({ ok: true, data: { categories: [], techniques: [], presets: [], channelGroups: {} } } as never);
});

const access = (readPaths: string[]) => (
  <AccessPanel
    agent={{ id: 'a1', name: 'Dock Desk', permissions: { file_read: readPaths }, toolsPolicy: null, config: {}, equippedTechniques: [], effectiveGrants: MOST_RESTRICTIVE_GRANTS } as unknown as AgentDetail}
    onUpdated={() => {}} manifestEditable manifestNote=""
  />
);
const openFolders = async () => { for (const name of ['Access', 'What it may manage']) await press(name); };
const folders = () => document.getElementById('acx-read') as HTMLInputElement | null;

describe('what is typed stays after leaving the page', () => {
  it('the name and About you on Profile, saved on the text they were typed over', async () => {
    const first = await show(<ProfileTab />);
    type(box('Your name'), 'Niece');
    await press('About you');
    type(box('About you'), 'MINE');
    first.unmount();
    mocked().getIdentity.mockResolvedValue({ ok: true, data: { content: 'NEWER' } } as never);

    await show(<ProfileTab />);
    expect(box('Your name').value).toBe('Niece');
    await press('About you');
    expect(box('About you').value).toBe('MINE');
    await act(async () => { fireEvent.click(box('About you').closest('.card')!.querySelector('.btn--main')!); });
    expect(mocked().updateIdentity).toHaveBeenCalledWith('USER.md', 'MINE', 'OLD');
  });

  it('a safe sender half filled in', async () => {
    const list = <ChannelSafeSenders configKey="teams_approved_senders" channelLabel="Teams" description="d" addressLabel="Address" addressPlaceholder="them@example.com" />;
    const first = await show(list);
    await press(/Add safe teams sender/);
    type(box('Address'), 'pat@example.com');
    first.unmount();

    await show(list);
    expect(box('Address').value).toBe('pat@example.com');
  });

  it('an iMessage sender added and not yet saved', async () => {
    const first = await show(<IMBridgeSettings />);
    await press(/Add sender/);
    type(box('Phone number or Apple ID'), 'sam@example.com');
    await press('Add sender');
    first.unmount();

    await show(<IMBridgeSettings />);
    expect(screen.getAllByText('sam@example.com').length).toBeGreaterThan(0);
  });

  it('a folder typed in Access, until the stored access changes', async () => {
    const first = await show(access(['~/a/**']));
    await openFolders();
    type(folders()!, '~/mine/**');
    first.unmount();

    const second = await show(access(['~/a/**']));
    await openFolders();
    expect(folders()!.value).toBe('~/mine/**');
    second.unmount();

    await show(access(['~/theirs/**']));
    await openFolders();
    expect(folders()!.value).toBe('~/theirs/**');
  });

  it('the Dreaming time and the Healer mode', async () => {
    mocked().getDreamingConfig.mockResolvedValue({ ok: true, data: { modelId: 'auto', dreamTime: '03:00' } } as never);
    mocked().getHealerConfig.mockResolvedValue({ ok: true, data: { modelId: 'auto', healerTime: '04:00', healerMode: 'active' } } as never);
    mocked().getModels.mockResolvedValue({ ok: true, data: [] } as never);
    const open = async () => { await press('Dreaming'); await press('Healing'); };
    const first = await show(<DreamingTab />);
    await open();
    type(box('Dream time'), '05:30');
    fireEvent.click(screen.getByRole('radio', { name: 'Monitor' }));
    first.unmount();

    await show(<DreamingTab />);
    await open();
    expect(box('Dream time').value).toBe('05:30');
    expect(screen.getByRole('radio', { name: 'Monitor' }).getAttribute('aria-checked')).toBe('true');
  });
});
