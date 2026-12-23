import type Database from 'better-sqlite3';

// The agent a provision call is about: a primary request is about the stored primary while that agent exists,
// during setup as after it. Otherwise a new one is created, never adopting an agent that already has the id.
export function resolveProvision(db: Database.Database, requestedId: string, primary: boolean | undefined): string {
  if (primary !== true) return requestedId;
  const exists = (x: string) => !!db.prepare('SELECT id FROM agents WHERE id = ?').get(x);
  const stored = db.prepare("SELECT value FROM config WHERE key = 'primary_agent_id'").get() as { value: string } | undefined;
  if (stored?.value && exists(stored.value)) return stored.value;
  let id = requestedId;
  for (let n = 2; exists(id); n++) id = `${requestedId}-${n}`;
  return id;
}
