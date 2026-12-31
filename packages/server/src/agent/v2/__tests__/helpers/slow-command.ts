// Whole turns with real slow commands: a scratch folder, a search that takes its time, and the 30 seconds of unheard waiting cut short.
// Use with the desk's mocks (`work/__tests__/helpers/contact-desk.ts`).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { installJudgment } from '../../../decision-hooks.js';
import { backgroundCommandsOf } from '../../../effects/proc-tree.js';
import { notifyUserStop } from '../../../stop-waiters.js';
import { ENGINE_START_ACK_AFTER_MS } from '../../../turn-context.js';
import { homeDir } from '../../../../home.js';
import { plantImsg } from '../../../../services/__tests__/imsg-stand-in.js';
import { call, openDesk } from '../../../../work/__tests__/helpers/contact-desk.js';
import { AGENT, db } from './scripted-turn.js';

/** What stands for the 30 seconds here; the clock's other delays are real. */
const MARK = 400;
export const LINE = "I'm searching your folders now, I'll tell you as soon as I have it.", ANSWER = 'It was 42 euros.';

let dir: string;
/** What the decision model finds in a reply; a question not named here is answered no. */
export let verdicts: Record<string, boolean>;

export function useSlowCommands(): void {
  beforeEach(() => {
    openDesk();
    const imsg = path.join(homeDir(), '.dojo', 'bin', 'imsg');
    plantImsg('exit 0', imsg);
    vi.stubEnv('PATH', `${path.dirname(imsg)}:${process.env.PATH}`);
    dir = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'slow-'));
    verdicts = {};
    installJudgment(async (purpose, a) => (purpose === 'reply_claims' ? Object.fromEntries(Object.keys(a.questions).map((k) => [k, verdicts[k] ?? false])) : null));
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: []) => real(fn, ms === ENGINE_START_ACK_AFTER_MS ? MARK : ms, ...rest)) as never);
  });
  afterEach(async () => {
    notifyUserStop(AGENT);
    await vi.waitFor(() => { expect(backgroundCommandsOf(AGENT)).toEqual([]); }, 5000);
    vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(dir, { recursive: true, force: true });
  });
}

/** A slow search that notes its start, takes `seconds`, and prints two lines. */
export const search = (seconds: number) => call('shell', { script: `echo started >> '${dir}/runs'; sleep ${seconds}; echo first-line; echo the total is 42; echo ended >> '${dir}/runs'` });
export const readRuns = () => call('shell', { script: `cat '${dir}/runs'` });
export const runs = () => fs.readFileSync(path.join(dir, 'runs'), 'utf8').trim().split('\n');
export const sent = (tool: string) => db().prepare("SELECT json_extract(payload_json, '$.text') FROM deliveries WHERE tool = ? AND payload_json IS NOT NULL ORDER BY rowid").pluck().all(tool);
export const notices = () => db().prepare("SELECT content FROM messages WHERE lane = 'events' AND content LIKE '%from Dojo: background command]%' ORDER BY seq").pluck().all() as string[];
export const steers = () => db().prepare("SELECT content FROM messages WHERE role = 'system' AND (content LIKE '[System%' OR content LIKE '[Engine:%') ORDER BY seq").pluck().all() as string[];
export const commandEnds = () => vi.waitFor(() => { expect(notices()).toHaveLength(1); }, 10_000);
