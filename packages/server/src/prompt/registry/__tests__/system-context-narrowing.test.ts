// Compiles real fixtures with tsc to prove that target:'system' renders cannot read per-turn
// ctx fields: stable reads compile, each volatile read is refused by name, message reads compile.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { VOLATILE_TURN_FIELDS } from '../types.js';

const SERVER = path.resolve(__dirname, '..', '..', '..', '..');
const TSC = path.resolve(SERVER, '..', '..', 'node_modules', '.bin', 'tsc');
const TYPES = path.join(SERVER, 'src/prompt/registry/types.js').replace(/\\/g, '/');

// Compiles all fixtures in one tsc invocation and returns, per fixture, only the diagnostics
// naming that fixture's own file: the modules they import carry errors of their own.
function fixtureErrors(fixtures: Record<string, string>): Record<string, string[]> {
  const dir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'd15-'));
  const files: string[] = [];
  for (const [name, body] of Object.entries(fixtures)) {
    const file = path.join(dir, `${name}.ts`);
    fs.writeFileSync(file, body, 'utf8');
    files.push(file);
  }
  let out = '';
  try {
    execFileSync(TSC, [
      '--noEmit', '--strict', '--target', 'ES2022', '--module', 'NodeNext',
      '--moduleResolution', 'NodeNext', '--skipLibCheck', ...files,
    ], { cwd: SERVER, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string };
    out = `${e.stdout ?? ''}${e.stderr ?? ''}`;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const lines = out.split('\n');
  const byFixture: Record<string, string[]> = {};
  for (const name of Object.keys(fixtures)) {
    byFixture[name] = lines.filter((l) => l.includes(`${name}.ts(`));
  }
  return byFixture;
}

function systemFixture(reads: string[]): string {
  return `
import type { SystemInjection } from '${TYPES}';
import { SystemSlot } from '${TYPES}';

export const entry: SystemInjection = {
  id: 'sys.fixture',
  target: 'system',
  slot: SystemSlot.Identity,
  reason: 'a D15 fixture',
  render: (ctx) => [
${reads.map((r) => `    String(${r}),`).join('\n')}
  ].join(''),
};
`;
}

let positive: string[];
let negative: string[];
let messageSide: string[];

beforeAll(() => {
  // One negative fixture reads every volatile field, so tsc emits one diagnostic per read.
  const compiled = fixtureErrors({
    positive: systemFixture(['ctx.agentId', 'ctx.modelId', 'ctx.isPrimary', 'ctx.ownerName']),
    negative: systemFixture(VOLATILE_TURN_FIELDS.map((f) => `ctx.${f}`)),
    messageSide: `
import type { MessageInjection } from '${TYPES}';
import { MessageSlot } from '${TYPES}';

export const entry: MessageInjection = {
  id: 'msg.fixture',
  target: 'messages',
  slot: MessageSlot.TurnContext,
  reason: 'a D15 fixture',
  render: (ctx) => ({
    role: 'user',
    content: [
${VOLATILE_TURN_FIELDS.map((f) => `      String(ctx.${f}),`).join('\n')}
    ].join(''),
  }),
};
`,
  });
  positive = compiled.positive;
  negative = compiled.negative;
  messageSide = compiled.messageSide;
}, 120_000);

describe('D15 — target:"system" renders cannot see per-turn fields', () => {
  it('the volatile list is non-trivial and names what research 06 §4 named', () => {
    // A gutted field list would make every negative control pass while testing nothing.
    expect(VOLATILE_TURN_FIELDS.length).toBeGreaterThanOrEqual(10);
    for (const named of ['turnContext', 'lastUserMessageContent', 'pendingSteer']) {
      expect(VOLATILE_TURN_FIELDS as readonly string[]).toContain(named);
    }
  });

  it('POSITIVE CONTROL: a system render reading STABLE fields still compiles', () => {
    expect(positive, `the narrowing broke a legitimate system render:\n${positive.join('\n')}`)
      .toEqual([]);
  });

  it.each([...VOLATILE_TURN_FIELDS])(
    'NEGATIVE CONTROL: ctx.%s is REFUSED inside a system render',
    (field) => {
      const named = negative.filter((l) => l.includes(`'${field}'`));
      expect(named, `tsc ACCEPTED a system render reading ctx.${field}`).not.toEqual([]);
      // The error must name SystemAssemblyContext itself, so an unrelated error cannot pass.
      expect(named.join('\n')).toMatch(/does not exist on type 'SystemAssemblyContext'/);
    },
  );

  it('every refusal is the NARROWING, not some unrelated error in the fixture', () => {
    expect(negative).toHaveLength(VOLATILE_TURN_FIELDS.length);
    for (const line of negative) expect(line).toMatch(/does not exist on type/);
  });

  it('SIDE CONTROL: a MESSAGE render may still read every one of them', () => {
    expect(messageSide, `the narrowing leaked onto the MESSAGE side:\n${messageSide.join('\n')}`)
      .toEqual([]);
  });
});
