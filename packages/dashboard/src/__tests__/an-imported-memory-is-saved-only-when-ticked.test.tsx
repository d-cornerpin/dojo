// AN IMPORTED MEMORY IS SAVED ONLY WHEN TICKED: `VaultImport.tsx` reads what
// another assistant knew about the owner and then saves exactly the fact rows the
// owner left ticked, so nothing is written while the notes sit in the textarea
// and an unticked row never reaches the write door.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// The permissive factory the smoke floor uses: every exported FUNCTION answers
// `{ ok: true, data: [] }` and every exported constant stays real, so the window
// mounts on its own terms and the two doors this file is about are overrides.
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});

import * as api from '../lib/api';
import { VaultImport } from '../components/VaultImport';
import { ToastProvider } from '../hooks/useToast';
import { Dojo3Notifications } from '../components/Dojo3Notifications';
import { Memory } from '../pages/Memory';

const mocked = () => vi.mocked(api);

const NOTES = 'The owner works from a standing desk. Meetings before noon are preferred.';
const FACTS = [
  { type: 'fact', content: 'The owner works from a standing desk.' },
  { type: 'preference', content: 'Meetings before noon are preferred.' },
  { type: 'procedure', content: 'The owner reviews the morning log.' },
];

const mount = (onSaved = vi.fn(), onClose = vi.fn()) => {
  render(
    <ToastProvider>
      <VaultImport onClose={onClose} onSaved={onSaved} />
      <Dojo3Notifications />
    </ToastProvider>,
  );
  return { onSaved, onClose };
};

// Paste the notes and read them, the way the owner does.
const readIt = async (answer: unknown) => {
  mocked().readImportedFacts.mockResolvedValue(answer as never);
  fireEvent.change(screen.getByPlaceholderText('Paste what another assistant knew...'), { target: { value: NOTES } });
  fireEvent.click(screen.getByRole('button', { name: 'Read it' }));
  await waitFor(() => expect(mocked().readImportedFacts).toHaveBeenCalledWith(NOTES));
};

afterEach(() => { vi.clearAllMocks(); });

// A box is named by the fact, followed by its type.
const named = (content: string) => new RegExp(`^${content}`);

