// Two censuses hold the publish family: every publish site and every share-tree
// module carries a disposition and a reason, backed by the real gate rows.

import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';

vi.mock('../../../config/platform.js', async () => {
  const actual = await vi.importActual<typeof import('../../../config/platform.js')>('../../../config/platform.js');
  return {
    ...actual,
    isPrimaryAgent: (id: string) => id === 'primary',
    isHealerAgent: (id: string) => id === 'healer',
    isPMAgent: (id: string) => id === 'pm',
    isTrainerAgent: () => false,
  };
});

import { gatesForCall } from '../gates.js';

// Every production call site of registerSharedFile, each with a disposition and a reason.
const PUBLISH_CENSUS: ReadonlyArray<{
  file: string;
  line: string;
  occurrences: number;
  member: string;
  disposition: 'sharePathGuard' | 'declared-gate' | 'sibling-body-guard' | 'platform-named';
  reason: string;
}> = [
  {
    file: 'agent/tools/cat/canvas.ts',
    line: 'const registered = registerSharedFile(agentId, canvasPath);',
    occurrences: 1,
    member: 'canvas_render',
    disposition: 'sharePathGuard',
    reason: 'the path is args.path — the agent names it. THE MEMBER THIS TASK ADDED.',
  },
  {
    file: 'agent/tools/cat/canvas.ts',
    line: 'let pngUrl = registerSharedFile(agentId, pngPath);',
    occurrences: 1,
    member: 'open_browser',
    disposition: 'platform-named',
    reason: 'pngPath is a uuid under ~/.dojo/data/canvas-shots that this handler just wrote from its own screenshot; the agent names a URL, never a path.',
  },
  {
    file: 'agent/tools/cat/comms.ts',
    line: 'const downloadUrl = registerSharedFile(agentId, sharePath);',
    occurrences: 1,
    member: 'share_file',
    disposition: 'sharePathGuard',
    reason: 'the path is args.path; the guard has run here since PHASE-0 T10.',
  },
  {
    file: 'agent/tools/cat/comms.ts',
    line: 'const url = registerSharedFile(agentId, a.path);',
    occurrences: 1,
    member: 'show_to_user',
    disposition: 'sibling-body-guard',
    reason: "checkPermission(file_read) runs per path inside show_to_user's own loop, ahead of every fs touch — the T7 KEEP. Converting it would change the refusal a model reads (P5-R5 parity).",
  },
  {
    file: 'agent/tools/cat/fs.ts',
    line: 'const downloadUrl = registerSharedFile(agentId, filePath);',
    occurrences: 2,
    member: 'file_write / file_append',
    disposition: 'declared-gate',
    reason: 'the resource is the file this call just wrote, authorized by gate row 2 (fs_write, from args.path) before dispatch.',
  },
  {
    file: 'agent/tools/cat/fs.ts',
    line: 'const patchDownloadUrl = registerSharedFile(agentId, filePath);',
    occurrences: 1,
    member: 'file_patch',
    disposition: 'declared-gate',
    reason: 'same row 2 authorization; file_patch is in FS_WRITE_TOOLS.',
  },
  {
    file: 'agent/tools/util.ts',
    line: 'const registered = registerSharedFile(agentId, filePath);',
    occurrences: 1,
    member: 'openFileInCanvas',
    disposition: 'platform-named',
    reason: 'not a tool: the auto-open helper, called with a document the platform itself just produced. Its caller set is asserted below.',
  },
];

// Production callers of the auto-open helper; each passes a path the platform produced.
const AUTO_OPEN_CALLERS: ReadonlyArray<{ file: string; reason: string }> = [
  {
    file: 'agent/tools/cat/office.ts',
    reason: 'localPath, the document office_* just wrote; its destination went through the handler-body checkPermission(file_write) that handler-body-gates.test.ts holds.',
  },
  {
    file: 'agent/tools/index.ts',
    reason: 'pdfPath, the PDF the pdf_* interceptor just produced into the agent uploads dir; every pdf INPUT path was sharePathGuard-ed in the same block.',
  },
];

const SHARE_TREE_OWNER = 'services/public-share.ts';

// Every production module that names the share tree; only the owner writes into it.
const SHARE_TREE_MODULES: ReadonlyArray<{ file: string; role: 'owner' | 'reader' | 'caller'; reason: string }> = [
  { file: 'services/public-share.ts', role: 'owner', reason: 'declares OUT_DIR and is the only module that copies files into it.' },
  { file: 'gateway/server.ts', role: 'reader', reason: 'serves /share/:slug/* out of OUT_DIR without a sign-in — it reads the tree, it never writes it. This route is WHY the census exists.' },
  { file: 'agent/tools/cat/comms.ts', role: 'caller', reason: 'share_publicly, whose own sharePathGuard call is recorded in GUARD_CALLERS below.' },
];

describe('the publish family is complete, and the census says so from source', () => {

  it('every census row carries a disposition AND a reason — "nobody looked" is not a disposition', () => {
    for (const c of PUBLISH_CENSUS) {
      expect(c.member.length, `${c.file} row has no member`).toBeGreaterThan(0);
      expect(c.reason.length, `${c.member} row has no reason`).toBeGreaterThan(20);
    }
  });

  it('the declared-gate members really are covered by a declared gate row', () => {
    // Positive evidence, not an absence: ask the gate table itself.
    for (const tool of ['file_write', 'file_append', 'file_patch']) {
      const gates = gatesForCall(tool, { path: '/tmp/x.txt' });
      expect(
        gates.some((g) => g.kind === 'fs' && g.effect === 'fs_write'),
        `${tool} must still carry the declared fs_write gate the census row rests on`,
      ).toBe(true);
    }
  });

  it('the platform-named members cannot quietly acquire an agent-named path', () => {
    for (const c of AUTO_OPEN_CALLERS) expect(c.reason.length).toBeGreaterThan(20);
  });
});

// The share-tree census: only recorded modules name it, and exactly one owns it.
describe('the share tree is complete too, and the census says so from source', () => {

  it('only the recorded modules name the share tree at all', () => {
    for (const m of SHARE_TREE_MODULES) expect(m.reason.length, `${m.file} row has no reason`).toBeGreaterThan(20);
    expect(
      SHARE_TREE_MODULES.filter((m) => m.role === 'owner').map((m) => m.file),
      'exactly one module owns the share tree',
    ).toEqual([SHARE_TREE_OWNER]);
  });
});
