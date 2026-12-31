import { fitPrompt, watchPrompt } from '../lib/measure';
import {
  useState,
  useRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  type KeyboardEvent,
  type ClipboardEvent,
  type ChangeEvent,
} from 'react';
import { usePhone } from '../hooks/useViewport';
import { RoomTools } from './RoomTools';
import { Button, Icon } from './ui';
import { createPortal } from 'react-dom';
import { UPLOAD_FILE_CAP_BYTES, UPLOAD_MESSAGE_CAP_BYTES, type ReplyReference } from '@dojo/shared';
import { useActiveAgent } from './ActiveAgentProvider';
import { ReplyTag } from './ReplyReference';
import * as api from '../lib/api';
import type { AttachmentInfo } from '../lib/api';
import { useVoiceMode } from '../hooks/useVoiceMode';
import { VoiceFirstRunModal } from './VoiceFirstRunModal';
import { useDojoOrb } from './orb/OrbProvider';
import { useToast } from '../hooks/useToast';
import { usePresence } from './PresenceProvider';
import { composerStopControl } from '../lib/stop-affordance';
import { useAgentState } from '../hooks/useAgentScopedState';
import { FileTag, formatFileSize, truncateName, useRestoredDraft, FILES_ONLY, type RefusedDraft } from './composer-restore';
import { isPlainEnter } from '../lib/enter-key';
import { prefersReducedMotion } from '../lib/theme';

const ACCEPTED_EXTENSIONS = '.png,.jpg,.jpeg,.gif,.webp,.heic,.heif,.pdf,.txt,.md,.csv,.json,.xml,.doc,.docx,.xls,.xlsx,.pptx,.js,.ts,.tsx,.jsx,.py,.html,.css,.sh,.yaml,.yml,.toml,.env,.sql,.rs,.go,.java,.rb,.php,.swift,.kt,.c,.cpp,.h,.mp3,.wav,.m4a,.aac,.ogg,.opus,.flac,.webm,.mp4,.mov,.mkv,.avi';
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

interface PendingFile {
  file: File;
  previewUrl?: string;
}

interface Dojo3ComposerProps {
  agentId: string;
  onSend: (content: string, attachments?: AttachmentInfo[], reply?: ReplyReference, id?: string) => void;
  isWorking?: boolean;
  /** Something is stoppable though no turn runs. Separate from `isWorking` on
   *  purpose: this adds a stop BESIDE send instead of taking its seat, because
   *  the agent is free and must stay messageable. The rule is `lib/stop-affordance.ts`. */
  canStop?: boolean;
  onStop?: () => void;
  placeholder?: string;
  /** Messages the server refused, handed back so the owner can edit and resend. */
  refused?: RefusedDraft[];
  /** Told which of them are back in the box. */
  onRestored?: (back: RefusedDraft[]) => void;
  /** Files another part of the page hands in (the quick-chat window picture). Each array is added once. */
  incomingFiles?: File[];
  /** The box changed height; the page has already made room for it. */
  onResize?: () => void;
}

const WAVE_BARS = 18;

