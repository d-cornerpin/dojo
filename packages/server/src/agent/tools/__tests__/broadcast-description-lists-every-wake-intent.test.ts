// The model-facing `intent` description of `broadcast_to_group` must match the wake rule.
// The list of kinds to expect comes from the real `isNoWakeIntent`, never copied: every
// enum intent the rule says wakes is named in the description's wake list, and the
// no-wake intents are named there as the ones that do not wake.
import { describe, expect, it } from 'vitest';
import { getAllToolDefinitions } from '../definitions.js';
import { isNoWakeIntent, type A2AIntent } from '../../a2a-transport.js';

const def = getAllToolDefinitions().find((d) => d.name === 'broadcast_to_group')!;
const intent = (def.input_schema.properties as Record<string, { enum?: string[]; description?: string }>).intent;
const wakeList = /Wake intents \(([^)]+)\)/.exec(intent.description ?? '')?.[1].split('/') ?? [];

describe('broadcast_to_group intent description lists every wake intent', () => {
  it('every enum intent the wake rule wakes appears in the wake list', () => {
    for (const name of intent.enum ?? []) {
      if (!isNoWakeIntent(name as A2AIntent)) expect(wakeList, name).toContain(name);
    }
  });

  it('FYI and STATUS are named as the intents that do not wake', () => {
    for (const name of intent.enum ?? []) {
      if (isNoWakeIntent(name as A2AIntent)) expect(intent.description ?? '').toContain(name);
    }
  });
});
