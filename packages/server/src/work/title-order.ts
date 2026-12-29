// A channel may store a batch before it asks for a turn. Only the writer waits.
const ahead = new Map<string, Set<Promise<void>>>();

export function beforeTitles(agentId: string): () => void {
  const pending = ahead.get(agentId) ?? new Set<Promise<void>>();
  ahead.set(agentId, pending);
  let done!: () => void;
  const gate = new Promise<void>(resolve => { done = resolve; });
  pending.add(gate);
  return () => {
    if (!pending.delete(gate)) return;
    if (!pending.size) ahead.delete(agentId);
    done();
  };
}

export async function afterRecall(agentId: string): Promise<void> {
  // Let the synchronous dispatcher claim the turn. With no wake the title can now start.
  await new Promise<void>(resolve => setImmediate(resolve));
  while (ahead.has(agentId)) await Promise.all(ahead.get(agentId)!);
}

export async function withTitleOrder<T>(agentId: string, run: (ready: () => void) => Promise<T>): Promise<T> {
  const ready = beforeTitles(agentId);
  try { return await run(ready); }
  finally { ready(); } // Stop, a failed preflight, or an early return
}
