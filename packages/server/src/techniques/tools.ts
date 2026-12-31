// Technique agent tools.

import * as effectFs from '../agent/effects/fs.js';
import { insideFolder, supportingFileTargets } from './technique-folder.js';
import path from 'node:path';
import { getDb } from '../db/connection.js';
import { createLogger } from '../logger.js';
import {
  createTechnique,
  getTechnique,
  getTechniqueDetail,
  listTechniques,
  updateTechnique,
  updateTechniqueInstructions,
  updateTechniqueDependencies,
  publishTechnique,
  recordTechniqueUse,
  resolveTechniqueRef,
  isUnpublishedImport,
  TechniqueValidationError,
  readImportManifest,
  findRemainingPlaceholders,
  noteTechniqueChanged,
  differsNote,
  TECHNIQUES_DIR,
} from './store.js';
import {
  applyPlaceholderToTechnique,
  finalizeImportedTechnique,
} from './import-setup.js';
import { learnedNote, learningBatchOf, nightlyDraftsOnlyRefusal } from './learning.js';
import { slugifyTechniqueName, type TechniqueMetadata } from './technique-dir.js';
import {
  type DependencyManifest,
  emptyDependencyManifest,
  isDependencyManifest,
  readDependencyManifest,
  validateTechniqueFileReferences,
  formatValidationRefusal,
} from './dependencies.js';
import { VERSIONS_SUBDIR } from './versioning.js';
import { getOwnerName, getTrainerAgentId, getTrainerAgentName, isTrainerAgent, isPrimaryAgent } from '../config/platform.js';
import { mayUseTechnique } from '../agent/access/read.js';
import { semanticTechniqueMatches } from '../agent/v2/classifiers/technique.js';
import { tipOnce } from '../healer/owner-notices.js';

const logger = createLogger('technique-tools');

// Authorization for technique-mutating tools (save/update/publish/delete, placeholder, finalize, submit for review): null when allowed, else a refusal
// string. The trainer and the main agent are always allowed; with no live trainer any sensei-class caller is (otherwise every
// mutation would be refused); everyone else is redirected to the trainer.
export function authorizeTechniqueMutation(agentId: string, classification: string, verb: string): string | null {
  if (isPrimaryAgent(agentId)) return null;
  if (isTrainerAgent(agentId)) return verb === 'save_technique' ? null : nightlyDraftsOnlyRefusal(agentId, verb);

  // No live trainer: allow sensei-class callers so the feature still works on a trainer-less install.
  try {
    const trainerId = getTrainerAgentId();
    const row = getDb()
      .prepare("SELECT status FROM agents WHERE id = ?")
      .get(trainerId) as { status: string } | undefined;
    if (!row || row.status === 'terminated') {
      if (classification === 'sensei') return null;
      return `Refused: ${verb} is restricted to Sensei agents (no live trainer agent on this install).`;
    }
  } catch {
    // DB hiccup: be permissive rather than block legitimate work.
    if (classification === 'sensei') return null;
  }

  const trainerName = getTrainerAgentName();
  return (
    `Refused: ${verb} is reserved for the trainer agent (${trainerName}). ` +
    `Techniques are owned by ${trainerName} so that support files, dependency manifests, and file-reference integrity all stay in one place: when techniques get shared, that ownership is what makes the package portable. ` +
    `Send a message to ${trainerName} describing what you want built (include any custom scripts/files in the message body or via shared-files), and they'll make the change on your behalf (create, edit or delete).`
  );
}

// Every technique_read / use_technique response is prefixed with TECHNIQUE_FRESH_SENTINEL (from @dojo/shared).
// Consumers: vault_remember and scratchpad_set refuse content containing it; compaction stubs
// sentinel-wrapped blocks before summarizing so technique text never reaches a summary as authority.
// The banner only identifies the result: the enforcement policy lives in the tool descriptions, because
// spelling it out in every response made agents doubt the content was fresh.
export { TECHNIQUE_FRESH_SENTINEL } from '@dojo/shared';
import { TECHNIQUE_FRESH_SENTINEL } from '@dojo/shared';
import { compactCountNote } from '../agent/tool-helpers.js';
import { outsideSpan } from '../tools/external-content.js';
import { addCredential, getCredentialByService } from '../credentials/store.js';
import { credentialName } from '../credentials/secret-values.js';

function wrapTechniqueResult(technique: TechniqueMetadata, body: string): string {
  return (
    `${TECHNIQUE_FRESH_SENTINEL} ${technique.name} (${new Date().toISOString()})${learnedNote(technique.learnedFrom)}${technique.state === 'published' ? '' : differsNote(technique.id)}\n` +
    `${body}`
  );
}

