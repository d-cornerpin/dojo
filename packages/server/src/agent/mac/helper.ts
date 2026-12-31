// The resident Mac helper: one small program that reads and works the controls of Mac windows. It is started by the
// first request, answers one JSON line for each, and ends after ten idle minutes, a Stop it does not heed, or a wrong answer.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { startIdleClock, stopIdleClock } from '../idle-close.js';
import { SurfaceFault, label } from '../surface/list.js';

const row = z.object({
  at: z.tuple([z.number(), z.number()]).optional(), token: z.number().int().positive(), role: z.string(), name: z.string(), near: z.string(), value: z.string().optional(),
  enabled: z.boolean(), press: z.boolean(), editable: z.boolean(), secure: z.boolean(),
});
const shapes = {
  read: z.object({
    app: z.string(), title: z.string(), sheet: z.string().optional(), rows: z.array(row).max(2500),
    unanswered: z.number().int(), omitted: z.number().int(), hiddenPage: z.boolean().optional(),
  }),
  window: z.object({ app: z.string(), frame: z.tuple([z.number(), z.number(), z.number(), z.number()]), number: z.number().int().optional() }),
  held: z.object({ rows: z.array(row).max(100) }),
  inspect: z.object({ rows: z.array(row).min(1).max(2500) }),
  act: z.object({
    status: z.enum(['already', 'changed', 'reformatted', 'unchanged', 'gone', 'sent']),
    taken: z.boolean().optional(), value: z.string().optional(), sheet: z.string().optional(),
  }),
  apps: z.object({ apps: z.array(z.object({ name: z.string(), front: z.boolean(), scriptable: z.boolean() })) }),
  open: z.object({ status: z.literal('opened') }),
  input: z.object({ status: z.literal('sent'), focus: z.string().optional() }),
  release: z.object({ status: z.literal('released') }),
  trust: z.object({ trusted: z.boolean() }),
};
type Op = keyof typeof shapes;
export type Reply<T extends Op> = z.output<(typeof shapes)[T]>;
export type Target = z.output<typeof row>;

const UNCERTAIN = 'The app did not answer in time. It may have happened. Use state before repeating.';
const STOPPED = 'Stopped. The last act may have happened. Use state.';
const person = (begun?: boolean) => 'A person is using the Mac right now, so this step ' + (begun ? 'stopped part way. Look at what is there before you repeat it.' : 'was not done.')
  + ' You can go on at once: your next calls in this turn go on beside them.';
/** A person's hand is on the app. */
export class PersonFault extends SurfaceFault { constructor(readonly begun = false) { super(person(begun), begun); } }
export const FAULTS: Record<string, string> = {
  no_app: 'No app is in front. Use apps, then state with app.',
  missing: 'This app is not running, or its name is different. Use apps for the names, or open.',
  'open missing': 'This Mac has no app of that name, or it did not start. Nothing was opened. Check the name.',
  silent: 'The app did not answer in time. It may be busy. Nothing was read or done. Use state again in a few seconds.',
  no_window: 'No window. This app, or whatever is in front, shows none that can be read; a small menu of macOS may be in front. Use state with the name of the app you want, or open.',
  no_menu: 'This app shows no menu.',
  changed: 'CHANGED. The control or the words beside it changed. This step was not done. Choose it again.',
  blocked: 'BLOCKED. This control is disabled. This step was not done.',
  option: 'The menu has no single item with that label, and it may still be open. Use state.',
  page_menu: 'This pop-up menu is inside a web page and cannot be set here. Nothing was chosen, and it may still be open. For a website use web_browse.',
  unsupported: 'This control does not take that action. This step was not done. Use the action shown beside it.',
  stale: 'STALE. The app or the control changed. This step was not done. Use state.',
  unseen: 'This control is not in view. Nothing was done. Bring it into view, for example with scroll at a place beside it or by moving its window onto the screen, then use state.',
  key: 'Unknown key. Nothing was sent. Give one key, with its modifiers before it: return, escape, arrow-down, f5, cmd+shift+z.',
  moved: 'The window moved, closed or changed its size since that picture. Nothing was clicked. Use display with app for a new picture.',
  covered: 'Something else, such as another window or the Dock, lies over that place. Nothing was clicked. Use display without app to see what lies there.',
  off_screen: 'That place of the window is off the screen. Nothing was clicked. Move the window onto the screen, then use display with app for a new picture.',
  cancelled: STOPPED,
};
const SETTINGS = 'System Settings, Privacy & Security, "Device Control and Data Access" (older macOS: "Accessibility")';

const program = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../screen-helper/build/dojo-screen');
const CLOCK = 'mac-helper';
let running: ReturnType<typeof launch> | undefined;
let serial = 0, lives = 0, hadAccess = false, asked = 0;
/** Changes when the helper ends: nothing read before then can be acted on. */
export const generation = () => lives;

