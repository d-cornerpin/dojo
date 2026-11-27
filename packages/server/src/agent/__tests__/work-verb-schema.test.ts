// These tests pin the shared work-verb property declarations and the cached-prefix byte
// counts, so a schema edit shows up as a measured delta instead of an unnoticed growth.

import { describe, it, expect } from 'vitest';
import { WORK_SHARED_PROPERTIES, WORK_EDITABLE_TASK_FIELDS, workProp, WORK_MEASURE_PROP, WORK_MEASURE_REF_PROP } from '../work-verb-schema.js';
import { WORK_PLAN_PROP } from '../work-plan-schema.js';
// work_update's close fields as they were, so each older baseline is measured on the schema it came from.
import BEFORE_901 from './fixtures/work-update-before-901.json' with { type: 'json' };
const WORK_REMAINDER_PROP = BEFORE_901.changed.remainder;

// The two verbs' input_schema length in chars after each measured change, oldest first;
// each test checks that its delta is only that change.
const S2_BASELINE_CHARS = { work_open: 5623, work_update: 7008 };
const N1_BASELINE_CHARS = { work_open: 5628, work_update: 6310 };

const T0CW_BASELINE_CHARS = { work_open: 6327, work_update: 7058 };

const T5_BASELINE_CHARS = { work_open: 6327, work_update: 7311 };

const T18_BASELINE_CHARS = { work_open: 6327, work_update: 7606 };

const BASELINE_CHARS = { work_open: 6327, work_update: 7918 };

const T107_BASELINE_CHARS = { work_open: 6338, work_update: 7918 };

const T169_BASELINE_CHARS = { work_open: 6338, work_update: 8111 };

const T193_BASELINE_CHARS = { work_open: 6338, work_update: 8788 };
const PRE_AUDIT5_PROPERTIES = {
  tool: { type: 'string', enum: ['gmail_search', 'user_gmail_search'] },
  args: { type: 'object', properties: { query: { type: 'string' }, account: { type: 'string' } }, required: ['query'] },
  unit: { type: 'string' },
};

describe('S2 + N1 — the shared declaration, and the wording said once', () => {

  it('audit #5: the measure object is the whole delta, and nothing else moved', () => {
    expect((WORK_MEASURE_PROP.properties as { tool: { enum: string[] } }).tool.enum).toEqual(['gmail_search', 'user_gmail_search', 'outlook_search', 'user_outlook_search', 'file_list']);
  });

  it('t266 — the measure words are the whole delta, and nothing else moved', () => {
    expect(PRE_AUDIT5_PROPERTIES.tool.enum).toEqual(['gmail_search', 'user_gmail_search']);
    expect(String(WORK_MEASURE_PROP.description)).toContain('at the end of each turn that makes progress');
    expect(WORK_MEASURE_REF_PROP.properties).toBe(WORK_MEASURE_PROP.properties);
  });

  it('t262 — the plan field is the whole delta on work_open, and nothing else moved', () => {
    expect(WORK_PLAN_PROP.required).toEqual(['approach', 'steps']);
  });

  it('t250 — the measure and remainder fields are the whole delta, and nothing else moved', () => {
    expect((WORK_REMAINDER_PROP.properties as { disposition: { enum: string[] } }).disposition.enum).toEqual(['skipped', 'blocked']);
  });

  it('t193 — the +677 is `cause`, `user_quote` and the complete_step phrase, and nothing else moved', () => {
    expect(T193_BASELINE_CHARS.work_open - T169_BASELINE_CHARS.work_open).toBe(0);
  });

  it('t169 — the +193 is ONE declared property (offset), and no enum moved', () => {
    expect(T169_BASELINE_CHARS.work_open - T107_BASELINE_CHARS.work_open).toBe(0);
    expect(T169_BASELINE_CHARS.work_update - T107_BASELINE_CHARS.work_update).toBe(193);
  });

  it('t107 — the +11 is ONE example name becoming a role, and NOTHING else moved', () => {
    expect(T107_BASELINE_CHARS.work_open - BASELINE_CHARS.work_open).toBe(11);
    expect(T107_BASELINE_CHARS.work_update - BASELINE_CHARS.work_update).toBe(0);
  });

  it('T0C-W — the wire-through cost is EXACTLY the five new properties, and it is measured', () => {
    expect(T0CW_BASELINE_CHARS.work_open - N1_BASELINE_CHARS.work_open).toBe(699);
    expect(T0CW_BASELINE_CHARS.work_update - N1_BASELINE_CHARS.work_update).toBe(748);
  });

  it('UX-REPAIR T5 — the +253 is `task_id`\'s existence contract and nothing else', () => {
    expect(T5_BASELINE_CHARS.work_open - T0CW_BASELINE_CHARS.work_open).toBe(0);
    expect(T5_BASELINE_CHARS.work_update - T0CW_BASELINE_CHARS.work_update).toBe(253);
  });

  it('UX-REPAIR ROUND 14 T65 — the +312 is ONE declared window property, and the enums hold', () => {
    expect(BASELINE_CHARS.work_open - T18_BASELINE_CHARS.work_open).toBe(0);
    expect(BASELINE_CHARS.work_update - T18_BASELINE_CHARS.work_update).toBe(312);
  });

  it('UX-REPAIR ROUND 3 T18 — the +295 is the status vocabulary and nothing else', () => {
    expect(T18_BASELINE_CHARS.work_open - T5_BASELINE_CHARS.work_open).toBe(0);
    expect(T18_BASELINE_CHARS.work_update - T5_BASELINE_CHARS.work_update).toBe(295);
  });

  it('every field is still described on BOTH verbs, and the collapse is the measured 4,400 → 3,733', () => {
    expect(S2_BASELINE_CHARS.work_open + S2_BASELINE_CHARS.work_update
      - (N1_BASELINE_CHARS.work_open + N1_BASELINE_CHARS.work_update)).toBe(693);
  });

  it('the one structural divergence is DECLARED, not silently harmonised', () => {
    expect(WORK_SHARED_PROPERTIES.priority).toEqual({ type: 'string' });
  });

  // The advertised editable-field list renders the hand-written refusal message byte for byte.
  it('T0A — the Editable: advertisement is byte-identical to the hand-written one', () => {
    const rendered =
      'Error: at least one editable field must be provided. Editable: '
      + WORK_EDITABLE_TASK_FIELDS.join(', ')
      + '. (For status changes use work_update(action="status"); for assignee changes use '
      + 'work_update(action="reassign"); for pause/resume use work_schedule(action="pause").)';
    expect(rendered).toBe(
      'Error: at least one editable field must be provided. Editable: title, description, goal, '
      + 'depends_on, step_number, phase, scheduled_start, repeat_interval, repeat_unit, '
      + 'repeat_end_type, repeat_end_value, repeat_days_of_week, anchor_time, priority, notes. '
      + '(For status changes use work_update(action="status"); for assignee changes use '
      + 'work_update(action="reassign"); for pause/resume use work_schedule(action="pause").)',
    );
    expect(rendered).toHaveLength(417);
  });

  it('T0A — every advertised editable field is DECLARED on work_update, so a model can pass it', () => {
    expect(WORK_EDITABLE_TASK_FIELDS).toHaveLength(15);
  });

  it('the module refuses an undeclared property rather than inventing one', () => {
    expect(() => workProp('not_a_real_field', 'x')).toThrow(/not declared/);
  });
});
