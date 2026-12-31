// The other world of a turn through `runV2Turn` (beside scripted-turn's): the real migration chain, with every
// neighbour of the loop a spy the test reads or answers. Each file mocks the modules it needs itself:
//
//   vi.mock('../../model.js', async (orig) => (await import('./helpers/spied-turn.js')).modelMock(await orig()));
//
// Vitest gives each test file its own copy of this module, so no spy is shared between files.
import Database from 'better-sqlite3';
import { vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { classifyToolResult } from '../../../tool-outcome.js';

export const mockDb = { current: null as Database.Database | null };
/** What the agent's tools weigh in the context window; a test that needs a window starved by them raises it. */
export const toolPayload = { tokens: 2_000 };
export const broadcastSpy = vi.fn();
export const callModelSpy = vi.fn();
export const executeToolSpy = vi.fn();
// A promise, as the real one: the owed clock can wake an agent from a timer while a slow test is still running.
export const handleMessageSpy = vi.fn(async (..._args: unknown[]): Promise<void> => {});
export const onAgentInjuredSpy = vi.fn();
export const isContextOverflowErrorMock = vi.fn<(s: string) => boolean>(() => false);
export const recoverDreamerFromContextOverflowSpy = vi.fn(async () => false);
export const removeCapabilitySpy = vi.fn();
export const recordErrorMock = vi.fn(() => false);
export const drainPendingAttachmentsSpy = vi.fn((): import('../../../pending-attachments.js').PendingAttachment[] => []);
export const injectAttachmentsSpy = vi.fn(async () => undefined);
export const enforceModelCapabilitiesSpy = vi.fn(() => undefined);
export const recordCostSpy = vi.fn();
export const queueEmbeddingSpy = vi.fn();
export const sendIMessageSpy = vi.fn();
export const sendAlertSpy = vi.fn();
export const checkAndCompactSpy = vi.fn(() => Promise.resolve({ leafCreated: 0, tokensReclaimed: 0 }));
export const estimateAssembledTokensMock = vi.fn(() => ({
  total: 1000, summaryTokens: 0, freshTailTokens: 1000, briefTokens: 0, freshTailCount: 1, summaryCount: 0,
}));
/** Returns a fresh array per call, like the real assembler: nothing an engine injection pushed survives a round. */
export const assembleContextMock = vi.fn(async () => ({
  systemPrompt: '<system prompt>',
  messages: [{ role: 'user', content: 'hello' }] as Array<Record<string, unknown>>,
}));
export const scoreQueryMock = vi.fn(() => ({ tier: 'standard', scores: [], rawScore: 0, confidence: 0.5, latencyMs: 0 }));
export const selectModelMock = vi.fn();
export const loggerWarnSpy = vi.fn();
export const loggerErrorSpy = vi.fn();
export const stampTasksSpy = vi.fn();
export const terminalDeliveryForTurnSpy = vi.fn();
export const pauseDriveWorkWaitingOnOwnerSpy = vi.fn();
export const enqueueSteerSpy = vi.fn();
/** The real `callModel`, for a test whose provider answers through it; set by `modelMock`. */
export const realModel = { callModel: null as null | ((...a: unknown[]) => Promise<unknown>) };

let migratedImage: Buffer | null = null;
/** A fresh migrated database, made the current one; `migrate` is the real chain, run once per file. */
export function migratedDb(migrate: () => void): Database.Database {
  if (migratedImage === null) {
    const seed = new Database(':memory:');
    mockDb.current = seed;
    migrate();
    migratedImage = seed.serialize();
    seed.close();
  }
  const db = new Database(migratedImage);
  db.pragma('foreign_keys = ON');
  mockDb.current = db;
  return db;
}

export const connectionMock = () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  closeDb: vi.fn(),
  // The pre-migration backup is written beside this path: never into the repo.
  getDbPath: () => path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'dojo-spied-turn', 'dojo.db'),
});

/** The socket with its real broadcast behind the spy: a dashboard delivery is recorded as in production. */
export const recordingSocketMock = <T extends { broadcast: (event: never) => void }>(actual: T) => ({
  ...actual,
  broadcast: (event: unknown) => { broadcastSpy(event); actual.broadcast(event as never); },
});
/** The socket that records no delivery. */
export const deafSocketMock = () => ({ broadcast: (event: unknown) => broadcastSpy(event) });

