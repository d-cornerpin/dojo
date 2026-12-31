import { z } from 'zod';
import type { ToolDefinition } from '../tools/types.js';
import { fieldItems, fields, refOf } from '../surface/fill.js';

const words = z.string().min(1).max(160);
const look = { app: words.optional(), query: words.optional(), cursor: words.optional() };
const point = { ref: words.optional(), x: z.number().optional(), y: z.number().optional() };
const actions = z.discriminatedUnion('action', [
  z.object({ action: z.literal('state'), ...look }),
  z.object({ action: z.literal('menu'), ...look }),
  z.object({ action: z.literal('apps') }),
  z.object({ action: z.literal('open'), app: words }),
  z.object({ action: z.literal('hand_over'), reason: z.string().trim().min(1) }),
  z.object({ action: z.literal('take_back') }),
  z.object({ action: z.literal('fill'), fields: fields.refine((all) => all.every((f) => f.ref)) }),
  z.object({ action: z.literal('click'), ...point, button: z.enum(['left', 'right', 'double', 'triple']).default('left') }),
  z.object({ action: z.literal('type'), app: words.optional(), ref: words.optional(), text: z.string(), key: words.optional() }),
  z.object({ action: z.literal('check'), ref: words, checked: z.boolean() }),
  z.object({ action: z.literal('select'), ref: words, option: z.string().min(1).max(500) }),
  z.object({ action: z.literal('press'), app: words.optional(), key: words }),
  z.object({ action: z.literal('hover'), x: z.number(), y: z.number() }),
  z.object({ action: z.literal('scroll'), ...point, scroll_direction: z.enum(['up', 'down']).default('down'), scroll_amount: z.number().int().min(1).max(1000).default(5) }),
  z.object({ action: z.literal('display'), app: words.optional(), query: z.string().optional(), region: z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }).optional() }),
]);
export type MacAction = z.output<typeof actions>;

/** The call, or what is wrong with it in words. Keys a model sends blank are left out; a blank text clears a field. */
export function macCall(raw: Record<string, unknown>): MacAction | string {
  const given = Object.entries(raw).filter(([k, v]) => v != null && (v !== '' || (k === 'text' && raw.action === 'type')));
  const call = actions.safeParse(Object.fromEntries(given.map(([k, v]) => [k, k === 'ref' ? refOf(v) : v])));
  if (call.success) {
    const c = call.data;
    if ((c.action === 'click' || c.action === 'scroll') && !c.ref && ((c.x === undefined) !== (c.y === undefined) || (c.action === 'click' && c.x === undefined)))
      return c.action + ' needs a ref, or both x and y.';
    if (c.action === 'type' && !c.ref && !c.text && !c.key) return 'type needs text.';
    if (c.action === 'type' && c.ref && c.key) return 'A key goes to where the keyboard is, not to a ref. Nothing was done. Set the text first, then use press with key.';
    if (c.action === 'display' && c.app && c.region) return 'display takes app or region, not both.';
    return c;
  }
  const { path: [key, step], message } = call.error.issues[0];
  if (key === 'action') return 'action is one of ' + actions.options.map((o) => o.shape.action.value).join(', ') + '.';
  if (key !== 'fields') return String(raw.action) + (message === 'Required' ? ' needs ' + String(key) + '.' : ', ' + String(key) + ': ' + message + '.');
  return 'fill takes 1 to 20 fields. ' + (typeof step === 'number' ? 'Step ' + (step + 1) + ': ' : '') + 'Give each a ref and exactly one of text, checked or option.';
}

/** The calls that only look. */
export const macLooks = (a?: Record<string, unknown>) => ['state', 'menu', 'apps', 'display'].includes(String(a?.action));

