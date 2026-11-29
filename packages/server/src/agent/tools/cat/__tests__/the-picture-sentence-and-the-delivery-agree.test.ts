// The picture tool tells the agent the picture is texted to the person who asked exactly when the delivery will
// text it: both read the request the turn serves, not the turn's address.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
const hoisted = vi.hoisted(() => ({ bag: undefined as unknown }));
vi.mock('../../../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../../../logger.js', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('../../util.js', async (orig) => ({ ...(await orig()), auditLog: vi.fn() }));
vi.mock('../../../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../agent-status.js', () => ({ writeAgentStatus: vi.fn() }));
vi.mock('../../../../costs/spend.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), exceededBudget: () => null }));
vi.mock('../../../../services/generation-jobs.js', () => ({
  createGenerationJob: () => 'job-1', setRunning: () => true, setSucceeded: vi.fn(), setFailed: vi.fn(), setCancelled: vi.fn(), enqueueAudioOrMusicJob: vi.fn(),
}));
vi.mock('../../../../services/image-generation.js', () => ({ generateImage: () => new Promise(() => {}) }));
vi.mock('../../../../services/image-gen-model.js', () => ({ getEffectiveImageGenModel: () => ({ modelId: 'fake-image-model', providerId: 'fake-provider' }) }));
vi.mock('../../../../services/presence.js', () => ({ getPresence: () => 'present' }));
vi.mock('../../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../../agent-notice.js', () => ({ postAgentNotice: vi.fn() }));
vi.mock('../../../turn-context.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), turnContext: () => hoisted.bag }));

import { runMigrations } from '../../../../db/migrations.js';
import { insertMessage } from '../../../../memory/message-store.js';
import { iMessageAddressOf } from '../../../../services/media-delivery.js';
import { mediaHandlers } from '../media.js';

const PERSON = '+16065550101';
/** The picture tool's words for a turn serving `request`, with the turn's own address on iMessage. */
async function toolSays(request: string): Promise<string> {
  hoisted.bag = { root: { kind: 'ask', id: request, sourceMessageId: request }, conversationId: null,
    address: { kind: 'person', inboundChannel: 'imessage', senderId: PERSON, isOwner: false } };
  return (await mediaHandlers.image_create({ agentId: 'a1', name: 'image_create', args: { description: 'a cat' }, callId: 'c', toolCall: {} as never })).content;
}
const asked = (id: string, channel: string): void => insertMessage({ id, agentId: 'a1', role: 'user', content: 'Draw me a cat', channel, senderId: PERSON,
  inboundMeta: JSON.stringify({ channel, sender: PERSON }) });

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, classification) VALUES ('a1', 'a1', 'idle', 'standard')").run();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the picture sentence and the delivery agree', () => {
  it('a request by iMessage: the tool says it is texted, and the delivery has the address', async () => {
    asked('m-text', 'imessage');
    expect(await toolSays('m-text')).toContain('text it to the person who asked over iMessage');
    expect(iMessageAddressOf('a1', 'm-text')).toMatchObject({ channel: 'imessage', to: PERSON });
  });

  it('a request on the dashboard: neither says iMessage, whatever the turn address', async () => {
    asked('m-dash', 'dashboard');
    expect(await toolSays('m-dash')).not.toContain('over iMessage');
    expect(iMessageAddressOf('a1', 'm-dash')).toBeNull();
  });
});
