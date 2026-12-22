// Dream reports: the reports the Dreamer leaves each night in dream_reports, their row shape, their writer and their reads.

import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../db/connection.js';

export interface DreamReport {
  id: string;
  archivesProcessed: number;
  memoriesExtracted: number;
  techniquesFound: number;
  duplicatesMerged: number;
  contradictionsResolved: number;
  entriesPruned: number;
  entriesConsolidated: number;
  totalEntries: number;
  pinnedCount: number;
  permanentCount: number;
  reportText: string | null;
  modelId: string | null;
  durationMs: number | null;
  createdAt: string;
}

interface DreamReportRow {
  id: string;
  archives_processed: number;
  memories_extracted: number;
  techniques_found: number;
  duplicates_merged: number;
  contradictions_resolved: number;
  entries_pruned: number;
  entries_consolidated: number;
  total_entries: number;
  pinned_count: number;
  permanent_count: number;
  report_text: string | null;
  model_id: string | null;
  duration_ms: number | null;
  created_at: string;
}

function rowToReport(row: DreamReportRow): DreamReport {
  return {
    id: row.id,
    archivesProcessed: row.archives_processed,
    memoriesExtracted: row.memories_extracted,
    techniquesFound: row.techniques_found,
    duplicatesMerged: row.duplicates_merged,
    contradictionsResolved: row.contradictions_resolved,
    entriesPruned: row.entries_pruned,
    entriesConsolidated: row.entries_consolidated,
    totalEntries: row.total_entries,
    pinnedCount: row.pinned_count,
    permanentCount: row.permanent_count,
    reportText: row.report_text,
    modelId: row.model_id,
    durationMs: row.duration_ms,
    createdAt: row.created_at,
  };
}

export function createDreamReport(params: {
  archivesProcessed: number;
  memoriesExtracted: number;
  techniquesFound: number;
  duplicatesMerged: number;
  contradictionsResolved: number;
  entriesPruned: number;
  entriesConsolidated: number;
  totalEntries: number;
  pinnedCount: number;
  permanentCount: number;
  reportText: string;
  modelId?: string;
  durationMs?: number;
}): DreamReport {
  const db = getDb();
  const id = uuidv4();

  db.prepare(`
    INSERT INTO dream_reports (id, archives_processed, memories_extracted, techniques_found, duplicates_merged, contradictions_resolved, entries_pruned, entries_consolidated, total_entries, pinned_count, permanent_count, report_text, model_id, duration_ms, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `).run(
    id,
    params.archivesProcessed,
    params.memoriesExtracted,
    params.techniquesFound,
    params.duplicatesMerged,
    params.contradictionsResolved,
    params.entriesPruned,
    params.entriesConsolidated,
    params.totalEntries,
    params.pinnedCount,
    params.permanentCount,
    params.reportText,
    params.modelId ?? null,
    params.durationMs ?? null,
  );

  return rowToReport(db.prepare('SELECT * FROM dream_reports WHERE id = ?').get(id) as DreamReportRow);
}

export function getDreamReports(limit = 10): DreamReport[] {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM dream_reports ORDER BY created_at DESC LIMIT ?').all(limit) as DreamReportRow[];
  return rows.map(rowToReport);
}

export function getLatestDreamReport(): DreamReport | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM dream_reports ORDER BY created_at DESC LIMIT 1').get() as DreamReportRow | undefined;
  return row ? rowToReport(row) : null;
}
