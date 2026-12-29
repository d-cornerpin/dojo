import { expect, it, vi } from 'vitest';
import { HELPER, MAIN, OPEN_SCOPE, scratchDojo } from './scratch-dojo.js';

// Nothing may reach the real desktop: the runner is a stand-in and no input program is found.
vi.mock('../../stop-bound-run.js', () => ({ runBoundToTheStop: async () => '', programOnPath: () => false }));
vi.mock('../../screen-picture.js', () => ({ takeScreenPicture: async () => null, SCREEN_PERMISSION_WORDS: 'missing permission' }));
const { run, blocked } = await scratchDojo('mac-grants');
const { getFilteredTools } = await import('../surface.js');
const { getDb } = await import('../../../db/connection.js');

const MAC: Record<string, Record<string, unknown>> = {
  mouse_click: { x: 1, y: 1 }, mouse_move: { x: 1, y: 1 }, keyboard_type: { text: 'a' },
  screen_screenshot: {}, applescript_run: { script: 'return 1' },
};
const offered = (id: string) => getFilteredTools(id).map((t) => t.name).filter((n) => n in MAC || n === 'web_browse');
const allowed = async (id: string) => {
  const names: string[] = [];
  for (const [tool, args] of Object.entries(MAC)) if (!blocked(await run(id, tool, args))) names.push(tool);
  return names;
};
const grant = (system_control: string[]) =>
  getDb().prepare('UPDATE agents SET permissions = ? WHERE id = ?').run(JSON.stringify({ ...OPEN_SCOPE, system_control }), HELPER);

it('offers a helper the Mac tools its grant names, by tool or by category, and no others', async () => {
  const cases: Array<[string, string[]]> = [
    ['web_browse', ['web_browse']],
    ['screen_screenshot', ['screen_screenshot']],
    ['screen', ['screen_screenshot']],
    ['mouse', ['mouse_click', 'mouse_move']],
    ['mouse_move', ['mouse_move']],
    ['keyboard', ['keyboard_type']],
    ['applescript', ['applescript_run']],
    ['applescript_run', ['applescript_run']],
    ['*', ['keyboard_type', 'mouse_click', 'mouse_move', 'screen_screenshot', 'web_browse']], // AppleScript is named by itself
  ];
  for (const [name, tools] of cases) {
    grant([name]);
    expect(offered(HELPER).sort(), name).toEqual(tools);
    expect((await allowed(HELPER)).sort(), name).toEqual(tools.filter((t) => t in MAC));
  }
});

it('gives the main agent every Mac tool with no grant step', async () => {
  expect(offered(MAIN).sort()).toEqual([...Object.keys(MAC), 'web_browse'].sort());
  expect(await allowed(MAIN)).toEqual(Object.keys(MAC));
});
