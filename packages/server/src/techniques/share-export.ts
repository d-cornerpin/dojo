// Packages a technique and its supporting files into a portable `.dojo` zip another Dojo install can import.
// Secrets are stripped by scrub.ts and replaced with {{NEEDS_FROM_USER:LABEL}} placeholders; the Trainer does
// a second pass for patterns the deterministic scrubber missed and writes the setup README.

import archiver from 'archiver';
import { Readable, PassThrough } from 'node:stream';
// Readable is part of the return type so callers know they can pipe it.
import { createLogger } from '../logger.js';
import { getTechnique } from './store.js';
import { collectTechniqueFiles, withBundledEntries, packageNotes, readFolderText, type FileEntry } from './share-disk.js';
import { scrubFiles, type Redaction } from './scrub.js';
import { callModel } from '../agent/model.js';
import { roleModelId } from '../agent/model-switch.js';
import { pickWriter } from '../memory/writer.js';
import { isStandardModelRow } from '../services/local-standard.js';
import { getTrainerAgentId } from '../config/platform.js';
import {
  readDependencyManifest,
  validateTechniqueFileReferences,
  autoResolveViolations,
  type AutoResolution,
  type DependencyManifest,
} from './dependencies.js';

const logger = createLogger('technique-share-export');

const PACKAGE_FORMAT = 'dojo-technique';
const PACKAGE_FORMAT_VERSION = 1;

export interface ExportManifest {
  format: typeof PACKAGE_FORMAT;
  version: typeof PACKAGE_FORMAT_VERSION;
  technique: {
    id: string;            // original slug; importer may rename to avoid collisions
    name: string;          // display name
    description: string | null;
    tags: string[];
    version: number;
    author_agent_name: string | null;
  };
  exported_at: string;
  placeholders: Array<{ label: string; hint: string; files: string[] }>;
}

// The description travels in the manifest, so it is scrubbed with the files; no file has an empty path.
const DESCRIPTION = '';
/** The folder's files the zip carries: the package writes its own manifest.json and README.md. */
const isShipped = (relPath: string): boolean => relPath !== DESCRIPTION && relPath !== 'manifest.json' && !/^readme\.md$/i.test(relPath);

// Run the deterministic scrubber over the package's text files; binary files pass through untouched.
function applyScrub(entries: FileEntry[]): { entries: FileEntry[]; redactions: Redaction[]; placeholders: Array<{ label: string; hint: string; files: string[] }> } {
  const textFiles = entries
    .filter((e): e is FileEntry & { content: string } => !e.isBinary && e.content !== undefined)
    .map(e => ({ path: e.relPath, content: e.content }));

  const result = scrubFiles(textFiles);

  // Build label → files map for the manifest
  const filesByLabel = new Map<string, Set<string>>();
  for (const r of result.redactions) {
    if (!isShipped(r.file)) continue;
    const set = filesByLabel.get(r.label) ?? new Set<string>();
    set.add(r.file);
    filesByLabel.set(r.label, set);
  }

  // A value only an unshipped text holds is blanked, and nobody is asked for it.
  const placeholders = result.placeholders
    .filter(p => filesByLabel.has(p.label))
    .map(p => ({ label: p.label, hint: p.hint, files: Array.from(filesByLabel.get(p.label) ?? []) }));

  const next: FileEntry[] = entries.map(e => {
    if (e.isBinary || e.content === undefined) return e;
    const scrubbed = result.scrubbed.get(e.relPath);
    return scrubbed !== undefined ? { ...e, content: scrubbed } : e;
  });

  return { entries: next, redactions: result.redactions, placeholders };
}

