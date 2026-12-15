// Proves shell classifies like exec, canvas_render and open_browser render as delivery,
// and reminders stay visible, while the pinned hidden set proves nothing else moved.

import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { classifyTool, toolBadgeTier, classifyMessageForDisplay } from '@dojo/shared';
import { TOOL_CATEGORIES } from '../categories.js';

const row = (blocks: unknown[]) => ({
  role: 'assistant' as const,
  lane: 'owner' as const,
  content: JSON.stringify(blocks),
});
const tool = (name: string, input: Record<string, unknown> = {}) =>
  ({ type: 'tool_use', id: `call_${name}`, name, input });

// The client's regular-mode chip filter, transcribed with the arguments it passes.
const chipsTheClientWouldDraw = (blocks: Array<{ type: string; name?: string; input?: Record<string, unknown> }>) =>
  blocks.filter((b) => b.type === 'tool_use' && b.name && classifyTool(b.name, b.input) !== 'bookkeeping');

describe('T54(a) — `shell` renders like the sibling it split from', () => {
  it('THE RED: shell classifies effectful-action', () => {
    expect(classifyTool('shell')).toBe('effectful-action');
  });

  it('PARITY, not a coincidence: shell and exec carry the SAME class', () => {
    // Asserted as an equality so an override on either side cannot make the two drift apart.
    expect(classifyTool('shell')).toBe(classifyTool('exec'));
  });

  it('the badge tier follows: a shell-only turn is drawn, not hidden', () => {
    expect(toolBadgeTier(classifyTool('shell'))).toBe('user-visible');
    expect(classifyMessageForDisplay(row([tool('shell', { script: 'ls ~/notes | wc -l' })])).tier)
      .toBe('user-visible');
    expect(chipsTheClientWouldDraw([tool('shell', { script: 'ls' })])).toHaveLength(1);
  });

  it('CONTROL: the ruling did not spread to shell\'s hidden category neighbours', () => {
    for (const n of ['screen_screenshot', 'scratchpad_set', 'get_current_time']) {
      expect(classifyTool(n), n).toBe('bookkeeping');
    }
  });
});

describe('T54(b)+(c) — the two right-dock view surfaces are visible, and they are delivery', () => {
  it('THE RED: canvas_render classifies delivery, not bookkeeping', () => {
    expect(classifyTool('canvas_render')).toBe('delivery');
    expect(toolBadgeTier(classifyTool('canvas_render'))).toBe('user-visible');
  });

  it('THE RED: open_browser takes the SAME class as canvas_render (0 stored rows on the box)', () => {
    // Asserted as sameness: if the canvas_render class changes, open_browser must follow.
    expect(classifyTool('open_browser')).toBe(classifyTool('canvas_render'));
    expect(toolBadgeTier(classifyTool('open_browser'))).toBe('user-visible');
  });

  it('the two view surfaces share their class with show_to_user and with nothing else new', () => {
    const delivery = [...new Set(TOOL_CATEGORIES.flatMap((c) => c.tools))]
      .filter((n) => classifyTool(n) === 'delivery').sort();
    expect(delivery).toEqual(['canvas_render', 'open_browser', 'show_to_user']);
  });

  it('a view-surface-only turn is drawn instead of dropped', () => {
    for (const t of [tool('canvas_render', { path: '/x/report.md' }), tool('open_browser', { url: 'https://example.com' })]) {
      expect(classifyMessageForDisplay(row([t])).tier, t.name).toBe('user-visible');
      expect(chipsTheClientWouldDraw([t]), t.name).toHaveLength(1);
    }
  });

  it('CONTROL: the other two members of the right-dock category are untouched', () => {
    expect(classifyTool('canvas_read')).toBe('retrieval');
    expect(classifyTool('screen_broadcast')).toBe('bookkeeping');
  });
});

describe('T54(d) — the reminder promotion is reachable from the render path', () => {
  it('THE RED: a reminder-only turn is user-visible, so the client keeps the row', () => {
    const reminder = tool('work_open', { kind: 'reminder', what: 'call mum', when: '2026-08-17T09:00' });
    expect(classifyMessageForDisplay(row([reminder])).tier).toBe('user-visible');
    expect(chipsTheClientWouldDraw([reminder])).toHaveLength(1);
  });

  it('the shape-fallback reminder (no `kind`, just what/when) is promoted too', () => {
    const shaped = tool('work_open', { what: 'refill the prescription', when: 'friday 5pm' });
    expect(classifyTool('work_open', shaped.input)).toBe('effectful-action');
    expect(classifyMessageForDisplay(row([shaped])).tier).toBe('user-visible');
  });

  it('CONTROL: every OTHER work call stays hidden bookkeeping, row and block', () => {
    const hidden = [
      tool('work_open', { kind: 'task', title: 'Research note-taking apps' }),
      tool('work_open', { kind: 'project', title: 'Q3' }),
      tool('work_update', { action: 'status', status: 'complete', task_id: 'abc' }),
      tool('work_note', { task_id: 'abc', note: 'x' }),
      tool('work_close_request', { task_id: 'abc' }),
      tool('work_validate', { task_id: 'abc' }),
      tool('work_schedule', { task_id: 'abc' }),
    ];
    for (const t of hidden) {
      expect(classifyTool(t.name, t.input), `${t.name} ${JSON.stringify(t.input)}`).toBe('bookkeeping');
      expect(classifyMessageForDisplay(row([t])).tier, t.name).toBe('agent-only');
    }
  });

  it('CONTROL: an arg-less caller still gets the safe answer (23 of the 24 retired verbs)', () => {
    expect(classifyTool('work_open')).toBe('bookkeeping');
  });
});

