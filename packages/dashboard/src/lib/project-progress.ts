// The one place that says how many of a project's tasks are done, out of all but the cancelled ones.
// `blocked` is not added: a blocked task is already counted in `inProgress`.

import type { ProjectDetail } from '@dojo/shared';

export function doneOfTotal(c: ProjectDetail['taskCounts']): { done: number; total: number } {
  return { done: c.complete, total: c.pending + c.inProgress + c.handedIn + c.sentBack + c.complete + c.failed };
}
