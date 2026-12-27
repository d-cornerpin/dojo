// Some provider errors aren't "the agent broke", they're "the request was
// wrong for this model": tell the agent what went wrong so it can adapt,
// instead of injuring it and waiting for a human. Returns null when the
// error is not recoverable: those go through other recovery-cascade paths.

import { MODEL_TEXT_LOOP_ERROR } from '../text-loop.js';
import { AssemblyValidationError } from '../../../memory/assembly-validation.js';
import {
  classifyProviderErrorText,
  type ProviderErrorFacts,
} from '../../provider-error.js';

// Richer kind set; legacy values are still produced, so old call sites work.
export type RecoverableProviderErrorKind =
  | 'vision_mismatch'
  | 'tools_unsupported'
  | 'unsupported_modality'
  | 'unsupported_input'
  | 'tool_format_rejected'
  | 'malformed_request'
  | 'image_too_large_post_sips'
  | 'image_too_many'
  | 'tool_name_unknown'
  | 'tool_args_invalid_json'
  | 'tool_args_schema_mismatch'
  | 'refusal'
  | 'provider_garbage'
  | 'repeated_text';

export interface RecoverableProviderError {
  kind: RecoverableProviderErrorKind;
}

/**
 * An `AssemblyValidationError` is an engine defect, never a provider answer;
 * its text holds "tool" and "unknown", which text rules would misread. The
 * TYPE decides, down the cause chain, before any text rule runs.
 */
export function isEngineAssemblyFault(err: unknown): boolean {
  for (let e: unknown = err, depth = 0; e instanceof Error && depth < 8; e = e.cause, depth++) {
    if (e instanceof AssemblyValidationError) return true;
  }
  return false;
}