describe('an imported memory is saved only when ticked', () => {
  it('"Read it" reads the pasted text and shows each fact with its box ticked', async () => {
    mount();
    fireEvent.change(screen.getByPlaceholderText('Paste what another assistant knew...'), { target: { value: NOTES } });
    mocked().readImportedFacts.mockResolvedValue({ ok: true, data: { facts: FACTS } } as never);
    fireEvent.click(screen.getByRole('button', { name: 'Read it' }));

    await waitFor(() => expect(mocked().readImportedFacts).toHaveBeenCalledWith(NOTES));
    for (const fact of FACTS) {
      expect(screen.getByText(fact.content), 'the fact is on the list').toBeTruthy();
    }
    for (const fact of FACTS) {
      expect((screen.getByRole('checkbox', { name: named(fact.content) }) as HTMLInputElement).checked).toBe(true);
    }
  });

  it('saves exactly the ticked facts and tells the page they arrived', async () => {
    const { onSaved } = mount();
    mocked().saveImportedFacts.mockResolvedValue({ ok: true, data: { saved: 2, skipped: 0, known: 0 } } as never);
    await readIt({ ok: true, data: { facts: FACTS } });

    fireEvent.click(screen.getByRole('checkbox', { name: named(FACTS[1]!.content) }));
    fireEvent.click(screen.getByRole('button', { name: 'Save 2 memories' }));

    await waitFor(() => expect(mocked().saveImportedFacts).toHaveBeenCalledWith([FACTS[0], FACTS[2]]));
    expect(onSaved).toHaveBeenCalled();
  });

  it('says how many were already known', async () => {
    mount();
    mocked().saveImportedFacts.mockResolvedValue({ ok: true, data: { saved: 1, skipped: 0, known: 1 } } as never);
    await readIt({ ok: true, data: { facts: FACTS } });
    fireEvent.click(screen.getByRole('button', { name: 'Save 3 memories' }));
    expect(await screen.findByText(/1 was already in your memories/)).toBeTruthy();
  });

  it('says how many were already known in the plural when there is more than one', async () => {
    mount();
    mocked().saveImportedFacts.mockResolvedValue({ ok: true, data: { saved: 1, skipped: 0, known: 2 } } as never);
    await readIt({ ok: true, data: { facts: FACTS } });
    fireEvent.click(screen.getByRole('button', { name: 'Save 3 memories' }));
    expect(await screen.findByText(/2 were already in your memories/)).toBeTruthy();
  });

  it('presses Save twice and saves once', async () => {
    mount();
    let release: (v: unknown) => void = () => undefined;
    mocked().saveImportedFacts.mockReturnValue(new Promise((r) => { release = r; }) as never);
    await readIt({ ok: true, data: { facts: FACTS } });
    const save = screen.getByRole('button', { name: 'Save 3 memories' });
    fireEvent.click(save);
    fireEvent.click(save);
    release({ ok: true, data: { saved: 3, skipped: 0, known: 0 } });
    await waitFor(() => expect(mocked().saveImportedFacts).toHaveBeenCalledTimes(1));
  });

  it('says "Save 1 memory" and "Saved 1 memory." when exactly one fact is ticked', async () => {
    mount();
    mocked().saveImportedFacts.mockResolvedValue({ ok: true, data: { saved: 1, skipped: 0, known: 0 } } as never);
    await readIt({ ok: true, data: { facts: FACTS } });

    fireEvent.click(screen.getByRole('checkbox', { name: named(FACTS[1]!.content) }));
    fireEvent.click(screen.getByRole('checkbox', { name: named(FACTS[2]!.content) }));
    expect(screen.getByRole('button', { name: 'Save 1 memory' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save 1 memory' }));

    expect(await screen.findByText('Saved 1 memory.')).toBeTruthy();
  });

  it('says so when the text held no facts', async () => {
    mount();
    await readIt({ ok: true, data: { facts: [] } });

    expect(screen.getByText('No facts found in that text.')).toBeTruthy();
    expect(mocked().saveImportedFacts).not.toHaveBeenCalled();
  });

  it('keeps the pasted text when the read is refused', async () => {
    const REFUSAL = 'This is too long to read at once. Paste it in parts.';
    const { onSaved } = mount();
    mocked().readImportedFacts.mockResolvedValue({ ok: false, error: REFUSAL } as never);
    fireEvent.change(screen.getByPlaceholderText('Paste what another assistant knew...'), { target: { value: NOTES } });
    fireEvent.click(screen.getByRole('button', { name: 'Read it' }));

    await screen.findByText(`Error: ${REFUSAL}`);
    expect((screen.getByPlaceholderText('Paste what another assistant knew...') as HTMLTextAreaElement).value).toBe(NOTES);
    expect(onSaved).not.toHaveBeenCalled();
  });
});

// The page's footer is where the owner starts: the button lives only on the
// Entries tab and opens the window above.
describe('the page opens the bring-in window from the Entries tab', () => {
  beforeEach(() => {
    mocked().getAgents.mockResolvedValue({ ok: true, data: [] } as never);
    mocked().getSetting.mockResolvedValue({ ok: false, error: 'x' } as never);
    mocked().getVaultStats.mockResolvedValue({ ok: false, error: 'x' } as never);
  });

  it('the Entries tab shows "Bring in memories" and pressing it opens the window', async () => {
    render(<ToastProvider><Memory /></ToastProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Bring in memories' }));
    expect(await screen.findByRole('button', { name: 'Read it' })).toBeTruthy();
  });

  it('the Recently hidden tab does not show the button', async () => {
    render(<ToastProvider><Memory /></ToastProvider>);
    fireEvent.click(await screen.findByRole('tab', { name: 'Recently hidden' }));
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.queryByRole('menuitem', { name: 'Bring in memories' })).toBeNull();
  });
});