describe('T54 — CONTROL: bookkeeping filtering is otherwise unmoved', () => {
  // The hidden (bookkeeping) set pinned by name, so a quiet chip gain or loss fails below.
  const HIDDEN_AT_T54: readonly string[] = [
    'add_safe_sender', 'approve_destructive_action', 'assign_to_group', 'broadcast_to_group',
    'calendar_freebusy', 'calendar_freebusy_ms', 'channel_inspect', 'complete_task',
    'contact_forget', 'contact_get', 'contact_list', 'contact_remember', 'contact_search',
    'contact_update', 'contacts_create', 'contacts_delete', 'contacts_get', 'contacts_list',
    'contacts_overview', 'contacts_search', 'contacts_update', 'convert_time', 'cost_summary',
    'create_agent_group', 'credential_add', 'credential_delete', 'credential_get',
    'credential_list', 'credential_update', 'dashboard_navigate', 'delete_group',
    'delete_technique', 'dreamer_run_now', 'get_agent_profile', 'get_current_time',
    'get_group_detail', 'gmail_label', 'healer_action_detail', 'healer_log_action',
    'healer_mark_applied', 'healer_propose', 'healer_recent_actions', 'history_expand',
    'imessage_list_contacts', 'keyboard_type', 'kill_agent', 'list_agents', 'list_groups',
    'list_models', 'list_techniques', 'load_tool_docs', 'mouse_click',
    'onedrive_versions_restore', 'open_settings', 'outlook_download_attachment',
    'pdf_extract_pages', 'pdf_fill_form', 'pdf_merge', 'pdf_rotate_pages', 'pdf_watermark',
    'plaud_account_info', 'plaud_recent_recordings', 'publish_technique',
    'recall_recent_thread', 'reset_session', 'save_technique', 'scratchpad_clear',
    'scratchpad_set', 'screen_broadcast', 'screen_screenshot', 'send_to_agent',
    'set_user_presence', 'sheets_format', 'slides_build_slide', 'slides_export_pngs',
    'slides_format_text', 'spawn_agent', 'spawn_timeout_decision', 'squad_recall',
    'squad_share', 'submit_technique_for_review', 'tasks_complete', 'teams_download_attachment',
    'technique_acknowledge', 'technique_finalize', 'technique_list_versions', 'technique_read',
    'technique_set_placeholder', 'transcribe_audio', 'tunnel', 'update_agent', 'update_group',
    'update_technique', 'use_technique', 'vault_discard_archives', 'vault_forget', 'vault_get',
    'vault_refresh', 'vault_remember', 'vault_search', 'vault_update', 'voice_call_status',
    'work_close_request', 'work_note', 'work_open', 'work_schedule', 'work_update',
    'work_validate',
  ];

  // Names hidden beyond the pin above; this list may grow, each name with a reason.
  const HIDDEN_SINCE_T54: readonly string[] = [
    // A Meta tool like load_tool_docs: the owner decides on the preview card, so a chip would be noise.
    'dojo_report',
    // The Dreamer's bookkeeping door beside vault_discard_archives: no person reads its result.
    'lesson_record',
    // An oversight read of the platform's own records: the agent's answer is what the owner reads.
    'dojo_inspect',
    // `continue_repeating` lifts the engine's repeat stop on the agent's own call: a Meta tool like
    // `load_tool_docs`, on the record as a tool call with its reason, and no chip for the owner.
    'continue_repeating',
    // Saves a OneDrive file and says where, like teams_download_attachment: the path is the whole answer.
    'onedrive_download',
  ];

  // Names that are not hidden; the test below subtracts them from the pin, each with a reason.
  const UNHIDDEN_SINCE_T54: readonly string[] = [
    // Mutates the owner's mailbox, so like gmail_create_label and gmail_delete_label it is work.
    'gmail_label',
    // `technique_acknowledge` is in no category: it is not a tool.
    'technique_acknowledge',
    // These type and click on the owner's screen, like mouse_move and applescript_run.
    'keyboard_type', 'mouse_click',
  ];

  it('the hidden set is exactly the pinned 108 names plus the arrivals since, minus the departures (arg-less, as the registry is read)', () => {
    const pinned = [...HIDDEN_AT_T54, ...HIDDEN_SINCE_T54].filter((n) => !UNHIDDEN_SINCE_T54.includes(n));
    const hidden = [...new Set(TOOL_CATEGORIES.flatMap((c) => c.tools))]
      .filter((n) => classifyTool(n) === 'bookkeeping').sort();
    const gained = hidden.filter((n) => !pinned.includes(n));
    const lost = pinned.filter((n) => !hidden.includes(n));
    expect(gained, `tool(s) that newly went HIDDEN — the chip-noise class returning: ${gained.join(', ')}`).toEqual([]);
    expect(lost, `tool(s) that newly grew a chip without a ruling: ${lost.join(', ')}`).toEqual([]);
    expect(hidden.length).toBe(108 + HIDDEN_SINCE_T54.length - UNHIDDEN_SINCE_T54.length);
  });

  it('the three names T54 moved are gone from the hidden set and nothing else went with them', () => {
    for (const n of ['shell', 'canvas_render', 'open_browser']) {
      expect(HIDDEN_AT_T54.includes(n), `${n} must not be in the post-T54 hidden pin`).toBe(false);
      expect(classifyTool(n), n).not.toBe('bookkeeping');
    }
    // The pin plus these three recovers the registry total, so no fourth tool moved here.
    expect(HIDDEN_AT_T54.length + 3).toBe(111);
  });
});
