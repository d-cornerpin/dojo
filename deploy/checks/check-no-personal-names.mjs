#!/usr/bin/env node
// ════════════════════════════════════════
// THE NAMES / PII GATE: a person's or an agent's name, or the shape of personal data,
// must appear nowhere in what ships or in this public repository.
// It holds no list of names: the patterns cover shapes only, and this checkout's own git
// identity is the one instance it looks for.
// Two corpora are scanned: what reaches a user's disk, and the public repository.
// Usage: node deploy/checks/check-no-personal-names.mjs [--verbose] [--self-test]
// ════════════════════════════════════════
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';

const ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const VERBOSE = process.argv.includes('--verbose');

// Corpus one: what reaches a user's disk
const SHIPPED = [
  /^packages\/[^/]+\/src\/.*\.(?:ts|tsx)$/,
  /^packages\/server\/src\/db\/migrations\/.*\.sql$/,
  /^packages\/server\/src\/tools\/docs\/.*\.md$/,
  /^templates\/.*\.md$/,
  /^deploy\/scripts\/.*$/,
];

// Corpus two: what reaches the public repository
const PUBLIC = [
  /^packages\/[^/]+\/src\/.*(?:(?:^|\/)__tests__\/|\.(?:test|spec)\.tsx?$)/,
  /^watchdog\/src\/.*\.ts$/,
  /^deploy\/checks\/.*$/,
  /^deploy\/(?:[^/]+|launchd\/.+|pkg-resources\/.+|pkg-scripts\/.+|code-history\/.+)\.(?:sh|md|mjs|html|xml|plist)$/,
  /^deploy\/pkg-scripts\/[^/]+$/,
  /^menubar\/.*\.(?:swift|sh)$/,
];

function scannedFiles() {
  return execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0').filter(Boolean)
    .filter((rel) => PUBLIC.some((re) => re.test(rel)) || SHIPPED.some((re) => re.test(rel)));
}

// Roles no longer in the product defaults, still naming rows on upgraded boxes and shipped migrations.
const RETIRED_ROLE_NAMES = ['Imaginer'];

function roleNames() {
  const src = fs.readFileSync(path.join(ROOT, 'packages/server/src/config/platform.ts'), 'utf8');
  const names = [...src.matchAll(/get\('\w+_agent_name',\s*'([A-Za-z]+)'\)/g)].map((m) => m[1]);
  if (names.length === 0) {
    console.error('✗ names gate: could not read the role-name defaults out of config/platform.ts — '
      + 'the exemption list is derived from them, and deriving nothing would flag the product\'s own '
      + 'vocabulary as a leak.');
    process.exit(1);
  }
  return new Set([...names, ...RETIRED_ROLE_NAMES].map((n) => n.toLowerCase()));
}
function publicSlug() {
  const src = fs.readFileSync(path.join(ROOT, 'packages/server/src/report/repo.ts'), 'utf8');
  const m = src.match(/DOJO_REPORT_REPO_DEFAULT\s*=\s*'([^']+)'/);
  return m ? m[1] : null;
}

// Findings explained rather than ignored: path, date, owner, reason. A stale entry fails the run.
const ALLOWLIST = [];


// Words that occupy the handle position but name nobody: the gate's own placeholder vocabulary.
const HANDLE_PLACEHOLDERS = new Set([
  'you', 'your-user', 'your-handle', 'username', 'user', 'someone', 'somebody', 'me', 'owner',
  'the-owner', 'anyone', 'handle', 'account', 'redacted', 'example', 'org', 'repo',
]);

// Home-path placeholders: checked on the capture, so one can never flag the gate's own remedy.
const PATH_PLACEHOLDERS = new Set([
  'me', 'you', 'your-user', 'your-handle', 'username', 'user', 'a-user', 'the-user', 'someone',
  'somebody', 'anyone', 'owner', 'the-owner', 'an-owner', 'a-person', 'the-person', 'person',
  'redacted', 'example', 'name', 'firstname-lastname', 'nobody', 'shared',
]);

