// The server's daily work, done at start and every 24 hours. Each job logs its own failure and calls no model.
import { removeAbandonedPartFiles } from '../gateway/routes/upload.js';
import { pruneKeptVersions } from '../agent/effects/kept-versions.js';
import { runDailyDatabaseUpkeep } from '../db/daily-upkeep.js';
import { refreshModelPrices } from './pricing-sync.js';

export function startDailyWork(): void {
  const run = (): void => {
    removeAbandonedPartFiles();
    pruneKeptVersions();
    void runDailyDatabaseUpkeep();
    refreshModelPrices();
  };
  run();
  setInterval(run, 24 * 60 * 60 * 1000);
}
