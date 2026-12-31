// A scratch Dojo whose Mac helper is the stand-in: the real `mac_control` through the real tool door, no real window.
import fs from 'node:fs';
import { afterAll, beforeEach, vi } from 'vitest';
import { HELPER, MAIN, scratchDojo } from './scratch-dojo.js';

/** Installs the stand-in as the Mac helper's program, in this home. */
export function standIn(home: string) {
  const program = home + '/stand-in.mjs';
  fs.writeFileSync(program, '#!' + process.execPath + '\n' + fs.readFileSync(new URL('./fixtures/mac-stand-in.mjs', import.meta.url), 'utf8'), { mode: 0o700 });
  vi.stubEnv('DOJO_TEST_SIMULATOR', program);
  const mode = (s: string) => fs.writeFileSync(home + '/case', s);
  mode('ok');
  for (const f of ['acts', 'asks']) fs.writeFileSync(home + '/' + f, '');
  return { mode, lines: (file: string) => fs.readFileSync(home + '/' + file, 'utf8').split('\n').filter(Boolean) };
}

export async function macWindow(name: string, helperScope?: object) {
  const dojo = await scratchDojo(name, {}, helperScope);
  const { closeHelper, request, generation } = await import('../../mac/helper.js');
  const { openTurnContext, endTurnContext } = await import('../../turn-context.js');
  const { mode, lines } = standIn(dojo.home);
  beforeEach(() => {
    for (const who of [MAIN, HELPER]) endTurnContext(who);
    closeHelper();
    mode('ok');
    for (const f of ['acts', 'asks']) fs.writeFileSync(dojo.home + '/' + f, '');
  });
  afterAll(() => { for (const who of [MAIN, HELPER]) endTurnContext(who); closeHelper(); });
  const by = (who: string) => (action: string, rest: object = {}) => dojo.text(who, 'mac_control', { action, ...rest });
  const mac = by(MAIN);
  /** The ID a list gives a control, or 'none'. */
  const ref = (view: string, control: string, near = '') =>
    view.split('\n').find((l) => l.includes('[r') && l.includes('"' + control + '"') && l.includes(near))?.match(/\[(r\d+)\]/)?.[1] ?? 'none';
  return {
    ...dojo, by, mac, mode, ref, request, generation, closeHelper, turn: () => openTurnContext(MAIN),
    /** The ID of one control in a fresh look. */
    find: async (control: string, near = '') => ref(await mac('state', { query: control }), control, near),
    acts: () => lines('acts'),
    held: () => fs.readFileSync(dojo.home + '/held', 'utf8').trim().split('\n'),
    asks: () => lines('asks').map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}