// Turn the structured TechniqueValidationError into a refusal the agent reads, not a generic platform error.
function formatValidationError(err: unknown, fallbackPrefix: string): string {
  if (err instanceof TechniqueValidationError) return err.refusalText;
  const msg = err instanceof Error ? err.message : String(err);
  return `${fallbackPrefix}: ${msg}`;
}


/** The technique that answers today to a new one's display name, or whose own name the new one's id would answer to. */
function techniqueNamed(name: string, displayName: string): TechniqueMetadata | null {
  const ref = resolveTechniqueRef(displayName);
  const plain = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();   // every alphabet's capitals, and stray spaces
  return (ref.ok ? getTechnique(ref.id) : listTechniques().find((t) =>
    plain(t.name) === plain(displayName) || slugifyTechniqueName(t.name) === slugifyTechniqueName(name))) ?? null;
}

export function executeSaveTechnique(agentId: string, agentName: string, classification: string, args: Record<string, unknown>): string {
  const refusal = authorizeTechniqueMutation(agentId, classification, 'save_technique');
  if (refusal) return refusal;

  const name = args.name as string;
  const displayName = args.display_name as string;
  const description = args.description as string;
  const instructions = args.instructions as string;
  const tags = (args.tags as string[]) ?? [];
  const files = args.files as Array<{ path: string; content: string }> | undefined;
  // Partial-manifest tolerance: models often send only some buckets (`{ system_packages: [] }`). Deep-merge into
  // a fresh empty manifest so every bucket is an array and the validator never iterates undefined.
  const rawDeps = (args.dependencies ?? {}) as Partial<DependencyManifest>;
  const base = emptyDependencyManifest();
  const dependencies: DependencyManifest = {
    version: base.version,
    system_packages: Array.isArray(rawDeps.system_packages) ? rawDeps.system_packages : base.system_packages,
    language_packages: Array.isArray(rawDeps.language_packages) ? rawDeps.language_packages : base.language_packages,
    repos: Array.isArray(rawDeps.repos) ? rawDeps.repos : base.repos,
    models_or_assets: Array.isArray(rawDeps.models_or_assets) ? rawDeps.models_or_assets : base.models_or_assets,
    manual_steps: Array.isArray(rawDeps.manual_steps) ? rawDeps.manual_steps : base.manual_steps,
  };
  const publish = args.publish as boolean ?? false;
  if (publish) {
    const nightly = nightlyDraftsOnlyRefusal(agentId, 'save_technique with publish: true');
    if (nightly) return nightly;
  }

  if (!name || !displayName || !description || !instructions) {
    return 'Error: name, display_name, description, and instructions are all required.';
  }

  // A learned draft never answers to another technique's name, and nothing but the main agent copies one that waits for the owner.
  const learnedFrom = learningBatchOf(agentId);
  const taken = isPrimaryAgent(agentId) ? null : techniqueNamed(name, displayName);
  if (taken && (learnedFrom || (taken.learnedFrom && taken.state !== 'published'))) {
    return `Error: "${displayName}" (${name}) is the name of a technique already here: "${taken.name}" (${taken.id}, ${taken.state}). Read it with technique_read, and choose another name if yours is for another job.`;
  }
  if (learnedFrom && files?.some((f) => insideFolder(path.join(TECHNIQUES_DIR, slugifyTechniqueName(name)), f.path) === null)) {
    return 'Refused: the files of a learned draft stay in its own folder. Give each a plain relative name.';
  }
  // A difference that names no saved technique is not kept; the draft is.
  const said = (learnedFrom ? args.differs_from : null) as { technique?: unknown; how?: unknown } | null | undefined;
  const other = resolveTechniqueRef(String(said?.technique ?? '')), how = String(said?.how ?? '').trim();

  try {
    const technique = createTechnique({
      name,
      displayName,
      description,
      instructions,
      tags,
      files,
      dependencies,
      publish,
      authorAgentId: agentId,
      authorAgentName: agentName,
      learnedFrom,
      differsFrom: other.ok && how ? { technique: other.id, how } : undefined,
    });
    try { tipOnce('technique', displayName); } catch { /* a tip never fails the work */ }

    const fileCount = files?.length ?? 0;
    const depCount = dependencies.system_packages.length + dependencies.language_packages.length + dependencies.repos.length + dependencies.models_or_assets.length + dependencies.manual_steps.length;
    const next = learnedFrom ? `Saved as a learned draft. Stop here: ${getOwnerName()} reviews it, on the Techniques page or in chat.`
      : publish ? 'Published. Which agents can use it still depends on their grants.' : 'Saved as draft. Call publish_technique to make it available.';
    return `Technique "${technique.name}" saved successfully.\nID: ${technique.id}\nState: ${technique.state}\nDirectory: ${technique.directoryPath}\nVersion: ${technique.version}\nFiles: TECHNIQUE.md + ${fileCount} supporting file(s)\nDependencies declared: ${depCount}\n${next}`;
  } catch (err) {
    if (err instanceof TechniqueValidationError) {
      logger.info('save_technique refused by validator', { agentId }, agentId);
      return err.refusalText;
    }
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('save_technique failed', { error: msg }, agentId);
    return `Error saving technique: ${msg}`;
  }
}


