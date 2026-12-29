import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
  type ReactNode,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { NEW_SESSION_DIVIDER, type Message, type WsEvent, type ChatToolCallEvent } from '@dojo/shared';
import * as api from '../lib/api';
import { useWebSocket } from '../hooks/useWebSocket';
import { useRequestGuard } from '../lib/load-guard';
import { filePathForUrl } from './TechniqueDetailTabs';

/*
 * Technique-session fusion: building or editing a technique happens in the
 * persistent dojo3 chat, not a separate page. The chat BECOMES the trainer
 * conversation (slides left) and the Technique Mat docks on the right. This
 * provider owns everything trainer-specific so <Chat> only has to (a) target
 * the trainer while a session is active, (b) prepend build/edit context to
 * the first outgoing message, and (c) strip that context from the user bubble.
 * Default state is inactive: with no session, the chat behaves normally.
 */

interface MatFields {
  displayName: string;
  description: string;
  tags: string[];
  instructions: string;
}

export interface CanvasState extends MatFields {
  name: string;
  /** What the Trainer or the server last wrote: a field that differs from it was changed on the Mat. */
  written: MatFields;
  /** The stored state; unset until the technique exists. */
  state?: string;
  /** Set when the Dojo learned it from past work. */
  learnedFrom?: string | null;
  /** A learned draft as the Mat last read it; publishing it approves that and nothing newer. */
  reviewRevision?: string;
  /** `added`: put on the Mat and not yet saved; `was`: the stored file it stands in for. */
  files: MatFile[];
}

export interface MatFile {
  path: string;
  content?: string;
  added?: boolean;
  was?: MatFile;
}

// ── Context injected as the first user message ──

const BUILDER_CONTEXT = `I want to build a new technique for the dojo. Help me create it step by step.

When we have enough detail, use the save_technique tool to create it. I can see the technique canvas updating in real-time on my screen, so as you refine the technique, call save_technique to update the canvas.

Guide me through:
1. What should the technique be called? (a short slug name and a display name)
2. What does the technique do? (description)
3. What are the step-by-step instructions? (this becomes TECHNIQUE.md)
4. Any supporting files needed?
5. What tags should it have?

Let's start, what kind of technique would you like to create?`;

function getEditContext(name: string, id: string, description: string, instructions: string): string {
  const lineCount = instructions ? instructions.split('\n').length : 0;
  const charCount = instructions?.length ?? 0;
  return `I want to edit an existing technique in the dojo called "${name}".

Description (currently): ${description || '(none)'}

Current TECHNIQUE.md is loaded on disk (${charCount.toLocaleString()} chars, ${lineCount} lines). Read it the moment you need it:
  • technique_read(name="${id}", action="outline"), section list + line ranges, never truncates
  • technique_read(name="${id}", action="section", section_name="…"), read one section
  • technique_read(name="${id}", action="search", query="…"), grep across TECHNIQUE.md and supporting files

I can see the technique mat on my screen with the current content. When we're done, use update_technique(name="${id}") to save the changes. What I'd like changed is below.`;
}

function getSetupContext(name: string, slug: string, directoryPath: string | null): string {
  const dirHint = directoryPath ? ` It lives in: \`${directoryPath}\`.` : '';
  return `I just imported a shared technique called "${name}" (slug: ${slug}) and it landed in needs_setup state.${dirHint}

Please help me finish setting it up:

1. Read \`IMPORT_MANIFEST.json\` and \`README.md\` in the technique directory using file_read so you understand what came in the package and what setup steps the original author documented.
2. Look at the manifest's \`placeholders\` list, each one is a {{NEEDS_FROM_USER:LABEL}} marker that the exporting Dojo redacted because it was a secret or per-install value. Ask me for each placeholder ONE AT A TIME, in plain language, using the hint from the manifest to explain what it is.
3. As I give you each value, call technique_set_placeholder({technique: "${slug}", label: "...", value: "..."}) to write it into the technique files.
4. After every placeholder is filled, call technique_finalize({technique: "${slug}"}), that flips the technique out of needs_setup and into draft state so I can review it or publish it.

If the README mentions manual setup steps that AREN'T placeholders (e.g. granting an OAuth scope, installing a CLI), call them out so I know to handle them before finalizing.

Ready when you are, start by reading the manifest and the README.`;
}

