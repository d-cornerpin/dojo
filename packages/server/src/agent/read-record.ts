// The one place that answers whether a file changed since an agent last saw it, from the mtime
// recorded when the agent read or wrote it. Memory only: after a restart nothing is seen, so nothing warns.

import fs from 'node:fs';

const seenByAgent = new Map<string, Map<string, number>>();

/** Record the time the file had as what this agent now knows: `readAt`, the time it had when its bytes were
 *  read, else the current one (the agent's own write). A file that cannot be stat-ed is not recorded. */
export function noteSeen(agentId: string, filePath: string, readAt?: number): void {
  try {
    const mtimeMs = readAt ?? fs.statSync(filePath).mtimeMs;
    let seen = seenByAgent.get(agentId);
    if (!seen) {
      seen = new Map();
      seenByAgent.set(agentId, seen);
    }
    seen.set(filePath, mtimeMs);
  } catch { /* not seen */ }
}

/** The time the file moved past what this agent last saw, or null if it never saw the file or nothing moved. */
export function changedSinceSeen(agentId: string, filePath: string, mtimeMs: number): Date | null {
  const seen = seenByAgent.get(agentId)?.get(filePath);
  return seen !== undefined && mtimeMs > seen ? new Date(mtimeMs) : null;
}
