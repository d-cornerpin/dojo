// The "Based on:" line names only the lookups a turn made: retrieval calls in first-seen order,
// repeats dropped, and nothing at all (null) when the turn looked nothing up.
import { describe, expect, it } from 'vitest';
import { basedOnLine, type ToolTurnCall } from '../lib/tool-display';

const call = (name: string): ToolTurnCall => ({ name });

describe('basedOnLine', () => {
  it('names the lookups in first-seen order', () => {
    expect(basedOnLine([call('web_search'), call('sheets_read')]))
      .toBe('Based on: searched the web, read a spreadsheet');
  });

  it('drops repeats, keeping the first-seen label once', () => {
    expect(basedOnLine([call('web_search'), call('web_search')]))
      .toBe('Based on: searched the web');
  });

  it('never names an action, even alongside a lookup', () => {
    expect(basedOnLine([call('gmail_send')])).toBeNull();
    expect(basedOnLine([call('gmail_send'), call('web_search')]))
      .toBe('Based on: searched the web');
  });

  it('is null when the turn has no lookups at all', () => {
    expect(basedOnLine([call('get_current_time')])).toBeNull();
    expect(basedOnLine([])).toBeNull();
  });
});