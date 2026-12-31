// Technique store: CRUD and directory management.

import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../db/connection.js';
import { withUnit } from '../db/unit.js';
import { createLogger } from '../logger.js';
import { broadcast } from '../gateway/ws.js';
import { turnContext } from '../agent/turn-context.js';
import { refreshEmbedding } from '../memory/embeddings.js';
import { writeDiskVersionSnapshot, VERSIONS_SUBDIR } from './versioning.js';
import {
  type DependencyManifest,
  emptyDependencyManifest,
  readDependencyManifest,
  writeDependencyManifest,
  validateTechniqueFileReferences,
  formatValidationRefusal,
} from './dependencies.js';
// The reference -> row -> directory read lives in its own leaf so the executor's gate loop can run it before
// minting a call's capability, without pulling this module's fs, embeddings and broadcast into every dispatch.
import { getTechnique, rowToTechnique, slugifyTechniqueName, type TechniqueMetadata } from './technique-dir.js';
import type { ImportedManifest } from './share-import.js';
import { homeDir } from '../home.js';
import { getOwnerName } from '../config/platform.js';

export { getTechnique, resolveTechniqueRef, techniqueDirectory, isUnpublishedImport } from './technique-dir.js';
import { supportingFileTargets } from './technique-folder.js';
import { makeNewFolder, removeFolder } from './share-disk.js';
import { PlainError } from '../plain-error.js';
export type { TechniqueMetadata } from './technique-dir.js';

const logger = createLogger('technique-store');

// Thrown when TECHNIQUE.md references files that are not inside the technique dir and not declared in
// dependencies.json; tools.ts turns it into a structured refusal for the agent.
export class TechniqueValidationError extends PlainError {
  constructor(public refusalText: string) {
    super(refusalText);
    this.name = 'TechniqueValidationError';
  }
}

const TECHNIQUES_DIR = path.join(homeDir(), '.dojo', 'techniques');

function ensureTechniquesDir(): void {
  if (!fs.existsSync(TECHNIQUES_DIR)) {
    fs.mkdirSync(TECHNIQUES_DIR, { recursive: true });
  }
}


export interface TechniqueDetail extends TechniqueMetadata {
  instructions: string | null; // Current TECHNIQUE.md content
  files: Array<{ path: string; size: number; isDirectory: boolean; modifiedMs?: number }>;
}

export interface CreateTechniqueParams {
  name: string; // slug/directory name
  displayName: string;
  description: string;
  instructions: string;
  tags?: string[];
  files?: Array<{ path: string; content: string }>;
  // External dependencies (packages, repos, assets, manual steps). Omitted means an empty manifest, so any
  // external dep TECHNIQUE.md references is flagged missing.
  dependencies?: DependencyManifest;
  // Default true: refuse the save when TECHNIQUE.md references files missing from the support dir and the
  // manifest. The dashboard's create-from-UI route passes false so users can build incrementally (the
  // export-time check still catches it); trainer-tool saves are always true.
  validateReferences?: boolean;
  publish?: boolean;
  authorAgentId?: string;
  authorAgentName?: string;
  buildProjectId?: string;
  buildSquadId?: string;
  learnedFrom?: string | null;
  /** What the Trainer said a learned draft does otherwise than a saved technique (its id). */
  differsFrom?: { technique: string; how: string };
}


// Embed the technique's intent surface (name + description + tags), not its
// body: recall matches the user's ASK against what the technique is FOR; the
// body is loaded after selection. Techniques are global, so agentId is null.
export function embedTechniqueIntent(id: string): void {
  try {
    const row = getDb().prepare('SELECT name, description, tags FROM techniques WHERE id = ?')
      .get(id) as { name: string; description: string | null; tags: string | null } | undefined;
    if (!row) return;
    let tags: string[] = [];
    try { tags = JSON.parse(row.tags ?? '[]'); } catch { /* malformed tags column */ }
    refreshEmbedding('technique', id, null, `${row.name}\n${row.description ?? ''}\n${tags.join(' ')}`);
  } catch { /* embedding is best-effort */ }
}

