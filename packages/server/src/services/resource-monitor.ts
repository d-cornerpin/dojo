// ════════════════════════════════════════
// Resource Monitor: Memory + Spawn Gating
// ════════════════════════════════════════

import os from 'node:os';
import { execFileSync, execSync } from 'node:child_process';
import { createLogger } from '../logger.js';
import { broadcast } from '../gateway/ws.js';
import { noteCriticalMemory } from './memory-low-notice.js';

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

/**
 * Get memory info using macOS `vm_stat` which accounts for purgeable/cached memory.
 * os.freemem() only reports "free" pages, ignoring inactive/purgeable memory
 * that macOS can reclaim instantly, making it look like 99% used when it's really ~50%.
 */
function getMacMemoryMb(): { total: number; used: number; free: number } {
  const totalMb = Math.round(os.totalmem() / (1024 * 1024));
  try {
    const vmstat = execSync('vm_stat', { encoding: 'utf-8', timeout: 3000 });
    const pageSizeMatch = vmstat.match(/page size of (\d+) bytes/);
    const pageSize = pageSizeMatch ? parseInt(pageSizeMatch[1], 10) : 16384;

    const parsePage = (label: string): number => {
      const match = vmstat.match(new RegExp(`${label}:\\s+(\\d+)`));
      return match ? parseInt(match[1], 10) : 0;
    };

    // used = wired + active + compressed (close to Activity Monitor's "Memory Used")
    const wired = parsePage('Pages wired down');
    const active = parsePage('Pages active');
    const compressed = parsePage('Pages occupied by compressor');

    const usedPages = wired + active + compressed;
    const usedMb = Math.round((usedPages * pageSize) / (1024 * 1024));
    const freeMb = Math.max(0, totalMb - usedMb);

    return { total: totalMb, used: usedMb, free: freeMb };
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

/** Is the Mac short of memory, by macOS's own answer: 1 normal, 2 warning, 4 critical; null when it cannot be read. */
export function memoryPressure(): 1 | 2 | 4 | null {
  try {
    const level = Number(execFileSync('/usr/sbin/sysctl', ['-n', PRESSURE_KEY],
      { encoding: 'utf-8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }));
    return level === 1 || level === 2 || level === 4 ? level : null;
  } catch { return null; }
}

export function canSpawnAgent(): { allowed: boolean; reason?: string } {
  const level = memoryPressure();
  noteCriticalMemory(level);

  if (level === 4) {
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