export function Dojo3Composer({
  agentId,
  onSend,
  isWorking,
  canStop,
  onStop,
  placeholder,
  refused = [],
  onRestored = () => {},
  incomingFiles,
  onResize,
}: Dojo3ComposerProps) {
  // Unsent work stays with the agent it was written for.
  const [input, setInput] = useAgentState(agentId, '', 'reload');
  const [pendingFiles, setPendingFiles] = useAgentState<PendingFile[]>(agentId, [], true);
  const [uploading, setUploading] = useAgentState(agentId, false, true);
  const [mode, setMode] = useAgentState<'text' | 'file'>(agentId, 'text', true);
  const [dragOver, setDragOver] = useState(false);
  const restored = useRestoredDraft(agentId, refused, onRestored, input, uploading, setInput);

  const composerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const moteRafRef = useRef<number | null>(null);
  const moteNodeRef = useRef<HTMLDivElement | null>(null);
  /* Mirror of `pendingFiles` for `addFiles`, which must read the already-staged
     files OUTSIDE the state updater (see there). */
  const pendingRef = useRef(pendingFiles);
  pendingRef.current = pendingFiles;

  const { agentName, replies, setReply } = useActiveAgent();
  const reply = replies?.[agentId];
  const voice = useVoiceMode({ agentId, reply: reply && { id: reply.id, sent: () => setReply(agentId, undefined) } });
  const dojoOrb = useDojoOrb();
  const { warning: toastWarning, info: toastInfo } = useToast();
  const { presence, isAway, toggle: togglePresence } = usePresence();

  /* ---- voice session timing + wave ---- */
  const [stageEl, setStageEl] = useState<HTMLElement | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const voiceStartRef = useRef<number | null>(null);
  const waveRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const waveRafRef = useRef<number | null>(null);
  const transcriptRef = useRef<HTMLSpanElement | null>(null);
  const transcriptHideRef = useRef<number | null>(null);
  const prevTranscriptRef = useRef('');
  const [displayTranscript, setDisplayTranscript] = useState('');
  const [transcriptShown, setTranscriptShown] = useState(false);

  // Live transcript for the voice capsule: the in-progress partial while the
  // user speaks, falling back to the last finalized utterance between turns.
  const transcriptText = voice.partialTranscript ?? voice.lastTranscript ?? '';

  /* Resolve the portal target for the voice capsule once mounted. Portal into
     the stage's MAIN column (not the full stage row) so the capsule stays
     centered on the chat/orb and shifts left with them when the canvas dock
     opens. Falls back to the full stage if main isn't found. */
  useEffect(() => {
    const main =
      (composerRef.current?.closest('.dojo3-stage__main') as HTMLElement | null) ??
      (composerRef.current?.closest('.dojo3-stage') as HTMLElement | null);
    setStageEl(main);
  }, []);

  /* Track when the session went live so the timer can count up. */
  useEffect(() => {
    if (voice.enabled) {
      if (voiceStartRef.current == null) voiceStartRef.current = performance.now();
    } else {
      voiceStartRef.current = null;
      setElapsed(0);
    }
  }, [voice.enabled]);

  /* Surface the live transcript: keep it visible as words land, then fade it
     out a couple seconds after the user stops. The pill stays a fixed size;
     only the text below the waveform fades. */
  useEffect(() => {
    if (!transcriptText) return;
    setDisplayTranscript(transcriptText);
    setTranscriptShown(true);
    if (transcriptHideRef.current) clearTimeout(transcriptHideRef.current);
    transcriptHideRef.current = window.setTimeout(() => setTranscriptShown(false), 2500);
  }, [transcriptText]);
  useEffect(() => () => { if (transcriptHideRef.current) clearTimeout(transcriptHideRef.current); }, []);

  /* Side-scroll the transcript so the newest words sit at the right edge and
     older text slides off to the left. Pin the text's right end to the
     container's right edge; the CSS transition on the span makes the slide
     smooth. A new utterance (text that isn't an extension of the previous one)
     snaps into place instead of visibly rewinding from the old position. */
  useEffect(() => {
    const span = transcriptRef.current;
    const wrap = span?.parentElement;
    if (!span || !wrap) return;
    const isAppend =
      prevTranscriptRef.current.length > 0 && displayTranscript.startsWith(prevTranscriptRef.current);
    prevTranscriptRef.current = displayTranscript;
    const dx = Math.round(wrap.clientWidth - span.scrollWidth);
    if (isAppend) {
      span.style.transform = `translateX(${dx}px)`;
    } else {
      const prevTransition = span.style.transition;
      span.style.transition = 'none';
      span.style.transform = `translateX(${dx}px)`;
      void span.offsetWidth; // force reflow so the snap lands before re-enabling transition
      span.style.transition = prevTransition;
    }
  }, [displayTranscript]);

  /* RAF loop: timer + center-weighted waveform driven by audioLevel. */
  useEffect(() => {
    if (!voice.enabled) return;
    const reduced = prefersReducedMotion();
    const loop = () => {
      const t0 = voiceStartRef.current;
      if (t0 != null) setElapsed((performance.now() - t0) / 1000);
      const bars = waveRefs.current;
      const n = WAVE_BARS;
      const phase = performance.now() / 1000;
      for (let i = 0; i < n; i++) {
        const bar = bars[i];
        if (!bar) continue;
        const c = (i - (n - 1) / 2) / ((n - 1) / 2);
        const envC = Math.cos((c * Math.PI) / 2); // taller in the middle
        let live: number;
        if (voice.muted) {
          live = 0.1;
        } else if (reduced) {
          live = 0.4;
        } else {
          const lvl = Math.min(1, voice.audioLevel * 1.6);
          const shimmer =
            0.5 +
            0.5 * Math.abs(Math.sin(phase * 6.3 + i * 0.9) * 0.6 + Math.sin(phase * 11.7 + i * 1.7) * 0.4);
          live = 0.18 + 0.82 * lvl * shimmer;
        }
        bar.style.transform = `scaleY(${Math.max(0.08, envC * live)})`;
      }
      waveRafRef.current = requestAnimationFrame(loop);
    };
    waveRafRef.current = requestAnimationFrame(loop);
    return () => {
      if (waveRafRef.current != null) cancelAnimationFrame(waveRafRef.current);
      waveRafRef.current = null;
    };
  }, [voice.enabled, voice.muted, voice.audioLevel]);

  /* ---- orb <- voice ---- */
  /* The orb's state follows the voice session (listening while you speak,
     speaking while the agent talks, thinking while it processes); with no voice
     session it falls back to the agent's working flag. The composer owns this
     because it's the one place that has both signals. */
  useEffect(() => {
    if (!voice.enabled) {
      dojoOrb.setState(isWorking ? 'thinking' : 'idle');
      return;
    }
    const s =
      voice.state === 'speaking' ? 'speaking'
      : voice.state === 'listening' || voice.state === 'capturing' ? (voice.muted ? 'muted' : 'listening')
      : voice.state === 'connecting' || voice.state === 'transcribing' || voice.state === 'waiting' ? 'thinking'
      : 'idle'; // idle / passive / error
    dojoOrb.setState(s);
  }, [voice.enabled, voice.state, voice.muted, isWorking, dojoOrb]);

  /* Live reactivity: while you're actually speaking, drive the orb's pulse from
     the real mic level instead of the canned envelope; otherwise release it. */
  useEffect(() => {
    const live = voice.enabled && !voice.muted && (voice.state === 'listening' || voice.state === 'capturing');
    dojoOrb.setEnv(live ? voice.audioLevel : null);
  }, [voice.enabled, voice.state, voice.muted, voice.audioLevel, dojoOrb]);

  /* Surface voice failures (mic blocked, no mic, connection lost, ...) as a
     notification instead of a silent console error. The hook formats errors as
     "detail: message"; show just the human message. */
  const lastVoiceErr = useRef<string | null>(null);
  useEffect(() => {
    if (!voice.error) { lastVoiceErr.current = null; return; }
    if (voice.error === lastVoiceErr.current) return;
    lastVoiceErr.current = voice.error;
    toastWarning(voice.error.replace(/^[a-z_]+:\s*/, ''));
  }, [voice.error, toastWarning]);

  /* Surface non-fatal voice notices (e.g. cloud voice fell back to local for a
     reply) as a plain info toast. Ref-deduped like the error path so React
     StrictMode's double-invoke in dev doesn't double-toast. */
  const lastVoiceNotice = useRef<{ text: string } | null>(null);
  useEffect(() => {
    if (!voice.notice) { lastVoiceNotice.current = null; return; }
    if (voice.notice === lastVoiceNotice.current) return;
    lastVoiceNotice.current = voice.notice;
    toastInfo(voice.notice.text);
  }, [voice.notice, toastInfo]);

  /* ---- file handling ---- */
  /* Who gets in is decided BEFORE the updater, not inside it. React may run an
     updater twice (StrictMode), so nothing is minted (`createObjectURL`) in
     there: an extra run would leak a preview address nothing would revoke.
     The files already staged come from `pendingRef` for the same reason. */
  const addFiles = useCallback((files: FileList | File[]) => {
    const fileArray = Array.from(files);
    const accepted: PendingFile[] = [];
    const overSize: string[] = []; // too big by itself (1 GB)
    const overTotal: string[] = []; // no room left in the message (2 GB)
    let totalSize = pendingRef.current.reduce((sum, pf) => sum + pf.file.size, 0);
    for (let i = 0; i < fileArray.length; i++) {
      const file = fileArray[i];
      if (file.size > UPLOAD_FILE_CAP_BYTES) { overSize.push(file.name); continue; }
      if (totalSize + file.size > UPLOAD_MESSAGE_CAP_BYTES) {
        // This file and everything after it are not attached: the budget is
        // full. Name them all instead of letting them vanish.
        overTotal.push(...fileArray.slice(i).map((f) => f.name));
        break;
      }
      totalSize += file.size;
      const pf: PendingFile = { file };
      if (IMAGE_TYPES.has(file.type)) pf.previewUrl = URL.createObjectURL(file);
      accepted.push(pf);
    }
    if (accepted.length > 0) {
      pendingRef.current = [...pendingRef.current, ...accepted]; // a second call before the next render must see these
      setPendingFiles((prev) => [...prev, ...accepted]);
    }
    // Files are staged: return to the text composer so the user can type a
    // message; the attachments show as tiny thumbnails next to the input.
    setMode('text');
    // A refusal nobody hears is a file that vanished: name what did not make
    // it and the limit that stopped it.
    if (overSize.length > 0) {
      toastWarning(overSize.length === 1
        ? `${overSize[0]} is over the 1 GB limit`
        : `${overSize.length} files were not attached (over the size limit)`);
    }
    if (overTotal.length > 0) {
      toastWarning(overTotal.length === 1
        ? `${overTotal[0]} would go over the 2 GB total limit`
        : `${overTotal.length} files were not attached (over the 2 GB total limit)`);
    }
    // The success smile is for a file that actually landed.
    if (accepted.length > 0) dojoOrb.setEmotion('success');
  }, [dojoOrb, setPendingFiles, setMode, toastWarning]);

  /* Each handed-in array is added once: `addFiles` changes identity, so the
     ref of the last array is what stops a second add. */
  const handledIncomingRef = useRef<File[] | undefined>(undefined);
  useEffect(() => {
    if (!incomingFiles || incomingFiles.length === 0) return;
    if (handledIncomingRef.current === incomingFiles) return;
    handledIncomingRef.current = incomingFiles;
    addFiles(incomingFiles);
  }, [incomingFiles, addFiles]);

  const removeFile = useCallback((index: number) => {
    setPendingFiles((prev) => {
      const removed = prev[index];
      if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
      return prev.filter((_, i) => i !== index);
    });
    // The setter belongs to the agent on screen: without it this keeps the one
    // from the first render and the X writes to that agent's slot instead.
  }, [setPendingFiles]);

  const phone = usePhone();
  const [shortHint, setShortHint] = useState(false);
  const autoGrowInput = useCallback(() => {
    const field = inputRef.current;
    if (!field) return;
    setShortHint(field.clientWidth > 0 && field.clientWidth < 300);
    fitPrompt(field, phone);
  }, [phone]);
  useLayoutEffect(() => { autoGrowInput(); }, [input, placeholder, mode, autoGrowInput]);
  useEffect(() => {
    if (inputRef.current) return watchPrompt(inputRef.current, autoGrowInput);
  }, [autoGrowInput]);

  // The browser drops the caret from the hidden text layer; the box gets it back when it returns.
  const hadCaretRef = useRef(false);
  useLayoutEffect(() => {
    if (mode === 'file') hadCaretRef.current = document.activeElement === inputRef.current;
    else if (hadCaretRef.current && document.activeElement === document.body) inputRef.current?.focus();
  }, [mode]);

  const answering = useRef<ReplyReference>();
  // A new reference puts him in the box, after whatever he had already written there.
  useEffect(() => {
    const field = inputRef.current;
    if (!field || !reply || answering.current === reply) return;
    answering.current = reply;
    setMode('text');
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
  }, [reply, setMode]);

  /* What stands above the box takes its room from its real height, so a tall draft covers nothing. */
  useEffect(() => {
    const box = composerRef.current;
    const stage = box?.parentElement;
    if (!box || !stage) return;
    const observer = new ResizeObserver(() => {
      const height = box.offsetHeight;
      stage.style.setProperty('--composer-h', `${height}px`);
      stage.toggleAttribute('data-tall-draft', height > 112);
      onResize?.();
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [onResize]);

  /* Cleanup preview URLs + animation frames on unmount. */
  useEffect(() => {
    return () => {
      pendingRef.current.forEach((pf) => {
        if (pf.previewUrl) URL.revokeObjectURL(pf.previewUrl);
      });
      if (moteRafRef.current != null) cancelAnimationFrame(moteRafRef.current);
      if (moteNodeRef.current) moteNodeRef.current.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---- the light mote: pill top-center up into the orb ---- */
  const launchMote = useCallback(() => {
    if (prefersReducedMotion()) {
      dojoOrb.pulse();
      return;
    }
    const stageNode = composerRef.current?.closest('.dojo3-stage') as HTMLElement | null;
    const pill = composerRef.current?.querySelector('.composer__body') as HTMLElement | null;
    const orbHit = stageNode?.querySelector('.dojo3-orb-hit') as HTMLElement | null;
    if (!stageNode || !pill || !orbHit) {
      dojoOrb.pulse();
      return;
    }
    const stageRect = stageNode.getBoundingClientRect();
    const pillRect = pill.getBoundingClientRect();
    const orbRect = orbHit.getBoundingClientRect();

    // coordinates relative to the (positioned) stage element
    const x0 = pillRect.left + pillRect.width / 2 - stageRect.left;
    const y0 = pillRect.top + 4 - stageRect.top;
    const x1 = orbRect.left + orbRect.width / 2 - stageRect.left;
    const y1 = orbRect.top + orbRect.height / 2 - stageRect.top;
    const cxm = x0 + (x1 - x0) * 0.5 + 60; // gentle arc to the right
    const cym = y0 + (y1 - y0) * 0.42; // above the midpoint

    const mote = document.createElement('div');
    mote.className = 'mote';
    stageNode.appendChild(mote);
    moteNodeRef.current = mote;

    const t0 = performance.now();
    const step = () => {
      const p = Math.min(1, (performance.now() - t0) / 650);
      const e = p * p * (3 - 2 * p); // smoothstep ease
      const x = (1 - e) * (1 - e) * x0 + 2 * (1 - e) * e * cxm + e * e * x1;
      const y = (1 - e) * (1 - e) * y0 + 2 * (1 - e) * e * cym + e * e * y1;
      mote.style.left = `${x - 5}px`;
      mote.style.top = `${y - 5}px`;
      mote.style.opacity = p > 0.85 ? String(1 - (p - 0.85) / 0.15) : '1';
      if (p < 1) {
        moteRafRef.current = requestAnimationFrame(step);
      } else {
        mote.remove();
        if (moteNodeRef.current === mote) moteNodeRef.current = null;
        moteRafRef.current = null;
        dojoOrb.pulse();
      }
    };
    moteRafRef.current = requestAnimationFrame(step);
  }, [dojoOrb]);

  /* ---- submit ---- */
  const handleSend = useCallback(async () => {
    const content = input.trim();
    if (!content && pendingFiles.length === 0 && restored.kept.length === 0) return;
    if (uploading) return;

    const sentKept = restored.kept;
    let attachments: AttachmentInfo[] | undefined = restored.kept.length ? restored.kept : undefined;

    if (pendingFiles.length > 0) {
      setUploading(true);
      const result = await api.uploadFiles(agentId, pendingFiles.map((pf) => pf.file));
      setUploading(false);
      if (!result.ok) {
        toastWarning(result.error || 'Upload failed, your files were not attached. Try again.');
        return;
      }
      attachments = [...(attachments ?? []), ...result.data];
      pendingFiles.forEach((pf) => {
        if (pf.previewUrl) URL.revokeObjectURL(pf.previewUrl);
      });
      // A file dropped or pasted during the upload waits for the next message.
      setPendingFiles((prev) => prev.filter((pf) => !pendingFiles.includes(pf)));
    }

    setInput('');
    restored.drop(sentKept);
    setMode('text');
    launchMote();
    dojoOrb.setState('thinking');
    if (reply) setReply(agentId, undefined);
    onSend(content || FILES_ONLY, attachments, reply, restored.idFor(content || FILES_ONLY, attachments, reply));
  }, [input, pendingFiles, restored.kept, restored.idFor, uploading, agentId, reply, setReply, launchMote, dojoOrb, onSend]);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isPlainEnter(e)) {
      e.preventDefault();
      void handleSend();
    }
  };

  /* ---- attach orbit ---- */
  const toggleAttach = () => {
    setMode((m) => (m === 'file' ? 'text' : 'file'));
  };

  const openFilePicker = () => fileInputRef.current?.click();

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      addFiles(e.target.files);
      e.target.value = '';
    }
  };

  /* ---- a file dragged over or dropped anywhere on the room's main column ---- */
  useEffect(() => {
    if (!stageEl) return;
    const drag = (e: DragEvent) => {
      // Words and cards dragged inside the Dojo are not ours to take.
      if (!e.dataTransfer?.types.includes('Files')) return;
      if (e.type === 'dragleave') {
        if (stageEl.contains(e.relatedTarget as Node | null)) return;
        setDragOver(false);
        setMode('text');
        return;
      }
      e.preventDefault();
      setMode('file');
      setDragOver(e.type === 'dragover');
      if (e.type === 'drop') addFiles(e.dataTransfer.files);
    };
    const kinds = ['dragover', 'dragleave', 'drop'] as const;
    kinds.forEach((k) => stageEl.addEventListener(k, drag));
    return () => kinds.forEach((k) => stageEl.removeEventListener(k, drag));
  }, [stageEl, addFiles, setMode]);

  /* ---- paste-to-attach (images) ---- */
  const handlePaste = (e: ClipboardEvent) => {
    const items = e.clipboardData?.items;
    // Copied cells come with a picture of themselves; the words are what he pastes.
    if (!items || /<table/i.test(e.clipboardData.getData('text/html'))) return;
    const imageFiles: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) imageFiles.push(file);
      }
    }
    if (imageFiles.length > 0) {
      setMode('file');
      addFiles(imageFiles);
    }
  };

  /* ---- voice / stop orbit ---- */
  const handleVoiceClick = () => {
    if (!voice.enabled) {
      // Catch the insecure-context case up front (before the model-setup
      // flow): mic access needs HTTPS or localhost, so on a plain http:// LAN
      // address it's blocked. A friendly notification beats a console error.
      if (typeof window !== 'undefined' && !window.isSecureContext) {
        toastWarning('Voice needs a secure address. Open the Dojo over https, or on the Mac it runs on.');
        return;
      }
      void voice.toggle();
    } else {
      void voice.toggleMute();
    }
  };

  // ONE ANSWER, from the rule the server suite drives. "Never both buttons at
  // once" is an invariant; two independent `&&`s in the JSX below are one edit from breaking it.
  const stopControl = composerStopControl({
    isWorking: !!isWorking, canStop: !!canStop, hasHandler: !!onStop,
  });
  const showStop = stopControl === 'instead-of-send';
  const showBackgroundStop = stopControl === 'beside-send';

  const mm = Math.floor(elapsed / 60);
  const ss = String(Math.floor(elapsed % 60)).padStart(2, '0');
  const timerLabel = `${mm}:${ss}`;

  const presenceTip = isAway ? 'Out: urgent approvals are texted. Tap to come back in.' : 'In the dojo. Tap to step out.';
  const voiceTip = !voice.enabled ? 'Start voice session' : voice.muted ? 'Unmute microphone' : 'Mute microphone';

  const canSend = !uploading && (input.trim().length > 0 || pendingFiles.length > 0 || restored.kept.length > 0);

  return (
    <>
      <div
        ref={composerRef}
        className="composer"
        aria-busy={uploading}
        data-unsaved={!!input.trim() || pendingFiles.length > 0 || restored.kept.length > 0 || !!reply}
        data-mode={mode}
      >
        {reply && <ReplyTag reply={reply} to={agentName} onRemove={() => setReply(agentId, undefined)} />}
        <RoomTools />
        {/* ATTACH: toggles the in-box drop zone */}
        <Button
          kind="icon"
          id="attachBtn"
          tip={mode === 'file' ? 'Close attachments' : 'Attach files'}
          aria-pressed={mode === 'file'}
          onClick={toggleAttach}
          onPointerDown={(e) => e.preventDefault()}
        >
          <Icon name={mode === 'file' ? 'x' : 'clip'} />
        </Button>

        {/* BODY: the message area, cross-fading text / file (drop-zone) layers */}
        <div className="composer__body">
          {uploading && <div className="t-desc" role="status">Uploading files…</div>}
          <div className="composer__layer composer__layer--text" hidden={mode !== 'text'}>
            {restored.node}
            {pendingFiles.length > 0 && (
              <div className="composer__thumbs" aria-label="Attached files">
                {pendingFiles.map((pf, i) => (
                  <FileTag
                    key={`thumb-${pf.file.name}-${i}`}
                    name={pf.file.name}
                    detail={`${pf.file.name} (${formatFileSize(pf.file.size)})`}
                    preview={pf.previewUrl}
                    label={pf.previewUrl ? undefined : truncateName(pf.file.name)}
                    onRemove={uploading ? undefined : () => removeFile(i)}
                  />
                ))}
              </div>
            )}
            <label className="composer__prompt">
              <textarea
                ref={inputRef}
                id="composerInput"
                aria-label={placeholder ?? 'Message the Dojo'}
                className="composer__input"
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                placeholder={uploading ? '' : shortHint ? 'Message' : placeholder ?? 'Message the Dojo'}
                disabled={uploading}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          </div>
          <div className="composer__layer composer__layer--file" hidden={mode !== 'file'}>
            <button
              type="button"
              className={`empty composer__drop ${dragOver ? 'is-over' : ''}`}
              onClick={openFilePicker}
            >
              <span className="inline-flex items-center gap-2"><Icon name="clip" />Drop files here or click to browse</span>
            </button>
            {pendingFiles.length > 0 && (
            <div className="composer__chips">
              {pendingFiles.map((pf, i) => (
                <FileTag
                  key={`${pf.file.name}-${i}`}
                  name={pf.file.name}
                  label={truncateName(pf.file.name)}
                  size={formatFileSize(pf.file.size)}
                  onRemove={uploading ? undefined : () => removeFile(i)}
                />
              ))}
            </div>
            )}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={ACCEPTED_EXTENSIONS}
              onChange={handleFileChange}
              hidden
            />
          </div>
        </div>

        {/* BAR: presence + voice / send-or-stop (right) */}
        <div className="composer__bar">
          {/* Presence (in-dojo / away) matters only with iMessage on: while out,
              an urgent Healer approval is texted instead of waiting in Vitals.
              Hidden otherwise. */}
          {presence?.imessageConfigured && (
          <Button
            kind="word"
            small
            tip={presenceTip}
            aria-label={presenceTip}
            aria-pressed={isAway}
            onClick={() => { void togglePresence(); }}
            onPointerDown={(e) => e.preventDefault()}
          >
            <span className={`dot ${isAway ? 'dot--off' : ''}`} aria-hidden="true" />
            {isAway ? 'Out' : 'In the Dojo'}
          </Button>
          )}

          <div className="composer__actions">
            {/* VOICE: filled while the microphone is live */}
            <Button
              kind={voice.enabled && !voice.muted ? 'main' : 'icon'}
              id="voiceBtn"
              tip={voiceTip}
              aria-label={voiceTip}
              aria-pressed={voice.enabled}
              onClick={handleVoiceClick}
              onPointerDown={(e) => e.preventDefault()}
            >
              <Icon name={voice.muted ? 'mic-off' : 'mic'} className={voice.muted ? 'text-error-ink' : ''} />
            </Button>

            {/* STOP FOR WORK THAT OUTLIVED THE TURN. Beside send, not instead of it:
                the agent is idle and messageable, and the render can still be cut. */}
            {showBackgroundStop && (
              <Button kind="icon" tip="Stop background job" onClick={onStop} onPointerDown={(e) => e.preventDefault()}>
                <Icon name="stop" />
              </Button>
            )}

            {/* SEND: becomes STOP while the agent is working */}
            {showStop ? (
              <Button kind="main" tip="Stop" aria-label="Stop" onClick={onStop} onPointerDown={(e) => e.preventDefault()}>
                <Icon name="stop" />
              </Button>
            ) : (
              <Button
                kind="main"
                tip="Send"
                aria-label="Send message"
                disabled={!canSend}
                onClick={() => { void handleSend(); }}
                onPointerDown={(e) => e.preventDefault()}
              >
                <Icon name="send" />
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Keep voice controls in the same column when the canvas opens. */}
      {stageEl &&
        createPortal(
          <div
            className={`voice-capsule ${voice.enabled ? 'is-open' : ''} ${voice.muted ? 'is-muted' : ''}`}
            role="group"
            aria-label="Voice session"
          >
            <div className="voice-capsule__main">
              <span className="voice-capsule__timer">{timerLabel}</span>
              {voice.muted && <span className="t-desc">Muted</span>}
              <div className="voice-capsule__wave" aria-hidden="true">
                {Array.from({ length: WAVE_BARS }).map((_, i) => (
                  <span
                    key={i}
                    ref={(el) => {
                      waveRefs.current[i] = el;
                    }}
                  />
                ))}
              </div>
              <Button kind="word" aria-label="End voice session" tip="End voice session" className="voice-capsule__end" onClick={() => { void voice.stop(); }}>
                End
              </Button>
            </div>
            <div
              className={`voice-capsule__transcript ${transcriptShown ? 'is-visible' : ''}`}
              aria-live="polite"
            >
              <span ref={transcriptRef}>{displayTranscript}</span>
            </div>
          </div>,
          stageEl,
        )}

      {/* First-run voice setup modal */}
      {voice.setupNeeded && (
        <VoiceFirstRunModal
          onComplete={() => { void voice.completeSetup(); }}
          onCancel={voice.cancelSetup}
        />
      )}
    </>
  );
}