export function classifyRecoverableProviderError(
  err: string,
  facts?: ProviderErrorFacts,
): RecoverableProviderError | null {
  if (!err) return null;
  const lower = err.toLowerCase();

  // Ask the provider first: its STATUS when it answered, its transport code
  // when it did not, and only then its words, every status matched as a
  // token (digits inside "204015" are not a 401).
  const f = facts ?? classifyProviderErrorText(err);
  if (f.class !== 'bad_request' && f.class !== 'unknown' && f.class !== 'server') return null;
  // An unrecognised string that names a credential is still not this classifier's business;
  // `api key` carries no status and no provider type, so the text classifier cannot see it.
  if (lower.includes('api key')) return null;

  // Specific 4xx branches, most specific first.

  // An image over the model's size limit even after the downscale.
  if (
    (lower.includes('image exceeds') || lower.includes('image.source.base64')) &&
    (lower.includes('mb maximum') || lower.includes('bytes maximum') || lower.includes('size'))
  ) {
    return {
      kind: 'image_too_large_post_sips',
    };
  }

  if (
    lower.includes('images') &&
    (lower.includes('too many') || lower.includes('exceeds') || lower.includes('maximum'))
  ) {
    return {
      kind: 'image_too_many',
    };
  }

  // Ahead of the word rules below: a refused picture may also say "unexpected", "missing" or "input".
  if (
    (lower.includes('image') || lower.includes('vision')) &&
    (lower.includes('not support') ||
      lower.includes("don't support") ||
      lower.includes('unsupported') ||
      lower.includes('endpoints found that support') ||
      lower.includes('no endpoints found') ||
      lower.includes("can't handle") ||
      lower.includes('cannot handle') ||
      /unknown variant \W?image/.test(lower))
  ) {
    return {
      // A refused file format says nothing about the model's sight.
      kind: /(?:image|picture|file)s?[ _](?:format|type)|following formats|\bmime\b|media[ _]type/.test(lower) ? 'unsupported_input' : 'vision_mismatch',
    };
  }

  // Some servers refuse a picture with a 500; every other server fault is the provider's own.
  if (f.class === 'server') return null;

  if (
    (lower.includes('tool') || lower.includes('function')) &&
    (lower.includes('not found') || lower.includes('unknown') || lower.includes('does not exist'))
  ) {
    return {
      kind: 'tool_name_unknown',
    };
  }

  if (
    (lower.includes('tool') || lower.includes('function')) &&
    (lower.includes('invalid json') || lower.includes('parse') || lower.includes('json'))
  ) {
    return {
      kind: 'tool_args_invalid_json',
    };
  }

  // Requires explicit schema phrasing AND a tool-args context, so
  // "tool_use_id does not match" flows to the tool_format_rejected branch.
  if (
    (lower.includes('tool argument') || lower.includes('tool_args') || lower.includes('arguments') || lower.includes('input')) &&
    (lower.includes('schema validation') || lower.includes('schema') || lower.includes('required field') || lower.includes('missing'))
  ) {
    return {
      kind: 'tool_args_schema_mismatch',
    };
  }

  if (
    (lower.includes('refus') || lower.includes('content_filter') || lower.includes('content policy') || lower.includes('safety')) &&
    !lower.includes('rate_limit')
  ) {
    return {
      kind: 'refusal',
    };
  }

  // The turn cut an answer that repeated itself; the words are the engine's own, not the provider's.
  if (lower.includes(MODEL_TEXT_LOOP_ERROR)) {
    return {
      kind: 'repeated_text',
    };
  }

  if (
    (lower.includes('unexpected') || lower.includes('malformed response') || lower.includes('parse error') || lower.includes('truncated json')) &&
    !lower.includes('tool')
  ) {
    return {
      kind: 'provider_garbage',
    };
  }

  if (lower.includes('modality') && (lower.includes('not support') || lower.includes('unsupported'))) {
    return {
      kind: 'unsupported_modality',
    };
  }

  if (
    (lower.includes('tool_use') || lower.includes('tool_call') || lower.includes('tool calls')) &&
    (lower.includes('invalid') ||
      lower.includes('malformed') ||
      lower.includes('not found') ||
      lower.includes('does not match'))
  ) {
    return {
      kind: 'tool_format_rejected',
    };
  }

  // Only a server saying it takes no tools at all; a refused parameter, schema or value is not that.
  if (/(does not|doesn't) support (tools|tool use|tool calling|function calling)|tools are not supported|no endpoints found that support tool use/.test(lower)) {
    return { kind: 'tools_unsupported' };
  }

  // Generic malformed/unsupported 400 with enough specificity to be safe.
  if (
    lower.includes('400') &&
    (lower.includes('not support') ||
      lower.includes('unsupported') ||
      lower.includes('invalid_request_error') ||
      lower.includes('malformed') ||
      lower.includes('unrecognized'))
  ) {
    return {
      kind: 'malformed_request',
    };
  }

  // Conservative: fire only on clear input/support phrasing, which also
  // catches "404 No endpoints found that support image input".
  if (
    lower.includes('404') &&
    (lower.includes('endpoints found that support') ||
      lower.includes('does not support') ||
      lower.includes('not supported'))
  ) {
    return {
      kind: 'unsupported_input',
    };
  }

  return null;
}

// Owner-action conditions: lock the agent, plain-English banner + iMessage,
// no agent system note (the agent gets one at top of chat next session).
// A separate classifier keeps these out of the recoverable one.

export type PlatformErrorKind =
  | 'auth_invalid'
  | 'access_denied'
  | 'quota_exhausted';

export interface PlatformError {
  kind: PlatformErrorKind;
}

export function classifyPlatformError(
  err: string,
  facts?: ProviderErrorFacts,
): PlatformError | null {
  if (!err && !facts) return null;
  const lower = (err ?? '').toLowerCase();

  // The verdict comes from what the provider actually said: the status when
  // it answered, its structured `error.type` when it named one, the
  // transport code when the call never landed, and only then its words,
  // with every status matched as a token that cannot occur inside a number
  // (a "401" inside a token count must never read as revoked credentials).
  const f = facts ?? classifyProviderErrorText(err ?? '');
  switch (f.class) {
    case 'auth': return { kind: 'auth_invalid' };
    case 'access_denied': return { kind: 'access_denied' };
    case 'quota': return { kind: 'quota_exhausted' };
    default:
      // A credential named in prose with no status behind it still means the owner must act.
      if (lower.includes('api key')
        && (lower.includes('expired') || lower.includes('revoked') || lower.includes('not valid'))) {
        return { kind: 'auth_invalid' };
      }
      return null;
  }
}
