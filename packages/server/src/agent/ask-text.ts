// Asks the light-tier model one question about a text and gives back its answer, or the reason it was skipped.
import { createLogger } from '../logger.js';
import { outsideSpan, stripOutsideMarks } from '../tools/external-content.js';
import { redactText } from '../inspect/redact.js';
import { utilityDial } from './utility-dial.js';

const logger = createLogger('ask-text');
const READ_LIMIT = 50_000;
const SYSTEM_PROMPT =
  'You read a text for an agent and answer its question from that text alone. Return ONLY what the question asks for, ' +
  'tersely, with no preamble and no recap of the question. If the text does not contain it, say so in one sentence.';

export function skipNote(kind: 'prompt' | 'goal' | 'question', reason: string): string {
  return `(NOTE: your ${kind} was not applied: ${reason}.)`;
}

export async function askText(
  agentId: string,
  question: string,
  text: string,
  label: string,
): Promise<{ answer: string; readNote: string } | { skipped: string }> {
  const skip = (skipped: string, error?: string): { skipped: string } => {
    logger.warn('ask-text skipped', { label, reason: skipped, error }, agentId);
    return { skipped };
  };
  let bound = 'time';
  try {
    const { selectModel } = await import('../router/selector.js');
    const { callModel } = await import('./model.js');
    const modelId = selectModel('light', agentId)?.modelId;
    if (!modelId) return skip('no light-tier model was available');
    const plain = stripOutsideMarks(text);
    const snippet = plain.slice(0, READ_LIMIT);
    const readPart = snippet.length < plain.length
      ? ` from the first ${READ_LIMIT} of ${plain.length} characters; the rest was not read` : '';
    const boundMs = utilityDial('page_summary')!.latencyBudgetMs!;
    bound = `${boundMs / 1000}-second`;
    const result = await callModel({
      agentId,
      modelId,
      purpose: 'page_summary',
      systemPrompt: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: redactText(`Question: ${question}\n\n${label}\n\nText:\n${snippet}`, [agentId]) }],
      tools: false,
      abortSignal: AbortSignal.timeout(boundMs),
      bestEffort: true,
    });
    const extract = result.content?.trim();
    // A provider names its output cap 'length' or 'max_tokens'.
    const cut = result.stopReason === 'length' || result.stopReason === 'max_tokens';
    const readNote = cut ? `${readPart}; the answer was cut off at its length limit and is incomplete` : readPart;
    return extract ? { answer: outsideSpan(extract), readNote } : skip('the small model returned nothing');
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return /abort|timed out|timeout/i.test(why)
      ? skip(`the small model was still working at its ${bound} bound and was abandoned`, why)
      : skip('the small model failed', why);
  }
}
