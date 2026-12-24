// The memory of a remote Ollama machine is saved when the person leaves the box; the row then shows that it was taken.

import { it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

const updateProviderHostRam = vi.hoisted(() => vi.fn(async () => ({ ok: true, data: {} })));
vi.mock('../../../lib/api', async (orig) => ({ ...(await orig() as object), updateProviderHostRam }));
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ error: vi.fn(), success: vi.fn() }) }));

import { ProviderModelGroup } from '../ModelRows';

afterEach(cleanup);

it('shows Saved beside the memory box after the server took it', async () => {
  const provider = { id: 'p1', name: 'Far Ollama', type: 'ollama', baseUrl: 'http://ollama.example.com:11434', hostRamGb: null };
  render(<ProviderModelGroup provider={provider as never} models={[]} primaryModelId={null} onToggle={vi.fn()} onPricingChange={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /Far Ollama/ }));
  const box = screen.getByLabelText('Memory of that machine in GB');
  fireEvent.change(box, { target: { value: '64' } });
  expect(screen.queryByText('Saved')).toBeNull();
  fireEvent.blur(box);
  expect(await screen.findByText('Saved')).toBeTruthy();
  expect(updateProviderHostRam).toHaveBeenCalledWith('p1', 64);
});