const SEARCH_PAGE = 10;

export async function executeListTechniques(agentId: string, classification: string, args: Record<string, unknown>): Promise<string> {
  const tag = args.tag as string | undefined;
  const includeDrafts = (args.include_drafts as boolean) && classification === 'sensei';
  const verbose = args.verbose as boolean | undefined;

  // The browse verb lists what this agent may RUN: the same predicate as `use_technique`, so a list never
  // offers what `use_technique` then refuses.
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const visible = (search?: string) => listTechniques({
    tag,
    search,
    state: includeDrafts ? undefined : 'published',
  }).filter((t) => mayUseTechnique(agentId, t.id) && (t.enabled || isTrainerAgent(agentId) || isPrimaryAgent(agentId)));

  // A search answers by the words, then by the meaning; with no embedding service the words alone answer.
  const all = visible(), byWords = query ? visible(query) : all;
  const byMeaning = query ? (await semanticTechniqueMatches(query, all)).slice(0, 5).map((m) => m.technique) : [];
  const found = [...new Map([...byWords, ...byMeaning].map((t) => [t.id, t])).values()];

  if (query && all.length > 0 && found.length === 0) return `No technique matches "${query}". Do the task without one, or search once more with other words.`;
  if (all.length === 0) {
    return 'No techniques available.' + (includeDrafts ? '' : ' Try include_drafts=true to see drafts (Sensei only).');
  }

  const start = query && Number.isSafeInteger(args.offset) ? Math.max(0, args.offset as number) : 0;
  const techniques = query ? found.slice(start, start + SEARCH_PAGE) : found;
  const lines = techniques.map(t => {
    const tags = t.tags.length > 0 ? ` [${t.tags.join(', ')}]` : '';
    const state = t.state !== 'published' ? ` (${t.state})` : '';
    if (verbose || query) {   // a search result is chosen from its description
      return `- ${t.name} (${t.id}): ${t.description ?? 'No description'}${tags}${state}, used ${t.usageCount} time(s)`;
    }
    // Compact: name, id, tags and non-default state; description and usage count only matter when choosing
    // between options (verbose=true or use_technique gives the full thing).
    return `- ${t.name} (${t.id})${tags}${state}`;
  });

  if (query) {
    const next = start + techniques.length;
    return `Techniques matching "${query}" (${found.length}), best first:\n${lines.join('\n')}\n\ntechnique_read(name=<id>) opens one.${next < found.length ? ` More: the same query with offset=${next}.` : ' There are no more matches.'}`;
  }
  const header = `Available techniques (${techniques.length}):\n${lines.join('\n')}`;
  if (verbose) return header;
  return `${header}\n\n${compactCountNote(techniques.length)}. To open one: technique_read(name=<id>). For all details on every result: re-call list_techniques with verbose=true.`;
}


export function executePublishTechnique(agentId: string, classification: string, args: Record<string, unknown>): string {
  const refusal = authorizeTechniqueMutation(agentId, classification, 'publish_technique');
  if (refusal) return refusal;

  const name = args.name as string;
  if (!name) return 'Error: name is required.';

  const resolved = resolveTechniqueRef(name);
  if (!resolved.ok) return resolved.error;
  const technique = getTechnique(resolved.id);
  if (!technique) return `Error: Technique "${name}" not found.`;
  if (technique.state === 'published') return `Technique "${technique.name}" is already published.`;

  let published;
  try {
    published = publishTechnique(resolved.id);
  } catch (err) {
    if (err instanceof TechniqueValidationError) return `Refused: ${err.refusalText} Fill each with technique_set_placeholder, then call technique_finalize.`;
    return formatValidationError(err, 'Error publishing technique');
  }
  if (!published) return `Error: Failed to publish technique "${name}".`;

  return `Technique "${published.name}" is now published. Which agents can use it still depends on their grants.${differsNote(published.id)}`;
}


