import { expect, it } from 'vitest';
import { sweepRecordings, spoolRecording } from '../../agent/effects/transcode.js';

it('stops oversized streams and discards the working file after a successful download', async () => {
  const source = () => new ReadableStream<Uint8Array>({ start(c) {
    c.enqueue(Buffer.from('ab'));
    c.enqueue(Buffer.from('cd'));
    c.close();
  } });
  let cancelled = false;
  const endless = new ReadableStream<Uint8Array>({
    pull(c) { c.enqueue(new Uint8Array(1024 * 1024)); }, cancel() { cancelled = true; },
  });
  await expect(spoolRecording(endless, 1024 * 1024)).rejects.toThrow('Limit is 1 MB');
  expect(cancelled).toBe(true);
  const file = await spoolRecording(source(), 4);
  try {
    expect(await file.blob.text()).toBe('abcd');
  } finally { await file.dispose(); }
  await expect(file.blob.text()).rejects.toThrow();
});

it('sweeps a recording left by the previous run of this home', async () => {
  const old = await spoolRecording(new Blob(['left']).stream(), 50);
  try {
    await sweepRecordings();
    await expect(old.blob.text()).rejects.toThrow();
  } finally { await old.dispose(); }
});
