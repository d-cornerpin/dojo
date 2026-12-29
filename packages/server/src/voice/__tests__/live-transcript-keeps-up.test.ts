// A dictation through the real socket handler, frames at their real pace on a fake clock: the live text starts again
// about a second after its last start, however long the speech; a slower recognizer spaces it by its own answers.
import { afterEach, expect, it, vi } from 'vitest';
const hear = vi.hoisted(() => ({ msPerSecond: 0, open: 0, most: 0, starts: [] as Array<{ at: number; heard: number }>, answers: [] as number[] }));
vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../hume-engine.js', async () => (await import('./helpers/voice-world.js')).humeEngineMock());
vi.mock('../tts-service.js', async (orig) => (await import('./helpers/voice-world.js')).ttsMock(await orig()));
vi.mock('../stt-service.js', async () => ({ ...(await import('./helpers/voice-world.js')).sttMock(), pcmFloatToWav: (p: Float32Array) => Buffer.alloc(p.length * 2),
  transcribeBuffer: async (b: Buffer) => {
    const heard = b.length / 32_000; hear.starts.push({ at: Date.now(), heard }); hear.most = Math.max(hear.most, ++hear.open);
    if (hear.msPerSecond) await new Promise((r) => setTimeout(r, heard * hear.msPerSecond));
    hear.open--; hear.answers.push(Date.now()); return { text: 't' + b.length, durationMs: 1 };
  } }));
vi.mock('../smart-turn.js', async () => (await import('./helpers/voice-world.js')).smartTurnMock());
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/voice-world.js')).wsMock());
vi.mock('../../config/loader.js', async (orig) => ({ ...(await orig<object>()), getJwtSecret: () => 'secret' }));
vi.mock('../../db/connection.js', async () => (await import('./helpers/voice-world.js')).dbMock());
import { runMigrations } from '../../db/migrations.js';
import { spokenTurn, ws } from './helpers/voice-world.js';
import { handleVoiceMessage } from '../voice-ws.js';

const frame = 512;
async function dictate(seconds: number, msPerSecond: number) {
  await spokenTurn(runMigrations);
  vi.useFakeTimers();
  Object.assign(hear, { msPerSecond, open: 0, most: 0, starts: [], answers: [] });
  await handleVoiceMessage(ws as never, JSON.stringify({ type: 'utterance_start' }));
  for (let i = 0; i < seconds * 16_000 / frame; i++) {
    await vi.advanceTimersByTimeAsync(frame / 16);
    await handleVoiceMessage(ws as never, new Float32Array(frame).fill(0.1).buffer as ArrayBuffer);
  }
  await vi.advanceTimersByTimeAsync(60_000);
  await handleVoiceMessage(ws as never, JSON.stringify({ type: 'utterance_cancel' }));
  return hear.starts.map((s, i) => ({ heard: s.heard, gap: i ? s.at - hear.starts[i - 1].at : 0, afterAnswer: i ? s.at - hear.answers[i - 1] : 0 })).slice(1);
}
afterEach(() => { vi.useRealTimers(); });

it('a recognizer that keeps up refreshes the live text about every second to the end of a long dictation', async () => {
  const seen = await dictate(150, 0);
  expect(Math.max(...seen.map((s) => s.gap))).toBeLessThan(1_100);
});
it('a slower recognizer is asked again as soon as it has answered, one request at a time', async () => {
  const seen = await dictate(120, 50);
  expect(hear.most).toBe(1);
  for (const s of seen.filter((x) => x.heard > 25)) expect(s.afterAnswer).toBeLessThanOrEqual(40);
});