// Unique sentinel separating injected build/edit context from the user's typed
// text. The chat strips everything up to and including it from the user bubble.
export const USER_PROMPT_MARKER_OPEN = '\n\n════════════════════════════════════════\nUSER MESSAGE BELOW (the rest above is build/edit context for you):\n════════════════════════════════════════\n\n';

/** Remove injected build/edit/setup/refresh context so the user bubble only
 *  shows what they typed. Safe on any message: returns it unchanged unless it
 *  carries the sentinel or one of the older fixed headers it also recognizes. */
export function stripBuilderContext(content: string): string {
  const markerIdx = content.indexOf(USER_PROMPT_MARKER_OPEN);
  if (markerIdx >= 0) {
    return content.slice(markerIdx + USER_PROMPT_MARKER_OPEN.length);
  }
  const startsWithBuilder = content.startsWith('I want to build a new technique for the dojo');
  const startsWithEdit = content.startsWith('I want to edit an existing technique in the dojo called');
  const startsWithRefresh = content.startsWith('[Technique state refresh');
  if (!startsWithBuilder && !startsWithEdit && !startsWithRefresh) return content;
  const sepIdx = content.lastIndexOf('\n\n---\n\n');
  if (sepIdx === -1) return content;
  return content.slice(sepIdx + '\n\n---\n\n'.length);
}

const NO_FIELDS: MatFields = { displayName: '', description: '', tags: [], instructions: '' };
const EMPTY_CANVAS: CanvasState = { ...NO_FIELDS, name: '', written: NO_FIELDS, files: [] };

const LOAD_FAILED = 'This technique could not be loaded';

const FIELD_LABELS = { displayName: 'name', description: 'description', tags: 'tags', instructions: 'instructions' };
const FIELDS = Object.keys(FIELD_LABELS) as Array<keyof MatFields>;

/** Save trims text, so outer space is no difference. */
const differs = (a: MatFields, b: MatFields, f: keyof MatFields) =>
  JSON.stringify([a[f]].flat().map((t) => t.trim())) !== JSON.stringify([b[f]].flat().map((t) => t.trim()));

/** The Mat after a write: a field the write changed takes it, every other keeps what is on the Mat. */
function withWritten(onMat: CanvasState, written: MatFields): CanvasState {
  const kept = FIELDS.filter((f) => !differs(written, onMat.written, f)).map((f) => [f, onMat[f]]);
  return { ...onMat, ...written, ...Object.fromEntries(kept), written };
}

/** The stored list with the files still unsaved on the Mat laid over it. */
function withUnsaved(stored: MatFile[], onMat: MatFile[]): MatFile[] {
  const unsaved = onMat.filter((f) => f.added).map((f) => ({ ...f, was: stored.find((s) => s.path === f.path) }));
  return [...stored.filter((s) => !unsaved.some((f) => f.path === s.path)), ...unsaved];
}

const revisionNow = async (id: string): Promise<string | undefined> => {
  const now = await api.request<{ reviewRevision?: string }>(`/techniques/${id}`);
  if (!now.ok) throw new Error(now.error);
  return now.data.reviewRevision;
};

/** Something on the Mat exists nowhere else yet. */
const hasUnsaved = (c: CanvasState) => FIELDS.some((f) => differs(c, c.written, f))
  || c.files.some((f) => f.added) || (c.state === undefined && !!c.name);

export interface OutgoingPlan {
  /** The full message to send to the trainer (context + marker + typed). */
  outgoing: string;
  /** Commit the context gate after a successful send. */
  commit: () => void;
  /** Roll the gate back after a failed send so a retry re-prepends context. */
  rollback: () => void;
}