/** Each kind of act and the grant that opens it; `new` is what no older tool could do. */
const GRANT_OF = { screen: 'screen', click: 'mouse', hover: 'mouse', new: 'mouse', type: 'keyboard' } as const;
type Kind = keyof typeof GRANT_OF;
export const MAC_KINDS: readonly Kind[] = ['screen', 'click', 'hover', 'type'];
const KINDS_OF: Readonly<Record<string, readonly Kind[]>> = {
  type: ['type'], press: ['type'], click: ['click'], check: ['click'], select: ['click'], hover: ['hover'], scroll: ['hover', 'new'], open: ['click', 'new'],
};
/** The kinds of act a call makes: keys, pointer and wheel need the sight of the screen only when they name a control on it. */
export function macKinds(a: Record<string, unknown>): Kind[] {
  const action = String(a.action);
  const hands = action === 'fill' && Array.isArray(a.fields) ? [...new Set(a.fields.map((f): Kind => (typeof f?.text === 'string' ? 'type' : 'click')))] : KINDS_OF[action] ?? [];
  return !a.ref && ['type', 'press', 'click', 'hover', 'scroll'].includes(action) ? [...hands] : ['screen', ...hands];
}
/** The tools this one replaced: the one kind of act each name stands for in a stored grant, allow list or denial. */
const OLD_TOOLS: Readonly<Record<string, Kind>> = { screen_screenshot: 'screen', screen_read: 'screen', mouse_click: 'click', mouse_move: 'hover', keyboard_type: 'type' };
export const isOldMacTool = (name: string) => Object.hasOwn(OLD_TOOLS, name);
export const macGrantOf = (kind: string): string => GRANT_OF[kind as Kind] ?? kind;
/** Whether a stored grant, a category or an old tool's name, opens this kind of act. */
export const macOpens = (granted: string, kind: string) => granted === macGrantOf(kind) || (isOldMacTool(granted) && OLD_TOOLS[granted] === kind);
/** Whether an agent's lists of tools keep these kinds of act from it. */
export function macWithheld({ allow, deny }: { allow: readonly string[]; deny: readonly string[] }, kinds: readonly string[]): boolean {
  const named = (list: readonly string[], kind: string) => list.some((n) => isOldMacTool(n) && OLD_TOOLS[n] === kind);
  return kinds.some((k) => named(deny, k) || (allow.length > 0 && !allow.includes('mac_control') && !named(allow, k)));
}

const string = (description: string) => ({ type: 'string', description });
export const macTool: ToolDefinition = {
  name: 'mac_control',
  writes: true,
  description:
    'Read and work the windows, keyboard and pointer of this Mac. Start with state: it lists the controls of the window in front, each with an ID such as r425 and the action it takes. Then act on an ID from the latest list, e.g. {"action":"click","ref":"r425"}. fill sets up to 20 controls in one call: {"action":"fill","fields":[{"ref":"r12","text":"Rome"},{"ref":"r15","checked":true}]}. menu lists the menu bar commands, to click one. open starts an app or brings it to the front. For what no list shows: display has a picture model describe the screen to you, with [x,y] points of what query names (a model call); then click, hover or scroll at x and y. With app it is only that app\'s window, and each place has an ID for one click or scroll. Without a ref, type goes where the keyboard is; press sends a key. For a step only the user can do, hand_over gives them this Mac: reason says what to finish; take_back ends that. To let the user see this Mac use screen_broadcast. For a website use web_browse. When a command, a file or applescript_run can do the job, use that first.',
  effects: [
    { kind: 'proc', from: 'derived:dojo-screen' }, { kind: 'proc', from: 'derived:screencapture' },
    { kind: 'fs_write', from: 'derived:the screenshot temp directory', aside: true },
  ],
  maxResultTokens: 2000,
  fields: { text: { allowEmpty: true, typed: true }, 'fields[].text': { typed: true } },
  input_schema: {
    type: 'object',
    required: ['action'],
    properties: {
      action: { type: 'string', enum: actions.options.map((o) => o.shape.action.value) },
      app: string('App name as apps shows it. Without it: the app in front, for display the whole screen'),
      ref: string('ID from the latest list or picture'),
      query: string('For state and menu: only lines with these words. For display: what to look for'),
      cursor: { type: 'string' },
      reason: { type: 'string' },
      text: string('For type: with ref the whole new text'),
      checked: { type: 'boolean' },
      option: { type: 'string' },
      fields: { type: 'array', items: fieldItems },
      key: string('e.g. return, arrow-down, cmd+s. With type: pressed after the text'),
      x: { type: 'number' }, y: { type: 'number' },
      button: { type: 'string', enum: ['left', 'right', 'double', 'triple'] },
      scroll_direction: { type: 'string', enum: ['up', 'down'] }, scroll_amount: { type: 'integer', description: 'Lines, default 5' },
      region: { type: 'object', description: 'For display: only this part', properties: { x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } } },
    },
  },
};