// Ask the Trainer model to flag secret-shaped strings the regexes missed and to write a README.md walking
// the importer through setup. Returns { readme, additionalRedactions } (applied after the pass). If the
// model call fails, a deterministic README is used so the export still succeeds.
async function runTrainerReviewPass(
  technique: { id: string; name: string; description: string | null },
  entries: FileEntry[],
  initialPlaceholders: Array<{ label: string; hint: string; files: string[] }>,
): Promise<{ readme: string; additionalRedactions: Array<{ file: string; value: string; label: string; hint: string }> }> {
  const trainerId = getTrainerAgentId();
  // The Trainer's own model, or on Auto its router pick: the Dojo's small writer reviews only when the Trainer chose it.
  const trainerModel = roleModelId('trainer_agent_model');
  const pick = trainerModel ? pickWriter(trainerId, trainerModel) : null;
  const modelId = pick === trainerModel || !isStandardModelRow(pick) ? pick : null;

  if (!modelId) {
    logger.warn('No model configured for Trainer review pass: falling back to deterministic README');
    return { readme: buildFallbackReadme(technique, entries, initialPlaceholders), additionalRedactions: [] };
  }

  // Only text files go in the summary: binary files need no scrubbing and bloat the prompt.
  const textEntries = entries.filter(e => !e.isBinary && e.content !== undefined);
  const bundleForModel = textEntries.map(e => `### File: ${e.relPath}\n\`\`\`\n${e.content}\n\`\`\``).join('\n\n');

  const placeholderSummary = initialPlaceholders.length === 0
    ? '(none: the deterministic scrubber found no secrets)'
    : initialPlaceholders.map(p => `- ${p.label}: ${p.hint} (in: ${p.files.join(', ')})`).join('\n');

  const systemPrompt = `You are reviewing a technique package being exported from one Dojo agent platform to another, and writing the README that the receiving Dojo's trainer will follow to recreate the technique.

You have two jobs:

1. SECRET REVIEW. A deterministic scrubber has already replaced obvious API keys, tokens, and credentials with placeholders like {{NEEDS_FROM_USER:LABEL}}. Look at the files for anything secret-shaped it might have missed: unusual API key formats, long opaque strings near words like "key"/"token"/"secret", hardcoded passwords, private URLs that should be customized per install, etc. If you find any, list each one as JSON inside a <ADDITIONAL_REDACTIONS> block.

2. README. Write a README.md that the receiving trainer (also you, on the importing side) will use to recreate the technique. Cover:
   - One-paragraph summary of what the technique does.
   - Any external services or accounts required.
   - Each placeholder: what it is, where to get it.
   - Any manual setup steps (installing deps, granting permissions, etc.) that aren't already in TECHNIQUE.md.
   - Anything else a future trainer needs to know that isn't obvious from the files.

Output format (output EXACTLY this structure, nothing else):

<ADDITIONAL_REDACTIONS>
[
  {"file": "path/relative/to/technique", "value": "the literal string that should be redacted", "label": "PLACEHOLDER_LABEL", "hint": "human-readable hint for what this is"}
]
</ADDITIONAL_REDACTIONS>

<README>
# (full README markdown here)
</README>

If you find no additional redactions, the ADDITIONAL_REDACTIONS block should contain just []. Do not include any prose outside the two blocks.`;

  const userMessage = `Technique: ${technique.name} (id: ${technique.id})
Description: ${technique.description ?? '(none)'}

Placeholders the scrubber already identified:
${placeholderSummary}

Package contents (text files only):

${bundleForModel}`;

  try {
    const result = await callModel({
      agentId: trainerId,
      modelId,
      systemPrompt,
      messages: [{ role: 'user', content: userMessage }],
      tools: false,
      // Fully handled (the catch below falls back to the deterministic README), so fail fast and log at WARN.
      abortSignal: AbortSignal.timeout(60_000),
      bestEffort: true,
    });

    const text = result.content || '';
    const redactBlock = text.match(/<ADDITIONAL_REDACTIONS>\s*([\s\S]*?)\s*<\/ADDITIONAL_REDACTIONS>/);
    const readmeBlock = text.match(/<README>\s*([\s\S]*?)\s*<\/README>/);

    let additionalRedactions: Array<{ file: string; value: string; label: string; hint: string }> = [];
    if (redactBlock) {
      try {
        const parsed = JSON.parse(redactBlock[1].trim());
        if (Array.isArray(parsed)) {
          additionalRedactions = parsed.filter((r): r is { file: string; value: string; label: string; hint: string } =>
            r && typeof r.file === 'string' && typeof r.value === 'string' && typeof r.label === 'string' && typeof r.hint === 'string',
          );
        }
      } catch (err) {
        logger.warn('Trainer returned non-JSON ADDITIONAL_REDACTIONS, ignoring', { err: err instanceof Error ? err.message : String(err) });
      }
    }

    const readme = readmeBlock ? readmeBlock[1].trim() : buildFallbackReadme(technique, entries, initialPlaceholders);
    return { readme, additionalRedactions };
  } catch (err) {
    logger.warn('Trainer review pass failed: falling back to deterministic README', { err: err instanceof Error ? err.message : String(err) });
    return { readme: buildFallbackReadme(technique, entries, initialPlaceholders), additionalRedactions: [] };
  }
}