export function executeUpdateTechnique(agentId: string, _agentName: string, classification: string, args: Record<string, unknown>): string {
  const refusal = authorizeTechniqueMutation(agentId, classification, 'update_technique');
  if (refusal) return refusal;

  const name = args.name as string;
  if (!name) return 'Error: name is required.';

  const resolved = resolveTechniqueRef(name);
  if (!resolved.ok) return resolved.error;
  const technique = getTechnique(resolved.id);
  if (!technique) return `Error: Technique "${name}" not found.`;

  const instructions = args.instructions as string | undefined;
  const files = args.files as Array<{ path: string; content: string }> | undefined;
  const displayName = args.display_name as string | undefined;
  const description = args.description as string | undefined;
  const dependencies = (args.dependencies ?? undefined) as DependencyManifest | undefined;
  const changeSummary = args.change_summary as string || 'Updated by agent';

  const fileTargets = supportingFileTargets(technique.directoryPath, files);
  if (typeof fileTargets === 'string') return `Error: ${fileTargets}`;
  if (dependencies !== undefined && !isDependencyManifest(dependencies)) {
    return 'Error: dependencies must be an object of lists, such as { "manual_steps": ["..."] }. Leave it out to keep the present ones, or send {} to clear them.';
  }

  // New instructions and a new manifest are checked against each other, and against the files this call brings,
  // before anything is written.
  if (instructions || dependencies !== undefined) {
    const mdPath = path.join(technique.directoryPath, 'TECHNIQUE.md');
    const content = instructions || (effectFs.existsSync(mdPath) ? effectFs.readFileSync(mdPath, 'utf-8') : '');
    const manifest = dependencies ?? readDependencyManifest(technique.directoryPath);
    const incoming = (files ?? []).map((f) => ({ url: '', destination: f.path }));
    const check = validateTechniqueFileReferences(technique.directoryPath, content,
      { ...manifest, models_or_assets: [...(manifest.models_or_assets ?? []), ...incoming] });
    if (!check.ok) {
      return formatValidationError(new TechniqueValidationError(formatValidationRefusal(check)),
        `Error updating ${instructions ? 'instructions' : 'dependencies'}`);
    }
  }

  // Metadata-only edits (rename, description) don't bump the version (no TECHNIQUE.md change to
  // snapshot). Apply them first so a combined call leaves the new name AND a fresh snapshot.
  if (displayName !== undefined || description !== undefined) {
    try {
      updateTechnique(resolved.id, {
        ...(displayName !== undefined ? { name: displayName } : {}),
        ...(description !== undefined ? { description } : {}),
      });
    } catch (err) {
      return `Error updating metadata: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  for (const file of files ?? []) {
    const filePath = fileTargets.get(file.path)!;
    effectFs.mkdirSync(path.dirname(filePath), { recursive: true });
    effectFs.writeFileSync(filePath, file.content, 'utf-8');
  }
  if (files?.length) noteTechniqueChanged(resolved.id);

  // Instructions first (checked above), so the manifest is judged against the new text, not the old.
  if (instructions) {
    try {
      updateTechniqueInstructions(resolved.id, instructions, changeSummary, agentId, { validateReferences: false });
    } catch (err) {
      return formatValidationError(err, 'Error updating instructions');
    }
  }

  if (dependencies !== undefined) {
    try {
      updateTechniqueDependencies(resolved.id, dependencies);
    } catch (err) {
      return formatValidationError(err, 'Error updating dependencies');
    }
  }

  const updated = getTechnique(resolved.id);
  return `Technique "${updated?.name}" updated (version ${updated?.version}). ${changeSummary}`;
}

// Import setup: after the Trainer asks the user for a value, this writes it into the technique files in place
// of the {{NEEDS_FROM_USER:LABEL}} marker.

export function executeTechniqueSetPlaceholder(agentId: string, classification: string, args: Record<string, unknown>): string {
  // Executor-side sensei/trainer re-check (the tool-surface strip is advisory), same rule as save/publish.
  const refusal = authorizeTechniqueMutation(agentId, classification, 'technique_set_placeholder');
  if (refusal) return refusal;

  const techniqueRef = args.technique as string;
  const label = args.label as string;
  const value = args.value as string;

  if (!techniqueRef || !label || value === undefined) {
    return 'Error: technique, label, and value are all required.';
  }
  if (typeof value !== 'string') {
    return 'Error: value must be a string.';
  }

  const resolved = resolveTechniqueRef(techniqueRef);
  if (!resolved.ok) return resolved.error;
  const technique = getTechnique(resolved.id);
  if (!technique) return `Error: Technique "${techniqueRef}" not found.`;

  const manifest = readImportManifest(technique.directoryPath);
  if (!manifest) {
    return `Error: Technique "${technique.name}" was not imported and has no placeholders. This tool only applies to techniques that came in via a shared package.`;
  }
  const known = manifest.placeholders.find(p => p.label === label);
  if (!known) {
    const available = manifest.placeholders.map(p => p.label).join(', ') || '(none)';
    return `Error: Placeholder "${label}" is not part of this technique's import manifest. Available labels: ${available}.`;
  }

  // The value is saved as this technique's login; its files get the login's name, never the value.
  const field = label.toLowerCase();
  const prior = getCredentialByService(technique.id, agentId)?.credentials ?? {};
  const saved = addCredential(technique.id, { ...prior, [field]: value }, `Logins for the technique "${technique.name}"`, agentId, { overwrite: true });
  if (!saved.ok) return `Error: ${saved.error}`;
  const replacements = applyPlaceholderToTechnique(technique.directoryPath, label, credentialName(technique.id, field));
  const remaining = findRemainingPlaceholders(technique.directoryPath);
  logger.info('Placeholder applied', { techniqueId: technique.id, label, replacements, remaining: remaining.length }, agentId);

  if (replacements === 0) {
    return `Placeholder "${label}" was already filled in: the saved login was updated with this value, and the files already point to it. Remaining placeholders: ${remaining.length === 0 ? 'none, ready to finalize.' : remaining.join(', ')}.`;
  }
  if (remaining.length === 0) {
    return `Placeholder "${label}" set across ${replacements} location(s). All placeholders are now filled: call technique_finalize to turn this technique into a draft.`;
  }
  return `Placeholder "${label}" set across ${replacements} location(s). Remaining placeholders: ${remaining.join(', ')}.`;
}

// Import setup: once every placeholder is filled, flips the technique from needs_setup to draft and removes
// the staged import manifest.

export function executeTechniqueFinalize(agentId: string, classification: string, args: Record<string, unknown>): string {
  // Executor-side sensei/trainer re-check (the tool-surface strip is advisory).
  const refusal = authorizeTechniqueMutation(agentId, classification, 'technique_finalize');
  if (refusal) return refusal;

  const techniqueRef = args.technique as string;
  if (!techniqueRef) return 'Error: technique is required.';

  const resolved = resolveTechniqueRef(techniqueRef);
  if (!resolved.ok) return resolved.error;
  const technique = getTechnique(resolved.id);
  if (!technique) return `Error: Technique "${techniqueRef}" not found.`;

  const result = finalizeImportedTechnique(resolved.id);
  if (!result.ok) return `Error: ${result.error}`;

  logger.info('Imported technique finalized', { techniqueId: technique.id }, agentId);
  return `Technique "${technique.name}" is finalized and now in draft state. Use publish_technique to publish it (which agents can use it still depends on their grants), or test it first via use_technique.`;
}


export function executeSubmitForReview(agentId: string, classification: string, args: Record<string, unknown>): string {
  // Executor-side sensei/trainer re-check (the tool-surface strip is advisory).
  const refusal = authorizeTechniqueMutation(agentId, classification, 'submit_technique_for_review');
  if (refusal) return refusal;

  const name = args.name as string;
  if (!name) return 'Error: name is required.';

  const resolved = resolveTechniqueRef(name);
  if (!resolved.ok) return resolved.error;
  const technique = getTechnique(resolved.id);
  if (!technique) return `Error: Technique "${name}" not found.`;
  if (technique.state !== 'draft') return `Technique "${technique.name}" is not in draft state (current: ${technique.state}).`;

  updateTechnique(resolved.id, { state: 'review' });
  return `Technique "${technique.name}" is now marked as in review. Nobody is notified: tell the owner or the main agent.`;
}

// technique_read: targeted partial reads instead of slurping the whole technique, because agents avoided
// techniques that use_technique truncated and fell back to compacted memory. Actions: outline (default,
// never truncates), section (capped at SECTION_SOFT_CAP; oversize needs a line range), search (capped,
// ±SEARCH_CONTEXT_LINES per hit), list_files, read_file.

const SECTION_SOFT_CAP = 12000;       // chars per single section read
const READ_FILE_SOFT_CAP = 12000;     // chars per single supporting file read
const SHOWN_WHOLE_CHARS = 6000;       // steps this short come with the outline, so one read is enough
const SEARCH_CONTEXT_LINES = 4;       // lines of context around each search hit
const SEARCH_MAX_HITS = 30;           // total hits returned per search call

interface SectionEntry {
  level: number;      // 1 = #, 2 = ##, 3 = ###
  title: string;
  startLine: number;  // 1-indexed; the line containing the heading
  endLine: number;    // 1-indexed inclusive; last content line of the section
  charCount: number;
}

function parseSections(content: string): SectionEntry[] {
  const lines = content.split('\n');
  const headings: Array<{ level: number; title: string; line: number }> = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (/^```/.test(ln)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = ln.match(/^(#{1,6})\s+(.+?)\s*$/);
    if (m) {
      headings.push({ level: m[1].length, title: m[2].trim(), line: i + 1 });
    }
  }
  const sections: SectionEntry[] = [];
  for (let i = 0; i < headings.length; i++) {
    const h = headings[i];
    const next = headings.find((n, idx) => idx > i && n.level <= h.level);
    const endLine = next ? next.line - 1 : lines.length;
    const sectionText = lines.slice(h.line - 1, endLine).join('\n');
    sections.push({
      level: h.level,
      title: h.title,
      startLine: h.line,
      endLine,
      charCount: sectionText.length,
    });
  }
  return sections;
}

// THE TECHNIQUE DOOR. The agent's GRANT is asked FIRST (`agents.equipped_techniques` is a pre-load list, not an
// allow-list), so a technique the agent may not run is refused for that reason whatever its state; only then
// does the state/squad rule answer.
function checkTechniqueAccess(
  technique: { id: string; state: string; enabled: boolean; buildSquadId: string | null; name: string },
  agentGroupId: string | null,
  agentId: string,
): string | null {
  if (isTrainerAgent(agentId) || isPrimaryAgent(agentId)) return null;
  if (!mayUseTechnique(agentId, technique.id)) {
    return `Error: Technique "${technique.name}" is not in this agent's technique grants. The request was not performed. Ask the primary agent to grant it if this needs to happen.`;
  }
  if (technique.state === 'published' && technique.enabled) return null;
  if ((technique.state === 'draft' || technique.state === 'review') && technique.buildSquadId !== null && technique.buildSquadId === agentGroupId) return null;
  return `Error: Technique "${technique.name}" is not available (state: ${technique.state}). Only published techniques can be read by agents outside the build squad.`;
}

function formatOutline(technique: { name: string; directoryPath: string; description: string | null; files: Array<{ path: string; size: number; isDirectory: boolean }>; instructions: string | null }): string {
  const md = technique.instructions ?? '';
  const totalChars = md.length;
  const totalLines = md.split('\n').length;
  const sections = parseSections(md);
  const supporting = technique.files.filter((f) => !f.isDirectory && f.path !== 'TECHNIQUE.md');

  const parts: string[] = [];
  parts.push(`=== Outline: ${technique.name} ===`);
  if (technique.description) parts.push(technique.description);
  parts.push('');
  parts.push(`TECHNIQUE.md: ${totalChars.toLocaleString()} chars, ${totalLines.toLocaleString()} lines, ${sections.length} sections`);
  parts.push('');
  parts.push('Sections (call technique_read action="section" section_name="<title>" or lines="start-end"):');
  if (sections.length === 0) {
    parts.push('  (no headings detected)');
  } else {
    for (const s of sections) {
      const indent = '  '.repeat(s.level - 1);
      const oversize = s.charCount > SECTION_SOFT_CAP ? ' ⚠ large' : '';
      parts.push(`${indent}- L${s.startLine}-${s.endLine} [${s.charCount.toLocaleString()} chars]${oversize} ${s.title}`);
    }
  }
  parts.push('');
  if (supporting.length > 0) {
    parts.push(`Supporting files (${supporting.length}), call technique_read action="read_file" file="<path>":`);
    for (const f of supporting) {
      parts.push(`  - ${f.path} (${f.size.toLocaleString()} bytes)`);
    }
  } else {
    parts.push('Supporting files: none.');
  }
  parts.push('');
  if (totalChars > 0 && totalChars <= SHOWN_WHOLE_CHARS) parts.push('--- TECHNIQUE.md, whole ---', md, '--- END TECHNIQUE.md ---');
  else parts.push('Next: read only the sections you need. For lookups across the whole technique use action="search".');
  parts.push(`=== End Outline ===`);
  return parts.join('\n');
}

function numberedLines(lines: string[], startLine: number): string {
  return lines.map((ln, idx) => `${String(startLine + idx).padStart(5, ' ')}  ${ln}`).join('\n');
}

// A line range within the cap, how to page a longer one, or the head of a single line that alone is over it.
function readRange(what: string, file: string, lines: string[], startLine: number, endLine: number, cap: number): { text: string } | { error: string } {
  const picked = lines.slice(startLine - 1, endLine);
  const size = picked.join('\n').length;
  if (size <= cap) return { text: numberedLines(picked, startLine) };
  if (startLine === endLine) {
    return {
      text: `${numberedLines([picked[0].slice(0, cap)], startLine)}\n` +
        `(Line ${startLine} is ${size.toLocaleString()} chars; these are its first ${cap.toLocaleString()}. file_read cuts a line this long too, so read the rest with exec: sed -n '${startLine}p' '${file.replaceAll("'", "'\\''")}' | cut -c${cap + 1}-${cap * 2})`,
    };
  }
  const midpoint = startLine + Math.floor((endLine - startLine) / 2);
  return { error: `Error: ${what} is ${size.toLocaleString()} chars, too large for a single read (cap: ${cap.toLocaleString()}). Page through with explicit line ranges, e.g. lines="${startLine}-${midpoint}" then lines="${midpoint + 1}-${endLine}".` };
}

function formatSection(technique: { id: string; name: string; directoryPath: string; instructions: string | null }, args: Record<string, unknown>): string {
  const md = technique.instructions ?? '';
  const lines = md.split('\n');
  const sectionName = args.section_name as string | undefined;
  const lineRange = args.lines as string | undefined;

  let startLine: number;
  let endLine: number;
  let label: string;

  if (sectionName) {
    const sections = parseSections(md);
    const needle = sectionName.toLowerCase();
    const match = sections.find((s) => s.title.toLowerCase() === needle)
      ?? sections.find((s) => s.title.toLowerCase().includes(needle));
    if (!match) {
      const available = sections.map((s) => `"${s.title}"`).join(', ') || '(none)';
      // Point at alternative actions so the agent stays inside the technique_read family instead of bailing to exec.
      return (
        `Error: section "${sectionName}" not found in "${technique.name}".\n` +
        `Available sections: ${available}.\n\n` +
        `Try one of:\n` +
        `  • technique_read(name="${technique.id}", action="search", query="${sectionName.toLowerCase()}"): greps TECHNIQUE.md + supporting files for that term\n` +
        `  • technique_read(name="${technique.id}", action="section", section_name="<one of the available titles above>")\n` +
        `  • technique_read(name="${technique.id}", action="outline"): full structure if the list above isn't enough\n\n` +
        `Do NOT fall back to memory or exec the technique directory: the on-disk file is the source of truth and the actions above will reach it.`
      );
    }
    startLine = match.startLine;
    endLine = match.endLine;
    label = `"${match.title}" (L${startLine}-${endLine})`;
  } else if (lineRange) {
    const m = lineRange.match(/^(\d+)-(\d+)$/);
    if (!m) return `Error: lines must be "start-end" (e.g. "1-200"). Got: "${lineRange}".`;
    startLine = Math.max(1, parseInt(m[1], 10));
    endLine = Math.min(lines.length, parseInt(m[2], 10));
    if (endLine < startLine) return `Error: end line ${endLine} is before start line ${startLine}.`;
    label = `L${startLine}-${endLine}`;
  } else {
    return 'Error: provide either section_name="<title>" or lines="start-end". Use action="outline" to see options.';
  }

  const read = readRange(`Section ${label}`, path.join(technique.directoryPath, 'TECHNIQUE.md'), lines, startLine, endLine, SECTION_SOFT_CAP);
  if ('error' in read) return `${read.error} Or narrow with action="search" query="<term>".`;
  return `=== ${technique.name} ${label} ===\n${read.text}\n=== End Section ===`;
}

function formatSearch(technique: { name: string; directoryPath: string; instructions: string | null }, args: Record<string, unknown>): string {
  const query = args.query as string | undefined;
  if (!query || query.trim().length === 0) return 'Error: query is required for action="search".';
  const includeFiles = args.include_files !== false;
  const needle = query.toLowerCase();

  interface Hit { file: string; lineNumber: number; contextLines: string[]; contextStart: number }
  const hits: Hit[] = [];

  const searchOne = (filePath: string, contents: string) => {
    const lines = contents.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (hits.length >= SEARCH_MAX_HITS) return;
      if (lines[i].toLowerCase().includes(needle)) {
        const start = Math.max(0, i - SEARCH_CONTEXT_LINES);
        const end = Math.min(lines.length, i + SEARCH_CONTEXT_LINES + 1);
        hits.push({
          file: filePath,
          lineNumber: i + 1,
          contextLines: lines.slice(start, end),
          contextStart: start + 1,
        });
      }
    }
  };

  searchOne('TECHNIQUE.md', technique.instructions ?? '');

  if (includeFiles && hits.length < SEARCH_MAX_HITS) {
    try {
      const dir = technique.directoryPath;
      const walk = (subdir: string) => {
        const entries = effectFs.readdirSync(path.join(dir, subdir), { withFileTypes: true });
        for (const entry of entries) {
          if (hits.length >= SEARCH_MAX_HITS) return;
          const rel = subdir ? path.join(subdir, entry.name) : entry.name;
          if (entry.isDirectory()) {
            // The technique's own snapshots only live at the top level; a deeper
            // folder the author named `versions` is theirs and stays searchable.
            if ((subdir === '' && entry.name === VERSIONS_SUBDIR) || entry.name === 'node_modules') continue;
            walk(rel);
          } else if (entry.isFile() && entry.name !== 'TECHNIQUE.md' && (subdir !== '' || entry.name !== 'metadata.json')) {
            try {
              const buf = effectFs.readFileSync(path.join(dir, rel));
              // Skip binary files (best-effort heuristic)
              if (buf.includes(0)) continue;
              searchOne(rel, buf.toString('utf-8'));
            } catch { /* unreadable file: skip */ }
          }
        }
      };
      walk('');
    } catch (err) {
      logger.warn('technique_read search: walk failed', { error: err instanceof Error ? err.message : String(err) });
    }
  }

  if (hits.length === 0) {
    return `No matches for "${query}" in "${technique.name}". Tried TECHNIQUE.md${includeFiles ? ' and all supporting files' : ''}.`;
  }

  const parts: string[] = [];
  parts.push(`=== Search "${query}" in ${technique.name}: ${hits.length} hit${hits.length === 1 ? '' : 's'}${hits.length >= SEARCH_MAX_HITS ? ' (capped: narrow your query for more)' : ''} ===`);
  for (const h of hits) {
    parts.push('');
    parts.push(`[${h.file}:L${h.lineNumber}]`);
    h.contextLines.forEach((ln, idx) => {
      const lineNo = h.contextStart + idx;
      const marker = lineNo === h.lineNumber ? '>' : ' ';
      parts.push(`${marker} ${String(lineNo).padStart(5, ' ')}  ${ln}`);
    });
  }
  parts.push('');
  parts.push(`=== End Search ===`);
  return parts.join('\n');
}

