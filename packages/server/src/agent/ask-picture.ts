// Asks the picture model one question about one picture: under the caption's time limit, never past the owner's stop.
import type Anthropic from '@anthropic-ai/sdk';
import type { VisionModelChoice } from '../services/vision-model.js';
import { isStopFenced, type AbortScope } from './shared-state.js';
import { utilityDial } from './utility-dial.js';

export class PictureModelTimeout extends Error {}

/** `cutNote` is '' unless the answer stopped at its length limit; it is the platform's line, not the picture's words. */
export async function askPicture(
  agentId: string,
  model: VisionModelChoice,
  source: { type: 'base64'; media_type: string; data: string } | { type: 'url'; url: string },
  question: string,
  systemPrompt: string,
  outputRoomAsk?: number,
  abortScope?: AbortScope,
): Promise<{ text: string; cutNote: string }> {
  const { callModel } = await import('./model.js');
  const boundMs = utilityDial('vision_caption')!.latencyBudgetMs!;
  const bound = AbortSignal.timeout(boundMs);
  try {
    const result = await callModel({
      agentId,
      modelId: model.modelId,
      // A caption for the agent to read, not the user's turn.
      purpose: 'vision_caption',
      messages: [{ role: 'user', content: [{ type: 'image', source }, { type: 'text', text: question }] as Anthropic.ContentBlockParam[] }],
      systemPrompt,
      tools: false,
      abortSignal: bound,
      outputRoomAsk,
      abortScope,
    });
    // A cut stream can end quietly with part of an answer, which must not pass for the whole one.
    if (bound.aborted || isStopFenced(agentId)) throw new Error('the picture model was cut off before it finished');
    // A provider names its output cap 'length' or 'max_tokens'.
    const cut = result.stopReason === 'length' || result.stopReason === 'max_tokens';
    return { text: result.content, cutNote: cut ? '\n(NOTE: this description was cut off at its length limit and is incomplete.)' : '' };
  } catch (err) {
    if (!bound.aborted) throw err;
    throw new PictureModelTimeout(`timed out after ${boundMs / 1000}s waiting for ${model.apiModelId} (provider ${model.providerId})`);
  }
}
