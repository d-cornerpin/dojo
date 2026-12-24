// The vision gate: a model that cannot see gets each picture described by the fallback model, or told it was dropped.
import { settingsPath } from '@dojo/shared';
import { v4 as uuidv4 } from 'uuid';
import type Anthropic from '@anthropic-ai/sdk';
import { broadcast } from '../../../../gateway/ws.js';
import { createLogger } from '../../../../logger.js';
import { insertMessageIfAbsent } from '../../../../memory/message-store.js';
import { tagMessageLane } from '../../../../memory/message-lane-tag.js';
import { getModelCapabilities } from '../../../../services/capabilities.js';
import { userWords, currentAddress } from '../../turn-address.js';

const logger = createLogger('runtime');

/** Rewrites `messages` in place; returns the index of the note row it added, when it added one. `retryFailed`:
 *  a picture sent since the agent's last words is tried again though it could not be described before. */
export async function enforceModelCapabilities(
  agentId: string,
  modelId: string,
  messages: Array<{ role: 'user' | 'assistant'; content: string | Anthropic.ContentBlockParam[] }>,
  opts: { retryFailed?: boolean } = {},
): Promise<number | undefined> {
  const caps = getModelCapabilities(modelId);

  // Unknown capability set must not gate: better a provider error than locking out a working model.
  if (caps.length === 0) {
    return undefined;
  }

  let nudgeAt: number | undefined;
  // No vision: describe each image via the configured fallback model; with none, strip and keep text.
  // A PDF document block is no picture: it is left as it is.
  if (!caps.includes('vision')) {
    // Resolve the fallback vision model once per call; the helper checks validity itself.
    const { getEffectiveVisionModel } = await import('../../../../services/vision-model.js');
    const fallback = getEffectiveVisionModel(agentId);
    // The agent's model lacks vision in this branch, so only 'fallback' or null returns; be defensive.
    const fallbackUsable = !!fallback && fallback.source === 'fallback';

    let imagesStripped = 0;
    let imagesCaptioned = 0;
    // imagesRecalled counts STORE-resolved images: they force the rewrite, never the toast or nudge.
    let imagesRecalled = 0;
    const { imageFingerprint, lookupVisionCaption, recordVisionCaption, UNCAPTIONED_IMAGE_STUB } =
      await import('../../../../services/vision-captions.js');

    function extractImageSource(block: Record<string, unknown>): {
      base64?: string; mediaType?: string; url?: string;
    } | null {
      const src = block.source as Record<string, unknown> | undefined;
      if (!src) return null;
      if (src.type === 'base64' && typeof src.data === 'string') {
        return {
          base64: src.data,
          mediaType: typeof src.media_type === 'string' ? src.media_type : 'image/png',
        };
      }
      if (src.type === 'url' && typeof src.url === 'string') {
        return { url: src.url };
      }
      return null;
    }

    // One image through the fallback for a short description; null means fall through to strip.
    async function captionOne(block: Record<string, unknown>): Promise<string | null> {
      if (!fallbackUsable || !fallback) return null;
      const src = extractImageSource(block);
      if (!src) return null;
      try {
        // Mutual recursion is safe: callModel re-enters with the fallback's own (vision-capable) modelId.
        const { callModel } = await import('../../../model.js');
        const captionMsg = [{
          role: 'user' as const,
          content: [
            (src.base64
              ? {
                  type: 'image' as const,
                  source: {
                    type: 'base64' as const,
                    media_type: (src.mediaType as 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp') ?? 'image/png',
                    data: src.base64,
                  },
                }
              : {
                  type: 'image' as const,
                  source: { type: 'url' as const, url: src.url as string },
                }
            ) as Anthropic.ContentBlockParam,
            {
              type: 'text' as const,
              text:
                `Describe this image in detail for an assistant who cannot see it but will use your description to discuss it with ${userWords(currentAddress(agentId))}. ` +
                'Include: what is shown, notable text and signage, layout / composition, mood or context, anything else relevant. ' +
                'Plain text only, no preamble like "This image shows", just the description.',
            },
          ],
        }];
        const result = await callModel({
          agentId,
          modelId: fallback.modelId,
          messages: captionMsg,
          systemPrompt: 'You are an accessibility describer producing concise, useful image descriptions for a downstream agent.',
          tools: false,
        });
        const text = (result.content ?? '').trim();
        return text.length > 0 ? text : null;
      } catch (err) {
        logger.warn('Fallback vision caption failed, falling back to strip for this image', {
          modelId, fallbackModelId: fallback.modelId,
          error: err instanceof Error ? err.message : String(err),
        }, agentId);
        return null;
      }
    }

    async function processBlocks(blocks: Array<Record<string, unknown>>, retry: boolean): Promise<Array<Record<string, unknown>>> {
      const kept: Array<Record<string, unknown>> = [];
      for (const b of blocks) {
        if (b.type === 'image') {
          // Store first: a stored verdict is REPLAYED, only a failed one is tried again on `retry`.
          const fp = imageFingerprint(b);
          const prior = fp ? lookupVisionCaption(fp) : null;
          if (prior && !(retry && prior.outcome === 'failed')) {
            kept.push(prior.outcome === 'captioned' && prior.caption
              ? {
                  type: 'text',
                  text: `[Image content (described by fallback vision model "${prior.modelId ?? fallback?.apiModelId}"): ${prior.caption}]`,
                }
              : { type: 'text', text: UNCAPTIONED_IMAGE_STUB });
            imagesRecalled++;
            continue;
          }
          const caption = await captionOne(b);
          if (caption) {
            if (fp) recordVisionCaption(fp, 'captioned', caption, fallback?.apiModelId ?? null);
            kept.push({
              type: 'text',
              text: `[Image content (described by fallback vision model "${fallback?.apiModelId}"): ${caption}]`,
            });
            imagesCaptioned++;
          } else {
            // Never strip silently: the model would invent limits; leave the honest stub in its place.
            if (fp) recordVisionCaption(fp, 'failed', null, fallback?.apiModelId ?? null);
            kept.push({ type: 'text', text: UNCAPTIONED_IMAGE_STUB });
            imagesStripped++;
          }
          continue;
        }
        if (b.type === 'tool_result' && Array.isArray(b.content)) {
          const innerKept = await processBlocks(b.content as Array<Record<string, unknown>>, retry);
          if (innerKept.length === 0) {
            kept.push({
              ...b,
              content: [{
                type: 'text',
                text: fallbackUsable
                  ? '(Image attachment could not be described, fallback vision model returned no useful text)'
                  : '(Image attachment removed, this model does not support vision input)',
              }],
            });
          } else {
            kept.push({ ...b, content: innerKept });
          }
          continue;
        }
        kept.push(b);
      }
      return kept;
    }

    // Track the LAST user message with touched images: the nudge goes after it; weak models else invent.
    let lastTouchedUserIdx = -1;
    const newestFrom = opts.retryFailed ? messages.map((m) => m.role).lastIndexOf('assistant') + 1 : messages.length;

    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (m.role !== 'user' || typeof m.content === 'string' || !Array.isArray(m.content)) continue;

      const blocks = m.content as unknown as Array<Record<string, unknown>>;
      const beforeTouches = imagesStripped + imagesCaptioned;
      const beforeAny = beforeTouches + imagesRecalled;
      const kept = await processBlocks(blocks, i >= newestFrom);
      // The array is rewritten whenever ANY image resolved; the nudge index moves only for a fresh one.
      const changed = (imagesStripped + imagesCaptioned + imagesRecalled) !== beforeAny;
      const fresh = (imagesStripped + imagesCaptioned) !== beforeTouches;
      if (!changed) continue;

      // All-text result collapses to a plain string: older call paths choke on arrays.
      if (kept.length === 0) {
        messages[i] = { role: 'user', content: '(image attached, see system note)' };
      } else if (kept.every(b => b.type === 'text')) {
        const text = kept.map(b => (b.text as string) ?? '').join('\n');
        messages[i] = { role: 'user', content: text };
      } else {
        messages[i] = { role: 'user', content: kept as unknown as Anthropic.ContentBlockParam[] };
      }
      if (fresh) lastTouchedUserIdx = i;
    }

    if (imagesStripped + imagesCaptioned > 0) {
      if (lastTouchedUserIdx >= 0) {
        let nudge: string;
        if (imagesCaptioned > 0 && imagesStripped === 0) {
          // Pure success: captions are the authoritative account; tell the agent not to go beyond them.
          nudge = (
            `[System: Your current model can't see images directly, but ${userWords(currentAddress(agentId))} sent ${imagesCaptioned} image${imagesCaptioned === 1 ? '' : 's'} and the platform's fallback vision model (` +
            `${fallback?.apiModelId}` +
            `) described ${imagesCaptioned === 1 ? 'it' : 'them'} for you above. ` +
            `Respond based on those descriptions. Treat them as the authoritative account of what the image${imagesCaptioned === 1 ? '' : 's'} contain${imagesCaptioned === 1 ? 's' : ''}, do NOT speculate about details outside what was described. ` +
            `If ${userWords(currentAddress(agentId))} asks something the description doesn't cover, say so.]`
          );
        } else if (imagesCaptioned > 0 && imagesStripped > 0) {
          nudge = (
            `[System: Your current model can't see images directly. The platform's fallback vision model (${fallback?.apiModelId}) described ${imagesCaptioned} of ${userWords(currentAddress(agentId))}'s image${imagesCaptioned === 1 ? '' : 's'} (you can see those descriptions in the messages above), but ${imagesStripped} other image${imagesStripped === 1 ? '' : 's'} could not be captioned (network or model error). ` +
            `Respond based on the descriptions you DO have. For the missing one${imagesStripped === 1 ? '' : 's'}, tell ${userWords(currentAddress(agentId))} you couldn't read ${imagesStripped === 1 ? 'it' : 'them'} and suggest they re-upload.]`
          );
        } else {
          nudge = (
            `[System: ${userWords(currentAddress(agentId), true)} just sent ${imagesStripped} image${imagesStripped === 1 ? '' : 's'} but your current model does NOT support vision input. ` +
            `The image${imagesStripped === 1 ? '' : 's'} ${imagesStripped === 1 ? 'was' : 'were'} dropped, you literally cannot see ${imagesStripped === 1 ? 'it' : 'them'}. ` +
            (fallbackUsable
              ? `The platform's fallback vision model is configured but every caption attempt failed (network or provider error). `
              : `The platform also has no fallback vision model configured, once one is set in ${settingsPath('fallbackVision')}, future uploads will be auto-captioned for you. `) +
            `Reply briefly telling ${userWords(currentAddress(agentId))} you couldn't read the image${imagesStripped === 1 ? '' : 's'} this turn. ` +
            `Do NOT try to describe the image. Do NOT continue any prior topic, respond ONLY about the image${imagesStripped === 1 ? '' : 's'} they just sent.]`
          );
        }
        // Raw positional splice, not pushEngineMessage (that channel only appends). The lane tag is a symbol
        // JSON.stringify drops, so no prompt bytes carry it, and the stored row is stripped.
        const sysMsg = tagMessageLane({ role: 'user' as const, content: nudge }, 'engine.vision-gate');
        nudgeAt = lastTouchedUserIdx + 1;
        messages.splice(nudgeAt, 0, sysMsg);
        try { insertMessageIfAbsent({ id: uuidv4(), agentId, role: 'system', content: nudge, turnNumber: null }); } catch { /* best effort */ }
      }

      if (imagesStripped > 0) {
        const userMsg = fallbackUsable
          ? `Couldn't describe ${imagesStripped} image${imagesStripped === 1 ? '' : 's'} via the fallback vision model, check ${settingsPath('fallbackVision')} and the model's provider status.`
          : `This model can't see images. ${imagesStripped} image${imagesStripped === 1 ? '' : 's'} skipped, pick a fallback vision model in ${settingsPath('fallbackVision')} or switch this agent to a vision-capable model in Settings → Models.`;
        logger.warn('Vision gate: stripped images from turn', {
          modelId, imagesStripped, imagesCaptioned, fallbackUsable,
        }, agentId);
        broadcast({ type: 'chat:error', cardClass: 'informational', agentId, error: userMsg, severity: 'warning', retryable: false });
      } else if (imagesCaptioned > 0) {
        logger.info('Vision gate: captioned images via fallback', {
          modelId, imagesCaptioned, fallbackModelId: fallback?.modelId,
        }, agentId);
      }
    }
  }
  return nudgeAt;
}
