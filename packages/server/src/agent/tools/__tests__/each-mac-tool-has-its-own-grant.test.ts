import { expect, it, vi } from 'vitest';
import { HELPER, MAIN, OPEN_SCOPE, scratchDojo } from './scratch-dojo.js';

// Nothing may reach the real desktop: the runner is a stand-in and no input program is found.
vi.mock('../../stop-bound-run.js', () => ({ runBoundToTheStop: async () => '' }));
vi.mock('../../screen-picture.js', () => ({ takeScreenPicture: async () => null, SCREEN_PERMISSION_WORDS: 'missing permission' }));
const { run, blocked } = await scratchDojo('mac-grants');
const { getFilteredTools } = await import('../surface.js');
const { appendTools } = await import('../../access/tools-policy.js');
const { getDb } = await import('../../../db/connection.js');
const { forgetAccessGrants, getAccessGrants } = await import('../../access/read.js');

const MAC: Record<string, Record<string, unknown>> = {
  mouse_click: { x: 1, y: 1 }, mouse_move: { x: 1, y: 1 }, keyboard_type: { text: 'a' },
  screen_screenshot: {}, mac_control: { action: 'apps' }, applescript_run: { script: 'return 1' },
};
const OFFERED = ['applescript_run', 'mac_control'];
const offered = (id: string) => getFilteredTools(id).map((t) => t.name).filter((n) => n in MAC || n === 'web_browse').sort();
const allowed = async (id: string) => {
  const names: string[] = [];
  for (const [tool, args] of Object.entries(MAC)) if (!blocked(await run(id, tool, args))) names.push(tool);
  return names;
};
const grant = (system_control: string[]) =>
  getDb().prepare('UPDATE agents SET permissions = ? WHERE id = ?').run(JSON.stringify({ ...OPEN_SCOPE, system_control }), HELPER);

it('offers a helper the Mac tools its grant opens, and lets it make the calls of that grant and no others', async () => {
  const cases: Array<[string, string[], string[]]> = [
    ['web_browse', ['web_browse'], []],
    ['screen', ['mac_control'], ['screen_screenshot', 'mac_control']],
    ['mouse', ['mac_control'], ['mouse_click', 'mouse_move']],
    ['keyboard', ['mac_control'], ['keyboard_type']],
    ['mac_control', ['mac_control'], ['mouse_click', 'mouse_move', 'keyboard_type', 'screen_screenshot', 'mac_control']],
    ['applescript', ['applescript_run'], ['applescript_run']],
    ['applescript_run', ['applescript_run'], ['applescript_run']],
    ['*', ['mac_control', 'web_browse'], ['mouse_click', 'mouse_move', 'keyboard_type', 'screen_screenshot', 'mac_control']], // AppleScript is named by itself
  ];
  for (const [name, tools, calls] of cases) {
    grant([name]);
    expect(offered(HELPER), name).toEqual(tools);
    expect(await allowed(HELPER), name).toEqual(calls);
  }
});

it('a stored grant that names an old tool still opens what that tool did', async () => {
  for (const name of ['mouse_click', 'mouse_move', 'keyboard_type', 'screen_screenshot']) {
    grant([name]);
    expect(await allowed(HELPER), name).toContain(name);
  }
});

it('gives the main agent every Mac tool and every call with no grant step', async () => {
  expect(offered(MAIN)).toEqual([...OFFERED, 'web_browse']);
  expect(await allowed(MAIN)).toEqual(Object.keys(MAC));
});

it('lets a helper act in a Mac window only with the grant that act needs', async () => {
  const text = { ref: 'r1', text: 'a' }, box = { ref: 'r2', checked: true };
  const cases: Array<[string[], Record<string, unknown>, boolean]> = [
    [['screen'], { action: 'state' }, true], [['keyboard'], { action: 'press', key: 'tab' }, true], [['screen'], { action: 'press', key: 'tab' }, false],
    [['mouse'], { action: 'scroll' }, true], [['mouse'], { action: 'click', ref: 'r1', button: 'right' }, false], [['mouse', 'keyboard'], { action: 'display' }, false], [['screen'], { action: 'click', ref: 'r1' }, false], [['screen'], { action: 'open', app: 'Notes' }, false],
    [['screen', 'mouse'], { action: 'click', ref: 'r1' }, true], [['screen', 'mouse'], { action: 'type', ...text }, false],
    [['screen', 'keyboard'], { action: 'fill', fields: [text] }, true], [['screen', 'keyboard'], { action: 'fill', fields: [text, box] }, false],
    [['mouse', 'keyboard'], { action: 'click', ref: 'r1' }, false], [['mac_control'], { action: 'fill', fields: [text, box] }, true],
  ];
  for (const [names, args, passes] of cases) {
    grant(names);
    expect(blocked(await run(HELPER, 'mac_control', args)), names + JSON.stringify(args)).toBe(!passes);
  }
});

