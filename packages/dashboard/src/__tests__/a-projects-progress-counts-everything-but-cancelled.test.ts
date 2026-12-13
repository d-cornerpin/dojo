// A project's progress counts every task but the cancelled ones, and a blocked task only once.
import { describe, it, expect } from 'vitest';
import { doneOfTotal } from '../lib/project-progress';

const zero = { pending: 0, inProgress: 0, handedIn: 0, sentBack: 0, complete: 0, blocked: 0, failed: 0, cancelled: 0 };

describe("a project's progress counts everything but cancelled", () => {
  it('leaves cancelled tasks out and does not add blocked twice', () => {
    expect(doneOfTotal({ pending: 1, inProgress: 2, handedIn: 1, sentBack: 0, complete: 3, blocked: 1, failed: 1, cancelled: 4 }))
      .toEqual({ done: 3, total: 8 });
  });

  it('reads nothing of nothing for an empty project', () => {
    expect(doneOfTotal(zero)).toEqual({ done: 0, total: 0 });
  });

  it('counts a long project in full', () => {
    expect(doneOfTotal({ ...zero, complete: 60, inProgress: 2, cancelled: 1 })).toEqual({ done: 60, total: 62 });
  });
});