function formatListFiles(technique: { name: string; files: Array<{ path: string; size: number; isDirectory: boolean }> }): string {
  const supporting = technique.files.filter((f) => !f.isDirectory && f.path !== 'TECHNIQUE.md' && f.path !== 'metadata.json');
  if (supporting.length === 0) return `Technique "${technique.name}" has no supporting files (only TECHNIQUE.md).`;
  const parts: string[] = [];
  parts.push(`Supporting files in "${technique.name}" (${supporting.length}):`);
  for (const f of supporting) {
    parts.push(`  - ${f.path} (${f.size.toLocaleString()} bytes)`);
  }
  parts.push('');
  parts.push('Read one with action="read_file" file="<path>".');
  return parts.join('\n');
}

function formatReadFile(technique: { name: string; directoryPath: string }, args: Record<string, unknown>): string {
  const file = args.file as string | undefined;
  if (!file) return 'Error: file is required for action="read_file" (use action="list_files" to see available files).';
  // The Mac belongs to the agent: an absolute or climbing name reads where it says.
  const normalized = path.normalize(file);
  const full = path.resolve(technique.directoryPath, normalized);
  if (!effectFs.existsSync(full)) {
    return `Error: file "${normalized}" not found in "${technique.name}". Use action="list_files" to see available files.`;
  }
  let contents: string;
  try {
    contents = effectFs.readFileSync(full, 'utf-8');
  } catch (err) {
    return `Error reading "${normalized}": ${err instanceof Error ? err.message : String(err)}.`;
  }
  const lines = contents.split('\n');
  const lineRange = args.lines as string | undefined;
  let startLine = 1;
  let endLine = lines.length;
  if (lineRange) {
    const m = lineRange.match(/^(\d+)-(\d+)$/);
    if (!m) return `Error: lines must be "start-end" (e.g. "1-200"). Got: "${lineRange}".`;
    startLine = Math.max(1, parseInt(m[1], 10));
    endLine = Math.min(lines.length, parseInt(m[2], 10));
  }
  const read = readRange(`${normalized} L${startLine}-${endLine}`, full, lines, startLine, endLine, READ_FILE_SOFT_CAP);
  if ('error' in read) return read.error;
  return `=== ${technique.name}/${normalized} L${startLine}-${endLine} ===\n${read.text}\n=== End File ===`;
}

