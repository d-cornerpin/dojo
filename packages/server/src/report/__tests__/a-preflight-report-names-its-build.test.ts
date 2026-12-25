// A report drafted on a Preflight build names that build in the issue it files.

import { describe, it, expect } from 'vitest';
import { buildTelemetry } from '../telemetry-build.js';
import { renderIssueBody } from '../issue-body.js';
import type { ReportRow } from '../store.js';

describe('a report from a Preflight build', () => {
  it('names the version with its build number', () => {
    const telemetry = buildTelemetry({
      reportId: 'r1', createdAt: '2026-01-01 00:00:00', signature: 'ds2-abcdef123456', lane: 'tool-error',
      platformVersion: '4.0.0-preflight.1', osPlatform: 'darwin', nodeMajor: 22,
      windowMinutes: 1, windowTurns: 0, windowTruncated: false, turns: [], calls: [], toolCalls: [], work: [],
      settings: {
        providerKind: null, behavesLike: null, firstChunkTimeoutMs: null, streamIdleTimeoutMs: null,
        prefillTokensPerSec: null, toolsGrantedCount: 0, contextReceiptMode: null,
      },
    });
    const body = renderIssueBody({
      id: 'r1', lane: 'tool-error', signature: 'ds2-abcdef123456', telemetry,
      brief: { title: 't', whatHappened: 'w', whatShouldHaveHappened: 's', whyItWentWrong: 'y', fixIdeas: 'f' },
    } as unknown as ReportRow);
    expect(body).toContain('Agent Dojo v4.0.0-preflight.1');
  });
});
