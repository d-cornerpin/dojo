// A saved login written in double quotes inside a here-document keeps its quotes, so the file it writes holds the
// value whole and a later bash run neither splits nor globs it.

import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const SPACED = 'p w*';
const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
const dojo = await scratchDojo('here-document');

/** Runs `body` in a fresh folder holding the files `p wx` and `wz`, so a split and globbed value would show. */
async function printed(name: string, body: string): Promise<string> {
  const dir = path.join(dojo.home, name);
  await dojo.text(MAIN, 'shell', { script: `mkdir -p "${dir}" && cd "${dir}" && touch 'p wx' wz\n${body} > out` });
  return fs.readFileSync(path.join(dir, 'out'), 'utf8');
}

beforeAll(async () => {
  await dojo.text(MAIN, 'credential_add', { service_name: 'u', description: 'a spaced login', credentials: { pw: SPACED } });
});

describe('a saved login in a here-document reaches the file whole', () => {
  it('a double-quoted name in an unquoted here-document reaches the file whole', async () => {
    const body = `cat > a.sh <<EOF\nprintf '[%s]' "{{cred:u.pw}}"\nEOF\nbash a.sh`;
    expect(await printed('quoted', body)).toBe(`[${SPACED}]`);
  });

  it('an apostrophe in the text of the here-document does not change how the name is spelled', async () => {
    const body = `cat > a.sh <<EOF\ncat <<X >/dev/null\nIt's ready\nX\nprintf '[%s]' "{{cred:u.pw}}"\nEOF\nbash a.sh`;
    expect(await printed('apostrophe', body)).toBe(`[${SPACED}]`);
  });

  it('a name in an unquoted here-document keeps the quotes written round it, either kind', async () => {
    const body = `cat > a.txt <<EOF\nit's password="{{cred:u.pw}}" again='{{cred:u.pw}}'\nEOF\ncat a.txt`;
    expect(await printed('kept', body)).toBe(`it's password="${SPACED}" again='${SPACED}'\n`);
  });

  it('a name in a quoted here-document is not filled: the call says why and runs nothing', async () => {
    for (const [i, word] of [`'EOF'`, `"EOF"`, `\\EOF`].entries()) {
      const file = path.join(dojo.home, `literal-${i}.txt`);
      const said = await dojo.text(MAIN, 'shell', { script: `cat > "${file}" <<${word}\npassword={{cred:u.pw}}\nEOF` });
      expect(said).toContain('quoted here-document');
      expect(fs.existsSync(file)).toBe(false);
    }
  });

  it('a bare name in the script itself still reaches the command whole', async () => {
    expect(await printed('bare', `printf '[%s]' {{cred:u.pw}}`)).toBe(`[${SPACED}]`);
  });
});
