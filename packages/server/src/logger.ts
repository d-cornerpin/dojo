import fs from 'node:fs';
import path from 'node:path';
import type { LogEntry } from '@dojo/shared';
import { homeDir } from './home.js';
import { rotateLogFile } from './log-rotation.js';

const LOG_DIR = path.join(homeDir(), '.dojo', 'logs');
const LOG_FILE = path.join(LOG_DIR, 'dojo.log');
const FLUSH_INTERVAL_MS = 500; // Flush buffer every 500ms
const MAX_BUFFER_SIZE = 50; // Flush if buffer exceeds this many entries

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

// Only broadcast warn/error to dashboard (not every info line)
let logBroadcastCallback: ((entry: LogEntry) => void) | null = null;

export function setLogBroadcast(callback: (entry: LogEntry) => void): void {
  logBroadcastCallback = callback;
}

// Set at boot, so this module never loads the config: blanks secrets in every string an entry carries.
let logScrub: ((text: string, agentId?: string) => string) | null = null;
let scrubbing = false;
export function setLogScrub(scrub: (text: string, agentId?: string) => string): void {
  logScrub = scrub;
}

// ── Buffered async writer ──

let writeBuffer: string[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let lastRotateCheck = 0;

/** Made on every flush: the folder can vanish under a running server (cleared by hand, or replaced by an import).
 *  Never throws: a folder that cannot be made shows as the write's own stderr line. */
function ensureLogDir(): void {
  try { fs.mkdirSync(LOG_DIR, { recursive: true }); } catch { /* the write below reports it */ }
}

function rotateIfNeeded(): void {
  // Only check rotation every 60 seconds
  const now = Date.now();
  if (now - lastRotateCheck < 60_000) return;
  lastRotateCheck = now;

  try {
    rotateLogFile(LOG_FILE, now);
  } catch {
    // Rotation is never worth losing a log line over.
  }
}

function scheduleFlush(): void {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushBuffer();
  }, FLUSH_INTERVAL_MS);
}

function flushBuffer(): void {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }

  if (writeBuffer.length === 0) return;

  const lines = writeBuffer.join('');
  writeBuffer = [];

  ensureLogDir();
  rotateIfNeeded();
  // Async, so the event loop is never blocked; stderr is the last resort (the logger never logs about itself).
  fs.appendFile(LOG_FILE, lines, 'utf-8', (err) => {
    if (err) process.stderr.write(`Logger write error: ${err.message}\n`);
  });
}

/** One entry as a JSON line, every string scrubbed of secrets, never throwing: a BigInt or a cycle retries
 *  through a replacer that prints them; past that only this logger's own fields are kept. */
function serializeEntry(entry: LogEntry, blank: typeof logScrub): string {
  const scrub = (v: unknown): unknown => (typeof v === 'string' && blank ? blank(v, entry.agentId) : v);
  try {
    return JSON.stringify(entry, (_key, value: unknown) => scrub(value));
  } catch {
    const seen = new WeakSet<object>();
    const replacer = (_key: string, value: unknown): unknown => {
      if (typeof value === 'bigint') return value.toString();
      if (value !== null && typeof value === 'object') {
        if (seen.has(value)) return '[Circular]';
        seen.add(value);
      }
      return scrub(value);
    };
    try {
      return JSON.stringify(entry, replacer);
    } catch {
      return JSON.stringify({
        timestamp: entry.timestamp,
        level: entry.level,
        component: entry.component,
        message: scrub(entry.message),
        meta: '[unserializable]',
      });
    }
  }
}

function writeEntry(entry: LogEntry): void {
  // The scrub may itself log (it reads the secrets file): that inner line is the loader's own, written as is.
  const outer = scrubbing;
  scrubbing = true;
  let line: string;
  try { line = serializeEntry(entry, outer ? null : logScrub); } finally { scrubbing = outer; }
  writeBuffer.push(line + '\n');

  // Broadcast only warn/error to dashboard (not info/debug, too noisy), as scrubbed as the line.
  if (logBroadcastCallback && (entry.level === 'warn' || entry.level === 'error')) {
    try {
      logBroadcastCallback(JSON.parse(line) as LogEntry);
    } catch {
      // Don't let broadcast failures affect logging
    }
  }

  // Flush immediately if buffer is large, otherwise schedule
  if (writeBuffer.length >= MAX_BUFFER_SIZE) {
    flushBuffer();
  } else {
    scheduleFlush();
  }
}

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>, agentId?: string): void;
  info(message: string, meta?: Record<string, unknown>, agentId?: string): void;
  warn(message: string, meta?: Record<string, unknown>, agentId?: string): void;
  error(message: string, meta?: Record<string, unknown>, agentId?: string): void;
}

export function createLogger(component: string): Logger {
  const log = (level: LogLevel, message: string, meta?: Record<string, unknown>, agentId?: string): void => {
    if (level === 'debug') return; // the log is written from info up

    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      component,
      message,
      ...(agentId ? { agentId } : {}),
      ...(meta ? { meta } : {}),
    };

    writeEntry(entry);
  };

  return {
    debug: (message, meta?, agentId?) => log('debug', message, meta, agentId),
    info: (message, meta?, agentId?) => log('info', message, meta, agentId),
    warn: (message, meta?, agentId?) => log('warn', message, meta, agentId),
    error: (message, meta?, agentId?) => log('error', message, meta, agentId),
  };
}

// Flush on process exit
process.on('exit', () => {
  if (writeBuffer.length > 0) {
    // Sync write only on shutdown
    ensureLogDir();
    fs.appendFileSync(LOG_FILE, writeBuffer.join(''), 'utf-8');
    writeBuffer = [];
  }
});

/** The log as it stands, oldest first: the one rotated backup
 *  (`log-rotation.ts` keeps exactly `dojo.log.1`), then the live file plus the lines this
 *  process has buffered but not yet written. Reads only; a missing file reads as empty. */
export function readLogFiles(): string[] {
  const read = (f: string): string => { try { return fs.readFileSync(f, 'utf-8'); } catch { return ''; } };
  return [read(`${LOG_FILE}.1`), read(LOG_FILE) + writeBuffer.join('')];
}

export function readLogEntries(options?: {
  limit?: number;
  level?: LogLevel;
  component?: string;
}): LogEntry[] {
  const limit = options?.limit ?? 100;
  const levelFilter = options?.level;
  const componentFilter = options?.component;

  try {
    const content = fs.readFileSync(LOG_FILE, 'utf-8');
    const lines = content.trim().split('\n').filter(Boolean);

    const entries: LogEntry[] = [];
    // Read from end for most recent first
    for (let i = lines.length - 1; i >= 0 && entries.length < limit; i--) {
      try {
        const entry = JSON.parse(lines[i]) as LogEntry;
        if (levelFilter && entry.level !== levelFilter) continue;
        if (componentFilter && entry.component !== componentFilter) continue;
        entries.push(entry);
      } catch {
        // Skip malformed lines
      }
    }

    return entries;
  } catch {
    return [];
  }
}
