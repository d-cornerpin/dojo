// `transcribe_audio` answers "may this agent read this file?" exactly once: in the gate layer,
// from the tool's declared `fs_read` effect. A helper limited to one folder transcribes a file
// inside it; a path with no grant, and a key file, are refused with PERMISSION_DENIED.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

vi.mock('../../../services/transcription.js', () => ({
  resolveAttachmentPath: vi.fn(),
  fetchAudioUrl: vi.fn(),
  transcribeAudio: vi.fn(),
}));

const MAIN = 'agent-main';
const HELPER = 'agent-helper';
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'transcribe-grant-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../../db/connection.js');
const migrations = await import('../../../db/migrations.js');
const platform = await import('../../../config/platform.js');
const { executeTool, toolWasBlocked, toolResultOf } = await import('../index.js');
const { transcribeAudio } = await import('../../../services/transcription.js');
const mocked = vi.mocked(transcribeAudio);

const projectsTalk = path.join(home, 'Projects', 'talk.mp3');
const privateMemo = path.join(home, 'Private', 'memo.mp3');
const sshKey = path.join(home, '.ssh', 'id_ed25519');
const deskMeeting = path.join(home, 'Desktop', 'meeting.m4a');

beforeAll(() => {
  migrations.runMigrations();
  const db = connection.getDb();
  const limited = JSON.stringify({ file_read: ['~/Projects/**'], file_write: ['~/Projects/**'], exec_allow: [], exec_deny: [], network_domains: 'none', max_processes: 1, can_spawn_agents: false, can_assign_permissions: false, system_control: [] });
  const add = db.prepare("INSERT INTO agents (id, name, status, config, classification, permissions, spawn_depth, created_by) VALUES (?, ?, 'idle', '{}', ?, ?, 1, 'agent-main')");
  add.run(MAIN, 'main', 'sensei', null);
  add.run(HELPER, 'helper', 'apprentice', limited);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(MAIN);
  platform.clearPlatformConfigCache();
  mocked.mockResolvedValue({
    ok: true, text: 'hello', apiModelId: 'm', providerId: 'p',
    costMode: 'local', durationSeconds: 1, latencyMs: 1,
  });
  for (const f of [projectsTalk, privateMemo, sshKey, deskMeeting]) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, Buffer.from('FAKE-AUDIO-BYTES'));
  }
});

afterAll(() => {
  connection.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

const call = (agentId: string, args: Record<string, unknown>) =>
  executeTool(agentId, { id: `call-${agentId}-${args.path}`, name: 'transcribe_audio', arguments: args });

describe('transcribe_audio reads what the file grant allows', () => {
  it('a helper transcribes a file inside its granted folder', async () => {
    const outcome = await call(HELPER, { path: '~/Projects/talk.mp3' });
    expect(toolWasBlocked(outcome)).toBe(false);
    expect(toolResultOf(outcome).content).toContain('hello');
  });

  it('a helper naming a path outside its grants is blocked', async () => {
    expect(toolWasBlocked(await call(HELPER, { path: '~/Private/memo.mp3' }))).toBe(true);
  });

  it('the main agent naming a key file is blocked, and told why', async () => {
    const outcome = await call(MAIN, { path: '~/.ssh/id_ed25519' });
    expect(toolWasBlocked(outcome)).toBe(true);
    expect(toolResultOf(outcome).content).toMatch(/sensitive-files block list/);
  });

  it('the main agent transcribes an audio file anywhere on the Mac', async () => {
    const outcome = await call(MAIN, { path: '~/Desktop/meeting.m4a' });
    expect(toolWasBlocked(outcome)).toBe(false);
    expect(toolResultOf(outcome).content).toContain('hello');
  });
});
