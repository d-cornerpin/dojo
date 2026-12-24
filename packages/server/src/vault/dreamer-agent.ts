// The Dreamer agent: its tools policy, its permissions, and the ensure that keeps its agent row running.

import { primaryReady } from '../agent/primary-ready.js';
import path from 'node:path';
import { getDb } from '../db/connection.js';
import { createLogger } from '../logger.js';
import {
  getPrimaryAgentId,
  getDreamerAgentId, getDreamerAgentName,
  isSetupCompleted,
} from '../config/platform.js';
import { homeDir } from '../home.js';
import { serviceAgentModelId } from '../agent/main-model-floor.js';
import { writeAgentStatus } from '../agent/agent-status.js';

const logger = createLogger('vault-dreaming');

// send_to_agent and list_agents are deliberately NOT here: memory curation must not spawn more agent work.
// The Dreamer reads/writes vault and contacts, is add-only for credentials, edits USER.md only for
// FUNDAMENTAL profile changes, and keeps its own tracker bookkeeping. SOUL.md is engine-protected
// (GLOBAL_FILE_WRITE_DENY).
export const DREAMER_TOOLS_POLICY = JSON.stringify({
  allow: [
    'vault_remember', 'vault_search', 'vault_forget', 'vault_update',
    'vault_discard_archives', 'lesson_record',
    'history_search', 'history_get',
    // Person-as-entity records: contact_remember upserts, so re-running each cycle refreshes the record,
    // not duplicates.
    'contact_remember', 'contact_search',
    // Service credentials: ADD + LIST only; reading, editing or removing one is the user's call.
    'credential_add', 'credential_list',
    'file_read', 'file_write',
    // tools_policy.allow is a NAME list (it filters the advertised surface), so it can only name tracker
    // verbs.
    'work_open', 'work_update', 'work_note',
    'get_current_time', 'load_tool_docs', 'complete_task',
  ],
  deny: ['credential_get', 'credential_update', 'credential_delete'],
});

function getDreamerPermissions(): string {
  const profilePath = path.join(homeDir(), '.dojo', 'prompts', 'USER.md');
  // USER.md only, for fundamental profile changes (new job, family status, a move); SOUL.md is
  // engine-protected.
  return JSON.stringify({
    file_read: [profilePath],
    file_write: [profilePath],
    exec_allow: [],
    exec_deny: ['*'],
    network_domains: 'none',
    can_spawn_agents: false,
    can_assign_permissions: false,
    system_control: [],
  });
}

export function ensureDreamerAgentRunning(): void {
  if (!isSetupCompleted()) {
    logger.info('Setup not completed, deferring Dreamer creation');
    return;
  }

  const db = getDb();
  const dreamerId = getDreamerAgentId();
  const dreamerName = getDreamerAgentName();
  const primaryId = getPrimaryAgentId();

  logger.info('Dreamer auto-spawn check triggered', { dreamerId, dreamerName });

  if (!primaryReady('Dreamer', primaryId, () => ensureDreamerAgentRunning())) return;

  const existing = db.prepare('SELECT id, status FROM agents WHERE id = ?').get(dreamerId) as
    | { id: string; status: string }
    | undefined;

  const dreamerPermissions = getDreamerPermissions();

  if (existing && existing.status !== 'terminated') {
    logger.info('Dreamer agent already running', { status: existing.status });
    // The Dreamer's `tools_policy` and `permissions` are not rewritten here: the channel invariant is held
    // at the doors by the grant, and only the create/reactivate paths below write the policy (they mint a
    // row rather than revert a live one).
    return;
  }

  const modelId = serviceAgentModelId('dreaming_model_id', primaryId);   // never a model under the floor

  if (existing) {
    // Identity columns here; the status through its one writer, both in one transaction.
    db.transaction(() => {
      db.prepare(`
        UPDATE agents SET
          name = ?,
          model_id = ?,
          agent_type = 'persistent',
          parent_agent = ?,
          spawn_depth = 1,
          max_runtime = NULL,
          timeout_at = NULL,
          permissions = ?,
          tools_policy = ?,
          config = '{"persist":true,"shareUserProfile":false}',
          updated_at = datetime('now')
        WHERE id = ?
      `).run(dreamerName, modelId, primaryId, dreamerPermissions, DREAMER_TOOLS_POLICY, dreamerId);
      writeAgentStatus(dreamerId, 'idle');
    })();
    logger.info('Dreamer agent reactivated', { dreamerId, dreamerName });
  } else {
    db.prepare(`
      INSERT OR IGNORE INTO agents (id, name, model_id, system_prompt_path, status, config, created_by,
                          parent_agent, spawn_depth, agent_type, classification, max_runtime, timeout_at,
                          permissions, tools_policy, task_id, created_at, updated_at)
      VALUES (?, ?, ?, NULL, 'idle', '{"persist":true,"shareUserProfile":false}', ?,
              ?, 1, 'persistent', 'sensei', NULL, NULL,
              ?, ?, NULL, datetime('now'), datetime('now'))
    `).run(dreamerId, dreamerName, modelId, primaryId, primaryId, dreamerPermissions, DREAMER_TOOLS_POLICY);

    logger.info('Dreamer agent created', { dreamerId, dreamerName });
  }
}
