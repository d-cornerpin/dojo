import { describe, it, expect } from 'vitest';
import { UNRECOGNISED, whitelistField } from '../telemetry-whitelist.js';
import { buildTelemetry, type TelemetrySources } from '../telemetry-build.js';
import { UTILITY_PURPOSES } from '../../agent/utility-dial.js';

function sources(requestType: string): TelemetrySources {
  return {
    reportId: 'rep_test', createdAt: '2026-09-23T10:00:00.000Z', signature: 'ds1-000000000000',
    lane: 'tool-error', platformVersion: '3.1.28', osPlatform: 'darwin', nodeMajor: 22,
    windowMinutes: 30, windowTurns: 1, windowTruncated: false,
    turns: [], toolCalls: [], work: [],
    calls: [{ providerKind: 'ollama', modelOrdinal: 0, requestType, inputTokens: 1, outputTokens: 1,
              cacheReadTokens: 0, cacheCreationTokens: 0, latencyMs: 1, inputTokensEstimated: false }],
    settings: { providerKind: 'ollama', behavesLike: null, firstChunkTimeoutMs: null,
                streamIdleTimeoutMs: null, prefillTokensPerSec: null, toolsGrantedCount: 12,
                contextReceiptMode: 'off' },
  };
}

describe('the telemetry whitelist admits every model-call purpose', () => {
  for (const purpose of UTILITY_PURPOSES) {
    it(`admits ${purpose} and emits it, not ${UNRECOGNISED}`, () => {
      const f = whitelistField('call.request_type')!;
      expect(f.members, `${purpose} is not a declared member of call.request_type`).toContain(purpose);
      const out = buildTelemetry(sources(purpose));
      expect((out.calls as Record<string, unknown>[])[0].request_type, `${purpose} was sentinelled`)
        .toBe(purpose);
    });
  }
});
