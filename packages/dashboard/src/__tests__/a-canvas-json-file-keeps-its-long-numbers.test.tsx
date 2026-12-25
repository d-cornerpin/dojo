// The canvas never shows a JSON file with its long ID numbers rounded.
import { describe, it, expect, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';

const request = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', async () => ({ ...await vi.importActual<Record<string, unknown>>('../lib/api'), request }));
vi.mock('../hooks/useWebSocket', () => ({ useWebSocket: () => ({ subscribe: () => () => {} }) }));
vi.mock('../components/ActiveAgentProvider', () => ({ useActiveAgent: () => ({ agentId: 'a' }) }));
vi.mock('../components/RightDockProvider', () => ({ useRightDock: () => ({ close: () => {} }), isMediaDock: () => false }));

import { RightDock } from '../components/RightDock';

describe('a JSON file in the canvas', () => {
  it('keeps a number of seventeen digits as written', async () => {
    const text = '{"id": 90071992547409931}';
    request.mockResolvedValue({ ok: true, data: { filename: 'ids.json', ext: '.json', mime: 'application/json', path: '/x/ids.json', text, inlineUrl: null } });
    const view = render(<RightDock dock={{ kind: 'canvas', url: '/api/upload/download/j1', title: 'ids.json' }} />);
    await waitFor(() => expect(view.container.textContent).toContain('90071992547409931'));
  });
});