const NOT_AN_ACCOUNT = new Set([
  'login', 'repos', 'user', 'users', 'orgs', 'settings', 'apps', 'marketplace', 'features',
  'pricing', 'about', 'explore', 'topics', 'notifications', 'search', 'codespaces', 'sponsors',
  'security', 'enterprise', 'collections', 'trending', 'new', 'organizations',
]);

// The one corpus exemption: every half skips the lines between two sentinels. The sentinels are
// built from pieces: written whole, each literal would itself match the sentinel it searches for.
const CORPUS_FENCE = {
  file: 'deploy/checks/check-no-personal-names.mjs',
  open: 'BEGIN NAMES-GATE' + ' TEST CORPUS',
  close: 'END NAMES-GATE' + ' TEST CORPUS',
};

// This checkout's git identity, derived at check time; the product's own org and repo are subtracted.
function derivedIdentities() {
  const out = new Set();
  for (const key of ['user.name', 'user.email']) {
    try {
      const v = execSync(`git config --get ${key}`, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (!v) continue;
      out.add(key === 'user.email' ? v.split('@')[0] : v);
    } catch { /* unset */ }
  }
  const slug = publicSlug();
  if (slug) for (const part of slug.split('/')) out.delete(part);
  return [...out].filter((n) => n.length >= 3 && /^[A-Za-z0-9._-]+$/.test(n));
}

// The pattern set: shapes only, never instances
const PATTERNS = [
  {
    id: 'home-path-username',
    // /Users/<name>/ where <name> is not a placeholder; the placeholder list is checked on the capture.
    re: /\/Users\/(?!<|\.\.\.)([A-Za-z][A-Za-z0-9._-]{1,31})\//g,
    why: 'a real account name in a home-directory path identifies the machine\'s owner',
  },
  {
    id: 'email-address',
    // A real-looking address; placeholder local parts, example domains and reserved TLDs are exempt.
    re: /\b(?!name@|user@|you@|someone@|anyone@|noreply@|no-reply@)[A-Za-z0-9._%+-]+@(?![A-Za-z0-9.-]*example\.(?:com|org|net)\b|[A-Za-z0-9.-]*\.(?:test|example|invalid|localhost)\b|odata\.bind\b|anthropic\.com\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gi,
    // Case-insensitive so the exemptions read `Example.com` as well as `example.com`.
    why: 'an address that is not one of the documented example domains is somebody\'s real inbox',
  },
  {
    id: 'github-handle-beside-our-org',
    // A handle-position word before a quoted token, plus our own org on the line: both are needed.
    re: /\b(?:as|owned\s+by|account|user|handle|authenticated\s+as|filing\s+as)\s+[`'"]([A-Za-z][A-Za-z0-9-]{2,38})[`'"]/gi,
    why: 'a personal handle written beside the product\'s own org is the audit\'s own worst prose shape',
    orgAware: true,
    needsOrgOnLine: true,
  },
  {
    id: 'agent-uuid-in-context',
    // A UUID next to a word that says it is an agent's; the context word is what keeps this precise.
    re: /\b(?:agent|agent_?id|createdBy|created_by\w*|owner_?agent)\b[^\n]{0,24}?\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/gi,
    why: 'a UUID named as an agent\'s identifies one machine\'s agent',
  },
  {
    id: 'personal-github-handle',
    // A GitHub account URL (no repo path) or quoted prose; repo paths and service hosts are exempt.
    re: /(?:(?<![A-Za-z0-9.-])github\.com\/(?![A-Za-z0-9-]+\/[A-Za-z0-9._-])|github\s+(?:user|handle|account)\s+[`'"])([A-Za-z][A-Za-z0-9-]{2,38})\b/gi,
    why: 'a personal account handle is identifying; the product\'s own public slug is exempted',
  },
  {
    id: 'person-introduced-by-name',
    // A role noun followed by a quoted capitalised word, or a test title opening with a possessive.
    re: /\b(?:user|customer|reporter|tester|client|friend|person|owner)\s*\(?\s*["“]([A-Z][a-z]{2,14})["”]\s*\)?|\b(?:describe|it|test)\(\s*["'`]([A-Z]{3,15})['’]S\b/g,
    why: 'a person introduced by first name is personal information; say "a user" and keep what they did',
  },
  {
    id: 'logic-keyed-on-a-name',
    // Logic keyed on a name must ask config/platform.ts instead; comments are stripped before it runs.
    re: /\b(?:agent|owner|primary|pm|trainer|healer|dreamer|assignee|creator|counterparty|person|people|contact|user)\w*(?:\.|_|->)?(?:name|Name)\b\s*(?:===|!==|==|!=)\s*['"`]([A-Z][A-Za-z]{2,30})['"`]/g,
    why: 'logic that recognises an agent or a person by NAME breaks the day it is renamed; ask '
      + '`config/platform.ts` who somebody is instead',
    codeOnly: true,
    roleAware: true,
  },
];

// The fixture table
// BEGIN NAMES-GATE TEST CORPUS  (the pattern half skips to the closing sentinel; see CORPUS_FENCE)
const FIXTURES = [
  // Every fixture string is synthetic and coined: the gate must never ship a real instance.
  ['// A user ("Lorem") took the update while an agent waited', 'person-introduced-by-name'],
  ['describe("LOREM\'S SET - a stable box stays stable", () => {', 'person-introduced-by-name'],
  ['// A user took the update while an agent waited', null],
  ['describe("THE REPORTING USER\'S SET - a stable box stays stable", () => {', null],
  ['const p = "/Users/qwertyuser/Documents/x";', 'home-path-username'],
  ['// measured at /Users/zzuser/.dojo/data/dojo.db', 'home-path-username'],
  ['// the owner\'s box: /Users/me/.dojo/logs', null],
  ['// generic: /Users/<you>/taxes.pdf', null],
  ['// generic: /Users/you/Library', null],
  ['// generic: /Users/<your-user>/Desktop', null],
  ['// a path with no user at all: /usr/local/bin/node', null],
  // Positive rows carry a live TLD; the reserved forms sit in the ignore rows.
  ['await sendMail("a.person@somewhere.net")', 'email-address'],
  ['// reply-to: another.person@corp.io in the header', 'email-address'],
  ['// a placeholder local part is not an inbox: someone@corp.io', null],
  ['// the docs example: user@example.com', null],
  ['// Anthropic\'s own: noreply@anthropic.com', null],
  ['// a Graph API keyword, not an address: user@odata.bind', null],
  ['// the account page, no repo: github.com/someperson', 'personal-github-handle'],
  ['// reported by GitHub user `someperson`', 'personal-github-handle'],
  ['// unquoted prose is English, not a handle: the GitHub account connected to this Mac', null],
  ['// an upstream CLI this shells out to: github.com/someorg/their-tool', null],
  ['// GitHub\'s own device flow: github.com/login/device', null],
  ['// the releases API: api.github.com/repos/owner/name/releases', null],
  ['// a placeholder in a UI hint: name@gmail.com', null],
  ['// a documented example domain, even as a subdomain: anyone.here@northwind.example.com', null],
  ['// the shape the first cut over-matched: read as `claimed` rather than as `done`', null],
  ['// authenticated as `the owner\'s account`, nothing posted', null],
  ['// the product\'s public address: github.com/<SLUG>/issues', null],   // SLUG substituted at runtime
  ['// no handle here at all, just prose about GitHub', null],

  // The handle-beside-our-org shape: both conjuncts get ignore rows.
  ['// the bot authenticates as `qwertyuser`, filing against <SLUG>, nothing posted', 'github-handle-beside-our-org'],
  ['// <SLUG> issues are opened by user `zzuser` on the owner\'s behalf', 'github-handle-beside-our-org'],
  ['// a repository owned by `someperson` — see <SLUG>', 'github-handle-beside-our-org'],
  ['// `<SLUG>` — arrives unlabelled. A `dojo-report` label sweep finds none of them, and', null],
  ['// the handle position with no org on the line: authenticated as `qwertyuser`', null],
  ['// our own org in the handle position: a repository owned by `<ORG>`, see <SLUG>', null],
  ['// the placeholder the scrub itself writes: filing as `<you>` against <SLUG>', null],
  ['// a generic word in the handle position: the user `you` in <SLUG> docs', null],
  ['// prose about <SLUG> with no quoted token at all', null],

  // A UUID named as an agent's: the context word is the whole precision argument.
  ['{ createdBy: \'7f3a91c2-4d5e-4a6b-8c7d-9e0f1a2b3c4d\' },', 'agent-uuid-in-context'],
  ['// agent 7f3a91c2-4d5e-4a6b-8c7d-9e0f1a2b3c4d owns the row', 'agent-uuid-in-context'],
  ['const agentId = \'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee\';', 'agent-uuid-in-context'],
  ['const CLIENT_ID = \'9e5f94bc-e8a4-4e73-b8be-63364c29d753\'; // Microsoft\'s published id', null],
  ['// the work row: ask:11111111-2222-3333-4444-555555555555', null],
  ['// a plain uuid in a doc example: 11111111-2222-3333-4444-555555555555', null],

  // The placeholder list checked on the home-path capture:
  ['// the anonymised form this gate asks for: /Users/someone/.nvm/bin/node', null],
  ['const HOME = \'/Users/a-user/.dojo/uploads\';', null],
  ['// the leak the placeholders sat beside: /Users/qwertyuser/taxes.pdf', 'home-path-username'],

  // The IETF's reserved TLDs are how a test writes an inbox:
  ['// reserved, cannot be anybody: a.person@somewhere.test', null],
  ['{ email: \'owner@outlook.example\' }', null],
  ['// reserved: thing@host.invalid and thing@host.localhost', null],
  ['// a LIVE tld is not reserved, whoever short the label: a.person@somewhere.co', 'email-address'],

  // A GitHub subdomain is a document host, not an account path:
  ['// the REST docs: (https://docs.github.com/rest)', null],
  ['// the releases API: https://api.github.com/repos/someorg/their-tool/releases', null],
  ['// an account page on the real host is still an account: github.com/someperson', 'personal-github-handle'],

  // Name-keyed logic, and the identifier shapes that must not fire:
  ["if (agent.name === 'Ipsum') return true;", 'logic-keyed-on-a-name'],
  ['if (ownerName === "Qwertyuser") skip();', 'logic-keyed-on-a-name'],
  ["const isIt = assigneeName !== 'Dolor';", 'logic-keyed-on-a-name'],
  ["if (row?.name === 'Healer') return healerId();", null],
  ["if (agent.name === 'Dreamer') return dreamerId();", null],
  ["if (name === 'send_to_agent') return true;", null],
  ["const from = headers.find(h => h.name === 'From')?.value;", null],
  ["if (e.name === 'AbortError') return true;", null],
  ["if (entry.name === 'data') continue;", null],
  ["if (providerName === 'System') return null;", null],
  ["if (toolName === 'file_delete') return 'file deletion';", null],
  ["if (agent_name === 'primary_agent') return true;", null],
  ["if (agentName === 'Message-ID') return true;", null],
  ["// the audit's own shape, recorded as removed: read `row?.name === 'Dolor'` until 2026-09-26", null],
];

/** A name straight after a literal `\n` escape: found through it, never inside a longer word. */
const FIX_THROUGH_ESCAPE = [
  ["'You are A, the PM. Escalate to B.\\nIpsum does not have iMessage.'", 'Ipsum', true],
  ["'# Dolor\\n\\nYou are Dolor.'", 'Dolor', true],
  ["'line one\\tDolor owns it'", 'Dolor', true],
  ["'nothing here but prose\\nand more prose'", 'Dolor', false],
  ['const dolorCount = 1;', 'Dolor', false],
  ['// marbles are not an agent', 'Marb', false],
];
/** A name split by a case-pair class inside a regex is still a name; other classes are left alone. */
const FIX_THROUGH_CASE_CLASS = [
  ["  { re: /\\b[Tt]he user told (?:[Dd]olor|me|us) /g, replacement: '' },", 'Dolor', true],
  ['const re = /[Ii]psum said/;', 'Ipsum', true],
  ['const re = /[dD]olor/;', 'Dolor', true],
  ['const re = /[Ab]rgo/;', 'Argo', false],
  ['const re = /[Tt]he user/;', 'Dolor', false],
];
// END NAMES-GATE TEST CORPUS

/** A literal `\n` is two characters and `n` is a word character, so a needle finds no boundary
 *  before a name written straight after one. */
function unescapeForMatching(line) {
  return line
    .replace(/\\[nrtfv]/g, ' ')
    // A case-pair class like `[Zz]` is one letter two ways: read it as the capital. `[Ab]` stays put.
    .replace(/\[([A-Za-z])([A-Za-z])\]/g, (m, a, b) => (a !== b && a.toLowerCase() === b.toLowerCase() ? a.toUpperCase() : m));
}

// A string- and regex-aware comment stripper, newlines preserved, used only by codeOnly patterns.
function stripComments(text) {
  let out = '', i = 0, quote = null, inRegex = false;
  // Regex literals must be tracked: a quote inside one is not a string. What was emitted before
  // the slash decides: after a value a `/` divides, after an operator or comma it opens a regex.
  const DIVIDES_AFTER = /[A-Za-z0-9_$)\]'"`]$/;
  while (i < text.length) {
    const c = text[i], c2 = text[i + 1];
    if (quote) {
      if (c === '\\') { out += c + (c2 ?? ''); i += 2; continue; }
      if (c === quote) quote = null;
      out += c; i++; continue;
    }
    if (inRegex) {
      if (c === '\\') { out += c + (c2 ?? ''); i += 2; continue; }
      if (c === '[') { // a character class may hold an unescaped `/`
        while (i < text.length && text[i] !== ']') { if (text[i] === '\\') { out += text[i]; i++; } out += text[i]; i++; }
        out += text[i] ?? ''; i++; continue;
      }
      if (c === '/' || c === '\n') inRegex = false;
      out += c; i++; continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; out += c; i++; continue; }
    if (c === '/' && c2 === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (c === '/' && c2 === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) { if (text[i] === '\n') out += '\n'; i++; }
      i += 2; continue;
    }
    if (c === '/' && !DIVIDES_AFTER.test(out.replace(/\s+$/, ''))) { inRegex = true; out += c; i++; continue; }
    out += c; i++;
  }
  return out;
}

/** `codeText` is the text with comments removed: the scan runs line by line, and block-comment
 *  inner lines carry no opener to strip from. */
function runPatterns(text, codeText) {
  const hits = [];
  for (const p of PATTERNS) {
    const subject = p.codeOnly ? (codeText ?? stripComments(text)) : text;
    p.re.lastIndex = 0;
    for (const m of subject.matchAll(p.re)) {
      if (p.roleAware) {
        // Roles come from `config/platform.ts`'s defaults: vocabulary, not a person.
        if (roleNames().has((m[1] ?? '').toLowerCase())) continue;
      }
      if (p.id === 'home-path-username') {
        const got = (m[1] ?? '').toLowerCase();
        if (PATH_PLACEHOLDERS.has(got) || got.startsWith('<')) continue;
      }
      if (p.needsOrgOnLine) {
        const slug = publicSlug();
        const org = slug ? slug.split('/')[0] : null;
        if (!org || !text.toLowerCase().includes(org.toLowerCase())) continue;
      }
      if (p.id === 'github-handle-beside-our-org') {
        // A placeholder in the handle position is the cure; flagging it invites disabling the gate.
        const got = (m[1] ?? '').toLowerCase();
        if (HANDLE_PLACEHOLDERS.has(got) || got.startsWith('<')) continue;
      }
      if (p.orgAware) {
        const slug = publicSlug();
        const parts = new Set((slug ?? '').split('/').map((x) => x.toLowerCase()));
        const got = ((m[1] ?? m[2]) ?? '').toLowerCase();
        if (parts.has(got)) continue;      // the product's own org or repo, written beside itself
      }
      if (p.id === 'personal-github-handle') {
        const slug = publicSlug();
        const org = slug ? slug.split('/')[0].toLowerCase() : null;
        const repo = slug ? slug.split('/')[1]?.toLowerCase() : null;
        const got = (m[1] ?? '').toLowerCase();
        if (got === org || got === repo) continue;           // the product's own address
        if (NOT_AN_ACCOUNT.has(got)) continue;               // github.com's own service paths
      }
      hits.push({ id: p.id, match: m[0], captured: m[1] ?? null });
    }
  }
  return hits;
}

function selfTest() {
  const slug = publicSlug() ?? 'org/repo';
  let bad = 0;
  console.log('── fixture table: the pattern half, caught and ignored ──');
  for (const [textRaw, want] of FIXTURES) {
    const text = textRaw.replaceAll('<SLUG>', slug).replaceAll('<ORG>', slug.split('/')[0]);
    const hits = runPatterns(text, stripComments(text));
    const got = hits.length ? hits[0].id : null;
    const ok = got === want;
    if (!ok) bad++;
    console.log(`  ${ok ? '✓' : '✗'} ${String(got ?? 'ignored').padEnd(24)} want ${String(want ?? 'ignored').padEnd(24)} ${text.slice(0, 62)}`);
  }
  console.log('── a name after a literal \\n escape is still a name (whole-word would miss it) ──');
  for (const [line, name, want] of FIX_THROUGH_ESCAPE) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const got = new RegExp(`\\b${esc}\\b`, 'i').test(unescapeForMatching(line));
    const ok = got === want;
    if (!ok) bad++;
    console.log(`  ${ok ? '✓' : '✗'} ${String(got).padEnd(5)} want ${String(want).padEnd(5)} "${name}" in ${line.trim().slice(0, 52)}`);
  }
  console.log('── a name split by a case-pair class [Xx] inside a regex is still a name ──');
  for (const [line, name, want] of FIX_THROUGH_CASE_CLASS) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const got = new RegExp(`\\b${esc}\\b`).test(unescapeForMatching(line));
    const ok = got === want;
    if (!ok) bad++;
    console.log(`  ${ok ? '✓' : '✗'} ${String(got).padEnd(5)} want ${String(want).padEnd(5)} "${name}" in ${line.trim().slice(0, 52)}`);
  }
  return bad;
}

// The scan
const handles = derivedIdentities();
const files = scannedFiles();

const selfTestBad = selfTest();
if (selfTestBad > 0) {
  console.error(`\n✗ names gate: its OWN fixture table has ${selfTestBad} failure(s). A matcher that `
    + 'cannot pass its own table cannot be trusted to read the tree.');
  process.exit(1);
}
if (process.argv.includes('--self-test')) process.exit(0);

const findings = [];
for (const rel of files) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) continue;
  const text = fs.readFileSync(abs, 'utf8');
  const lines = text.split('\n');
  // Comments stripped ONCE per file, newlines preserved, so `codeLines[i]` is still line i + 1.
  const codeLines = stripComments(text).split('\n');
  // Inside this file's fence, a shape is the test rather than the defect: every half skips those lines.
  const fenced = rel === CORPUS_FENCE.file
    ? (() => {
        const o = lines.findIndex((l) => l.includes(CORPUS_FENCE.open));
        const c = lines.findIndex((l) => l.includes(CORPUS_FENCE.close));
        if (o < 0 || c < 0 || c < o) {
          console.error(`✗ names gate: ${CORPUS_FENCE.file} has lost its corpus sentinels `
            + `("${CORPUS_FENCE.open}" / "${CORPUS_FENCE.close}"). The fixture table is the one place `
            + 'a shape is allowed to be an instance, and a fence that cannot be found silently '
            + 'either blinds the gate or reports its own test suite.');
          process.exit(1);
        }
        return { from: o, to: c };
      })()
    : null;
  lines.forEach((rawLine, i) => {
    if (fenced && i >= fenced.from && i <= fenced.to) return;
    // A literal `\n` in a one-line string hides the name after it from a whole-word needle.
    const line = unescapeForMatching(rawLine);
    for (const h of handles) {
      if (new RegExp(`\\b${h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(line)) {
        findings.push({ rel, line: i + 1, kind: 'derived-identity', detail: h, text: rawLine.trim() });
      }
    }
    for (const h of runPatterns(line, codeLines[i] ?? '')) {
      findings.push({ rel, line: i + 1, kind: h.id, detail: h.captured ?? h.match, text: rawLine.trim() });
    }
  });
}

// The report gives file and line; the token only as a length and a class: this output gets pasted.
console.log(`\n── scanned ${files.length} file(s): what reaches a user's disk AND what reaches the `
  + 'public repository (tests, deploy/checks, the pin files) ──');
console.log(`  identities derived at check time: ${handles.length} handle(s) (git config, product org/repo subtracted)`
  + (handles.length === 0 ? ' — ⚠ NO handle derivable here, so the structural `github-handle-beside-our-org` shape is the only handle cover' : ''));

// Rule overlap is intended, so each (file, line, kind, detail) is reported once.
const deduped = [];
const seenFinding = new Set();
for (const f of findings) {
  const key = `${f.rel}\u0000${f.line}\u0000${f.kind}\u0000${f.detail}`;
  if (seenFinding.has(key)) continue;
  seenFinding.add(key);
  deduped.push(f);
}

const allowed = new Map(ALLOWLIST.map((a) => [a.path, a]));
const honoured = new Set(deduped.filter((f) => allowed.has(f.rel)).map((f) => f.rel));
const live = deduped.filter((f) => !allowed.has(f.rel));
const stale = ALLOWLIST.filter((a) => !honoured.has(a.path));

if (ALLOWLIST.length > 0) {
  console.log(`  ── ${ALLOWLIST.length} allowlisted file(s), each with a date and an owner ──`);
  for (const a of ALLOWLIST) {
    console.log(`     ${a.path}  (${a.date}, ${a.owner})`);
    console.log(`       ${a.reason.slice(0, 160)}…`);
  }
}
if (stale.length > 0) {
  console.error(`\n✗ names gate: ${stale.length} STALE allowlist entr(y/ies) — the file is clean now or `
    + 'gone, so the exemption is a lie somebody must delete:');
  for (const a of stale) console.error(`    ${a.path} (${a.date}, ${a.owner})`);
  process.exit(1);
}

const byFile = new Map();
for (const f of live) {
  if (!byFile.has(f.rel)) byFile.set(f.rel, []);
  byFile.get(f.rel).push(f);
}
// The session workspace quotes live details by design, so nothing under .superpowers/ may be tracked.
const trackedWorkspace = execFileSync('git', ['ls-files', '.superpowers'], { cwd: ROOT, encoding: 'utf8' }).trim();
if (trackedWorkspace) {
  console.error('✗ tracked files under .superpowers/, so the session workspace is public-repo-visible:');
  for (const f of trackedWorkspace.split('\n').slice(0, 5)) console.error('    ' + f);
  process.exit(1);
}
if (live.length === 0) {
  console.log(`✓ no personal or agent names in the shipped surfaces`
    + (ALLOWLIST.length ? ` (${ALLOWLIST.length} allowlisted above, each with its adjudication)` : ''));
  process.exit(0);
}
console.error(`\n✗ names gate: ${live.length} finding(s) in ${byFile.size} shipped file(s).`);
for (const [rel, list] of byFile) {
  console.error(`  ${rel}`);
  for (const f of list) {
    const shown = VERBOSE ? `${f.kind} → ${f.detail}` : `${f.kind}, ${String(f.detail).length} chars`;
    console.error(`    :${f.line}  ${shown}`);
    if (VERBOSE) console.error(`        ${f.text.slice(0, 120)}`);
  }
}
console.error('\n  Comments SHIP: `tsconfig.base.json` does not set `removeComments`, so a note naming');
console.error('  an agent or a person reaches every user\'s disk, and this repository is public.');
console.error('  Replace the name with the ROLE it played — the primary agent, the harness bot, a');
console.error('  sub-agent, a contact — or with a placeholder. The doctrine never needs the name.');
console.error('  Re-run with --verbose to see the tokens (locally only; do not paste that output).');
process.exit(1);
