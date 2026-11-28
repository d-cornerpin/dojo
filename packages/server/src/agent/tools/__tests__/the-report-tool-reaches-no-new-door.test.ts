// Proves no new way out can appear behind the report tool: every edge to report/store.ts needs
// the allowlist unless it statically proves it binds no consent name, and one-hop imports pinned.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const SRC = path.resolve(__dirname, '..', '..', '..');

// Includes releaseApproval: handing an approval back moves it, so it belongs on this list.
const CONSENT_EXPORTS = ['approveOnce', 'markPosted', 'markExported', 'releaseApproval'];

const HANDLER_IMPORTS: readonly string[] = [
  '../../../gateway/ws.js', '../../../report/bounds.js',
  '../../../report/bundle.js', '../../../report/gather.js', '../../../report/signature.js',
  '../../../report/store.js', '../../../report/telemetry-build.js', '../../../report/window.js',
  '../handler.js', '../pagination.js', './report-prose.js',
];
const PROSE_IMPORTS: readonly string[] = [
  '../../../report/signature.js', '../../../report/store.js', '../../../report/window.js',
];
// One clause, two files: the handler is made of both, and the message names which one moved.
const ONE_HOP_PINS: readonly { rel: string; pins: readonly string[] }[] = [
  { rel: 'agent/tools/cat/report.ts', pins: HANDLER_IMPORTS },
  { rel: 'agent/tools/cat/report-prose.ts', pins: PROSE_IMPORTS },
];
const GATHER_IMPORTS: readonly string[] = [
  '../credentials/secret-values.js', '../gateway/routes/update.js',
  '../memory/message-store.js', './arg-shape.js', './bounds.js', './collect.js',
  './log-slice.js', './signature.js', './telemetry-build.js', './window.js',
];