function buildFallbackReadme(
  technique: { id: string; name: string; description: string | null },
  entries: FileEntry[],
  placeholders: Array<{ label: string; hint: string; files: string[] }>,
): string {
  const lines: string[] = [];
  lines.push(`# ${technique.name}`);
  lines.push('');
  if (technique.description) {
    lines.push(technique.description);
    lines.push('');
  }
  lines.push('This is a Dojo technique package. Import it via the Techniques page in your Dojo dashboard.');
  lines.push('');
  if (placeholders.length > 0) {
    lines.push('## Required Setup');
    lines.push('');
    lines.push('The exporter scrubbed the following secrets from the package. Your trainer will ask you for each one during import:');
    lines.push('');
    for (const p of placeholders) {
      lines.push(`- **${p.label}**: ${p.hint}`);
    }
    lines.push('');
  } else {
    lines.push('No secrets were detected by the scrubber. No setup placeholders to fill.');
    lines.push('');
  }
  lines.push('## Contents');
  lines.push('');
  for (const e of entries) {
    lines.push(`- \`${e.relPath}\`${e.isBinary ? ' (binary)' : ''}`);
  }
  lines.push('');
  return lines.join('\n');
}

/**
 * Build the technique package and return a Readable stream of the zip (so callers can pipe it).
 * Layout: manifest.json (format id, technique meta, placeholder list), README.md (Trainer-generated setup
 * instructions), TECHNIQUE.md (scrubbed), then every other supporting file (scrubbed if text).
 */