function launch() {
  if (process.env.VITEST && !process.env.DOJO_TEST_SIMULATOR) throw new SurfaceFault('No simulator installed.');
  const child = spawn(process.env.VITEST ? process.env.DOJO_TEST_SIMULATOR! : program, [], { stdio: ['pipe', 'pipe', 'ignore'] });
  let buffer = '', settle: ((answer?: unknown) => void) | undefined;
  const stop = () => {
    if (running?.stop === stop) { running = undefined; lives++; stopIdleClock(CLOCK); }
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    settle?.();
  };
  child.once('error', stop).once('exit', stop);
  child.stdin.on('error', stop);
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    buffer += chunk;
    if (buffer.length > 4_000_000) return stop();
    if (!buffer.includes('\n')) return;
    const line = buffer;
    buffer = '';
    try { settle?.(JSON.parse(line)); } catch { stop(); }
  });
  const send = (q: object) => child.stdin.write(JSON.stringify(q) + '\n');
  const call = (q: object, ms: number, signal?: AbortSignal) => new Promise<unknown>((resolve, reject) => {
    stopIdleClock(CLOCK);
    const timer = setTimeout(stop, ms);
    let grace: NodeJS.Timeout | undefined;
    const cancel = () => { send({ op: 'cancel' }); grace = setTimeout(stop, 250); };
    settle = (answer) => {
      settle = undefined;
      clearTimeout(timer);
      clearTimeout(grace);
      signal?.removeEventListener('abort', cancel);
      if (running) startIdleClock(CLOCK, async () => closeHelper());
      if (signal?.aborted) reject(new SurfaceFault(STOPPED));
      else if (answer !== undefined) resolve(answer);
      else reject(new SurfaceFault(child.pid ? UNCERTAIN : 'The Dojo screen helper is missing or cannot start. Nothing was done. Tell the owner to update or install the Dojo again.'));
    };
    signal?.addEventListener('abort', cancel, { once: true });
    send(q);
  });
  return { stop, call };
}
export function closeHelper() { running?.stop(); }

let line: Promise<unknown> = Promise.resolve();
/** One request at a time, in the order they came. */
export function request<T extends Op>(op: T, args: Record<string, unknown> = {}, signal?: AbortSignal, ms = 4600): Promise<Reply<T>> {
  const answer = line.then(() => ask(op, args, ms, signal));
  line = answer.catch(() => { });
  return answer;
}
/** A helper that ended while it sent keys may have left a modifier down: before anything else is asked, the next one lets go. */
async function afterItsEnd(helper: typeof running, op: Op) {
  if (running !== helper && op === 'input') await ask('release', {}, 4600).catch(() => { });
}
/** May the Dojo work in Mac windows? macOS tells a program only what held when it started, so a new one is asked. */
async function newcomer(prompt = false) {
  const helper = launch(), id = ++serial;
  const answer = shapes.trust.extend({ id: z.literal(id) }).safeParse(await helper.call({ op: 'trust', prompt, id }, 4600).catch(() => { }));
  return { helper, trusted: answer.data?.trusted };
}
/** What a helper answers when it still has a permission that macOS took back. */
const BLIND = ['no_window', 'no_app', 'no_menu', 'silent', 'nobody in front'];
/** The answer of this helper may rest on a permission that has changed: then a new one takes its place. */
async function replaced(helper: NonNullable<typeof running>, error: string) {
  const allowed = error !== 'no_accessibility';
  if ((allowed && !BLIND.includes(error)) || Date.now() - asked < 2000) return false;
  const fresh = await newcomer();
  asked = Date.now();
  if (fresh.trusted === undefined || fresh.trusted === allowed) { fresh.helper.stop(); return false; }
  helper.stop();
  running = fresh.helper;
  return true;
}
async function ask<T extends Op>(op: T, args: Record<string, unknown>, ms: number, signal?: AbortSignal): Promise<Reply<T>> {
  if (signal?.aborted) throw new SurfaceFault(STOPPED);
  if (!running) { running = launch(); asked = Date.now(); }
  const helper = running, id = ++serial;
  let answer: unknown;
  try { answer = await helper.call({ ...args, id, ...(op === 'inspect' ? { op: 'act', kind: 'inspect' } : { op }) }, ms, signal); }
  finally { await afterItsEnd(helper, op); }
  const head = z.object({ id: z.literal(id), error: z.string().optional(), begun: z.boolean().optional(), front: z.string().optional() }).safeParse(answer);
  const error = head.data?.error;
  if (error && !head.data?.begun && await replaced(helper, error === 'front' && !head.data?.front ? 'nobody in front' : error)) return ask(op, args, ms, signal);
  if (error === 'person') throw new PersonFault(head.data?.begun);
  if (error === 'front') throw new SurfaceFault(JSON.stringify(args.app) + ' is not in front: ' + (head.data?.front ? JSON.stringify(label(head.data.front)) + ' is. ' : 'no app is. ')
    + (head.data?.begun ? 'This step stopped part way. Look at what is there before you repeat it.' : 'Nothing was sent. Use apps for the names.'));
  if (error === 'no_accessibility') throw new SurfaceFault(hadAccess
    ? 'macOS took back the permission to work in Mac windows, as it does after some updates. Tell the owner: ' + SETTINGS + ', turn the program that runs the Dojo off and on again.'
    : 'macOS has not allowed the Dojo to work in Mac windows. Nothing was done. Tell the owner: ' + SETTINGS + ', turn on the program that runs the Dojo (it may be listed as node). If it is not listed, "Open Settings" on the Dojo page /setup?step=3 puts it there.', false);
  if (error) throw new SurfaceFault(FAULTS[op + ' ' + error] ?? FAULTS[error] ?? UNCERTAIN);
  const reply = shapes[op].safeParse(answer);
  if (!head.success || !reply.success) { helper.stop(); await afterItsEnd(helper, op); throw new SurfaceFault(UNCERTAIN); }
  if (op === 'read') hadAccess = true;
  return reply.data as Reply<T>;
}
/** For the setup page: may the Dojo work in Mac windows? `prompt` has macOS ask the owner. */
export const macPermission = (prompt = false): Promise<'granted' | 'denied' | 'unknown'> =>
  newcomer(prompt).then(({ helper, trusted }) => { helper.stop(); return trusted === undefined ? 'unknown' : trusted ? 'granted' : 'denied'; }, () => 'unknown');
