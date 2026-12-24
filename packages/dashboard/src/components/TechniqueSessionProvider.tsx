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

export interface CanvasState {
  name: string;
  displayName: string;
  description: string;
  tags: string[];
  instructions: string;
  /** The stored state; unset until the technique exists. */
  state?: string;
  /** Typed on the Mat since the last load: only then does Save write the instructions. */
  instructionsEdited?: boolean;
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

function getEditContext(name: string, description: string, instructions: string): string {
  const lineCount = instructions ? instructions.split('\n').length : 0;
  const charCount = instructions?.length ?? 0;
  return `I want to edit an existing technique in the dojo called "${name}".

Description (currently): ${description || '(none)'}

Current TECHNIQUE.md is loaded on disk (${charCount.toLocaleString()} chars, ${lineCount} lines). Read it the moment you need it:
  • technique_read(name="${name}", action="outline"), section list + line ranges, never truncates
  • technique_read(name="${name}", action="section", section_name="…"), read one section
  • technique_read(name="${name}", action="search", query="…"), grep across TECHNIQUE.md and supporting files

I can see the technique mat on my screen with the current content. When we're done, use update_technique to save the changes. What I'd like changed is below.`;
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

const EMPTY_CANVAS: CanvasState = {
  name: '', displayName: '', description: '', tags: [], instructions: '', files: [],
};

/** The stored list with the files still unsaved on the Mat laid over it. */
function withUnsaved(stored: MatFile[], onMat: MatFile[]): MatFile[] {
  const unsaved = onMat.filter((f) => f.added).map((f) => ({ ...f, was: stored.find((s) => s.path === f.path) }));
  return [...stored.filter((s) => !unsaved.some((f) => f.path === s.path)), ...unsaved];
}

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
  error: string | null;
  setError: (e: string | null) => void;
  handleCanvasChange: (updates: Partial<CanvasState>) => void;
  saveTechnique: (publish: boolean) => Promise<void>;
  prepareOutgoing: (typed: string) => OutgoingPlan;
  start: (mode: 'new' | 'edit', editId?: string, from?: string) => void;
  end: () => void;
}

const FALLBACK: TechniqueSessionApi = {
  active: false, ready: false, trainerAgentId: 'trainer', trainerName: '',
  canvas: EMPTY_CANVAS, saving: false, error: null,
  setError: () => {}, handleCanvasChange: () => {}, saveTechnique: async () => {},
  prepareOutgoing: (typed) => ({ outgoing: typed, commit: () => {}, rollback: () => {} }),
  start: () => {}, end: () => {},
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
  const [createdTechniqueId, setCreatedTechniqueId] = useState<string | null>(null);

  // Context-injection gate.
  const contextSentRef = useRef(false);
  const techniqueDirectoryPathRef = useRef<string | null>(null);
  // Bumped on every start() so an in-flight resume check for a stale session
  // is ignored once a newer session begins.
  // (the shared stale-answer guard, lib/load-guard.ts: every canvas load and the resume check ask it)
  const startGuard = useRequestGuard();

  const trainerAgentIdRef = useRef(trainerAgentId);
  trainerAgentIdRef.current = trainerAgentId;
  const createdTechniqueIdRef = useRef<string | null>(null);
  createdTechniqueIdRef.current = createdTechniqueId;
  // Set true the moment the trainer calls save_technique in a NEW session, so
  // the next technique:updated event can hand us the AUTHORITATIVE server id
  // (which may differ from our client-derived slug after de-dupe/normalize).
  const awaitingTechniqueIdRef = useRef(false);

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
    if (data.ok) {
      // Names only: a stored file's body is never held here, so Save cannot rewrite it.
      const files: MatFile[] = (data.data.files ?? [])
        .filter((f: { isDirectory: boolean }) => !f.isDirectory)
        .map((f: { path: string }) => ({ path: f.path }));
      if (!startGuard.isCurrent(token)) return;   // the session this was started for is gone
      setCanvas((prev) => ({
        name: data.data.id,
        displayName: data.data.name,
        description: data.data.description ?? '',
        tags: data.data.tags ?? [],
        instructions: data.data.instructions ?? '',
        files: withUnsaved(files, prev.files),
        state: data.data.state,
      }));
      if (typeof data.data.directoryPath === 'string') techniqueDirectoryPathRef.current = data.data.directoryPath;
    }
  }, [startGuard]);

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
      await api.request(`/chat/${trainerId}/new-session`, { method: 'POST' }); // best effort
      contextSentRef.current = false;
    } else {
      // The history could not be read: that is not evidence the thread is stale, so the session is kept.
      contextSentRef.current = false;
    }
    if (startGuard.isCurrent(token)) setReady(true);
  }, [startGuard]);

  // Keep a ref of canvas for resolveSession (avoids re-creating it per keystroke).
  const canvasRef = useRef(canvas);
  canvasRef.current = canvas;

  const start = useCallback((mode: 'new' | 'edit', editId?: string, from?: string) => {
    const token = startGuard.begin();
    contextSentRef.current = false;
    techniqueDirectoryPathRef.current = null;
    setError(null);
    setReady(false);
    setCreatedTechniqueId(editId ?? null);
    setCanvas(EMPTY_CANVAS);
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
    setCanvas(EMPTY_CANVAS);
    setError(null);
    setCreatedTechniqueId(null);
  }, [startGuard]);

  const handleCanvasChange = useCallback((updates: Partial<CanvasState>) => {
    setCanvas((prev) => ({ ...prev, ...updates, ...(updates.instructions !== undefined && { instructionsEdited: true }) }));
  }, []);

  // Canvas <- the trainer's save_technique: the Mat shows a new technique while it is being written.
  // Later changes arrive through the technique events below.
  const showSavedTechnique = useCallback((args: Record<string, unknown>) => {
    const techName = (args.name as string) || '';
    const slug = techName.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-');
    // A second save of a stored technique is refused: the Mat keeps showing what is stored.
    const stored = canvasRef.current.state ? createdTechniqueIdRef.current : null;
    if (stored === slug) return;
    // Provisional id for immediate UI. The server may persist under a
    // different id; the technique:created handler upgrades us to the real one.
    if (slug) setCreatedTechniqueId(slug);
    awaitingTechniqueIdRef.current = true;
    setCanvas((prev) => ({
      ...prev,
      name: techName || prev.name,
      displayName: (args.display_name as string) || (args.displayName as string) || prev.displayName,
      description: (args.description as string) || prev.description,
      instructions: (args.instructions as string) || prev.instructions,
      instructionsEdited: !args.instructions && prev.instructionsEdited,
      tags: Array.isArray(args.tags) ? (args.tags as string[]) : prev.tags,
      // Another technique than the stored one starts without that one's state and files.
      state: stored ? undefined : prev.state,
      files: Array.isArray(args.files)
        ? withUnsaved(args.files as MatFile[], stored ? [] : prev.files)
        : stored ? [] : prev.files,
    }));
  }, []);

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
      const serverId = e.data?.id;
      if (!serverId) return;
      const currentId = createdTechniqueIdRef.current || session.editId;
      const exact = !!currentId && serverId === currentId;
      // In a NEW session right after save_technique, the first technique:created
      // is ours even if the server id differs from our provisional slug, adopt
      // the authoritative id so Save updates the right technique (and we don't
      // PUT/POST a dead slug). Edit mode always has a real editId, so never adopt.
      const adopt = !exact && e.type === 'technique:created' && session.mode !== 'edit' && awaitingTechniqueIdRef.current;
      if (!exact && !adopt) return;
      awaitingTechniqueIdRef.current = false;
      if (adopt) {
        setCreatedTechniqueId(serverId);
        createdTechniqueIdRef.current = serverId;
      }
      loadTechniqueFromDisk(serverId, startGuard.current())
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
      const isSetupMode = isEditMode && c.state === 'needs_setup';
      const contextMessage = isSetupMode
        ? getSetupContext(c.displayName, c.name, techniqueDirectoryPathRef.current)
        : isEditMode
          ? getEditContext(c.displayName, c.description, c.instructions)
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
    const slug = c.name.trim() || c.displayName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    try {
      const sess = sessionRef.current;
      const existingId = createdTechniqueIdRef.current || (sess?.mode === 'edit' ? sess.editId : null);
      if (existingId) {
        // Only what was changed on the Mat is written; the rest is already on disk.
        for (const file of c.files.filter((f) => f.added)) {
          const fr = await api.request(`/techniques/${existingId}/files/${filePathForUrl(file.path)}`, {
            method: 'PUT', body: JSON.stringify({ content: file.content }),
          });
          if (!fr.ok) throw new Error(`Failed to save file "${file.path}": ${fr.error}`);
        }
        if (c.instructionsEdited && c.instructions.trim()) {
          const ir = await api.request(`/techniques/${existingId}/instructions`, {
            method: 'PUT',
            body: JSON.stringify({ content: c.instructions.trim(), changeSummary: 'Updated from Technique Trainer' }),
          });
          if (!ir.ok) throw new Error(`Failed to save instructions: ${ir.error}`);
        }
        const metaRes = await api.request(`/techniques/${existingId}`, {
          method: 'PUT',
          body: JSON.stringify({
            displayName: c.displayName.trim(),
            description: c.description.trim(),
            tags: c.tags,
          }),
        });
        if (!metaRes.ok) {
          throw new Error(metaRes.error || 'Failed to update technique metadata');
        }
        if (publish) {
          const pr = await api.request(`/techniques/${existingId}/publish`, { method: 'POST' });
          if (!pr.ok) throw new Error(`Saved, but could not publish: ${pr.error}`);
        }
        navigate(`/techniques/${existingId}`);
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
        if (data.ok) navigate(`/techniques/${data.data.id}`);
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
    error,
    setError,
    handleCanvasChange,
    saveTechnique,
    prepareOutgoing,
    start,
    end,
  }), [session, ready, trainerAgentId, trainerName, canvas, saving, error,
      handleCanvasChange, saveTechnique, prepareOutgoing, start, end]);

  return (
    <TechniqueSessionContext.Provider value={value}>{children}</TechniqueSessionContext.Provider>
  );
}

export function useTechniqueSession(): TechniqueSessionApi {
  return useContext(TechniqueSessionContext) ?? FALLBACK;
}
