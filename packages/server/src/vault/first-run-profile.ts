// First-run profile bootstrap: the one profile pass the setup wizard starts, apart from the nightly cycle.

import fs from 'node:fs';
import path from 'node:path';
import { createLogger } from '../logger.js';
import { getPrimaryAgentId } from '../config/platform.js';
import { spawnAgent, jobBrief } from '../agent/spawner.js';
import { redriveWithoutReply } from '../agent/agent-notice.js';
import { homeDir } from '../home.js';
import { roleModelId } from '../agent/model-switch.js';

const logger = createLogger('vault-dreaming');

// After the setup wizard, a Dreamer processes the user's "About You" profile (USER.md): long-term facts go
// to the vault, and the profile is trimmed to what is needed every turn.
export async function runFirstRunProfileBootstrap(): Promise<{ dreamerId: string | null }> {
  const modelId = roleModelId('dreaming_model_id');
  if (!modelId) {
    logger.warn('No model available for first-run profile bootstrap');
    return { dreamerId: null };
  }

  const primaryId = getPrimaryAgentId();
  if (!primaryId) {
    logger.warn('No primary agent found for first-run profile bootstrap');
    return { dreamerId: null };
  }

  const profilePath = path.join(homeDir(), '.dojo', 'prompts', 'USER.md');

  let profileContent = '';
  try { profileContent = fs.readFileSync(profilePath, 'utf-8'); } catch { /* ok */ }

  if (profileContent.trim().length < 50) {
    logger.info('USER.md too short, skipping first-run profile bootstrap');
    return { dreamerId: null };
  }

  logger.info('Spawning first-run Dreamer to bootstrap profile into vault');

  const systemPrompt = `You are processing the dojo owner's profile to optimize token usage. You have one job: split the profile into two parts.

PART 1 (stays in USER.md): Anything the agent needs to know on EVERY turn to behave correctly. This means:
- The owner's name and where they live and their timezone
- How they want to be communicated with
- How they want work done
- What to never do
- Scheduling constraints that affect the agent's behavior
- Work style rules

PART 2 (goes to the vault via vault_remember): Everything else. Biographical details, family members, business descriptions, vehicles, pets, hobbies, interests, food and music preferences, political views, etc. These are facts the agent only needs when the topic comes up.

Instructions:
1. Read the entire profile
2. For each piece of information, decide: does the agent need this to behave correctly on every turn regardless of topic? If yes, it stays. If no, it goes to the vault.
3. Call vault_remember for each fact being moved to the vault. Use the correct type (fact, relationship, preference). Set permanent: true for things that are definitionally stable (names, family, businesses, locations, birth dates).
4. Write the trimmed USER.md to "${profilePath}" using file_write. It should contain ONLY the behavioral and operational content. Do not summarize or reword the behavioral content. Keep the owner's original phrasing.
5. Call complete_task when done.`;
  const initialMessage = `Here is the owner's profile. Extract reference facts into the vault, then rewrite the file with those facts removed. Keep all behavioral and operational instructions.

--- USER PROFILE (${profilePath}) ---
${profileContent}
--- END USER PROFILE ---

Use vault_remember for each fact extracted, then file_write to save the trimmed USER.md. Do NOT touch SOUL.md. When both are done, call complete_task with status="complete" and a summary.`;

  try {
    const result = await spawnAgent({
      parentId: primaryId,
      name: 'Dreamer',
      systemPrompt,
      modelId,
      classification: 'ronin',
      timeout: 3600,
      persist: false,
      toolsPolicy: {
        allow: [
          'vault_remember',
          'vault_search',
          'file_read',
          'file_write',
          'get_current_time',
          'complete_task',
        ],
        deny: [],
      },
      permissions: {
        file_read: [profilePath],
        file_write: [profilePath],
        exec_allow: [],
        exec_deny: ['*'],
        network_domains: 'none',
        can_spawn_agents: false,
        can_assign_permissions: false,
        system_control: [],
      },
    });
    // A ronin made by the engine is given its job as a re-drive, which the one clock serves.
    await redriveWithoutReply({
      toAgentId: result.agentId, fromAgentId: null, content: jobBrief({ systemPrompt, initialMessage }), taskId: null,
    });

    logger.info('First-run Dreamer spawned for profile bootstrap', { dreamerId: result.agentId });
    return { dreamerId: result.agentId };
  } catch (err) {
    logger.error('Failed to spawn first-run Dreamer', {
      error: err instanceof Error ? err.message : String(err),
    });
    return { dreamerId: null };
  }
}
