// PHASE-2 T8b — the shared `work` fixture for unit tests.
//
// Twelve test files carried their own hand-rolled `legacy_tasks` / `legacy_projects` CREATE
// TABLE and seeded rows straight into them. The tracker's storage moved to `work` in this
// task, so those fixtures were seeding a table nothing reads any more — the harness half of
// the same change (roadmap non-negotiable #4: a task that changes schema updates its harness
// INSIDE the task, never after).
//
// One fixture, one place. A test that needs a tracker row calls `seedTrackerTask`; a test
// that needs the columns a specific reader names passes them. The DDL below is a SUBSET of
// migration `135` + `137` — deliberately, because a fixture that drifts from the real schema
// is worse than no fixture: `work-spine-schema.test.ts` asserts against the migration itself,
// and this file exists so unit tests can seed rows, not to restate the schema.

import type DatabaseType from 'better-sqlite3';

/** The columns any tracker-reading unit test has needed so far. */
export function createWorkTable(db: DatabaseType.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS work (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      parent_id TEXT,
      agent_id TEXT NOT NULL,
      assignee_agent TEXT,
      requester TEXT NOT NULL DEFAULT 'agent',
      requester_id TEXT,
      conversation_id TEXT,
      root_kind TEXT NOT NULL DEFAULT 'tracker',
      root_id TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL DEFAULT 'open',
      claimed_by_turn INTEGER,
      result_delivery_id TEXT,
      intent TEXT NOT NULL DEFAULT 'tracker',
      wakes INTEGER NOT NULL DEFAULT 0,
      closes_thread INTEGER NOT NULL DEFAULT 0,
      hop_count INTEGER NOT NULL DEFAULT 0,
      superseded_by TEXT,
      title TEXT, goal TEXT, priority TEXT DEFAULT 'normal', notes TEXT,
      remaining_children INTEGER,
      compile_pending INTEGER NOT NULL DEFAULT 0,
      ttl_at INTEGER, reply_conversation_id TEXT,
      attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER,
      schedule_json TEXT, tz TEXT, anchor_local TEXT, next_run_at INTEGER, sequence INTEGER,
      opened_at INTEGER NOT NULL DEFAULT 1700000000000,
      closed_at INTEGER, updated_at INTEGER NOT NULL DEFAULT 1700000000000,
      provenance TEXT NOT NULL DEFAULT 'live',
      description TEXT, original_description TEXT, completion_summary TEXT,
      result TEXT, evidence_json TEXT,
      step_number INTEGER, total_steps INTEGER, phase INTEGER,
      depends_on TEXT DEFAULT '[]', assigned_to_group TEXT, task_kind TEXT,
      level INTEGER, phase_count INTEGER, current_phase INTEGER, group_id TEXT,
      source_message_id TEXT, origin_turn INTEGER, origin_conv_key TEXT, origin_kind TEXT,
      a2a_thread_id TEXT, last_smell_flag TEXT,   -- PHASE-2 T10F: deliverable_shown dropped (145)
      scheduled_start INTEGER, repeat_interval INTEGER, repeat_unit TEXT,
      repeat_end_type TEXT, repeat_end_value TEXT, repeat_days_of_week TEXT,
      schedule_status TEXT, is_paused INTEGER NOT NULL DEFAULT 0,
      paused_until INTEGER, status_before_pause TEXT,
      last_run_at INTEGER,
      last_activity_turn INTEGER, last_activity_at INTEGER, last_activity_outcome TEXT,
      last_answered_turn INTEGER, last_answered_at INTEGER, last_delivery_summary TEXT,
      -- SLOW-INFERENCE T79c (migration 165): the durable effort meter. Monotonic total +
      -- moving baseline, so effort_calls minus effort_reviewed_calls is "how much has this
      -- task burned since it last genuinely advanced."
      effort_calls INTEGER NOT NULL DEFAULT 0, effort_reviewed_calls INTEGER NOT NULL DEFAULT 0,
      -- v3.5 (migration 200): the task's measure and the engine's reading of it.
      measure_json TEXT, measure_initial INTEGER, measure_remaining INTEGER, measure_at INTEGER,
      hold_kind TEXT, hold_reason TEXT, hold_at INTEGER,
      watch_json TEXT, watch_seen TEXT
    );
    -- v3.5 (migration 200): the items a task's calls touched. A reference into work(id), so every
    -- deleter clears it (work-refs.ts) and a fixture without it would make those paths throw.
    CREATE TABLE IF NOT EXISTS work_ledger (
      work_id TEXT NOT NULL REFERENCES work(id), item_key TEXT NOT NULL, tool TEXT NOT NULL,
      first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, detail TEXT, call_id TEXT, PRIMARY KEY (work_id, item_key)
    );
    CREATE TABLE IF NOT EXISTS work_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, work_id TEXT NOT NULL,
      kind TEXT NOT NULL, payload TEXT, actor TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS adjudications (
      id INTEGER PRIMARY KEY AUTOINCREMENT, work_id TEXT NOT NULL,
      claim_state TEXT NOT NULL, verdict TEXT NOT NULL,
      by_agent TEXT NOT NULL, evidence_ref TEXT, note TEXT, created_at INTEGER NOT NULL,
      -- MIGRATION 189c (t142): the verdict's place on the work_events sequence, which is what
      -- validatedExpr now compares instead of two clocks. Mirrored WITH its trigger, because
      -- the trigger is the only writer of the column; a fixture without it would read every
      -- verdict as unpositioned and measure a box that cannot exist.
      event_seq INTEGER
    );
    CREATE TRIGGER IF NOT EXISTS adjudications_event_seq
    AFTER INSERT ON adjudications
    WHEN NEW.event_seq IS NULL
    BEGIN
      UPDATE adjudications
         SET event_seq = COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'work_events'), 0) + 1
       WHERE id = NEW.id;
    END;
    -- MIGRATION 178'S INDEXES, so a fixture's QUERY PLANS are the box's query plans. Behaviour-neutral
    -- by construction (an index changes no result, only the path to it), and without them a reader here
    -- measures a plan production never runs. That gap is exactly how work_events went unindexed through
    -- three rebuilds: every box anyone looked at was too small to feel it. (No backticks in this comment
    -- on purpose -- it lives inside a template literal, and one of them ends the string.)
    CREATE INDEX IF NOT EXISTS idx_work_events_work_id ON work_events(work_id, kind, created_at);
    CREATE INDEX IF NOT EXISTS idx_adjudications_work_id ON adjudications(work_id);
    -- The FOURTH reference into work(id) (release-blocker round). techniques.build_project_id is
    -- a caller-supplied work id with no kind constraint, so every path that deletes a work row
    -- must clear it -- which means a fixture WITHOUT this table makes those paths throw
    -- "no such table: techniques" instead of exercising them. Only the columns those statements
    -- touch, plus the NOT NULLs: this fixture is the spine's, not the technique store's.
    -- (No backticks anywhere in here: the whole block is one JS template literal.)
    CREATE TABLE IF NOT EXISTS techniques (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'draft',
      directory_path TEXT NOT NULL, build_project_id TEXT, build_squad_id TEXT
    );
    CREATE INDEX IF NOT EXISTS ix_work_a2a ON work(a2a_thread_id);
    -- The ledger charge reads the engine's receipt for a call and ties the call's receipts to the charged
    -- task; the proof check reads a receipt's text and detail. The columns those statements touch.
    CREATE TABLE IF NOT EXISTS tool_receipts (
      id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, tool TEXT NOT NULL, tier INTEGER NOT NULL DEFAULT 1,
      verified INTEGER NOT NULL DEFAULT 0, basis TEXT NOT NULL DEFAULT 'provider-id', provider_id TEXT,
      thread_id TEXT, recipient TEXT, task_id TEXT, turn_number INTEGER, call_id TEXT, sent_text TEXT, detail TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    -- The engine's audit of file writes and commands: the proof check finds a worker's files here.
    CREATE TABLE IF NOT EXISTS audit_log (
      id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, action_type TEXT NOT NULL, target TEXT, result TEXT NOT NULL,
      detail TEXT, cost REAL, turn_number INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    -- PHASE-2 T8c2 item 4: "execute this occurrence once" is a CONSTRAINT, so a fixture
    -- without it would let the claim's own exactly-once test pass vacuously. Copied
    -- character for character from 135_work_spine.sql:70-71.
    CREATE UNIQUE INDEX IF NOT EXISTS ux_work_occurrence ON work(parent_id, sequence)
      WHERE kind='occurrence';
  `);
}

/** `datetime('now')`-form TEXT -> epoch ms, so a fixture can keep writing readable instants. */
export const ms = (text: string | number | null | undefined): number | null => {
  if (text == null) return null;
  if (typeof text === 'number') return text;
  return Date.parse(/[TZ]/.test(text) ? text : `${text}Z`);
};

export interface SeedTask {
  id: string;
  title?: string;
  status?: string;
  agentId?: string;
  createdBy?: string;
  projectId?: string | null;
  [col: string]: unknown;
}

const STATUS_TO_STATE: Record<string, string> = {
  on_deck: 'open', in_progress: 'claimed', complete: 'done',
  fallen: 'failed', active: 'open', cancelled: 'abandoned',
};

/** Seed one tracker task row. Extra keys are written as-is to their `work` column, so a test
 *  that needs `source_message_id` or `repeat_interval` just names it. */
export function seedTrackerTask(db: DatabaseType.Database, t: SeedTask): void {
  const {
    id, title = 'task', status = 'in_progress', agentId = 'a1', createdBy = agentId,
    projectId = null, ...rest
  } = t;
  const cols = ['id', 'kind', 'parent_id', 'agent_id', 'assignee_agent', 'requester', 'requester_id',
    'root_kind', 'root_id', 'state', 'intent', 'wakes', 'closes_thread', 'title',
    'opened_at', 'updated_at'];
  const vals: unknown[] = [id, 'task', projectId, agentId, agentId, 'agent', createdBy,
    'tracker', id, STATUS_TO_STATE[status] ?? status, 'tracker', 0, 0, title,
    1700000000000, 1700000000000];
  applyExtras(cols, vals, rest);
  db.prepare(`INSERT INTO work (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...vals);
}

/** A named column OVERRIDES the default rather than being appended twice — a duplicate
 *  column name in one INSERT is a silent-wrong-row bug, and it bit this fixture once. */
function applyExtras(cols: string[], vals: unknown[], rest: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(rest)) {
    const at = cols.indexOf(k);
    if (at >= 0) vals[at] = v ?? null;
    else { cols.push(k); vals.push(v ?? null); }
  }
}

/** Seed one tracker project row. */
export function seedTrackerProject(db: DatabaseType.Database, t: SeedTask): void {
  const { id, title = 'project', status = 'active', agentId = 'a1', createdBy = agentId, ...rest } = t;
  const cols = ['id', 'kind', 'agent_id', 'requester', 'requester_id', 'root_kind', 'root_id',
    'state', 'intent', 'wakes', 'closes_thread', 'title', 'level', 'phase_count',
    'current_phase', 'opened_at', 'updated_at'];
  const vals: unknown[] = [id, 'project', agentId, 'agent', createdBy, 'tracker', id,
    STATUS_TO_STATE[status] ?? status, 'tracker', 0, 0, title, 1, 1, 1,
    1700000000000, 1700000000000];
  const { projectId: _ignored, ...extras } = rest as Record<string, unknown>;
  void _ignored;
  applyExtras(cols, vals, extras);
  db.prepare(`INSERT INTO work (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...vals);
}