export function executeTechniqueRead(
  agentId: string,
  agentGroupId: string | null,
  args: Record<string, unknown>,
): string {
  const name = args.name as string | undefined;
  if (!name) return 'Error: name (technique slug/id/display name) is required.';
  const action = (args.action as string | undefined) ?? 'outline';

  const resolved = resolveTechniqueRef(name);
  if (!resolved.ok) return resolved.error;
  const technique = getTechniqueDetail(resolved.id);
  if (!technique) return `Error: Technique "${name}" not found.`;

  const accessErr = checkTechniqueAccess(technique, agentGroupId, agentId);
  if (accessErr) return accessErr;

  let body: string;
  switch (action) {
    case 'outline':    body = formatOutline(technique); break;
    case 'section':    body = formatSection(technique, args); break;
    case 'search':     body = formatSearch(technique, args); break;
    case 'list_files': body = formatListFiles(technique); break;
    case 'read_file':  body = formatReadFile(technique, args); break;
    default:
      // Don't wrap error responses: the sentinel only attaches to real
      // technique content so the stubber doesn't trip on a bad-action
      // refusal message.
      return `Error: unknown action "${action}". Valid actions: outline, section, search, list_files, read_file.`;
  }
  // An imported technique the owner has not published is someone else's text: the door fences what is marked.
  const outside = isUnpublishedImport(resolved.id);
  // A failed read is no technique content: no banner and no use counted, and it still begins with "Error".
  if (body.startsWith('Error')) return outside ? `Error reading an unpublished import. ${outsideSpan(body)}` : body;
  recordTechniqueUse([technique.id], agentId);
  return wrapTechniqueResult(technique, outside ? outsideSpan(body) : body);
}
