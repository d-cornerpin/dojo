// A report that is folded while it is being edited says that its text is not saved.
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('../lib/api');
vi.mock('../hooks/useWebSocket', async () => ({ useWebSocket: (await import('./helpers/frames')).fakeUseWebSocket }));
vi.mock('../hooks/useToast', async () => {
  const stub = (await import('./helpers/frames')).fakeToast();
  return { useToast: () => stub.value };
});

import * as api from '../lib/api';
import { ReportPreviewCard } from '../components/ReportPreviewCard';

it('marks its form only while something in it was changed', async () => {
  vi.mocked(api.listOpenReports).mockResolvedValue({ ok: true, data: [{
    id: 'r1', brief: { title: 'A title', whatHappened: 'a', whatShouldHaveHappened: 'b', whyItWentWrong: 'c', fixIdeas: 'd' },
  }] } as never);
  vi.mocked(api.getGithubStatus).mockResolvedValue({ ok: true, data: { connected: false } } as never);
  const { container } = render(<ReportPreviewCard />);
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  expect(container.querySelector('.fold [data-unsaved="true"]')).toBeNull();
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'A better title' } });
  fireEvent.click(screen.getByRole('button', { name: 'A problem report is waiting for you' }));
  expect(container.querySelector('.fold [data-unsaved="true"]')).toBeTruthy();
});
