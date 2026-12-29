// ════════════════════════════════════════════════════════════════════════════
// MEDIA GENERATION: `image_create`, `tts_create` / `music_create` (one body, two tools),
// `video_create`, `transcribe_audio`.
// LAW: who asked is captured at tool-CALL time (the job's request); the delivery outlives
// the turn, so it never re-reads a live turn to find who gets the file.
// LAW: no persisted message sits between an assistant `tool_use` and its matching
// `tool_result`; transient progress is broadcast-only. These handlers write no ack row
// on the synchronous path (`__tests__/media-posts-no-ack-row.test.ts` holds zero rows).
// LAW: the engine DETECTS and the agent SPEAKS. It writes nothing in the agent's voice;
// the deferred IIFE's later caption/attachment is the PAYLOAD, after the turn, not an ack.
// ════════════════════════════════════════════════════════════════════════════

import { settingsPath } from '@dojo/shared';
import { getDb } from '../../../db/connection.js';
import { broadcast } from '../../../gateway/ws.js';
import { getModelCapabilities } from '../../../services/capabilities.js';
import { settleAskOnJobEnded } from '../../../work/ask-settlement.js';
import { auditLog, toolsLogger as logger } from '../util.js';
import * as effectFs from '../../effects/fs.js';
import pathModule from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGenerationJob as createImgJob, setRunning as setImgRunning, setSucceeded as setImgSucceeded, setFailed as setImgFailed, setCancelled as setImgCancelled, createGenerationJob, enqueueAudioOrMusicJob } from '../../../services/generation-jobs.js';
import { enqueueVideoJob, countActiveVideoJobs } from '../../../services/video-job-poller.js';
import { generateImage } from '../../../services/image-generation.js';
import { getEffectiveAudioGenModel } from '../../../services/audio-gen-model.js';
import { getEffectiveImageGenModel } from '../../../services/image-gen-model.js';
import { getEffectiveMusicGenModel } from '../../../services/music-gen-model.js';
import { getEffectiveTranscriptionModel } from '../../../services/transcription-model.js';
import { getEffectiveVideoGenModel } from '../../../services/video-gen-model.js';
import { standInSentence } from '../../../services/capability-model.js';
import { getModelGenerationParams, defaultVideoSpecFor, validateCanonicalParams, VIDEO_CANONICAL_PARAMS } from '../../../services/generation-params.js';
import { imageAskProblem, imageModelRow } from '../../../services/image-abilities.js';
import { readImageAsk } from '../../../services/image-inputs.js';
import { getModelVoiceCatalog, defaultVoiceCatalogFor, isKnownVoice, formatVoiceCatalog } from '../../../services/voice-catalog.js';
import { deliverMedia, iMessageAddressOf } from '../../../services/media-delivery.js';
import { tellAgentAndWake, requesterReachSentence, isFailureWokenTurn, noteJobStartedIn } from '../../wake-with-notice.js';
import { resolvePath } from '../../path-guards.js';
import { recordCost, clipCharge, openMediaUsd } from '../../../costs/tracker.js';
import { getFileCategory } from '../../../gateway/upload-store.js';
import { exceededBudget } from '../../../costs/spend.js';
import { WALL_ESTIMATE_USD } from '../../../costs/budget.js';
import { resolveAttachmentPath, fetchAudioUrl, transcribeAudio, type RecordingFile } from '../../../services/transcription.js';
import { submitVideoJob } from '../../../services/video-generation.js';
import type { ToolHandler, ToolHandlerMap } from '../handler.js';
import { turnContext } from '../../turn-context.js';
import { userWords, currentAddress } from '../../v2/turn-address.js';
import { outsideSpan } from '../../../tools/external-content.js';
import { ownModel } from '../../../memory/writer.js';

/** Videos being handed to their provider: they have no job row yet. */
const submitting = new Set<{ agentId: string; usd: number }>();
const openUsd = (agentId?: string): number =>
  [...submitting].reduce((sum, v) => sum + (!agentId || v.agentId === agentId ? v.usd : 0), openMediaUsd(agentId));

/** The one spending-limit check for a media job (a free model is never over a limit): the refusal the tool returns, or null to go ahead.
 *  The job is judged at the model's price for its length or text where that is known, else at one flat call; jobs still running count as spent. */
