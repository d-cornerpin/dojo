import { expect, it, vi } from 'vitest';
const active = vi.hoisted(() => new AbortController());
vi.mock('../abortable-call.js', () => ({ STOPPED_BY_USER: 'stopped', openAgentCall: () => ({ signal: active.signal, release: vi.fn() }) }));
import { onePicture } from '../site-snapshot.js';

it('drops a waiting stop and moves past a failed picture, one at a time', async () => {
  const order: string[] = [];
  let release!: () => void;
  const first = onePicture(async () => {
    order.push('first');
    await new Promise<void>(resolve => { release = resolve; });
    throw Error('failed');
  });
  const skipped = onePicture(async () => order.push('wrong'), 'cancel');
  const rest = ['second', 'third'].map(name => onePicture(async () => {
    order.push(name);
    await Promise.resolve();
    order.push(name + ' done');
  }));
  active.abort();
  await expect(skipped).rejects.toThrow('stopped');
  expect(order).toEqual(['first']);
  release();
  await expect(first).rejects.toThrow('failed');
  await Promise.all(rest);
  expect(order).toEqual(['first', 'second', 'second done', 'third', 'third done']);
});
