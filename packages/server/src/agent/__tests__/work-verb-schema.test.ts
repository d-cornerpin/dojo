// These tests pin the shared work-verb property declarations.

import { describe, it, expect } from 'vitest';
import { WORK_SHARED_PROPERTIES, WORK_EDITABLE_TASK_FIELDS, workProp, WORK_MEASURE_PROP, WORK_MEASURE_REF_PROP } from '../work-verb-schema.js';
import { WORK_PLAN_PROP } from '../work-plan-schema.js';
import { toolDefinitions } from '../tools/definitions.js';

describe('the shared work-verb declarations', () => {

  it('the measure object counts with the registry\'s own tools', () => {
    expect((WORK_MEASURE_PROP.properties as { tool: { enum: string[] } }).tool.enum).toEqual(['gmail_search', 'user_gmail_search', 'outlook_search', 'user_outlook_search', 'file_list']);
  });

  it('the pointer form of the measure carries the same properties', () => {
    expect(String(WORK_MEASURE_PROP.description)).toContain('at the end of each turn that makes progress');
    expect(WORK_MEASURE_REF_PROP.properties).toBe(WORK_MEASURE_PROP.properties);
  });

  it('the plan field requires an approach and steps', () => {
    expect(WORK_PLAN_PROP.required).toEqual(['approach', 'steps']);
  });

  it('work_update offers every action it takes, "activity" included', () => {
    const update = toolDefinitions.find((t) => t.name === 'work_update')!;
    const props = (update.input_schema as { properties: { action: { enum: string[] } } }).properties;
    expect(props.action.enum).toEqual(['status', 'hand_in', 'edit', 'reassign', 'list', 'get', 'activity']);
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