export async function exportTechnique(
  techniqueId: string,
): Promise<{ stream: Readable; filename: string; autoResolutions: AutoResolution[]; skippedLinks: string[] }> {
  const technique = getTechnique(techniqueId);
  if (!technique) {
    throw new Error(`Technique "${techniqueId}" not found`);
  }

  // Auto-resolve file references: concrete source paths that exist on disk and are not sensitive are COPIED
  // into the zip and named in a manual step; paths that do not exist (runtime artifacts) or cannot be
  // located become manual_steps. Whatever remains is returned beside the stream for the dashboard to show.
  // Export always produces a zip.
  let workingManifest: DependencyManifest = readDependencyManifest(technique.directoryPath);
  let autoResolutions: AutoResolution[] = [];
  const extraBundledFiles: Array<{ relPath: string; absSourcePath: string }> = [];

  const md = readFolderText(technique.directoryPath, 'TECHNIQUE.md');
  if (md !== null) {
    const validation = validateTechniqueFileReferences(technique.directoryPath, md, workingManifest);
    if (!validation.ok) {
      const resolved = autoResolveViolations(technique.directoryPath, validation.violations, workingManifest);
      workingManifest = resolved.patchedManifest;
      autoResolutions = resolved.resolutions;
      extraBundledFiles.push(...resolved.filesToBundle);
      logger.info('Export auto-resolved file references', {
        techniqueId,
        violationCount: validation.violations.length,
        bundledCount: resolved.filesToBundle.length,
        manualStepCount: resolved.resolutions.filter(r => r.action === 'declared_as_manual_step').length,
      });
    }
  }

  const collected = collectTechniqueFiles(technique.directoryPath);
  const skippedLinks = collected.skippedLinks;
  if (skippedLinks.length > 0) {
    logger.warn('Export skipped links inside the technique folder', { techniqueId, skippedLinks });
  }

  // Every file and the description go through the scrubber below, so the patched
  // dependency manifest and the auto-bundled files join the walked files BEFORE it runs.
  const entries = withBundledEntries(collected.entries, technique.directoryPath, workingManifest, extraBundledFiles);
  if (entries.length === 0) {
    throw new Error(`Technique "${techniqueId}" has no files to export`);
  }

  const about: FileEntry = { relPath: DESCRIPTION, absSourcePath: DESCRIPTION, isBinary: false, content: technique.description ?? '' };
  const { entries: scrubbed, placeholders: initialPlaceholders } = applyScrub([...entries, about]);
  const scrubbedEntries = scrubbed.slice(0, -1);
  const description = technique.description === null ? null : scrubbed[scrubbed.length - 1].content ?? '';

  // Trainer review pass: may add more redactions and writes the README
  const { readme: trainerReadme, additionalRedactions } = await runTrainerReviewPass(
    { id: technique.id, name: technique.name, description },
    scrubbedEntries,
    initialPlaceholders,
  );

  const readme = trainerReadme + packageNotes(scrubbedEntries, skippedLinks);

  // Apply trainer-flagged redactions
  let finalEntries = scrubbedEntries.filter(e => isShipped(e.relPath));
  const placeholderMap = new Map<string, { label: string; hint: string; files: Set<string> }>();
  for (const p of initialPlaceholders) {
    placeholderMap.set(p.label, { label: p.label, hint: p.hint, files: new Set(p.files) });
  }
  if (additionalRedactions.length > 0) {
    finalEntries = finalEntries.map(e => {
      if (e.isBinary || e.content === undefined) return e;
      const fileRedactions = additionalRedactions.filter(r => r.file === e.relPath);
      if (fileRedactions.length === 0) return e;
      let content = e.content;
      for (const r of fileRedactions) {
        if (!r.value || !content.includes(r.value)) continue;
        content = content.split(r.value).join(`{{NEEDS_FROM_USER:${r.label}}}`);
        const existing = placeholderMap.get(r.label) ?? { label: r.label, hint: r.hint, files: new Set<string>() };
        existing.files.add(e.relPath);
        placeholderMap.set(r.label, existing);
      }
      return { ...e, content };
    });
  }

  const manifest: ExportManifest = {
    format: PACKAGE_FORMAT,
    version: PACKAGE_FORMAT_VERSION,
    technique: {
      id: technique.id,
      name: technique.name,
      description,
      tags: technique.tags,
      version: technique.version,
      author_agent_name: technique.authorAgentName,
    },
    exported_at: new Date().toISOString(),
    placeholders: Array.from(placeholderMap.values()).map(p => ({
      label: p.label,
      hint: p.hint,
      files: Array.from(p.files),
    })),
  };

  // Stream the zip
  const archive = archiver('zip', { zlib: { level: 6 } });
  const passthrough = new PassThrough();
  archive.on('error', (err) => passthrough.destroy(err));
  archive.pipe(passthrough);

  archive.append(JSON.stringify(manifest, null, 2), { name: 'manifest.json' });
  archive.append(readme, { name: 'README.md' });

  for (const entry of finalEntries) {
    if (entry.isBinary) {
      archive.file(entry.absSourcePath, { name: entry.relPath });
    } else if (entry.content !== undefined) {
      archive.append(entry.content, { name: entry.relPath });
    }
  }

  archive.finalize();

  const safeName = technique.id.replace(/[^a-z0-9-]/g, '-');
  return { stream: passthrough, filename: `${safeName}.dojo.zip`, autoResolutions, skippedLinks };
}