const text = { ref: 'r1', text: 'a' }, box = { ref: 'r2', checked: true };
const CALLS: Record<string, Record<string, unknown>> = {
  ...Object.fromEntries(['state', 'menu', 'apps', 'display'].map((action) => [action, { action }])),
  click: { action: 'click', x: 1, y: 1 }, right: { action: 'click', x: 1, y: 1, button: 'right' }, clickRef: { action: 'click', ref: 'r1' }, check: { action: 'check', ...box },
  select: { action: 'select', ref: 'r1', option: 'a' }, hover: { action: 'hover', x: 1, y: 1 }, scroll: { action: 'scroll' }, press: { action: 'press', key: 'tab' },
  type: { action: 'type', text: 'a' }, typeRef: { action: 'type', ...text }, fillText: { action: 'fill', fields: [text] }, fillBox: { action: 'fill', fields: [box] }, open: { action: 'open', app: 'Notes' },
};
const ALL = Object.keys(CALLS).sort(), LOOKS = ['state', 'menu', 'apps', 'display'], CLICKS = ['clickRef', 'check', 'select', 'fillBox'], TEXTS = ['typeRef', 'fillText'];
const ONE = { click: ['click', 'right'], hover: ['hover'], type: ['press', 'type'], screen: LOOKS };
/** What the helper may do in all, with these stored lists; the lists stand in the column alone, or in the grants an owner's edit writes. */
const passes = async (id: string, system_control: string[], policy: object, inGrants = false) => {
  const store = (tools: object, permissions: object) => {
    getDb().prepare('UPDATE agents SET tools_policy = ?, permissions = ? WHERE id = ?').run(JSON.stringify(tools), JSON.stringify(permissions), id);
    forgetAccessGrants(id);
  };
  const scope = { ...OPEN_SCOPE, system_control };
  store(policy, scope);
  const grants = getAccessGrants(id);
  if (inGrants) store({}, { ...scope, grants: { ...grants, tools: { ...grants.tools, ...policy } } });
  const met: string[] = [];
  for (const [call, args] of Object.entries(CALLS)) if (!blocked(await run(id, 'mac_control', args))) met.push(call);
  expect(offered(id)).toEqual(met.length ? ['mac_control'] : []);
  store({}, scope);
  return met.sort();
};
const OLD = ['screen_screenshot', 'mouse_click', 'mouse_move', 'keyboard_type'];
const but = (...gone: string[]) => ALL.filter((c) => !gone.includes(c));

it.each<[string[], string[]]>([
  [['screen_screenshot'], ONE.screen], [['screen_read'], ONE.screen], [['mouse_click'], ONE.click], [['mouse_move'], ONE.hover], [['keyboard_type'], ONE.type],
  [['screen_screenshot', 'mouse_click'], [...ONE.screen, ...ONE.click, ...CLICKS]], [['screen_screenshot', 'keyboard_type'], [...ONE.screen, ...ONE.type, ...TEXTS]],
  [OLD, but('scroll', 'open')], [['mouse_click', 'mac_control'], ALL], [['file_read'], []],
])('an old name opens its own kind of act and no more, in a grant and in a list of allowed tools: %s', async (names, open) => {
  expect(await passes(HELPER, names, {})).toEqual([...open].sort());
  for (const inGrants of [false, true]) expect(await passes(HELPER, ['*'], { allow: names }, inGrants)).toEqual([...open].sort());
});
it.each<[string[], string[]]>([
  [['screen_screenshot'], but(...LOOKS, ...CLICKS, ...TEXTS, 'open')], [['screen_read'], but(...LOOKS, ...CLICKS, ...TEXTS, 'open')], [['mouse_click'], but(...ONE.click, ...CLICKS, 'open')],
  [['mouse_move'], but('hover', 'scroll')], [['keyboard_type'], but(...ONE.type, ...TEXTS)], [['mouse_click', 'mouse_move'], but(...ONE.click, ...CLICKS, 'open', 'hover', 'scroll')],
  [OLD, []], [['mac_control'], []], [[], ALL],
])('a stored denial of an old tool denies that kind of act and nothing else: %s', async (deny, open) => {
  for (const inGrants of [false, true]) expect(await passes(HELPER, ['mac_control'], { deny }, inGrants)).toEqual([...open].sort());
});
it('a tool added by an old name adds that act, not the whole tool', async () => {
  expect(appendTools(['file_read'], ['mouse_click', 'mouse_click'])).toEqual(['file_read', 'mouse_click']);
});
it('the main agent does all of it', async () => {
  for (const [call, args] of Object.entries(CALLS)) expect(blocked(await run(MAIN, 'mac_control', args)), call).toBe(false);
});
