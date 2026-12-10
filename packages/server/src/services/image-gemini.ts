// Everything the Dojo says to Google's Gemini API. The key rides only in the `x-goog-api-key` header, never in
// a URL, and every answer is read into plain words with the key taken out.
import { imageAbilities, isImageModelId } from './generation-params.js';

export const GOOGLE_API_ROOT = 'https://generativelanguage.googleapis.com';

/** The API root behind a provider's base URL: trailing slashes and a version path dropped; empty is Google's host. */
export function geminiRoot(baseUrl: string | null): string {
  return (baseUrl ?? '').trim().replace(/\/+$/, '').replace(/\/v1(beta)?$/, '') || GOOGLE_API_ROOT;
}

const keyHeader = (key: string): Record<string, string> => ({ 'x-goog-api-key': key });

/** The one reader of a Google error, in plain words. */
export function googleProblem(status: number, body: string, key: string): string {
  let message = body;
  try { message = (JSON.parse(body) as { error?: { message?: string } }).error?.message ?? body; } catch { /* not JSON */ }
  const text =
    status === 400 && /API_KEY_INVALID|API key not valid/i.test(body)
      ? 'Google did not accept the API key saved for this connection. Copy the key again from Google AI Studio into Settings → Providers.'
      : status === 403
        ? 'Google refused this key (permission denied). The Gemini API may not be turned on for the key\'s project in Google AI Studio.'
        : status === 429 && /limit: 0|free|billing/i.test(body)
          ? 'This Google key is on the free tier, and this model needs a paid key. Turn on billing for the key\'s project in Google AI Studio, then try again.'
          : status === 429
            ? 'Google says too many requests right now. Try again in a minute.'
            : `Google answered HTTP ${status}: ${message.slice(0, 300)}`;
  return key ? text.split(key).join('[key]') : text;
}

/** Null when Google accepts the key; else what it said. A list call is free. */
export async function checkGoogleKey(baseUrl: string | null, key: string): Promise<string | null> {
  const res = await fetch(`${geminiRoot(baseUrl)}/v1beta/models?pageSize=1`, {
    headers: keyHeader(key), signal: AbortSignal.timeout(15_000),
  });
  return res.ok ? null : googleProblem(res.status, await res.text().catch(() => ''), key);
}

/** Google's picture models, in the browse shape, priced from the abilities table where it knows them. */
export async function listGoogleImageModels(baseUrl: string | null, key: string) {
  const res = await fetch(`${geminiRoot(baseUrl)}/v1beta/models?pageSize=1000`, {
    headers: keyHeader(key), signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(googleProblem(res.status, await res.text().catch(() => ''), key));
  type GoogleModel = { name: string; displayName?: string; inputTokenLimit?: number; outputTokenLimit?: number; supportedGenerationMethods?: string[] };
  const { models = [] } = await res.json() as { models?: GoogleModel[] };
  return models
    .map((m) => ({ ...m, id: m.name.replace(/^models\//, '') }))
    .filter((m) => m.supportedGenerationMethods?.includes('generateContent') && isImageModelId(m.id))
    .map((m) => {
      const price = imageAbilities('gemini', m.id).price;
      return {
        apiModelId: m.id,
        name: m.displayName || m.id,
        contextWindow: m.inputTokenLimit ?? null,
        maxOutputTokens: m.outputTokenLimit ?? null,
        inputCostPerM: price?.inputPerM ?? null,
        outputCostPerM: price?.outputPerM ?? null,
        priceAvailable: price !== undefined,
        // An unpriced row proposes token pricing in the Add modal (Google bills tokens), not megapixels.
        outputModalities: price ? ['image'] : [],
      };
    });
}