/** The model is the spy. `window` fixes every model's window; without it the real one is read. */
export const modelMock = <T extends { callModel: unknown }>(actual: T, window?: number) => {
  realModel.callModel = actual.callModel as (...a: unknown[]) => Promise<unknown>;
  return {
    ...actual,
    callModel: (...args: unknown[]) => callModelSpy(...args),
    ...(window ? { getContextWindow: () => window } : {}),
  };
};

/** The spy answers bare tool results; the real classifier wraps them. */
export const toolsMock = <T extends object>(actual: T) => ({
  ...actual,
  executeTool: async (...args: unknown[]) => classifyToolResult(await executeToolSpy(...args)),
});

/** The real spend reader, so the budget wall is real; only the cost writer is spied. */
export const budgetedTrackerMock = <T extends object>(actual: T) => ({
  ...actual, recordCost: (...args: unknown[]) => recordCostSpy(...args),
});
/** No spend reader at all: only the cost writer, spied. */
export const unbudgetedTrackerMock = () => ({ recordCost: (...args: unknown[]) => recordCostSpy(...args) });

export const visionGateMock = () => ({ enforceModelCapabilities: (...args: unknown[]) => enforceModelCapabilitiesSpy(...(args as [])) });
export const runtimeMock = () => ({
  getAgentRuntime: () => ({ handleMessage: (...args: unknown[]) => handleMessageSpy(...args), getAgentUptime: () => 0 }),
});
export const pendingAttachmentsMock = () => ({
  drainPendingAttachments: () => drainPendingAttachmentsSpy(),
  drainPendingAttachmentsWithCaptions: () => ({ turnNumber: null, attachments: [], captions: [] }),
  drainAbandonedAttachments: () => [],
  queuePendingAttachments: vi.fn(),
  queueScreenChip: vi.fn(),
  queueCanvasDoc: vi.fn(),
  settleSent: vi.fn(),
});
export const embeddingsMock = () => ({ queueEmbedding: (...args: unknown[]) => queueEmbeddingSpy(...args) });
/** No sender is waiting and no address is safe-listed; tags pass through unchanged. */
export const imessageMock = () => ({
  isAwaitingIMResponse: () => false,
  clearIMResponseFlag: vi.fn(),
  sendIMessage: (...args: unknown[]) => sendIMessageSpy(...args),
  getPendingIMSenderRaw: () => null,
  parseSafeSenders: () => [],
  stripSystemTags: (s: string) => s,
  sendIMessageWithAttachment: vi.fn(),
  addressesMatch: (a: string, b: string) => a === b,
  getInboundSenderFor: () => null,
  sendAlert: (...args: unknown[]) => sendAlertSpy(...args),
  getSafeSenders: () => [],
  findSafeSenderByAddress: () => ({ is_primary: 1 }),
});
export const compactionMock = <T extends object>(actual: T) => ({
  ...actual,
  checkAndCompact: (...args: unknown[]) => checkAndCompactSpy(...(args as [])),
  estimateAssembledTokens: (...args: unknown[]) => estimateAssembledTokensMock(...(args as [])),
});
export const assemblerMock = () => ({ assembleContext: (...args: unknown[]) => assembleContextMock(...(args as [])) });
/** The whole export surface (no spread of the real one): primary='primary', the helper roles as named. */
export const platformMock = () => ({
  clearPlatformConfigCache: vi.fn(),
  getOwnerName: () => 'TestUser',
  getPrimaryAgentId: () => 'primary',
  getPrimaryAgentName: () => 'Primary',
  getPMAgentId: () => 'pm',
  getPMAgentName: () => 'PM',
  getTrainerAgentId: () => 'trainer',
  getTrainerAgentName: () => 'Trainer',
  isSetupCompleted: () => true,
  setPlatformConfig: vi.fn(),
  isPrimaryAgent: (id: string) => id === 'primary',
  isPMAgent: (id: string) => id === 'pm',
  isTrainerAgent: (id: string) => id === 'trainer',
  getHealerAgentId: () => 'healer',
  getHealerAgentName: () => 'Healer',
  isHealerAgent: (id: string) => id === 'healer',
  getDreamerAgentId: () => 'dreamer',
  getDreamerAgentName: () => 'Dreamer',
  isDreamerAgent: (id: string) => id === 'dreamer',
  getHouseholdAgentIds: () => [],
  isSystemServiceAgent: () => false,
  getSystemServiceAgentIds: () => [],
  getDashboardHiddenAgentIds: () => new Set<string>(),
  isDashboardHiddenAgent: () => false,
});
export const spawnerMock = () => ({ checkTimeouts: vi.fn() });
/** The production error type and words; only the error counter is the spy. */
export const errorsMock = <T extends object>(actual: T) => ({
  ...actual,
  recordError: (...args: unknown[]) => recordErrorMock(...(args as [])),
  clearErrors: vi.fn(),
});
export const injuryMock = () => ({
  onAgentInjured: (...args: unknown[]) => onAgentInjuredSpy(...args),
  onAgentRecovered: vi.fn(),
  rehydrateInjuredAgents: vi.fn(),
});
export const maintenanceMock = () => ({
  isContextOverflowError: (s: string) => isContextOverflowErrorMock(s),
  recoverDreamerFromContextOverflow: (...args: unknown[]) => recoverDreamerFromContextOverflowSpy(...(args as [])),
});
export const capabilitiesMock = () => ({
  removeCapability: (...args: unknown[]) => removeCapabilitySpy(...args),
  getModelCapabilities: () => ['tools'],
  lacksCapability: (_model: string, cap: string) => cap !== 'tools',
  usableCapabilities: () => ['tools'],
});
export const presenceMock = () => ({ getPresence: () => 'present', isImessageConfigured: () => false, setPresence: vi.fn() });

