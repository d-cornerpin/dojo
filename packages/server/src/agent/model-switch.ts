// Switching models must stay reversible, so this function never rewrites the DB.
// Flattening of old-model tool ids for cross-provider compatibility happens in memory
// at API-call time, when the context is assembled; the DB stays the truth.

import { createLogger } from '../logger.js';
import { clearOn, ownModel } from '../memory/writer.js';
import { getDb } from '../db/connection.js';
import { getConfigValue, setConfigValue } from '../config/config-value.js';
import { getHealerAgentId, getDreamerAgentId, getPMAgentId, getTrainerAgentId } from '../config/platform.js';
import { MAIN_MODEL_SETTING_KEYS } from './main-model-floor.js';

const logger = createLogger('model-switch');

/** Non-destructive: logs, returns the old shape so call sites stay accurate.
 *  Rewrites and deletes no existing rows, so a switch stays reversible: switching back restores the tool history. */
export function sanitizeMessagesOnModelChange(agentId: string): { collapsed: number } {
  logger.info('Model change recorded (sanitization deferred to assembly time)', { agentId }, agentId);
  clearOn({ kind: 'own-model-changed', agentId });   // every model-change door calls this
  return { collapsed: 0 };
}

/** The service agent whose main model a setting key picks; null for any other key. */
export function modelKeyAgentId(key: string): string | null {
  switch (key) {
    case 'healer_model_id': return getHealerAgentId();
    case 'dreaming_model_id': return getDreamerAgentId();
    case 'pm_agent_model': return getPMAgentId();
    case 'trainer_agent_model': return getTrainerAgentId();
    default: return null;
  }
}

/** The model a service agent's settings name: the one it runs on, or before it is made the stored pick. */
export const roleModelId = (key: string): string | null => ownModel(modelKeyAgentId(key) ?? '') ?? getConfigValue(key);

/** Every door writes an agent's model here, after `refuseAgentModel` passed it: the row, the role's setting key,
 *  and another look at a turn parked for lack of a fitting model. The same model is no change. */
export async function setAgentModel(agentId: string, modelId: string): Promise<void> {
  const db = getDb();
  const row = db.prepare('SELECT model_id FROM agents WHERE id = ?').get(agentId) as { model_id: string | null } | undefined;
  if (!row || row.model_id === modelId) return;
  db.prepare("UPDATE agents SET model_id = ?, updated_at = datetime('now') WHERE id = ?").run(modelId, agentId);
  const roleKey = MAIN_MODEL_SETTING_KEYS.find((k) => modelKeyAgentId(k) === agentId);
  if (roleKey) {
    setConfigValue(roleKey, modelId);
  }
  sanitizeMessagesOnModelChange(agentId);
  await (await import('./v2/honest-stop-lock.js')).noteModelsChanged(agentId);
}