// The backreference pairs delimiters, and `\n` is excluded: a module specifier spans no lines.
const SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s*)(['"`])([^'"`\n]+)\1/g;
// Comments are blanked in place (offsets kept) so prose can neither fake an edge nor hide one.
const STRIP_CACHE = new Map<string, string>();

const stripComments = (code: string): string => {
  const cached = STRIP_CACHE.get(code);
  if (cached !== undefined) return cached;
  const source = ts.createSourceFile('census.ts', code, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const chars = code.split('');
  const blanked = new Set<string>();
  const blank = (range: ts.CommentRange): void => {
    const key = `${range.pos}:${range.end}`;
    if (blanked.has(key)) return;
    blanked.add(key);
    for (let i = range.pos; i < range.end && i < chars.length; i += 1) {
      if (chars[i] !== '\n' && chars[i] !== '\r') chars[i] = ' ';
    }
  };
  const triviaAt = (pos: number): void => {
    ts.getLeadingCommentRanges(code, pos)?.forEach(blank);
    ts.getTrailingCommentRanges(code, pos)?.forEach(blank);
  };
  const visit = (node: ts.Node): void => {
    triviaAt(node.pos); triviaAt(node.end); ts.forEachChild(node, visit);
  };
  visit(source);
  triviaAt(source.endOfFileToken.pos);
  const out = chars.join('');
  STRIP_CACHE.set(code, out);
  return out;
};

function specifiersIn(code: string): string[] {
  return [...stripComments(code).matchAll(SPEC)].map(m => m[2]);
}

function specifiersOf(file: string): string[] {
  return specifiersIn(fs.readFileSync(file, 'utf8'));
}

// The spellings TypeScript erases at runtime; they must not count as edges behind the tool.
const TYPE_ONLY =
  /(?:\bimport|\bexport)\s+type\s+(?:\{[^}]*\}|[A-Za-z_$][\w$]*|\*\s+as\s+[A-Za-z_$][\w$]*)\s*from\s*['"]([^'"]+)['"]/g;

// A spurious type-only credit always brings a matching occurrence, so it can never erase a real edge.
function runtimeSpecifiersIn(code: string): string[] {
  const clean = stripComments(code);
  const credits = new Map<string, number>();
  for (const m of clean.matchAll(TYPE_ONLY)) credits.set(m[1], (credits.get(m[1]) ?? 0) + 1);
  const kept: string[] = [];
  for (const spec of specifiersIn(clean)) {
    const left = credits.get(spec) ?? 0;
    if (left > 0) { credits.set(spec, left - 1); continue; }
    kept.push(spec);
  }
  return kept;
}

// The one form whose bound names are statically provable; every other form is an assumption.
const BRACED_STATIC = /(?:import|export)\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g;

const bindsAConsentName = (clause: string): boolean =>
  clause.split(',')
    .map(s => s.trim().split(/\s+as\s+/)[0].replace(/^type\s+/, '').trim())
    .some(n => CONSENT_EXPORTS.includes(n));

// Inverted rule: an edge to the store needs the allowlist unless it proves it binds no door.
function unprovenEdgesIn(code: string): string[] {
  const clean = stripComments(code);
  const proofs = new Map<string, number>();
  for (const m of clean.matchAll(BRACED_STATIC)) {
    if (bindsAConsentName(m[1])) continue;
    proofs.set(m[2], (proofs.get(m[2]) ?? 0) + 1);
  }
  const unproven: string[] = [];
  for (const spec of specifiersIn(clean)) {
    const left = proofs.get(spec) ?? 0;
    // Each proof covers one edge: a dynamic edge beside a braced one to the same module stays unproven.
    if (left > 0) { proofs.set(spec, left - 1); continue; }
    unproven.push(spec);
  }
  return unproven;
}

// Matches declarations in source order so bodyOf can cut each body between consecutive ones.
const TOP_LEVEL = /^(?:export\s+)?(?:async\s+)?(?:function|const|let|var|class)\s+(\w+)/gm;

// Stops at WHERE, a backtick, or a semicolon, not at a quote: SQL literals are single-quoted.
function setClausesIn(code: string): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(/\bSET\b/gi)) {
    const rest = code.slice((m.index ?? 0) + m[0].length);
    const stop = rest.search(/\bWHERE\b|[`;]/i);
    out.push(stop === -1 ? rest : rest.slice(0, stop));
  }
  return out;
}

// Narrow by design: a declaration it cannot read whole proves nothing, and unproven is guilty.
const FRAGMENT_DECL = /\b(?:const|let|var)\s+(\w+)\s*(?::\s*[^=\n]+)?=\s*(['"`])([\s\S]*?)\2\s*(?=[;\n])/g;

function fragmentsIn(src: string): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  const twice = new Set<string>();
  for (const m of src.matchAll(FRAGMENT_DECL)) {
    const [, name, quote, body] = m;
    // A body holding its own delimiter or a backslash is not one plain literal, so not provable.
    if (body.includes(quote) || body.includes('\\')) continue;
    if (out.has(name)) twice.add(name);
    out.set(name, body);
  }
  for (const n of twice) out.delete(n);   // shadowed: which text reaches the SQL is not provable
  return out;
}

// Splices provable fragments in before SET clauses are cut; an unknown name stays and is guilty.
function expandFragments(code: string, frags: ReadonlyMap<string, string>): string {
  const sub = (name: string): string => frags.get(name) ?? `\${${name}}`;
  return code
    .replace(/(['"`])\s*\+\s*(\w+)\s*\+\s*\1/g, (_whole, _q: string, name: string) => sub(name))
    .replace(/\$\{\s*(\w+)\s*\}/g, (whole, name: string) => frags.get(name) ?? whole);
}

const writesStatus = (body: string, frags: ReadonlyMap<string, string>): boolean =>
  setClausesIn(expandFragments(body, frags)).some(
    // One hop suffices: a fragment built from a fragment still carries a ${ after one pass.
    clause => /\bstatus\s*=/i.test(clause) || clause.includes('${'),
  );

// An exported wrapper over a private SET-status writer moves the approval just as surely.
function statusWriters(source: string): string[] {
  const src = stripComments(source);
  // Module-wide: a fragment is declared beside the doors, not inside them.
  const frags = fragmentsIn(src);
  const decls = [...src.matchAll(TOP_LEVEL)]
    .map(m => ({ name: m[1], at: m.index ?? 0, exported: m[0].startsWith('export') }));
  const bodyOf = (i: number): string =>
    src.slice(decls[i].at, i + 1 < decls.length ? decls[i + 1].at : src.length);

  const direct = new Set(decls.filter((_, i) => writesStatus(bodyOf(i), frags)).map(d => d.name));
  const privateWriters = decls.filter(d => !d.exported && direct.has(d.name)).map(d => d.name);

  const doors = decls.filter((d, i) => d.exported && (
    direct.has(d.name) || privateWriters.some(p => new RegExp(`\\b${p}\\s*\\(`).test(bodyOf(i)))
  ));
  return [...new Set(doors.map(d => d.name))].sort();
}

// The census readers are pinned on fixtures first: a spelling they miss is a silent hole.

describe('the specifier reader sees every import spelling that creates an edge', () => {
  const FORMS: readonly [string, string][] = [
    ['named', `import { a } from './x.js';`],
    ['default', `import d from './x.js';`],
    ['namespace', `import * as n from './x.js';`],
    ['bare side-effect', `import './x.js';`],
    ['dynamic', `const m = await import('./x.js');`],
    ['require', `const m = require('./x.js');`],
    // The reader must see these spellings before anybody writes them, not after.
    ['dynamic with backticks', 'const m = await import(`./x.js`);'],
    ['require with backticks', 'const m = require(`./x.js`);'],
    ['re-export named', `export { a } from './x.js';`],
    ['re-export star', `export * from './x.js';`],
    ['re-export star as', `export * as n from './x.js';`],
  ];

  for (const [label, code] of FORMS) {
    it(`sees a ${label} import`, () => {
      expect(specifiersIn(code), `the walk is blind to the ${label} form: ${code}`).toEqual(['./x.js']);
    });
  }

  it('still ignores a specifier that only appears in prose', () => {
    expect(specifiersIn(`// the old \`await import('../agent/tools.js')\` hack\nconst x = 1;`)).toEqual([]);
  });

  it('will not read the prose BETWEEN two strings as a specifier', () => {
    // A real template continuation: prose between two strings must not become a specifier.
    const code = 'const s = `a lane from `\n        + `[${LANES.join()}], and the rest`;';
    expect(specifiersIn(code), 'the reader invented an edge out of prose').toEqual([]);
  });

  it('will not pair a quote with a backtick to invent a specifier', () => {
    // Without the backreference a quote and a backtick would pair into a fake specifier.
    expect(specifiersIn('const m = await import(\'./x.js`);')).toEqual([]);
  });

  it('sees a backtick edge to the store as UNPROVEN, like every other dynamic one', () => {
    expect(unprovenEdgesIn('const { approveOnce } = await import(`./store.js`);'))
      .toContain('./store.js');
  });
});

// The erasure reader is pinned both ways: a runtime edge read as type-only vanishes silently.

describe('the erasure reader drops only the edges TypeScript actually erases', () => {
  const ERASED: readonly [string, string][] = [
    ['import type, braced', `import type { A } from './x.js';`],
    ['import type, default', `import type A from './x.js';`],
    ['import type, namespace', `import type * as N from './x.js';`],
    ['export type, braced', `export type { A } from './x.js';`],
    ['multi-line braced type import', `import type {\n  A,\n  B,\n} from './x.js';`],
  ];
  const KEPT: readonly [string, string][] = [
    ['a plain value import', `import { a } from './x.js';`],
    ['a value import with an INLINE type member', `import { a, type B } from './x.js';`],
    ['a default value import', `import a from './x.js';`],
    ['a namespace import', `import * as n from './x.js';`],
    ['a bare side-effect import', `import './x.js';`],
    ['a dynamic import', `const m = await import('./x.js');`],
    ['a star re-export', `export * from './x.js';`],
    // The safe direction, stated as a fixture: a file holding both keeps the runtime edge.
    ['both spellings to one module', `import type { A } from './x.js';\nimport { b } from './x.js';`],
    // None of these can steal a real import's credit: credit text matches an occurrence too.
    ['a trailing comment naming a type import', `import { b } from './x.js'; // import type { A } from './x.js';`],
    ['a block comment on the same line', `import { b } from './x.js'; /* import type { A } from './x.js'; */`],
    ['a type import inside a string literal', `const s = "import type { A } from './x.js';";\nimport { b } from './x.js';`],
    ['a value import AFTER a real type import', `import type { A } from './x.js';\nconst z = 1;\nimport { b } from './x.js';`],
  ];

  for (const [label, code] of ERASED) {
    it(`drops ${label}`, () => {
      expect(runtimeSpecifiersIn(code), `${label} survived erasure: ${code}`).toEqual([]);
    });
  }
  for (const [label, code] of KEPT) {
    it(`keeps ${label}`, () => {
      expect(runtimeSpecifiersIn(code), `${label} was erased and it is real: ${code}`)
        .toContain('./x.js');
    });
  }
});

// The one spelling that proves its names is pinned; every other form must fall on the safe side.

describe('an edge to the store needs the allowlist unless it PROVES it binds no door', () => {
  const UNPROVEN: readonly [string, string][] = [
    ['braced named', `import { approveOnce } from './store.js';`],
    ['braced and renamed', `import { approveOnce as ok } from './store.js';`],
    ['braced among innocents', `import { getReport, markPosted, createReport } from './store.js';`],
    ['namespace', `import * as reportStore from './store.js';`],
    ['re-export barrel', `export { approveOnce as consume } from './store.js';`],
    ['star re-export', `export * from './store.js';`],
    ['star re-export, named', `export * as store from './store.js';`],
    ['dynamic destructuring a door', `const { approveOnce } = await import('./store.js');`],
    ['dynamic destructuring and renaming', `const { markPosted: mp } = await import('./store.js');`],
    ['dynamic held as a namespace', `const s = await import('./store.js');\nawait s.markExported(id, p);`],
    ['require', `const s = require('./store.js');`],
    ['bare side-effect', `import './store.js';`],
    ['default', `import store from './store.js';`],
  ];

  for (const [label, code] of UNPROVEN) {
    it(`treats a ${label} edge to the store as needing the allowlist`, () => {
      expect(unprovenEdgesIn(code), `a ${label} edge walks past the census: ${code}`)
        .toContain('./store.js');
    });
  }

  it('lets an innocent BRACED STATIC import through — the one form that proves its names', () => {
    expect(unprovenEdgesIn(`import { getReport, listOpenReports } from './store.js';`)).toEqual([]);
  });

  // A braced static import naming the backwards door is caught too: naming the door is the proof.
  it('a braced static import of the BACKWARDS door is not innocent either (T7 F1)', () => {
    expect(
      unprovenEdgesIn(`import { getReport, releaseApproval } from './store.js';`),
      'handing the approval BACK is moving it, and the census asks who may move it',
    ).toContain('./store.js');
  });

  it('...and aliasing it after import changes nothing, because the EDGE is what is judged', () => {
    // The alias cannot dodge the import edge, and this reader judges the import, not the call site.
    const code = `import { releaseApproval } from './store.js';\nconst undo = releaseApproval;`;
    expect(unprovenEdgesIn(code)).toContain('./store.js');
  });

  it('a dynamic import destructuring ONLY getReport is still flagged, and that is the trade', () => {
    // A dynamic name is not statically provable, so it is flagged even when only getReport is used.
    expect(unprovenEdgesIn(`const { getReport } = await import('./store.js');`))
      .toContain('./store.js');
  });

  it('a proof covers one edge, not the file — a braced import beside a dynamic one still fails', () => {
    const code = `import { getReport } from './store.js';\n`
      + `const { approveOnce } = await import('./store.js');`;
    expect(unprovenEdgesIn(code), 'an innocent edge laundered a guilty one').toContain('./store.js');
  });

  it('an unproven edge to some OTHER module is not the store\'s business', () => {
    expect(unprovenEdgesIn(`import * as logger from './logger.js';`)).toEqual(['./logger.js']);
  });
});

// Pinned both ways: a missed door escapes the census, and a false door invites widening the rule.

describe('the classification reader sees every shape a status-moving door takes', () => {
  const CAUGHT: ReadonlyArray<readonly [string, string]> = [
    ['the plain form', `export function markPosted(id: string) {\n  return transition(\`UPDATE dojo_reports SET status = 'posted', issue_url = ? WHERE id = ? AND status = 'approved'\`, [u, id], id);\n}`],
    ['status LAST in a comma list', `export function unpostA(id: string) {\n  return transition(\`UPDATE dojo_reports SET updated_at = datetime('now'), status = 'awaiting_approval' WHERE id = ?\`, [id], id);\n}`],
    ['an arrow-const export', `export const unpostB = (id: string) => transition(\`UPDATE dojo_reports SET status = 'awaiting_approval' WHERE id = ?\`, [id], id);`],
    ['an exported async function', `export async function slowDoor(id: string) {\n  await db.run(\`UPDATE dojo_reports SET status = 'cancelled' WHERE id = ?\`, id);\n}`],
    ['a multi-line SET list', `export function markExported(id: string) {\n  return transition(\`UPDATE dojo_reports\n      SET export_path = ?, posted_at = datetime('now'),\n          status = 'posted'\n    WHERE id = ? AND status = 'approved'\`, [p, id], id);\n}`],
    ['an export that delegates to a private writer', `function reallyDoIt(id: string) {\n  return db.run(\`UPDATE dojo_reports SET status = 'awaiting_approval' WHERE id = ?\`, id);\n}\nexport const undo = (id: string) => reallyDoIt(id);`],
    ['SQL assembled from a module-level fragment', `const SET_BACK = \`status = 'awaiting_approval', updated_at = datetime('now')\`;\nexport function unpostC(id: string) {\n  return transition(\`UPDATE dojo_reports SET \${SET_BACK} WHERE id = ?\`, [id], id);\n}`],
    ['a fragment spliced in by CONCATENATION rather than interpolation', `const SET_BACK = \`status = 'awaiting_approval'\`;\nexport function unpostD(id: string) {\n  return transition('UPDATE dojo_reports SET ' + SET_BACK + ' WHERE id = ?', [id], id);\n}`],
    ['a fragment built from another fragment — hop two is unresolved, and unresolved is guilty', `const INNER = \`status = 'approved'\`;\nconst OUTER = \`\${INNER}, updated_at = datetime('now')\`;\nexport function unpostE(id: string) {\n  return transition(\`UPDATE dojo_reports SET \${OUTER} WHERE id = ?\`, [id], id);\n}`],
    ['a fragment imported from another module — not resolvable here, therefore a door', `import { SET_BACK } from './sql.js';\nexport function unpostF(id: string) {\n  return transition(\`UPDATE dojo_reports SET \${SET_BACK} WHERE id = ?\`, [id], id);\n}`],
    // The house idiom for partial updates: a runtime-joined column list can never prove its names.
    ['the house idiom — a SET list joined from an array at runtime', `export function patch(id: string, sets: string[]) {\n  return transition(\`UPDATE dojo_reports SET \${sets.join(', ')} WHERE id = ?\`, [id], id);\n}`],
  ];

  const IGNORED: ReadonlyArray<readonly [string, string]> = [
    // attachDraft's status is a predicate in the WHERE: it reads the state, it does not move it.
    ['attachDraft — status in the WHERE, never in the SET', `export function attachDraft(id: string) {\n  return transition(\`UPDATE dojo_reports\n        SET brief_json = ?, telemetry_json = ?, bundle_path = ?, updated_at = datetime('now')\n      WHERE id = ? AND status = 'drafting'\`, [b, t, p, id], id);\n}`],
    ['a SELECT that reads status', `export function getReport(id: string) {\n  return db.prepare(\`SELECT id, status, lane FROM dojo_reports WHERE id = ?\`).get(id);\n}`],
    ['a status named in a message string', `export function refusal(status: string): string {\n  return \`This report is \${status} and cannot be cancelled.\`;\n}`],
    // A private writer with no exported caller cannot be imported, so it is nobody's door.
    ['a PRIVATE writer nothing exports', `function hidden(id: string) {\n  return db.run(\`UPDATE dojo_reports SET status = 'cancelled' WHERE id = ?\`, id);\n}`],
    // Follow the fragment, do not condemn every interpolation: an innocent fragment stays innocent.
    ['a fragment that names no status column', `const TOUCH = \`updated_at = datetime('now')\`;\nexport function touch(id: string) {\n  return transition(\`UPDATE dojo_reports SET \${TOUCH} WHERE id = ?\`, [id], id);\n}`],
    // The WHERE bound survives: an interpolation in the predicate is read, not written.
    ['an interpolation in the WHERE is a predicate, not a door', `export function touchAll(pred: string) {\n  return transition(\`UPDATE dojo_reports SET updated_at = datetime('now') WHERE \${pred}\`, [], '');\n}`],
  ];

  for (const [label, code] of CAUGHT) {
    it(`sees ${label}`, () => {
      expect(statusWriters(code).length, `the reader is blind to ${label}: a door like this could `
        + 'be added to report/store.ts and never have to be classified').toBeGreaterThan(0);
    });
  }

  for (const [label, code] of IGNORED) {
    it(`ignores ${label}`, () => {
      expect(statusWriters(code), `${label} was called a door; the next author will be sent to `
        + 'widen this rule instead of reading it').toEqual([]);
    });
  }
});

describe('C — no new way out has appeared behind the report tool', () => {
  it('the handler imports exactly its declared list — one hop, pinned, BOTH of its files', () => {
    expect(ONE_HOP_PINS.length, 'the one-hop pin stopped covering the whole handler').toBe(2);
    for (const { rel, pins } of ONE_HOP_PINS) {
      const found = [...new Set(specifiersOf(path.join(SRC, rel)))].sort();
      expect(found.length, `${rel} has no imports at all — the reader is looking at nothing`)
        .toBeGreaterThan(0);
      expect(
        found,
        `${rel} gained or lost an import. Every module either half of the handler can reach `
        + 'directly is pinned, because a blacklist of five names is what this file exists to '
        + 'replace — and because an outbound door one hop behind the PROSE rode both censuses '
        + 'green until this pin covered it (fix-round-2 review M1).',
      ).toEqual([...pins].sort());
    }
  });

  it('the gather imports exactly its declared list — one hop, pinned', () => {
    expect([...new Set(specifiersOf(path.join(SRC, 'report', 'gather.ts')))].sort())
      .toEqual([...GATHER_IMPORTS].sort());
  });

});