function limitRefusal(agentId: string, what: string, modelId: string, seconds?: number, text?: string): string | null {
  const price = clipCharge(modelId, seconds, text).costUsd;
  const over = exceededBudget(agentId, price ?? WALL_ESTIMATE_USD, modelId, openUsd);
  if (!over) return null;
  const open = openUsd(over.scope === 'agent' ? agentId : undefined);
  const which = over.scope === 'global' ? 'The daily spending limit' : `This agent's ${over.period} spending limit`;
  const why = over.spend < over.limitUsd && price !== null ? `would be passed by this ${what}, about $${price.toFixed(2)}` : 'is reached';
  return `${which} ${why} ($${over.spend.toFixed(2)} spent${open > 0 ? ` and about $${open.toFixed(2)} in jobs still running,` : ''} of $${over.limitUsd.toFixed(2)}), so no ${what} was started. ` +
    `Tell ${userWords(currentAddress(agentId))} this; they can raise or remove the limit on the Ledger page. Do not retry.`;
}

const handlers = {
  async "image_create"({ agentId, args }) {
    let content = '';
    let isError = false;
    const description = (args.description as string | undefined)?.trim() || (args.task === 'upscale' ? 'upscale' : '');
    const styleHint = ((args.style_hint as string | undefined) ?? '').trim();
    const rawTitle = (args.title as string | undefined)?.trim() ?? '';

    if (!description) {
      content = 'Error: description is required';
      isError = true;
      return { content, isError };
    }
    const read = readImageAsk(args);
    if (!read.ok) return { content: read.error, isError: true };

    const db = getDb();

    const modelChoice = getEffectiveImageGenModel();
    if (!modelChoice) {
      content =
        `No image-generation model is configured. ` +
        `Go to ${settingsPath('imageModel')} and pick an image-capable model (e.g. Gemini 2.5 Flash Image on OpenRouter). ` +
        `Tell ${userWords(currentAddress(agentId))} image generation is unavailable until this is configured, do not retry.`;
      isError = true;
      return { content, isError };
    }

    // The model that will run, stand-in included; a model with no row is read as the careful default.
    const cannot = imageAskProblem(read.ask, imageModelRow(modelChoice.modelId)
      ?? { name: modelChoice.modelId, apiModelId: '', providerType: '', behavesLike: null }, userWords(currentAddress(agentId)));
    if (cannot) return { content: cannot, isError: true };

    const overLimit = limitRefusal(agentId, 'picture', modelChoice.modelId);
    if (overLimit) return { content: overLimit, isError: true };

    // Tracked as a generation_job so the orb shows it;
    // image_create keeps its own delivery path, driven around the job lifecycle.
    const imgJobId = createImgJob({
      kind: 'image',
      agentId,
      modelId: modelChoice.modelId,
      providerId: modelChoice.providerId,
      prompt: description,
      title: rawTitle || null,
    });
    // ONE durable identity: the job id (carrying source lineage) is the request id.
    const requestId = imgJobId;

    // Append the style hint so the image model gets stylistic direction inline.
    const fullPrompt = styleHint
      ? `${description}\n\nStyle: ${styleHint}`
      : description;

    const wokenByFailure = isFailureWokenTurn(agentId);   // captured at CALL time: a failure inside a failure-woken turn does not wake again
    const live = turnContext(agentId);  // captured at CALL time: the result is labelled with the request
    const request = { conversationId: live?.conversationId ?? null, requestMessageId: live?.root?.kind === 'ask' ? live.root.id : null };
    // The delivery's own reader of the request row: what the agent is told is where the picture goes.
    const requesterIMessage = iMessageAddressOf(agentId, request.requestMessageId)?.to ?? null;
    const triggeredByIMessage = requesterIMessage !== null;

    const { ask } = read;
    auditLog(agentId, 'image_create', null, 'success',
      `Request ${requestId} queued (${ask.task}, ${ask.format ?? 'any type'}, size ${ask.size ?? 'default'}, aspect ${ask.aspectRatio ?? 'unset'}, ` +
      `${ask.pictures.length + ask.videos.length} inputs${styleHint ? `, style ${styleHint}` : ''})`,
    );

    // The engine writes nothing to the person: a failure reaches the AGENT as a notice, and wakes it so it tells the
    // person now, on the channel asked. A job that already finished keeps its verdict and sends nothing.
    const failed = async (error: string): Promise<void> => {
      if (!setImgFailed(imgJobId, error)) return;
      const askedBy = requesterIMessage ? 'the person who asked' : 'the person who asked (in the dashboard)';
      const reach = requesterIMessage ? await requesterReachSentence(requesterIMessage) : 'They asked in the dashboard: write it as your reply.';
      void tellAgentAndWake({
        agentId, from: 'Image generation', inFailureTurn: wokenByFailure,
        brief:
          `the image you asked for could not be generated. The reason: ${error.replace(/\.$/, '')}. ` +
          `Nothing was sent to ${askedBy}. ${reach} Tell them in your own words that it failed and offer a next step; ` +
          `do not call image_create again with the same description unless they ask.`,
      });
      settleAskOnJobEnded(agentId, imgJobId);   // no bubble was posted; the request is re-asked now that the job ended
    };

    // ── Async background generation, fire and forget ──
    // The tool returns its ack IMMEDIATELY and generates in the background; on
    // completion the engine itself writes the synthetic message that carries it.
    const imageModelId = modelChoice.modelId;
    void (async () => {
      try {
        // Wait for the requesting agent's turn to end: a delivery landing mid-response
        // scrambles message order, so the model repeats its ack instead of presenting.
        const waitStart = Date.now();
        const MAX_WAIT_MS = 60000;
        while (Date.now() - waitStart < MAX_WAIT_MS) {
          const agentRow = db.prepare('SELECT status FROM agents WHERE id = ?').get(agentId) as { status: string } | undefined;
          if (agentRow?.status === 'idle' || agentRow?.status === 'error') break;
          await new Promise<void>(r => setTimeout(r, 500));
        }

        // The CAS is READ: a stop pressed during the wait has already lowered its
        // fence, so the abort registry cannot refuse the dial. The row can: a cancelled
        // job never moves to `running`, so nothing is dialled, spent or said.
        if (!setImgRunning(imgJobId)) {
          logger.info('image_create: not dialling: the job is no longer queued (stopped or cancelled)', {
            requestId, requesterId: agentId,
          });
          return;
        }

        logger.info('image_create: generating image', {
          requestId, requesterId: agentId, modelId: imageModelId, aspectRatio: ask.aspectRatio,
          waitedForIdleMs: Date.now() - waitStart,
        });

        const dialled = Date.now();
        const result = await generateImage({
          agentId,
          modelId: imageModelId,
          prompt: fullPrompt,
          ask,
        });
        // Every answer the provider charged for is recorded, also one that made nothing; a stop records nothing.
        if (result.usage) {
          try {
            recordCost({ agentId, modelId: imageModelId, providerId: modelChoice.providerId, ...result.usage, latencyMs: Date.now() - dialled,
              requestType: 'image_generation', units: result.ok ? result.megapixels : undefined });
          } catch { /* best effort */ }
        }

        if (!result.ok) {
          // Honest stop identity: the user's own button is not a generation failure.
          // No `failed` row, no error column, no failure notice for work the user stopped.
          if (result.code === 'STOPPED') {
            setImgCancelled(imgJobId);
            logger.info('image_create: cancelled: the user stopped this agent mid-generation', {
              requestId, requesterId: agentId,
            });
            return;
          }

          logger.error('image_create: generation failed', {
            requestId, code: result.code, error: result.error,
          });

          await failed(result.error);
          return;
        }

        setImgSucceeded(imgJobId, { assetPath: result.files[0].filePath });
        await deliverMedia({ kind: 'image', agentId, jobId: imgJobId, title: rawTitle || null, files: result.files, notes: result.notes, ...request });
        logger.info('image_create: image delivered', { requestId, requesterId: agentId, files: result.files.length });

      } catch (err) {
        logger.error('image_create: unexpected error in background generation', {
          requestId, error: err instanceof Error ? err.message : String(err),
        });
        await failed(err instanceof Error ? err.message : String(err));
      }
    })();

    // A model without vision gets a no-hallucination reminder; the image lands in
    // the chat regardless, only the agent's ability to describe it changes.
    let visionTail = '';
    try {
      const callerModel = ownModel(agentId);
      const callerCaps = callerModel ? getModelCapabilities(callerModel) : [];
      if (callerCaps.length > 0 && !callerCaps.includes('vision')) {
        visionTail =
          `\n\nNote: your current model does NOT support image input. The image will be delivered to ${userWords(currentAddress(agentId))} as an attachment and ${userWords(currentAddress(agentId))} will see it; you will NOT see it. ` +
          `Acknowledge delivery with a short message ("here's the image you asked for" or similar) but do NOT describe what is "in" the image as if you can see it, anything you write about its visual contents will be a hallucination.`;
      }
    } catch { /* skip tail on lookup failure */ }

    // State WHERE the image lands so the completion line is truthful: on an
    // iMessage turn the engine auto-texts the requester, so "check the dashboard"
    // is wrong there; on a dashboard turn it lands in the chat.
    const deliveryClause = triggeredByIMessage
      ? `When the result is ready (usually within a minute; SVG, layers, upscales and big sizes can take several minutes), the engine will post it to the dashboard AND text it to the person who asked over iMessage, no second turn from you. Your own words are what they get with it, so write that line in this turn, in your next reply (it is text only, no more tools run); do not tell them to "check the dashboard" (they are on iMessage and will receive the image itself), just say it is on the way.`
      : `When the result is ready (usually within a minute; SVG, layers, upscales and big sizes can take several minutes), the engine will post it directly to the chat with no caption of its own, no second turn from you. Your own words are what they get with it, so write that line in this turn, in your next reply (it is text only, no more tools run).`;
    content =
      `Image generation kicked off (request_id: ${requestId}). ${deliveryClause} ` +
      `The engine adds no caption: the line you write in this turn is the only text that arrives with the image.` +
      standInSentence(modelChoice) +
      visionTail;
    return { content, isError };
  },

  async "tts_create"({ agentId, name, args }) {
    let content = '';
    let isError = false;
    const isMusic = name === 'music_create';
    const promptText = isMusic
      ? (args.description as string | undefined)?.trim()
      : (args.text as string | undefined)?.trim();
    const voice = isMusic ? undefined : ((args.voice as string | undefined)?.trim() || undefined);
    const rawTitle = (args.title as string | undefined)?.trim() || undefined;

    if (!promptText) {
      content = `Error: ${isMusic ? 'description' : 'text'} is required.`;
      isError = true;
      return { content, isError };
    }

    const modelChoice = isMusic
      ? getEffectiveMusicGenModel()
      : getEffectiveAudioGenModel();
    if (!modelChoice) {
      content = isMusic
        ? `No music-generation model is configured. Go to ${settingsPath('musicModel')} and pick a music-capable model (e.g. Google Lyria). Tell ${userWords(currentAddress(agentId))} music generation is unavailable until this is configured, do not retry.`
        : `No audio-generation model is configured. Go to ${settingsPath('ttsModel')} and pick an audio-capable model. Tell ${userWords(currentAddress(agentId))} audio generation is unavailable until this is configured, do not retry.`;
      isError = true;
      return { content, isError };
    }

    const overLimit = limitRefusal(agentId, isMusic ? 'music' : 'audio', modelChoice.modelId, undefined, promptText);
    if (overLimit) return { content: overLimit, isError: true };

    // A voice outside the model's catalog is kicked back: the provider's voice enum
    // is closed, so character or age go into the spoken text, not the id.
    if (!isMusic && voice) {
      const catalog =
        getModelVoiceCatalog(modelChoice.modelId) ?? defaultVoiceCatalogFor(modelChoice.apiModelId);
      if (catalog && !isKnownVoice(catalog, voice)) {
        content = `"${voice}" is not a valid voice for this TTS model. Pick the closest id from: ${formatVoiceCatalog(catalog)}. The voice id sets only the base timbre, put character, accent, age, or emotion (gravelly, elderly, etc.) into the spoken text instead. Re-call tts_create with a valid voice id.`;
        isError = true;
        return { content, isError };
      }
    }

    const kind = isMusic ? 'music' : 'audio';
    const jobId = createGenerationJob({
      kind,
      agentId,
      modelId: modelChoice.modelId,
      providerId: modelChoice.providerId,
      prompt: promptText,
      title: rawTitle,
      voice,
    });

    auditLog(agentId, name, null, 'success',
      `Job ${jobId} queued (${kind}, ${promptText.length} chars)`);

    void enqueueAudioOrMusicJob(jobId);

    content =
      `${isMusic ? 'Music' : 'Audio'} generation started (job_id: ${jobId}). The engine is generating the asset in the background. When it's ready the engine will post it directly to the chat. You do NOT get a second turn and must NOT call ${name} again. The engine adds no caption: the words you write in this turn are the only text that arrives with the ${kind}, so write them now, in your next reply (it is text only, no more tools run).` +
      standInSentence(modelChoice);
    return { content, isError };
  },

  async "video_create"({ agentId, args }) {
    let content = '';
    let isError = false;
    const description = (args.description as string | undefined)?.trim();
    const rawTitle = (args.title as string | undefined)?.trim() || undefined;
    const refImageAttachmentId = (args.ref_image_attachment_id as string | undefined)?.trim() || undefined;

    if (!description) {
      content = 'Error: description is required.';
      isError = true;
      return { content, isError };
    }

    const modelChoice = getEffectiveVideoGenModel();
    if (!modelChoice) {
      content =
        `No video-generation model is configured. ` +
        `Go to ${settingsPath('videoModel')} and pick a video-capable model. ` +
        `Tell ${userWords(currentAddress(agentId))} video generation is unavailable until this is configured, do not retry.`;
      isError = true;
      return { content, isError };
    }

    if (modelChoice.source === 'failover') {
      content =
        `The video model chosen in Settings is not usable right now, so no video was started: the Dojo never starts a video on a stand-in model by itself. ` +
        `Ask ${userWords(currentAddress(agentId))} which video model to use (${settingsPath('videoModel')}), then call video_create again.`;
      isError = true;
      return { content, isError };
    }

    // Canonical params are engine-enforced at the boundary: a missing or
    // out-of-range value kicks the call back so the agent re-picks.
    const paramSpec =
      getModelGenerationParams(modelChoice.modelId) ?? defaultVideoSpecFor(modelChoice.apiModelId);
    const validation = validateCanonicalParams(paramSpec, VIDEO_CANONICAL_PARAMS, {
      duration: args.duration_seconds,
      aspect_ratio: args.aspect_ratio,
      resolution: args.resolution,
    });
    if (!validation.ok) {
      content =
        `Video parameters need fixing before I can start:\n- ${validation.errors.join('\n- ')}\n\n` +
        `Re-call video_create with corrected values.`;
      isError = true;
      return { content, isError };
    }

    const overLimit = limitRefusal(agentId, 'video', modelChoice.modelId, Number(validation.normalized.duration));
    if (overLimit) return { content: overLimit, isError: true };

    // Resolve an optional reference image to an absolute path.
    let refImagePath: string | undefined;
    if (refImageAttachmentId) {
      try {
        const resolved = resolveAttachmentPath(refImageAttachmentId);
        if (!resolved) {
          content = `Error: no attachment found with id ${refImageAttachmentId} for the reference image. The file may be stale or deleted.`;
          isError = true;
          return { content, isError };
        }
        if (!resolved.mimeType?.startsWith('image/')) {
          content = `Error: "${resolved.filename}" (attachment ${refImageAttachmentId}) is not a picture, so nothing was sent to the video service. Pass the id of an image attachment as the reference, or leave it out.`;
          return { content, isError: true };
        }
        refImagePath = resolved.path;
      } catch (err) {
        content = `Error: failed to resolve reference image: ${err instanceof Error ? err.message : String(err)}`;
        isError = true;
        return { content, isError };
      }
    }

    const handing = { agentId, usd: clipCharge(modelChoice.modelId, Number(validation.normalized.duration)).costUsd ?? 0 };
    submitting.add(handing);
    const submit = await submitVideoJob({
      modelId: modelChoice.modelId,
      agentId,
      prompt: description,
      title: rawTitle,
      paramSpec,
      canonicalParams: validation.normalized,
      refImagePath,
    }).finally(() => submitting.delete(handing));

    if (!submit.ok) {
      // Honest stop identity: a submit the user stopped is not a provider refusal,
      // and the model must not explain a failure that did not happen.
      if (submit.code === 'STOPPED') {
        auditLog(agentId, 'video_create', null, 'success', 'Not submitted: the user stopped this agent.');
        content = `${submit.error} The video was not submitted. End your turn.`;
        isError = true;
        return { content, isError };
      }
      auditLog(agentId, 'video_create', null, 'error', submit.error);
      content =
        `Video generation could not be started: ${submit.error}\n\n` +
        `Tell ${userWords(currentAddress(agentId))} briefly that the video couldn't be started. Do not retry automatically.`;
      isError = true;
      return { content, isError };
    }

    auditLog(agentId, 'video_create', null, 'success',
      `Job ${submit.jobId} queued (provider ${submit.providerJobId})`);

    // Broadcast the initial queued state so the dashboard indicator
    // appears immediately, then start polling.
    try {
      // The count comes from the module that owns the table.
      const activeRow = { n: countActiveVideoJobs() };
      broadcast({
        type: 'video_job:update',
        data: { id: submit.jobId, agentId, status: 'queued', prompt: description, activeCount: activeRow.n },
      });
    } catch { /* best effort */ }

    try {
      void enqueueVideoJob(submit.jobId); noteJobStartedIn(agentId, submit.jobId);   // loop guard: see wake-with-notice.ts
    } catch (err) {
      logger.error('video_create: failed to enqueue poller (job will resume on next boot)', {
        jobId: submit.jobId, error: err instanceof Error ? err.message : String(err),
      });
    }

    content =
      `Video generation started (job_id: ${submit.jobId}). The engine is generating the video in the background (1 to 10 min). When it's ready the engine will post it directly to the chat, you do NOT get a second turn and must NOT call video_create again. The engine adds no caption: the words you write in this turn are the only text that arrives with the video, so write them now, in your next reply (it is text only, no more tools run).`;
    return { content, isError };
  },

  async "transcribe_audio"({ agentId, args }) {
    let content = '';
    let isError = false;
    const attachmentId = (args.attachment_id as string | undefined)?.trim();
    let pathArg = (args.path as string | undefined)?.trim();
    const urlArgRaw = (args.url as string | undefined)?.trim();
    const language = (args.language as string | undefined)?.trim() || undefined;

    // Be forgiving: a file:// URL is just a path with a scheme.
    // Strip the scheme and treat it as a path.
    let urlArg = urlArgRaw;
    if (urlArg?.startsWith('file://')) {
      try {
        pathArg = pathArg ?? fileURLToPath(urlArg);
        urlArg = undefined;
      } catch { /* fall through to validation error below */ }
    }

    const sources = [attachmentId, pathArg, urlArg].filter((v) => v && v.length > 0);
    if (sources.length === 0) {
      content = 'Error: pass one of attachment_id (preferred), path, or url (https only).';
      isError = true;
      return { content, isError };
    }
    if (sources.length > 1) {
      content = 'Error: pass only ONE of attachment_id, path, or url, not multiple.';
      isError = true;
      return { content, isError };
    }

    // Resolved once: the limit is asked of this model, the audio goes to it, and it is billed.
    const choice = getEffectiveTranscriptionModel();
    if (choice?.kind === 'cloud') {
      const overLimit = limitRefusal(agentId, 'transcription', choice.modelId);
      if (overLimit) return { content: overLimit, isError: true };
    }

    // Resolve to a file on disk + mime + filename.
    let audio: RecordingFile;
    let dispose: (() => Promise<void>) | undefined;
    let mimeType: string;
    let filename: string;
    // What the audit line names this source as: the attachment id, the resolved
    // file path, or the url: whichever branch actually produced the audio.
    let sourceLabel: string;
    if (attachmentId) {
      const resolved = resolveAttachmentPath(attachmentId);
      if (!resolved) {
        content = `Error: no attachment found with id ${attachmentId}. The file may have been deleted or the id may be stale.`;
        isError = true;
        return { content, isError };
      }
      const kind = getFileCategory(resolved.mimeType ?? '', resolved.filename);
      if (kind !== 'audio' && kind !== 'video') {
        content = `Error: "${resolved.filename}" (attachment ${attachmentId}) is not a recording or a video, so nothing was transcribed. Pass the id of an audio or video attachment.`;
        return { content, isError: true };
      }
      try {
        audio = { path: resolved.path, blob: await effectFs.openAsBlob(resolved.path) };
      } catch (err) {
        content = `Error: failed to read attachment from disk: ${err instanceof Error ? err.message : String(err)}`;
        isError = true;
        return { content, isError };
      }
      mimeType = resolved.mimeType || 'audio/mpeg';
      filename = resolved.filename;
      sourceLabel = `attachment ${attachmentId}`;
    } else if (pathArg) {
      const resolvedPath = pathModule.resolve(resolvePath(pathArg));
      if (!effectFs.existsSync(resolvedPath)) {
        content = `Error: no file at ${resolvedPath}.`;
        isError = true;
        return { content, isError };
      }
      try {
        audio = { path: resolvedPath, blob: await effectFs.openAsBlob(resolvedPath) };
      } catch (err) {
        content = `Error: failed to read file: ${err instanceof Error ? err.message : String(err)}`;
        isError = true;
        return { content, isError };
      }
      filename = pathModule.basename(resolvedPath);
      const ext = pathModule.extname(filename).toLowerCase();
      mimeType =
        ext === '.mp3' ? 'audio/mpeg' :
        ext === '.wav' ? 'audio/wav' :
        ext === '.m4a' || ext === '.mp4' ? 'audio/mp4' :
        ext === '.ogg' || ext === '.opus' ? 'audio/ogg' :
        ext === '.webm' ? 'audio/webm' :
        ext === '.aac' ? 'audio/aac' :
        ext === '.flac' ? 'audio/flac' :
        'audio/mpeg';
      sourceLabel = `path ${resolvedPath}`;
    } else {
      const fetched = await fetchAudioUrl(agentId, urlArg!);
      if ('error' in fetched) {
        // Both arms of ONE tool render a user stop the same way: the stop sentence
        // stands bare, never prefixed `Error:` on the user's own button.
        content = fetched.stopped ? fetched.error : `Error: ${fetched.error}`;
        isError = true;
        return { content, isError };
      }
      audio = fetched;
      dispose = fetched.dispose;
      mimeType = fetched.mimeType;
      filename = fetched.filename;
      sourceLabel = `url ${urlArg}`;
    }

    let result: Awaited<ReturnType<typeof transcribeAudio>>;
    try {
      auditLog(agentId, 'transcribe_audio', sourceLabel.slice(0, 200), 'success',
        `Source ${sourceLabel}, ${audio.blob.size} bytes`);
      result = await transcribeAudio({ agentId, audio, mimeType, filename, language }, choice);
    } finally {
      await dispose?.().catch(err => logger.warn('Recording cleanup failed', { error: String(err) }));
    }
    if (!result.ok) {
      // Honest stop identity: the user's button is not a transcription failure.
      content = result.code === 'STOPPED' ? result.error : `Transcription failed: ${result.error}`;
      isError = true;
      return { content, isError };
    }

    // Cost: local engines are free and skip recordCost entirely; a synthetic id
    // would write $0 rows that clutter the ledger (the tracker keys off the row).
    if (choice?.kind === 'cloud') {
      try {
        recordCost({
          agentId,
          modelId: choice.modelId,
          providerId: choice.providerId,
          inputTokens: 0,
          outputTokens: 0,
          latencyMs: result.latencyMs,
          requestType: 'transcription',
          units: clipCharge(choice.modelId, result.durationSeconds ?? undefined).units,
        });
      } catch { /* best effort */ }
    }

    logger.info('transcribe_audio: success', {
      requesterId: agentId,
      mode: result.costMode,
      providerId: result.providerId,
      apiModelId: result.apiModelId,
      textLength: result.text.length,
      durationSeconds: result.durationSeconds,
      latencyMs: result.latencyMs,
    });

    // The transcript is a normal tool result; the agent decides what to do with it.
    // It is wrapped in a fenced `source/transcript` block so a verbatim paste lands
    // in the dashboard's word-wrapped "source" container with a Copy button. Not a
    // code block: transcripts must not horizontal-scroll.
    if (result.text.length > 0) {
      content =
        `Transcription of "${filename}" (engine: ${result.apiModelId}).\n` +
        `If you paste the transcript to ${userWords(currentAddress(agentId))}, paste it verbatim INSIDE a fenced \`\`\`source/transcript ... \`\`\` block. Do not paraphrase the words unless ${userWords(currentAddress(agentId))} asks for a summary.\n\n` +
        `\`\`\`source/transcript\n${outsideSpan(result.text)}\n\`\`\``;   // only the words are outside text
    } else {
      content = `Transcription of "${filename}" (engine: ${result.apiModelId}): no detectable speech.`;
    }
    return { content, isError };
  },

} satisfies Record<string, ToolHandler>;

// The table is keyed on the dispatch key: `tts_create` and `music_create` must
// resolve to the SAME function, because the one body branches on `name`.
export const mediaHandlers: ToolHandlerMap = {
  ...handlers,
  music_create: handlers.tts_create,
};
