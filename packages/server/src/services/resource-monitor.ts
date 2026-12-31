// ════════════════════════════════════════
// Resource Monitor: Memory + Spawn Gating
// ════════════════════════════════════════

import os from 'node:os';
import { execFileSync, execSync } from 'node:child_process';
import { createLogger } from '../logger.js';
import { broadcast } from '../gateway/ws.js';
import { noteMemory, type MemoryState } from './memory-low-notice.js';

const logger = createLogger('resource-monitor');

let lastWarningTime = 0;
const WARNING_COOLDOWN_MS = 60000; // 1 minute between warnings

export interface ResourceInfo {
  memory: {
    total: number;  // MB
    used: number;   // MB
    free: number;   // MB
  };
  cpu: {
    loadAvg: number[];
  };
}

/** `vm_stat`, one figure per label, in MB. Throws when it cannot run. */
function readVmStat(): (label: string) => number {
  const vmstat = execSync('vm_stat', { encoding: 'utf-8', timeout: 3000 });
  const pageSize = Number(/page size of (\d+) bytes/.exec(vmstat)?.[1] ?? 16384);
  return (label) => Number(new RegExp(`${label}:\\s+(\\d+)`).exec(vmstat)?.[1] ?? 0) * pageSize / (1024 * 1024);
}

/**
 * Get memory info using macOS `vm_stat` which accounts for purgeable/cached memory.
 * os.freemem() only reports "free" pages, ignoring inactive/purgeable memory
 * that macOS can reclaim instantly, making it look like 99% used when it's really ~50%.
 */
function getMacMemoryMb(): { total: number; used: number; free: number } {
  const totalMb = Math.round(os.totalmem() / (1024 * 1024));
  try {
    const mb = readVmStat();
    // used = wired + active + compressed (close to Activity Monitor's "Memory Used")
    const usedMb = Math.round(mb('Pages wired down') + mb('Pages active') + mb('Pages occupied by compressor'));
    return { total: totalMb, used: usedMb, free: Math.max(0, totalMb - usedMb) };
  } catch {
    const freeMem = os.freemem();
    return {
      total: totalMb,
      used: Math.round((os.totalmem() - freeMem) / (1024 * 1024)),
      free: Math.round(freeMem / (1024 * 1024)),
    };
  }
}

export function getResourceInfo(): ResourceInfo {
  const memory = getMacMemoryMb();

  return {
    memory,
    cpu: {
      loadAvg: os.loadavg(),
    },
  };
}

const PRESSURE_KEY = 'kern.memorystatus_vm_pressure_level';
const LEVELS: Record<string, 'normal' | 'warning' | 'critical'> = { 1: 'normal', 2: 'warning', 4: 'critical' };

/** macOS's own pressure level; null when it cannot be read. */
function readPressure(): 'normal' | 'warning' | 'critical' | null {
  try {
    return LEVELS[execFileSync('/usr/sbin/sysctl', ['-n', PRESSURE_KEY],
      { encoding: 'utf-8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()] ?? null;
  } catch { return null; }
}

const SWAP_FAST_MB = 1000; // written to swap in one minute
const SWAP_QUIET_MS = 5 * 60_000;
const MINUTE_MS = 60_000;
const TICK_SLACK_MS = 5_000; // two 30 s ticks can fall just short of a minute

// The swap-out counter since macOS left normal: the newest reading a minute old comes first, then the later ones.
let swapReads: Array<{ at: number; mb: number }> = [];
let swapFastAt = -Infinity;

/** Has swap been written fast over the last minute, or was it within the last five? macOS writes it in bursts, so the
 *  counter's growth over the whole minute is judged, never one reading against the next. */
function swapWrittenFast(): boolean {
  const at = performance.now();
  try {
    const mb = readVmStat()('Swapouts');
    swapReads.push({ at, mb });
    const aMinuteOld = (r?: { at: number }): boolean => !!r && at - r.at >= MINUTE_MS - TICK_SLACK_MS;
    while (aMinuteOld(swapReads[1])) swapReads.shift();
    if (aMinuteOld(swapReads[0]) && (mb - swapReads[0].mb) / (at - swapReads[0].at) >= SWAP_FAST_MB / MINUTE_MS) swapFastAt = at;
  } catch { /* unread: the readings so far stand */ }
  return at - swapFastAt < SWAP_QUIET_MS;
}

/** The one answer to "is this Mac short of memory": critical by macOS's word, or its warning with swap written fast.
 *  Read when an agent is made and on every scheduler tick; the owner's notice follows each reading. */
export function checkMemory(): MemoryState {
  let state: MemoryState = readPressure();
  if (state === 'normal') { swapReads = []; swapFastAt = -Infinity; }
  else if (state !== null && swapWrittenFast() && state === 'warning') state = 'swapping';
  noteMemory(state);
  return state;
}

export function canSpawnAgent(): { allowed: boolean; reason?: string } {
  const state = checkMemory();
  if (state === 'swapping') return { allowed: false, reason: 'the Mac is short of memory and is writing it to disk' };

  if (state === 'critical') {
    const now = Date.now();
    if (now - lastWarningTime > WARNING_COOLDOWN_MS) {
      lastWarningTime = now;

      logger.warn('macOS reports critical memory pressure');

      broadcast({
        type: 'resource:warning',
        data: { type: 'memory' },
      });
    }

    return {
      allowed: false,
      reason: 'the Mac is critically short of memory',
    };
  }

  return { allowed: true };
}
