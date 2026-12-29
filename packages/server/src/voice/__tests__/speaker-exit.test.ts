import { expect, it, vi, afterEach } from 'vitest';
const children = vi.hoisted(() => [] as import('node:child_process').ChildProcess[]);
vi.mock('../model-manager.js', async (orig) => (await import('./helpers/stand-in-voice.js')).modelManagerMock(await orig()));
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>();
  const mock = (await import('./helpers/stand-in-voice.js')).childProcessMock(real);
  return { ...mock, spawn(cmd: string, args: string[], opts: object) {
    const child = real.spawn(cmd, args, opts);
    children.push(child);
    return child;
  } };
});
import { setUpVoice, askedOfPhonon } from './helpers/stand-in-voice.js';
import { synthesizeOnce } from '../tts-service.js';
const alive = () => children.filter(c => c.exitCode === null && c.signalCode === null);
afterEach(() => { vi.useRealTimers(); alive().forEach(c => c.kill('SIGKILL')); });
it('one real speaker serves overlapping sentences, exits and is replaced once', async () => {
  setUpVoice();
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
  for (let i = 1; i <= 2; i++) {
    await Promise.all([synthesizeOnce('one'), synthesizeOnce('two')]);
    expect(askedOfPhonon()).toHaveLength(2*i);
    expect(children).toHaveLength(i);
    await vi.advanceTimersByTimeAsync(89999);
    expect(alive()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(alive()).toHaveLength(0));
  }
});
