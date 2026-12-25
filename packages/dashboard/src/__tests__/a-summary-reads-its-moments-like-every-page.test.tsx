import { it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import * as api from '../lib/api';
import { SummaryDetail } from '../components/SummaryDetail';
import { formatDate, fullDate } from '../lib/dates';

it('a summary shows its moments in the short form, the full time in the hint', async () => {
  const at = '2020-08-10 19:00:00';
  vi.mocked(api.getSummaryDetail).mockResolvedValue({ ok: true, data: {
    id: 's1', depth: 0, kind: 'leaf', content: 'words', earliestAt: at, latestAt: at, createdAt: at,
    sourceMessageIds: [], parentIds: [], childIds: [], parents: [], children: [], sourceMessages: [],
  } } as never);
  render(<SummaryDetail summaryId="s1" agentId="a1" onDeleted={vi.fn()} onUpdated={vi.fn()} onSelect={vi.fn()} />);

  const [first] = await screen.findAllByText(formatDate(at));
  expect(first.getAttribute('data-tip')).toBe(fullDate(at));
});
