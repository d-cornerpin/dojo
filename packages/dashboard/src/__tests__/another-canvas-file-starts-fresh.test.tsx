// A second file opened in the canvas never shows the first file's page under its own name.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

const request = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', async () => ({ ...await vi.importActual<Record<string, unknown>>('../lib/api'), request }));
vi.mock('../hooks/useWebSocket', () => ({ useWebSocket: () => ({ subscribe: () => () => {} }) }));
vi.mock('../components/ActiveAgentProvider', () => ({ useActiveAgent: () => ({ agentId: 'a' }) }));
vi.mock('../components/RightDockProvider', () => ({ useRightDock: () => ({ close: () => {} }), isMediaDock: () => false }));

import { RightDock } from '../components/RightDock';

const dock = (id: string) => ({ kind: 'canvas' as const, url: `/api/upload/download/${id}`, title: `${id}.html` });
const page = { ok: true, data: { filename: 'one.html', ext: '.html', mime: 'text/html', path: '/x/one.html', text: '<p>one</p>', inlineUrl: null } };

describe('the canvas', () => {
  it('shows only the refusal when the second file is gone', async () => {
    request.mockImplementation(async (path: string) => path.endsWith('/one') ? page : { ok: false, error: 'File not found' });
    const view = render(<RightDock dock={dock('one')} />);
    await screen.findByText('Code');
    view.rerender(<RightDock dock={dock('two')} />);
    await screen.findByText(/File not found/);
    expect(screen.queryByText('Code')).toBeNull();
  });
});
