// Proves a compaction outage that continues logs its defect at error level once, then at debug level.

import { describe, it, expect, beforeEach, vi } from 'vitest';

interface LogLine { level: string; message: string }
const logLines: LogLine[] = [];
vi.mock('../../logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../logger.js')>();
  const at = (level: string) => (message: string): void => { logLines.push({ level, message }); };
  return {
    ...actual,
    createLogger: () => ({ debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') }),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

import { reportCompactionDefect, noteCompactionRecovered, __resetCompactionFailuresForTests } from '../compaction-defect.js';

const AGENT = 'agent-outage';
const fail = (): void => {
  reportCompactionDefect(AGENT, 'summary_writer_unavailable', undefined, { leafCreated: 0, tokensReclaimed: 0 });
};
const defectLevels = (): string[] => logLines.filter(l => l.message.startsWith('COMPACTION_DEFECT')).map(l => l.level);

beforeEach(() => { logLines.length = 0; __resetCompactionFailuresForTests(); });

describe('a compaction outage that continues', () => {
  it('logs an error on its first pass and debug lines on the passes after', () => {
    fail(); fail(); fail();
    expect(defectLevels()).toEqual(['error', 'debug', 'debug']);
  });

  it('is a new outage once the agent has recovered', () => {
    fail(); fail();
    noteCompactionRecovered(AGENT, 100);
    fail();
    expect(defectLevels()).toEqual(['error', 'debug', 'error']);
  });
});