export function createTechnique(params: CreateTechniqueParams): TechniqueMetadata {
  ensureTechniquesDir();
  const db = getDb();

  const id = slugifyTechniqueName(params.name);
  const dirPath = path.join(TECHNIQUES_DIR, id);

  // Check for duplicate
  const existing = db.prepare('SELECT id FROM techniques WHERE id = ?').get(id);
  if (existing) {
    throw new PlainError(`Technique "${id}" already exists`);
  }

  const fileTargets = supportingFileTargets(dirPath, params.files);
  if (typeof fileTargets === 'string') throw new PlainError(fileTargets);
  // Refuses a folder that already exists, so a failed save can only ever remove a folder it made itself.
  makeNewFolder(dirPath);
  try {
    fillNewTechnique(id, dirPath, fileTargets, params);
  } catch (err) {
    removeFolder(dirPath);
    throw err;
  }

  const created = getTechnique(id)!;
  logger.info('Technique created', { id, name: created.name, state: created.state });
  embedTechniqueIntent(id);
  broadcast({ type: 'technique:created', data: { id, name: created.name, state: created.state } });
  return created;
}

/** Writes a new technique's files and rows into the folder made for it; throws when a named file is missing. */
function fillNewTechnique(id: string, dirPath: string, fileTargets: Map<string, string>, params: CreateTechniqueParams): void {
  // Write TECHNIQUE.md
  fs.writeFileSync(path.join(dirPath, 'TECHNIQUE.md'), params.instructions, 'utf-8');

  // Write supporting files BEFORE validation runs so the validator can
  // resolve relative references against what will actually be on disk.
  for (const file of params.files ?? []) {
    const filePath = fileTargets.get(file.path)!;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, file.content, 'utf-8');
  }

  // Always written (even an empty manifest) so downstream readers and the export bundle see one shape.
  const manifest = params.dependencies ?? emptyDependencyManifest();
  writeDependencyManifest(dirPath, manifest);

  // Refuse the create when TECHNIQUE.md references files missing from the support dir and the manifest. Skipped
  // when validateReferences=false (dashboard create-from-UI path; the export-time check still catches it).
  if (params.validateReferences !== false) {
    const validation = validateTechniqueFileReferences(dirPath, params.instructions, manifest);
    if (!validation.ok) throw new TechniqueValidationError(formatValidationRefusal(validation));
  }

  // Write metadata.json
  const metadata = {
    id,
    name: params.displayName,
    description: params.description,
    state: params.publish ? 'published' : 'draft',
    author_agent_id: params.authorAgentId ?? null,
    author_agent_name: params.authorAgentName ?? null,
    tags: params.tags ?? [],
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    published_at: params.publish ? new Date().toISOString() : null,
    version: 1,
    enabled: true,
    usage_count: 0,
    last_used_at: null,
    build_project_id: params.buildProjectId ?? null,
    build_squad_id: params.buildSquadId ?? null,
    differs_from: params.differsFrom,
  };
  fs.writeFileSync(path.join(dirPath, 'metadata.json'), JSON.stringify(metadata, null, 2), 'utf-8');

  // (supporting files were written above, before validation)

  // The two rows are one unit.
  const state = params.publish ? 'published' : 'draft';
  const filesSnapshot = getFilesSnapshot(dirPath);
  const createdAt = new Date().toISOString();
  const db = getDb();
  withUnit(() => {
    db.prepare(`
      INSERT INTO techniques (id, name, description, state, author_agent_id, author_agent_name, tags,
                              directory_path, enabled, version, usage_count, build_project_id, build_squad_id,
                              created_at, updated_at, published_at, learned_from)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 0, ?, ?, datetime('now'), datetime('now'), ?, ?)
    `).run(
      id, params.displayName, params.description, state,
      params.authorAgentId ?? null, params.authorAgentName ?? null,
      JSON.stringify(params.tags ?? []), dirPath,
      params.buildProjectId ?? null, params.buildSquadId ?? null,
      params.publish ? new Date().toISOString() : null, params.learnedFrom ?? null,
    );
    db.prepare(`
      INSERT INTO technique_versions (id, technique_id, version_number, technique_md, changed_by, change_summary, files_snapshot, created_at)
      VALUES (?, ?, 1, ?, ?, 'Initial version', ?, datetime('now'))
    `).run(uuidv4(), id, params.instructions, params.authorAgentId ?? 'system', JSON.stringify(filesSnapshot));
  });
  writeDiskVersionSnapshot(dirPath, 1, params.instructions, {
    changedBy: params.authorAgentId ?? 'system',
    changeSummary: 'Initial version',
    createdAt,
  });
}

