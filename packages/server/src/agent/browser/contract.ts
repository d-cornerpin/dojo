import { z } from 'zod';
import type { ToolDefinition } from '../tools/types.js';
import { fields, refOf } from '../surface/fill.js';

export function normalizeBrowserArgs(raw: Record<string, unknown>) {
  const a = { ...raw };
  for (const [k, v] of Object.entries(a)) {
    if (v == null || (typeof v === 'string' && !v.trim() && !(a.action === 'type' && k === 'text'))) delete a[k];
  }
  if (a.action === 'navigate' && typeof a.url === 'string') {
    a.url = a.url.trim();
    if (/^(?:localhost|\d+(?:\.\d+){3})(?::\d+)?(?:[/?#]|$)/.test(String(a.url))) a.url = 'http://' + a.url;
    else if (/^[\w.-]+\.[\w-]+(?::\d+)?(?:[/?#]|$)/.test(String(a.url))) a.url = 'https://' + a.url;
  }
  const ref = refOf(a.ref);
  if (/^r\d+$/.test(String(ref))) { a.ref = ref; delete a.selector; }
  if (a.selector) delete a.name;
  return a;
}
const id = z.string().min(1).max(80);
const named = { ref: id.optional(), name: z.string().trim().min(1).max(200).optional() };
const target = { ...named, selector: z.string().trim().min(1).max(512).optional() };
const keys = ['Enter', 'Escape', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'] as const;
const actions = z.discriminatedUnion('action', [
  z.object({ action: z.literal('navigate'), url: z.string().url().max(8192) }),
  z
    .object({ action: z.literal('state'), query: z.string().trim().min(1).max(150).optional(), cursor: id.optional() }),
  z.object({ action: z.literal('click'), accept: z.boolean().optional(), ...target }),
  z.object({ action: z.literal('type'), ...target, text: z.string().max(16000) }),
  z.object({ action: z.literal('fill'), fields }),
  z.object({ action: z.literal('check'), ...named, checked: z.boolean() }),
  z.object({ action: z.literal('select'), ...named, option: z.string().min(1).max(500) }),
  z.object({ action: z.literal('press'), ...named, key: z.enum(keys) }),
  z
    .object({
      action: z.literal('scroll'),
      scroll_direction: z.enum(['up', 'down']).default('down'),
      scroll_amount: z.number().int().min(1).max(8000).default(500),
    }),
  z.object({ action: z.literal('extract'), goal: z.string().trim().min(1).max(1000) }),
  z.object({ action: z.literal('screenshot') }),
  z
    .object({
      action: z.literal('hand_over'),
      reason: z.string().trim().min(1).max(240).optional(),
      mode: z.enum(['dashboard', 'mac']).optional(),
    }),
  z.object({ action: z.literal('close') }),
  z.object({ action: z.literal('tabs') }),
  z.object({ action: z.literal('switch_tab'), tab: id }),
  z.object({ action: z.literal('close_tab'), tab: id }),
  z.object({ action: z.literal('back') }),
  z.object({ action: z.literal('upload'), ...named, path: z.string().startsWith('/').max(4096) }),
  z.object({ action: z.literal('downloads') }),
  z
    .object({ action: z.literal('save_download'), download_id: id, destination: z.string().startsWith('/').max(4096) }),
  z.object({ action: z.literal('deliver_download'), download_id: id }),
  z.object({ action: z.literal('link'), ...named }),
]);
export type BrowserAction = z.output<typeof actions>;
export const browserArgs = actions
  .refine(
    (a: { action: string; ref?: string; name?: string; selector?: string }) => !/^(click|type|check|select|press|upload|link)$/.test(a.action) || !!(a.ref || a.name) !== !!a.selector,
    'Give a ref or the exact name of a control; click and type also take a selector instead',
  )
  .refine((a) => a.action !== 'state' || !(a.query && a.cursor), 'Use query or cursor separately');

export function interactiveTool(original: ToolDefinition): ToolDefinition {
  const old = original.input_schema.properties as Record<string, unknown>;
  const string = (description: string) => ({ type: 'string', description });
  return {
    ...original,
    description:
      'Interactive browser. Navigate once, then pick a ref from the latest result, e.g. {"action":"click","ref":"r425"}. For textboxes use type with text, dropdowns use select with option and checkboxes use check with checked=true or false. Set up to 20 controls in one call with fill, e.g. fields:[{"ref":"r12","text":"Rome"},{"ref":"r15","checked":true}]. Use state to refresh or search. Each action reports what changed. Never repeat a possible submission. Use extract with a goal for longer text. hand_over gives the page to the owner: give a short reason, tell them in one reply what to finish, then end your turn. You are called when they return it. mode=mac reopens on this Mac when native controls are needed. Use link for a control address. close ends the session.',
    effects: [
      ...(original.effects ?? []),
      { kind: 'fs_read', from: 'args.path', leaves: true },
      { kind: 'fs_write', from: 'args.destination' },
    ],
    fields: { ...original.fields, text: { allowEmpty: true, typed: true }, 'fields[].text': { typed: true } },
    input_schema: {
      type: 'object',
      required: ['action'],
      properties: {
        ...old,
        action: { type: 'string', enum: actions.options.map((a) => a.shape.action.value) },
        reason: string('Why owner input is needed. No codes or private values.'),
        mode: { type: 'string', enum: ['dashboard', 'mac'] },
        ref: string('Copy the latest control ID exactly, including r.'),
        name: string('Or the exact words of the control, without a look first.'),
        selector: string('CSS when no suitable ref is visible. Omit with ref.'),
        accept: { type: 'boolean', description: 'On click only, accept the next expected site confirmation. Inspect the question first.' },
        query: string('Filter state by visible words'),
        cursor: string('Next page of state'),
        checked: { type: 'boolean', description: 'Set checkbox explicitly' },
        option: string('Exact option label'),
        fields: {
          type: 'array', description: 'On fill only: each control once, with exactly one of text, checked or option. All are checked before the first is set. If it stops, what was set stays set.',
          items: { type: 'object', properties: { ref: { type: 'string' }, name: { type: 'string' }, text: { type: 'string' }, checked: { type: 'boolean' }, option: { type: 'string' } } },
        },
        key: { type: 'string', enum: [...keys] },
        tab: string('Tab ID from tabs'),
        path: string('Absolute path authorized for upload'),
        destination: string('New absolute file path for save_download'),
        download_id: string('From downloads. Save locally or deliver privately to the owner.'),
      },
    },
  };
}