export interface TechniqueSessionApi {
  active: boolean;
  /** True once the resume-vs-clear decision has resolved; the chat waits on
   *  this before loading the trainer conversation. */
  ready: boolean;
  trainerAgentId: string;
  trainerName: string;
  canvas: CanvasState;
  saving: boolean;
  /** The stored technique has not been read yet: Save would write over it unseen. */
  unread: boolean;
  error: string | null;
  setError: (e: string | null) => void;
  handleCanvasChange: (updates: Partial<CanvasState>) => void;
  saveTechnique: (publish: boolean) => Promise<void>;
  prepareOutgoing: (typed: string) => OutgoingPlan;
  start: (mode: 'new' | 'edit', editId?: string, from?: string) => void;
  end: () => void;
  /** Empties the Mat of a technique not yet stored. */
  clear: () => void;
}

const FALLBACK: TechniqueSessionApi = {
  active: false, ready: false, trainerAgentId: 'trainer', trainerName: '',
  canvas: EMPTY_CANVAS, saving: false, unread: false, error: null,
  setError: () => {}, handleCanvasChange: () => {}, saveTechnique: async () => {},
  prepareOutgoing: (typed) => ({ outgoing: typed, commit: () => {}, rollback: () => {} }),
  start: () => {}, end: () => {}, clear: () => {},
};

const TechniqueSessionContext = createContext<TechniqueSessionApi | null>(null);

