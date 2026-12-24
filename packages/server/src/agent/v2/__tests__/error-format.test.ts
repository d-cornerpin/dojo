// The words of the one source of user-facing and agent-facing error strings.

import { describe, it, expect } from 'vitest';
import {
  formatErrorForHuman,
  formatTierBNoteForAgent,
  scrubTechnicalDetail,
} from '../error-format.js';
import type { TurnCounterparty } from '../counterparty.js';
import { computeTurnAddress, type TurnAddress } from '../turn-address.js';

describe('formatErrorForHuman (Tier D — user-facing)', () => {
  it('auth_invalid mentions provider + agent + next action', () => {
    const out = formatErrorForHuman('auth_invalid', {
      providerName: 'Anthropic',
      agentName: 'Nephew',
    });
    expect(out).toContain('Nephew');
    expect(out).toContain('Anthropic');
    expect(out).toContain('Settings');
    expect(out).not.toMatch(/[{}]/); // no JSON
  });

  it('quota_exhausted names provider and ends with a next action', () => {
    const out = formatErrorForHuman('quota_exhausted', { providerName: 'OpenAI' });
    expect(out).toContain('OpenAI');
    expect(out).toMatch(/Switch|wait|Settings/i);
  });

  it('t154: quota_exhausted names the agent and the provider, and promises no daily reset (an out-of-credit 402 has none)', () => {
    const out = formatErrorForHuman('quota_exhausted', { agentName: 'helper', providerName: 'DeepSeek' });
    expect(out).toContain('helper');
    expect(out).toContain('DeepSeek');
    expect(out).toMatch(/credit/i);
    expect(out).not.toMatch(/for the day|until reset/i);
  });

  it('all_providers_down reassures user that retries continue', () => {
    const out = formatErrorForHuman('all_providers_down');
    expect(out).toMatch(/retry|trying|every \d+/i);
  });

  it('disk_full names the concrete next action', () => {
    const out = formatErrorForHuman('disk_full');
    expect(out).toMatch(/Free up|space/);
  });

  it('NEVER contains JSON or curly braces for any Tier D kind', () => {
    const kinds = [
      'auth_invalid', 'access_denied', 'quota_exhausted',
      'no_models_available', 'all_providers_down',
      'db_write_fail', 'disk_full', 'oom_restart',
    ] as const;
    for (const kind of kinds) {
      const out = formatErrorForHuman(kind, { providerName: 'TestProvider' });
      expect(out, `${kind} leaked JSON`).not.toMatch(/[{}]/);
      expect(out, `${kind} leaked tracebacks`).not.toMatch(/stack trace|at \w+:\d+/i);
    }
  });
});

describe('formatTierBNoteForAgent (agent-facing system note bodies)', () => {
  for (const kind of ['image_too_large_post_sips', 'image_too_many'] as const) {
    it(`${kind} says the request was refused, and claims nothing was sent or dropped`, () => {
      const note = formatTierBNoteForAgent(kind);
      expect(note).toContain('refused');
      expect(note).toContain('Tell the person you are talking to');
      expect(note).not.toMatch(/were sent|dropped|\b[NM]\b/);
    });
  }

  it('tool_name_unknown points to load_tool_docs', () => {
    expect(formatTierBNoteForAgent('tool_name_unknown')).toContain('load_tool_docs');
  });

  it('vision_mismatch suggests the user switch models', () => {
    const note = formatTierBNoteForAgent('vision_mismatch');
    expect(note).toMatch(/can't see|cannot see/i);
    expect(note).toContain('Settings');
  });

  it('refusal directs the agent to rephrase or end', () => {
    const note = formatTierBNoteForAgent('refusal');
    expect(note).toMatch(/refused|declined/i);
    expect(note).toMatch(/Rephrase|tell the user/i);
  });

  it('every Tier B template ends with an actionable directive', () => {
    const kinds = [
      'image_too_large_post_sips', 'image_too_many', 'vision_mismatch',
      'tool_name_unknown', 'tool_args_invalid_json', 'tool_args_schema_mismatch',
      'tool_format_rejected', 'output_truncated',
      'refusal', 'malformed_request',
      'unsupported_modality', 'unsupported_input', 'provider_garbage',
    ] as const;
    for (const kind of kinds) {
      const note = formatTierBNoteForAgent(kind);
      // Heuristic: every Tier B template should imply an action the agent
      // can take or a message to send the user. Most contain "Tell"/"Re-"/
      // "Try"/"Apologize"/"Continue"/"Adjust".
      expect(note, `${kind} should be actionable`).toMatch(
        /Tell|Re-|Try|Apologize|Continue|Adjust|Rephrase|Mention|Suggest|Use list|End|Update/i,
      );
    }
  });
});

describe('repeated_text note', () => {
  /** The address of a person whose replies land on the routed text channel `channel`. */
  const toTextChannel = (channel: 'imessage' | 'sms'): TurnAddress => {
    const cp: TurnCounterparty = {
      kind: 'user', name: 'Patron Example', relation: 'known_contact', channel,
      senderId: '+12025550100', threadId: null, senderIsAgent: false,
    };
    return computeTurnAddress({ autoRoutes: true, counterparty: cp, isEngineTurn: false, isNotificationTurn: false, inboundChannel: channel, inboundContext: null });
  };

  it('with no address it ends by telling the agent to send the path', () => {
    const note = formatTierBNoteForAgent('repeated_text');
    expect(note).toMatch(/write it to a file and send the path\.$/);
  });

  it('on an iMessage turn it hands the file over with imessage_send, not a path', () => {
    const note = formatTierBNoteForAgent('repeated_text', { address: toTextChannel('imessage') });
    expect(note).toContain('imessage_send');
    expect(note).toContain('attachments');
    expect(note).not.toContain('send the path');
    expect(note.endsWith('.')).toBe(true);
  });

  it('on an SMS turn it names share_file', () => {
    const note = formatTierBNoteForAgent('repeated_text', { address: toTextChannel('sms') });
    expect(note).toContain('share_file');
    expect(note.endsWith('.')).toBe(true);
  });
});

describe('scrubTechnicalDetail', () => {
  it('strips JSON object literals', () => {
    expect(scrubTechnicalDetail('Error: {"type":"invalid_request_error"} happened')).not.toContain('{');
  });

  it('strips known error envelope phrases', () => {
    expect(scrubTechnicalDetail('Model call failed: bad thing')).not.toMatch(/Model call failed/i);
    expect(scrubTechnicalDetail('messages.2.content.1.image fail')).not.toContain('messages.2.content');
  });

  it('preserves the human-readable part', () => {
    const out = scrubTechnicalDetail('Something went wrong (Model call failed: 400)');
    expect(out).toContain('Something went wrong');
  });
});
