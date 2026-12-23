// A `<<` inside an arithmetic `((` that is still open is a shift, not a here-document operator, so a name in a
// later quoted string is spelled for a shell variable rather than left bare inside the quote.

import { describe, it, expect, beforeAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
const dojo = await scratchDojo('arith-shift');
const { filledCredentialArgs } = await import('../secret-fields.js');

const QUOTED = "echo 'a={{cred:u.pw}}'";
const runScript = (script: string) => String(filledCredentialArgs(MAIN, 'shell', { script }).run.script);

beforeAll(async () => {
  await dojo.text(MAIN, 'credential_add', { service_name: 'u', description: 'a test login', credentials: { pw: 'pw' } });
});

describe('an arithmetic shift is not a here-document', () => {
  it('a later single-quoted name is spelled as if the arithmetic line held no here-document', () => {
    const lone = runScript(QUOTED);
    expect(runScript(`echo $((1<<y))\n${QUOTED}`).split('\n')[1]).toBe(lone);
  });

  it('spaces around the shift do not make it a here-document either', () => {
    const lone = runScript(QUOTED);
    expect(runScript(`echo $(( x << y ))\n${QUOTED}`).split('\n')[1]).toBe(lone);
  });

  it('a real here-document is still seen and its body keeps the name spelled for expansion', () => {
    expect(runScript("cat <<y\na='{{cred:u.pw}}'\ny")).toBe("cat <<y\na='${DOJO_CRED_1}'\ny");
  });
});
