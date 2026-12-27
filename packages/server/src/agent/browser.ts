import { callBrowser } from './browser/live.js';
export { closeLive as closeSession } from './browser/live.js';
export function openPageAddress(agentId: string) {
  return callBrowser(agentId)?.active?.page.url() ?? null;
}

export const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

// ── Rate Limiting ──

const actionTimestamps = new Map<string, number[]>();
const RATE_LIMIT = 30; // actions per minute
const RATE_WINDOW_MS = 60_000;

export function checkRateLimit(agentId: string): boolean {
  const now = Date.now();
  let timestamps = actionTimestamps.get(agentId);
  if (!timestamps) {
    timestamps = [];
    actionTimestamps.set(agentId, timestamps);
  }

  // Prune old timestamps
  while (timestamps.length > 0 && timestamps[0] < now - RATE_WINDOW_MS) {
    timestamps.shift();
  }

  if (timestamps.length >= RATE_LIMIT) {
    return false;
  }

  timestamps.push(now);
  return true;
}