export function getTechniqueDetail(id: string): TechniqueDetail | null {
  const technique = getTechnique(id);
  if (!technique) return null;

  let instructions: string | null = null;
  const mdPath = path.join(technique.directoryPath, 'TECHNIQUE.md');
  try {
    if (fs.existsSync(mdPath)) {
      instructions = fs.readFileSync(mdPath, 'utf-8');
    }
  } catch { /* file might not exist yet */ }

  const files = getFileTree(technique.directoryPath);

  return { ...technique, instructions, files };
}

/** The difference a learned draft was saved with, from its metadata.json. */
export function draftDifference(id: string): CreateTechniqueParams['differsFrom'] {
  try {
    return JSON.parse(fs.readFileSync(path.join(getTechnique(id)!.directoryPath, 'metadata.json'), 'utf-8')).differs_from;
  } catch { return undefined; }
}

/** That difference as a sentence for whoever puts the draft to the owner in chat; empty when there is none. */
export function differsNote(id: string): string {
  const said = draftDifference(id);
  const other = said && getTechnique(said.technique);
  return other ? ` Say so when you speak of it to ${getOwnerName()}: it differs from "${other.name}", as first drafted: ${said.how}` : '';
}

export function listTechniques(filters?: {
  state?: string;
  tag?: string;
  search?: string;
}): TechniqueMetadata[] {
  const db = getDb();
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters?.state) {
    conditions.push('state = ?');
    params.push(filters.state);
  }

  if (filters?.tag) {
    conditions.push("tags LIKE ?");
    params.push(`%"${filters.tag}"%`);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db.prepare(`SELECT * FROM techniques ${where} ORDER BY usage_count DESC, name ASC`).all(...params) as Array<Record<string, unknown>>;

  const found = rows.map(rowToTechnique);
  return filters?.search ? rankBySearch(found, filters.search) : found;
}

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** The rows that answer a search, best first: the exact id or name, then by the share of the asked words each holds,
 *  a word few rows hold counting for more. A word also matches its longer or shorter form ("invoice", "invoices").
 *  `atLeast` is the share a row must hold: a typed search is all key words, a whole message is not. */
export function rankBySearch(rows: TechniqueMetadata[], search: string, atLeast = 0.25): TechniqueMetadata[] {
  const asked = [...new Set(wordsOf(search))], exact = search.trim().toLowerCase();
  const held = rows.map((t) => {
    const words = wordsOf([t.id, t.name, t.description ?? '', ...t.tags].join(' '));
    return asked.map((a) => words.some((w) => w.startsWith(a) || (w.length >= 4 && a.startsWith(w))));
  });
  const weight = asked.map((_, i) => Math.log(1 + rows.length / Math.max(1, held.filter((h) => h[i]).length)));
  const total = weight.reduce((sum, w) => sum + w, 0);
  return rows
    .map((t, r) => ({ t, share: t.id.toLowerCase() === exact || t.name.toLowerCase() === exact
      ? 2 : held[r].reduce((sum, h, i) => sum + (h ? weight[i] : 0), 0) / total }))
    .filter(({ share }) => share >= atLeast)
    .sort((a, b) => b.share - a.share)
    .map(({ t }) => t);
}