export function TechniqueSessionProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const { subscribe } = useWebSocket();

  const [trainerAgentId, setTrainerAgentId] = useState('trainer');
  const [trainerName, setTrainerName] = useState('');
  const [session, setSession] = useState<{ mode: 'new' | 'edit'; editId?: string; from?: string } | null>(null);
  const [ready, setReady] = useState(false);
  const [canvas, setCanvas] = useState<CanvasState>(EMPTY_CANVAS);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Context-injection gate.
  const contextSentRef = useRef(false);
  const techniqueDirectoryPathRef = useRef<string | null>(null);
  // Bumped on every start() so an in-flight resume check for a stale session
  // is ignored once a newer session begins.
  // (the shared stale-answer guard, lib/load-guard.ts: every canvas load and the resume check ask it)
  const startGuard = useRequestGuard();

  const trainerAgentIdRef = useRef(trainerAgentId);
  trainerAgentIdRef.current = trainerAgentId;
  // The stored technique the Mat shows: the one opened for editing, or the one a save has created.
  const createdTechniqueIdRef = useRef<string | null>(null);
  // Whose text the Mat holds, a stored id or 'new'. It stays through a close; null once saved.
  const heldRef = useRef<string | null>(null);
  // The id the trainer's last save_technique asked for in a new session; the Mat takes it once technique:created
  // confirms it, so a refused save leaves no id behind.
  const askedIdRef = useRef<string | null>(null);

  // The Mat as it stands, for callbacks that must not change with every keystroke.
  const canvasRef = useRef(canvas);
  canvasRef.current = canvas;

  // Lays a write over the Mat and says so when it replaces something typed there.
  const showWritten = useCallback((written: MatFields, rest: (prev: CanvasState) => Partial<CanvasState>) => {
    const onMat = canvasRef.current;
    const lost = FIELDS.filter((f) => differs(written, onMat.written, f) && differs(onMat, onMat.written, f) && differs(written, onMat, f));
    if (lost.length > 0) setError(`A newer version replaced what you typed in: ${lost.map((f) => FIELD_LABELS[f]).join(', ')}`);
    setCanvas((prev) => ({ ...withWritten(prev, written), ...rest(prev) }));
  }, []);

  // Trainer identity from settings (loaded once).
  useEffect(() => {
    api.getSetting('trainer_agent_id').then((r) => {
      if (r.ok && r.data.value) setTrainerAgentId(r.data.value);
    });
    api.getSetting('trainer_agent_name').then((r) => {
      if (r.ok && r.data.value) setTrainerName(r.data.value);
    });
  }, []);

  const loadTechniqueFromDisk = useCallback(async (id: string, token: number) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data = await api.request<any>(`/techniques/${id}`);
    if (!startGuard.isCurrent(token) || createdTechniqueIdRef.current !== id) return;   // the Mat shows another one by now
    if (!data.ok) setError(`${LOAD_FAILED} (${data.error}). Close the Mat and open it again.`);
    else {
      setError((e) => (e?.startsWith(LOAD_FAILED) ? null : e));
      // Names only: a stored file's body is never held here, so Save cannot rewrite it.
      const files: MatFile[] = (data.data.files ?? [])
        .filter((f: { isDirectory: boolean }) => !f.isDirectory)
        .map((f: { path: string }) => ({ path: f.path }));
      showWritten({
        displayName: data.data.name,
        description: data.data.description ?? '',
        tags: data.data.tags ?? [],
        instructions: data.data.instructions ?? '',
      }, (prev) => ({ name: data.data.id, files: withUnsaved(files, prev.files), state: data.data.state, learnedFrom: data.data.learnedFrom, reviewRevision: data.data.reviewRevision }));
      heldRef.current = data.data.id;
      if (typeof data.data.directoryPath === 'string') techniqueDirectoryPathRef.current = data.data.directoryPath;
    }
  }, [startGuard, showWritten]);

  // Decide whether to resume the trainer's existing conversation or start it on a fresh session. Only a
  // plain new-technique session resumes: an edit reloads from disk, and a task record must be sent.
  // Sets `ready` when resolved so the chat can load history.
  const resolveSession = useCallback(async (resumable: boolean, token: number) => {
    const trainerId = trainerAgentIdRef.current;
    if (!trainerId) { if (startGuard.isCurrent(token)) setReady(true); return; }

    const result = await api.getChatHistory(trainerId, 200);
    let conversationMatches = false;
    if (result.ok && resumable) {
      const sinceReset = result.data.slice(result.data.map((m: Message) => m.content).lastIndexOf(NEW_SESSION_DIVIDER) + 1);
      conversationMatches = sinceReset.find((m: Message) => m.role === 'user')?.content.includes('build a new technique') ?? false;
    }

    if (!startGuard.isCurrent(token)) return; // superseded

    if (conversationMatches) {
      // Resume: the trainer already saw the context in this thread.
      contextSentRef.current = true;
    } else if (result.ok) {
      // Fresh start through Reset's door: the earlier conversation is archived behind the boundary, never deleted.
      const reset = await api.request(`/chat/${trainerId}/new-session`, { method: 'POST' });
      if (!startGuard.isCurrent(token)) return;
      if (!reset.ok) setError((e) => e ?? `This goes on in the Trainer's earlier conversation. ${reset.error}`);
      contextSentRef.current = false;
    } else {
      // The history could not be read: that is not evidence the thread is stale, so the session is kept.
      contextSentRef.current = false;
    }
    if (startGuard.isCurrent(token)) setReady(true);
  }, [startGuard]);

  const start = useCallback((mode: 'new' | 'edit', editId?: string, from?: string) => {
    const token = startGuard.begin();
    contextSentRef.current = false;
    techniqueDirectoryPathRef.current = null;
    askedIdRef.current = null;
    setError(null);
    setReady(false);
    createdTechniqueIdRef.current = editId ?? null;
    const key = editId ?? 'new';
    if (from || heldRef.current !== key || !hasUnsaved(canvasRef.current)) setCanvas(EMPTY_CANVAS);
    else if (editId) setCanvas((prev) => ({ ...prev, state: undefined }));   // Save waits for the stored one to be read again
    heldRef.current = key;
    setSession({ mode, editId, from });

    (async () => {
      if (mode === 'edit' && editId) {
        await loadTechniqueFromDisk(editId, token);
      }
      if (!startGuard.isCurrent(token)) return;
      await resolveSession(mode === 'new' && !from, token);
    })();
  }, [loadTechniqueFromDisk, resolveSession, startGuard]);

  const end = useCallback(() => {
    startGuard.begin();
    setSession(null);
    setReady(false);
    setError(null);
    createdTechniqueIdRef.current = null;
  }, [startGuard]);

  const clear = useCallback(() => {
    askedIdRef.current = null;
    createdTechniqueIdRef.current = null;
    heldRef.current = 'new';
    setError(null);
    setCanvas(EMPTY_CANVAS);
  }, []);

  const handleCanvasChange = useCallback((updates: Partial<CanvasState>) => {
    setCanvas((prev) => ({ ...prev, ...updates }));
  }, []);

  // Canvas <- the trainer's save_technique: the Mat shows a new technique while it is being written.
  // Later changes arrive through the technique events below.
  const showSavedTechnique = useCallback((args: Record<string, unknown>) => {
    const techName = (args.name as string) || '';
    askedIdRef.current = techName.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-');
    // A stored technique stays on the Mat until a save under another name has succeeded.
    if (createdTechniqueIdRef.current) return;
    const { written } = canvasRef.current;
    showWritten({
      displayName: (args.display_name as string) || (args.displayName as string) || written.displayName,
      description: (args.description as string) || written.description,
      instructions: (args.instructions as string) || written.instructions,
      tags: Array.isArray(args.tags) ? (args.tags as string[]) : written.tags,
    }, (prev) => ({
      name: techName || prev.name,
      files: Array.isArray(args.files) ? withUnsaved(args.files as MatFile[], prev.files) : prev.files,
    }));
  }, [showWritten]);

  // Trainer-driven canvas sync, active only during a session.
  useEffect(() => {
    if (!session) return;
    const unsubToolCall = subscribe('chat:tool_call', (event: WsEvent) => {
      const e = event as ChatToolCallEvent;
      // An edit session's Mat holds one technique; a save_technique there is for another.
      if (e.agentId !== trainerAgentIdRef.current || e.tool !== 'save_technique' || session.mode === 'edit') return;
      showSavedTechnique(e.args);
    });
    const reload = (event: WsEvent) => {
      const e = event as { type: string; data: { id: string } };
      const id = e.data?.id;
      if (!id) return;
      if (e.type === 'technique:created' && id === askedIdRef.current) {
        askedIdRef.current = null;
        createdTechniqueIdRef.current = id;
      } else if (id !== createdTechniqueIdRef.current) return;
      loadTechniqueFromDisk(id, startGuard.current())
        .catch(() => { /* best effort */ });
    };
    const unsubs = (['technique:created', 'technique:updated', 'technique:published', 'technique:state_changed'] as const)
      .map((type) => subscribe(type, reload));
    return () => { unsubToolCall(); unsubs.forEach((unsub) => unsub()); };
  }, [session, subscribe, showSavedTechnique, loadTechniqueFromDisk, startGuard]);

  // Build the outgoing message, injecting build/edit/setup context on the first turn.
  const prepareOutgoing = useCallback((typed: string): OutgoingPlan => {
    const sess = sessionRef.current;
    if (!sess) return { outgoing: typed, commit: () => {}, rollback: () => {} };
    const isEditMode = sess.mode === 'edit';
    const isFirstMessage = !contextSentRef.current;
    let outgoing = typed;

    if (isFirstMessage) {
      const c = canvasRef.current;
      const id = sess.editId ?? c.name;   // the folder name on the Mat can be typed over
      const isSetupMode = isEditMode && c.state === 'needs_setup';
      const contextMessage = isSetupMode
        ? getSetupContext(c.displayName, id, techniqueDirectoryPathRef.current)
        : isEditMode
          ? getEditContext(c.displayName, id, c.description, c.instructions)
          : sess.from
            ? `${BUILDER_CONTEXT}\n\nStart from this finished task:\n${sess.from}\nWrite the steps that made it work; ask me only for what the record does not show.`
            : BUILDER_CONTEXT;
      outgoing = `${contextMessage}${USER_PROMPT_MARKER_OPEN}${typed}`;
    }

    const commit = () => { if (isFirstMessage) contextSentRef.current = true; };
    const rollback = () => { if (isFirstMessage) contextSentRef.current = false; };
    return { outgoing, commit, rollback };
  }, []);

  const sessionRef = useRef(session);
  sessionRef.current = session;

  const saveTechnique = useCallback(async (publish: boolean) => {
    const c = canvasRef.current;
    if (!c.displayName.trim()) return;
    setSaving(true);
    setError(null);
    const held = heldRef.current;
    // Unless another technique has taken the Mat meanwhile: then its text stays and nothing leads away.
    const saved = (id: string) => {
      if (heldRef.current !== held) return;
      heldRef.current = null;
      navigate(`/techniques/${id}`);
    };
    const slug = c.name.trim() || c.displayName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    try {
      const existingId = createdTechniqueIdRef.current;
      if (existingId) {
        if (publish && c.reviewRevision && await revisionNow(existingId) !== c.reviewRevision) {
          throw new Error('Not saved: this draft changed since you opened it. Close the Mat and open it again to see it.');
        }
        // Only what was changed on the Mat is written; the rest is already on disk.
        for (const file of c.files.filter((f) => f.added)) {
          const fr = await api.request(`/techniques/${existingId}/files/${filePathForUrl(file.path)}`, {
            method: 'PUT', body: JSON.stringify({ content: file.content }),
          });
          if (!fr.ok) throw new Error(`Failed to save file "${file.path}": ${fr.error}`);
        }
        if (differs(c, c.written, 'instructions') && c.instructions.trim()) {
          const ir = await api.request(`/techniques/${existingId}/instructions`, {
            method: 'PUT',
            body: JSON.stringify({ content: c.instructions.trim(), changeSummary: 'Updated from Technique Trainer' }),
          });
          if (!ir.ok) throw new Error(`Failed to save instructions: ${ir.error}`);
        }
        const changed = (['displayName', 'description', 'tags'] as const).filter((f) => differs(c, c.written, f));
        if (changed.length > 0) {
          const metaRes = await api.request(`/techniques/${existingId}`, { method: 'PUT', body: JSON.stringify(c, [...changed]) });
          if (!metaRes.ok) throw new Error(metaRes.error || 'Failed to update technique metadata');
        }
        if (publish) {
          const pr = await api.request(`/techniques/${existingId}/publish`, {
            method: 'POST', ...(c.reviewRevision && { headers: { 'X-Technique-Review': await revisionNow(existingId) ?? '' } }),
          });
          if (!pr.ok) throw new Error(`Saved, but could not publish: ${pr.error}`);
        }
        saved(existingId);
      } else {
        const data = await api.request<{ id: string }>('/techniques', {
          method: 'POST',
          body: JSON.stringify({
            name: slug,
            displayName: c.displayName.trim(),
            description: c.description.trim(),
            instructions: c.instructions.trim() || '# ' + c.displayName.trim(),
            tags: c.tags,
            files: c.files.length > 0 ? c.files : undefined,
            publish,
          }),
        });
        if (data.ok) saved(data.data.id);
        else setError(data.error || 'Failed to save technique');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save technique');
    } finally {
      setSaving(false);
    }
  }, [navigate]);

  const value = useMemo<TechniqueSessionApi>(() => ({
    active: session !== null,
    ready,
    trainerAgentId,
    trainerName,
    canvas,
    saving,
    unread: session?.mode === 'edit' && canvas.state === undefined,
    error,
    setError,
    handleCanvasChange,
    saveTechnique,
    prepareOutgoing,
    start,
    end,
    clear,
  }), [session, ready, trainerAgentId, trainerName, canvas, saving, error,
      handleCanvasChange, saveTechnique, prepareOutgoing, start, end, clear]);

  return (
    <TechniqueSessionContext.Provider value={value}>{children}</TechniqueSessionContext.Provider>
  );
}

export function useTechniqueSession(): TechniqueSessionApi {
  return useContext(TechniqueSessionContext) ?? FALLBACK;
}
