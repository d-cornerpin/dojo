import type { ImportedFact } from '@dojo/shared';
import { callModel } from '../agent/model.js';
import { getPrimaryAgentId } from '../config/platform.js';
import { getDb } from '../db/connection.js';
import { pickWriter, refuseWhatTheWriterCannotHold } from '../memory/writer.js';
import { CredentialContentError, OWNER_VAULT_AGENT_ID, createEntry } from './store.js';
import { VAULT_ENTRY_TYPES } from './tools.js';

export const IMPORT_INSTRUCTION = 'You read notes that another assistant kept about its user, who is the owner of this Dojo. Write each lasting fact the notes state about the owner, the people in the owner\'s life, their work and their preferences, one per line, as kind: text. kind is one of ' + VAULT_ENTRY_TYPES.join(', ') + '. Keep each line short and in plain words. Write only what the notes state; never guess. Leave out passwords, keys and codes, and anything about the assistant itself. Write nothing else.';

const FACT_LINE = /^\s*(?:[-*]\s*)?([A-Za-z][A-Za-z-]*)\s*:\s*(\S[\s\S]*)$/;
const MOST_FACTS = 200;


export async function readImportedFacts(text: string): Promise<{ ok: true; facts: ImportedFact[] } | { ok: false; error: string }> {
  const primary = getPrimaryAgentId();
  const writer = pickWriter(primary);
  if (!writer) return { ok: false, error: 'No model can read this right now.' };
  if (refuseWhatTheWriterCannotHold(writer, IMPORT_INSTRUCTION, text, primary)) {
    return { ok: false, error: 'This is too long to read at once. Paste it in parts.' };
  }
  const answer = await callModel({
    agentId: primary, modelId: writer, messages: [{ role: 'user', content: text }],
    systemPrompt: IMPORT_INSTRUCTION, tools: false, purpose: 'memory_import',
  });

  const facts: ImportedFact[] = [];
  const seen = new Set<string>();
  for (const line of answer.content.split('\n')) {
    if (facts.length >= MOST_FACTS) break;
    const parts = FACT_LINE.exec(line);
    if (!parts) continue;
    const type = parts[1]!.toLowerCase();
    const content = parts[2]!.trim();
    if (!VAULT_ENTRY_TYPES.includes(type) || !content || seen.has(content)) continue;
    seen.add(content);
    facts.push({ type, content });
  }
  return { ok: true, facts };
}

export async function saveImportedFacts(facts: ImportedFact[]): Promise<{ saved: number; skipped: number; known: number }> {
  // The clock createEntry stamps created_at with; a returned row older than this, or already returned in this import, was already in the vault.
  const startedAt = (getDb().prepare("SELECT datetime('now') AS now").get() as { now: string }).now;
  let saved = 0;
  let skipped = 0;
  let known = 0;
  const returned = new Set<string>();
  for (const fact of facts) {
    try {
      const entry = await createEntry({ agentId: OWNER_VAULT_AGENT_ID, type: fact.type, content: fact.content, source: 'owner' });
      if (entry.createdAt < startedAt || returned.has(entry.id)) { known += 1; } else { saved += 1; returned.add(entry.id); }
    } catch (err) {
      if (!(err instanceof CredentialContentError)) throw err;
      skipped += 1;
    }
  }
  return { saved, skipped, known };
}