export function updateTechnique(id: string, updates: Partial<{
  name: string; // human-readable display name (DB column `name`)
  description: string;
  tags: string[];
  enabled: boolean;
  pinned: boolean;
  state: string;
  buildProjectId: string;
  buildSquadId: string;
}>): TechniqueMetadata | null {
  const db = getDb();
  const setClauses: string[] = ["updated_at = datetime('now')"];
  const params: unknown[] = [];

  if (updates.name !== undefined) {
    const trimmed = updates.name.trim();
    if (trimmed.length === 0) {
      throw new PlainError('Technique name cannot be empty');
    }
    setClauses.push('name = ?');
    params.push(trimmed);
  }
  if (updates.description !== undefined) { setClauses.push('description = ?'); params.push(updates.description); }
  if (updates.tags !== undefined) { setClauses.push('tags = ?'); params.push(JSON.stringify(updates.tags)); }
  if (updates.enabled !== undefined) { setClauses.push('enabled = ?'); params.push(updates.enabled ? 1 : 0); }
  if (updates.pinned !== undefined) { setClauses.push('pinned = ?'); params.push(updates.pinned ? 1 : 0); }
  if (updates.state !== undefined) {
    setClauses.push('state = ?');
    params.push(updates.state);
    if (updates.state === 'published') {
      setClauses.push("published_at = datetime('now')");
    }
  }
  if (updates.buildProjectId !== undefined) { setClauses.push('build_project_id = ?'); params.push(updates.buildProjectId); }
  if (updates.buildSquadId !== undefined) { setClauses.push('build_squad_id = ?'); params.push(updates.buildSquadId); }

  params.push(id);
  db.prepare(`UPDATE techniques SET ${setClauses.join(', ')} WHERE id = ?`).run(...params);

  // Mirror name/description changes into metadata.json so the file view matches the DB. Versions snapshot only
  // TECHNIQUE.md content, so metadata edits do not bump the version number.
  if (updates.name !== undefined || updates.description !== undefined) {
    try {
      const technique = getTechnique(id);
      if (technique) {
        const metaPath = path.join(technique.directoryPath, 'metadata.json');
        if (fs.existsSync(metaPath)) {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
          if (updates.name !== undefined) meta.name = technique.name;
          if (updates.description !== undefined) meta.description = technique.description;
          meta.updated_at = new Date().toISOString();
          fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf-8');
        }
      }
    } catch (err) {
      logger.warn('Failed to mirror metadata edit to metadata.json', {
        id, error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (updates.state) {
    const technique = getTechnique(id);
    if (technique) {
      broadcast({ type: 'technique:state_changed', data: { id, name: technique.name, oldState: undefined, newState: updates.state } });
    }
  }
  if (updates.name !== undefined || updates.description !== undefined) {
    const technique = getTechnique(id);
    if (technique) {
      broadcast({ type: 'technique:updated', data: { id, name: technique.name, version: technique.version } });
    }
  }

  if (updates.name !== undefined || updates.description !== undefined || updates.tags !== undefined) {
    embedTechniqueIntent(id);
  }

  return getTechnique(id);
}

export function updateTechniqueInstructions(
  id: string,
  content: string,
  changeSummary: string,
  changedBy?: string,
  options?: { validateReferences?: boolean },
): TechniqueMetadata | null {
  const technique = getTechnique(id);
  if (!technique) return null;

  // Validate file references against the current support dir and manifest BEFORE writing, same rule as create.
  // Skipped when validateReferences=false (dashboard manual-edit path).
  if (options?.validateReferences !== false) {
    const manifest = readDependencyManifest(technique.directoryPath);
    const validation = validateTechniqueFileReferences(technique.directoryPath, content, manifest);
    if (!validation.ok) {
      throw new TechniqueValidationError(formatValidationRefusal(validation));
    }
  }

  // Write new TECHNIQUE.md
  const mdPath = path.join(technique.directoryPath, 'TECHNIQUE.md');
  fs.writeFileSync(mdPath, content, 'utf-8');

  // Increment version
  const newVersion = technique.version + 1;
  const db = getDb();
  db.prepare("UPDATE techniques SET version = ?, updated_at = datetime('now') WHERE id = ?").run(newVersion, id);

  // Create version snapshot (DB + disk so the Trainer can file_read prior versions).
  const filesSnapshot = getFilesSnapshot(technique.directoryPath);
  const createdAt = new Date().toISOString();
  db.prepare(`
    INSERT INTO technique_versions (id, technique_id, version_number, technique_md, changed_by, change_summary, files_snapshot, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `).run(uuidv4(), id, newVersion, content, changedBy ?? 'system', changeSummary, JSON.stringify(filesSnapshot));
  writeDiskVersionSnapshot(technique.directoryPath, newVersion, content, {
    changedBy: changedBy ?? 'system',
    changeSummary,
    createdAt,
  });

  logger.info('Technique instructions updated', { id, version: newVersion, changedBy });

  broadcast({ type: 'technique:updated', data: { id, name: technique.name, version: newVersion } });

  return getTechnique(id);
}

// Replace the technique's dependency manifest, re-running file-reference validation against the existing
// TECHNIQUE.md so removing a declared dep cannot leave the .md referencing a now-missing path.
export function updateTechniqueDependencies(id: string, manifest: DependencyManifest): TechniqueMetadata | null {
  const technique = getTechnique(id);
  if (!technique) return null;

  const mdPath = path.join(technique.directoryPath, 'TECHNIQUE.md');
  const content = fs.existsSync(mdPath) ? fs.readFileSync(mdPath, 'utf-8') : '';

  const validation = validateTechniqueFileReferences(technique.directoryPath, content, manifest);
  if (!validation.ok) {
    throw new TechniqueValidationError(formatValidationRefusal(validation));
  }

  writeDependencyManifest(technique.directoryPath, manifest);
  logger.info('Technique dependency manifest updated', { id });
  noteTechniqueChanged(id);
  return getTechnique(id);
}

// The technique's files changed with no new TECHNIQUE.md version: date the row and tell the open pages.
export function noteTechniqueChanged(id: string): void {
  const technique = getTechnique(id);
  if (!technique) return;
  getDb().prepare("UPDATE techniques SET updated_at = datetime('now') WHERE id = ?").run(id);
  broadcast({ type: 'technique:updated', data: { id, name: technique.name, version: technique.version } });
}

/** Read a technique's import manifest, or null if it was created locally (not imported). */
export function readImportManifest(directoryPath: string): ImportedManifest | null {
  const manifestPath = path.join(directoryPath, 'IMPORT_MANIFEST.json');
  if (!fs.existsSync(manifestPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  } catch {
    return null;
  }
}

/** Scan the technique's files for remaining {{NEEDS_FROM_USER:LABEL}} markers (gates finalize). */
export function findRemainingPlaceholders(directoryPath: string): string[] {
  const manifest = readImportManifest(directoryPath);
  if (!manifest) return [];
  const remaining = new Set<string>();
  for (const p of manifest.placeholders) {
    for (const relFile of p.files) {
      const abs = path.resolve(directoryPath, relFile);
      if (!fs.existsSync(abs)) continue;
      try {
        const content = fs.readFileSync(abs, 'utf-8');
        if (content.includes(`{{NEEDS_FROM_USER:${p.label}}}`)) {
          remaining.add(p.label);
        }
      } catch {
        /* ignore unreadable file */
      }
    }
  }
  return Array.from(remaining);
}

export function publishTechnique(id: string): TechniqueMetadata | null {
  const db = getDb();
  const technique = getTechnique(id);
  if (!technique) return null;
  if (technique.state === 'published') return technique;
  // No agent may read an unfilled {{NEEDS_FROM_USER}} blank as a value.
  if (technique.state === 'needs_setup' || findRemainingPlaceholders(technique.directoryPath).length > 0) {
    throw new TechniqueValidationError('This technique still has blanks to fill in before it can be published.');
  }

  db.prepare("UPDATE techniques SET state = 'published', published_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(id);

  logger.info('Technique published', { id, name: technique.name });
  embedTechniqueIntent(id);
  broadcast({ type: 'technique:published', data: { id, name: technique.name } });

  return getTechnique(id);
}

export function deleteTechnique(id: string): boolean {
  const technique = getTechnique(id);
  if (!technique) return false;

  const db = getDb();

  // Four tables, one unit: a failure part-way must not leave a deleted technique owning usage rows, versions
  // or an embedding (no FK covers them, so they are separate statements).
  withUnit(() => {
    db.prepare('DELETE FROM technique_usage WHERE technique_id = ?').run(id);
    db.prepare('DELETE FROM technique_versions WHERE technique_id = ?').run(id);
    db.prepare('DELETE FROM techniques WHERE id = ?').run(id);
    db.prepare("DELETE FROM embeddings WHERE source_type = 'technique' AND source_id = ?").run(id);
  });

  // Delete directory
  try {
    fs.rmSync(technique.directoryPath, { recursive: true, force: true });
  } catch (err) {
    logger.warn('Failed to delete technique directory', { id, error: err instanceof Error ? err.message : String(err) });
  }

  logger.info('Technique deleted', { id });
  broadcast({ type: 'technique:state_changed', data: { id, name: technique.name, oldState: technique.state, newState: 'deleted' } });
  return true;
}

export function recordTechniqueUse(techniqueIds: readonly string[], agentId: string): void {
  const db = getDb();
  const turnNumber = turnContext(agentId)?.turnNumber ?? null;
  let agentName: string | null = null;
  // The usage rows and the usage_count that summarises them are one unit, or the counter can disagree with the rows.
  // A second use of the same technique in the same turn is ignored, so the counter moves once per turn.
  // Counting is best effort: a failed write counts nothing and never breaks the read or the model call.
  const counted: string[] = [];
  try {
    agentName = (db.prepare('SELECT name FROM agents WHERE id = ?').get(agentId) as { name: string } | undefined)?.name ?? null;
    withUnit(() => {
      for (const id of techniqueIds) {
        const result = db.prepare("INSERT OR IGNORE INTO technique_usage (id, technique_id, agent_id, agent_name, turn_number, used_at) VALUES (?, ?, ?, ?, ?, datetime('now'))").run(uuidv4(), id, agentId, agentName, turnNumber);
        if (result.changes === 1) {
          // A use is not a change: updated_at stays untouched. Before it is published, a read only checks it.
          const used = db.prepare("UPDATE techniques SET usage_count = usage_count + 1, last_used_at = datetime('now') WHERE id = ? AND state = 'published'").run(id);
          if (used.changes === 1) counted.push(id);
        }
      }
    });
  } catch (err) {
    logger.warn('Counting a technique use failed', { agentId, techniqueIds, error: err instanceof Error ? err.message : String(err) });
    return;
  }

  // Emitted after the commit by `broadcast` itself (see gateway/ws.ts).
  for (const id of counted) {
    broadcast({ type: 'technique:used', data: { id, name: '', agentId, agentName: agentName ?? '' } });
  }
}


function getFileTree(dirPath: string): TechniqueDetail['files'] {
  const results: TechniqueDetail['files'] = [];

  function walk(dir: string, prefix: string) {
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
        // The engine's record and snapshots sit at the top level; the same names deeper down are the author's.
        if (!prefix && (entry.name === 'metadata.json' || (entry.name === VERSIONS_SUBDIR && entry.isDirectory()))) continue;
        if (entry.isDirectory()) {
          results.push({ path: relPath, size: 0, isDirectory: true });
          walk(path.join(dir, entry.name), relPath);
        } else {
          const stat = fs.statSync(path.join(dir, entry.name));
          results.push({ path: relPath, size: stat.size, isDirectory: false, modifiedMs: stat.mtimeMs });
        }
      }
    } catch { /* directory might not exist */ }
  }

  walk(dirPath, '');
  return results;
}

function getFilesSnapshot(dirPath: string): Array<{ path: string; size: number }> {
  return getFileTree(dirPath)
    .filter(f => !f.isDirectory)
    .map(f => ({ path: f.path, size: f.size }));
}

export { TECHNIQUES_DIR };
