// Proves provider-boundary divergences are appended as one JSON record each to a durable sink
// file that survives restarts; clean calls write nothing and failed writes are counted.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

// Only the tool-payload measure is stubbed: it pulls in the tools registry, which needs the database.
vi.mock('../../tools/tool-docs.js', () => ({
  measureAgentToolPayloadTokens: async () => 0,
}));

import {
  validateAtProviderBoundary,
  __resetAssemblyValidationCounters,
  ASSEMBLY_VALIDATION_MODE,
  type ValidatedMessage,
} from '../assembly-validation.js';
import {
  assemblyValidationSinkPath,
  appendDivergenceRecord,
  readAssemblyValidationSink,
  assemblyValidationSinkFailures,
  __resetAssemblyValidationSinkFailures,
} from '../assembly-validation-sink.js';
import { FXID } from '../../../../../deploy/checks/fixture-vocabulary.mjs';

const REAL_HOME = process.env.DOJO_HOME;
const SCRATCH = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-sink-'));

function useScratchHome(): void {
  process.env.DOJO_HOME = SCRATCH;
}

beforeEach(() => {
  useScratchHome();
  __resetAssemblyValidationCounters();
  __resetAssemblyValidationSinkFailures();
  const p = assemblyValidationSinkPath();
  if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
});

afterAll(() => {
  process.env.DOJO_HOME = REAL_HOME;
  fs.rmSync(SCRATCH, { recursive: true, force: true });
});

const user = (content: string): ValidatedMessage => ({ role: 'user', content });
const asst = (content: string): ValidatedMessage => ({ role: 'assistant', content });

const clean = (): ValidatedMessage[] => [user('what is the plan?'), asst('here it is'), user('go')];

// Far over any budget but well-formed, so only SIZE diverges and shape cannot confound it.
const oversized = (): ValidatedMessage[] => [user('x'.repeat(400_000)), asst('y'), user('z')];

async function boundary(messages: ValidatedMessage[], contextWindow = 8_000) {
  return validateAtProviderBoundary({
    agentId: FXID.n4,
    modelId: 'deepseek/deepseek-chat',
    messages,
    systemPrompt: 'you are a test',
    contextWindow,
    maxOutputTokens: 4_096,
  });
}

// In repair mode a divergent call throws instead of returning: the sink line must be on disk first.
async function boundaryThatFails(messages: ValidatedMessage[], contextWindow = 8_000) {
  let threw = false;
  try { await boundary(messages, contextWindow); } catch { threw = true; }
  expect(threw).toBe(true);
}

// The sink exists and captures a real divergence.

describe('the durable divergence sink', () => {
  it('1. a divergent call at the provider boundary lands one JSON line on disk', async () => {
    // Repair mode throws on this call, and the divergence record must already be on disk.
    await boundaryThatFails(oversized());

    const p = assemblyValidationSinkPath();
    expect(fs.existsSync(p)).toBe(true);

    // A size refusal appends its own `unrepairable` record beside the divergence, hence the filters.
    const lines = fs.readFileSync(p, 'utf8').trim().split('\n');
    expect(lines.filter((l) => JSON.parse(l).codes.includes('budget-exceeded'))).toHaveLength(1);
    expect(lines.filter((l) => JSON.parse(l).codes.includes('unrepairable'))).toHaveLength(1);
    const rec = JSON.parse(lines[0]);
    expect(rec.codes).toContain('budget-exceeded');
    expect(rec.agentId).toBe(FXID.n4);
    expect(rec.overBy).toBeGreaterThan(0);
  });

  it('2. a CLEAN call writes nothing — tiny by construction, so size IS the incident count', async () => {
    const r = await boundary(clean(), 200_000);
    expect(r.ok).toBe(true);
    expect(fs.existsSync(assemblyValidationSinkPath())).toBe(false);
  });

  it('3. it is APPEND-ONLY: a second divergence adds a line and leaves the first byte-identical', async () => {
    await boundaryThatFails(oversized());
    const first = fs.readFileSync(assemblyValidationSinkPath(), 'utf8');
    await boundaryThatFails(oversized());
    const both = fs.readFileSync(assemblyValidationSinkPath(), 'utf8');
    expect(both.startsWith(first)).toBe(true);
    expect(both.trim().split('\n')).toHaveLength(4);
  });

  it('4. the record carries what the day-7 read needs, INCLUDING its own denominator', async () => {
    await boundaryThatFails(oversized());
    const [rec] = readAssemblyValidationSink(assemblyValidationSinkPath());
    expect(typeof rec.at).toBe('string');
    expect(new Date(rec.at).toString()).not.toBe('Invalid Date');
    // pid groups records per process: the counters reset on every restart
    expect(typeof rec.pid).toBe('number');
    expect(rec.mode).toBe(ASSEMBLY_VALIDATION_MODE);
    expect(Array.isArray(rec.codes)).toBe(true);
    expect(Array.isArray(rec.violations)).toBe(true);
    expect(rec.violations[0]).toMatch(/budget-exceeded:/);
    expect(rec.tokenTotal).toBeGreaterThan(rec.budgetTokens);
    expect(rec.messageCount).toBe(3);
    expect(rec.checked).toBeGreaterThanOrEqual(1);
    expect(rec.diverged).toBeGreaterThanOrEqual(1);
  });

  it('5. it SURVIVES a process restart, which the in-process counters deliberately do not', async () => {
    await boundaryThatFails(oversized());
    // a restart is exactly this: the module counters go to zero, the file does not
    __resetAssemblyValidationCounters();
    await boundaryThatFails(oversized());
    const recs = readAssemblyValidationSink(assemblyValidationSinkPath()).filter((r) => r.codes.includes('budget-exceeded'));
    expect(recs).toHaveLength(2);
    // `checked` is per-process, so after a restart the second record counts from 1 again
    expect(recs[1].checked).toBe(1);
  });

  it('6. it is EXEMPT FROM ROTATION — logger.ts rotates dojo.log and names nothing else', () => {
    expect(path.basename(assemblyValidationSinkPath())).toBe('assembly-validation.jsonl');
    expect(assemblyValidationSinkPath()).not.toContain('dojo.log');
  });

  it('7. a sink that cannot be written is COUNTED, never silently swallowed', () => {
    // A directory where the file belongs makes the append fail: a bad write must be counted.
    const p = assemblyValidationSinkPath();
    fs.mkdirSync(p, { recursive: true });
    const before = assemblyValidationSinkFailures();
    appendDivergenceRecord({
      at: new Date().toISOString(), pid: process.pid, mode: 'detect',
      agentId: FXID.n4, modelId: 'm', codes: ['budget-exceeded'], violations: ['x'],
      tokenTotal: 2, budgetTokens: 1, overBy: 1, messageCount: 1, checked: 1, diverged: 1,
    });
    expect(assemblyValidationSinkFailures()).toBe(before + 1);
    fs.rmSync(p, { recursive: true, force: true });
  });
});
