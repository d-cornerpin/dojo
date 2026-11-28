// Nothing the PM reads tells it to reassign: no shipped template orders work_update(action="reassign"),
// and the PM soul states the rule (keep the assignee working, escalate, never move a task).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const SRC = path.join(__dirname, '..', '..');
const TEMPLATES = path.resolve(SRC, '..', '..', '..', 'templates');
const read = (p: string): string => fs.readFileSync(p, 'utf8');

const SOUL = read(path.join(TEMPLATES, 'PM-SOUL.md'));

describe('A. no shipped template orders a reassignment', () => {
  const files = fs.readdirSync(TEMPLATES).filter((f) => f.endsWith('.md'));
  it('the census sees the templates', () => { expect(files).toContain('PM-SOUL.md'); });

  for (const f of files) {
    it(`${f} never tells its reader to call work_update(action="reassign")`, () => {
      expect(read(path.join(TEMPLATES, f))).not.toMatch(/action\s*=\s*["']reassign["']/);
    });
  }

  it('the PM soul never offers moving a task as a remedy', () => {
    expect(SOUL).not.toMatch(/\bReassign it\b/);
    expect(SOUL).not.toMatch(/hand it to someone else/i);
    expect(SOUL).not.toMatch(/reassign and retask are/i);
    expect(SOUL).not.toMatch(/if someone else can take it/i);
  });
});

describe('B. the PM soul states the rule it was given', () => {
  it('keeps the assignee working', () => {
    expect(SOUL).toMatch(/keep the assignee working/i);
  });
  it('escalates, and says it never moves a task', () => {
    expect(SOUL).toMatch(/never (move|reassign)/i);
    expect(SOUL).toMatch(/escalate/i);
  });
});