/** The real router selector with only the tier decision scripted, and the tools' weight from `toolPayload`. */
export const decideMock = () => ({
  decideTier: async () => ({ tier: 'light', method: 'semantic', confidence: 0.9, scores: [], rawScore: 0, latencyMs: 1, headVersion: null, queryPreview: '' }),
});
export const toolDocsMock = <T extends object>(actual: T) => ({ ...actual, measureAgentToolPayloadTokens: async () => toolPayload.tokens });
/** The router wholly scripted. */
export const scorerMock = () => ({ scoreQuery: (...args: unknown[]) => scoreQueryMock(...(args as [])) });
export const selectorMock = () => ({
  selectModel: (...args: unknown[]) => selectModelMock(...args),
  logRouterDecision: vi.fn(),
  getSystemModel: () => null,
});

export const loggerMock = () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: (...args: unknown[]) => loggerWarnSpy(...args),
    error: (...args: unknown[]) => loggerErrorSpy(...args),
  }),
  setLogBroadcast: vi.fn(),
  readLogEntries: () => [],
});

// Pass-throughs: the real function still runs, the spy sees what the turn handed it.
export const taskStampsMock = <T extends { stampTasksAtTurnFinalize: (input: never) => unknown }>(actual: T) => ({
  ...actual,
  stampTasksAtTurnFinalize: (input: never) => { stampTasksSpy(input); return actual.stampTasksAtTurnFinalize(input); },
});
export const answeredEdgeMock = <T extends {
  terminalDeliveryForTurn: (...a: never[]) => unknown; pauseDriveWorkWaitingOnOwner: (...a: never[]) => unknown;
}>(actual: T) => ({
  ...actual,
  terminalDeliveryForTurn: (...args: never[]) => { terminalDeliveryForTurnSpy(...args); return actual.terminalDeliveryForTurn(...args); },
  pauseDriveWorkWaitingOnOwner: (...args: never[]) => { pauseDriveWorkWaitingOnOwnerSpy(...args); return actual.pauseDriveWorkWaitingOnOwner(...args); },
});
export const steerQueueMock = <T extends { enqueueSteer: (...a: never[]) => unknown }>(actual: T) => ({
  ...actual,
  enqueueSteer: (...args: never[]) => { enqueueSteerSpy(...args); return actual.enqueueSteer(...args); },
});
