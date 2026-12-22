// What starts once setup is complete, in the boot's order: the boot runs it for a set-up box, setup's finish runs it once.
import { createLogger } from '../logger.js';

const logger = createLogger('after-setup');

const STARTS: Array<[string, () => Promise<void>]> = [
  ['project manager', async () => { (await import('../tracker/pm-agent.js')).ensurePMAgentRunning(); }],
  ['scheduler clock', async () => { (await import('../scheduler/clock.js')).startScheduler(); }],
  ['Trainer agent', async () => { (await import('../techniques/trainer-agent.js')).ensureTrainerAgentRunning(); }],
  ['Healer agent', async () => { (await import('../healer/healer-agent.js')).ensureHealerAgentRunning(); }],
  ['Healer cycle', async () => { (await import('../healer/healer-agent.js')).scheduleHealingCycle(); }],
  ['router keep-warm', async () => { (await import('../router/semantic.js')).startEmbedderWarmer(); }],
  ['Dreamer agent', async () => { (await import('../vault/dreamer-agent.js')).ensureDreamerAgentRunning(); }],
];

export async function startAfterSetup(): Promise<void> {
  for (const [name, start] of STARTS) {
    try { await start(); logger.info(`${name} started`); }
    catch (err) { logger.error(`Failed to start the ${name}`, { error: err instanceof Error ? err.message : String(err) }); }
  }
}
