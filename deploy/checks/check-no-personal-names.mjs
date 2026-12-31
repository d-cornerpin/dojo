#!/usr/bin/env node
// ════════════════════════════════════════
// THE NAMES / PII GATE: a person's or an agent's name, or the shape of personal data,
// must appear nowhere in what ships or in this public repository.
// It holds no list of names: the patterns cover shapes only, and the instances it looks for are
// this checkout's own git identity and the owner's never-publish file, which lies outside the
// repository (DOJO_NEVER_PUBLISH or git config dojo.neverPublish; one value a line, and
// `author <address>` for one that may stand on an author line and nowhere else).
// Usage: node deploy/checks/check-no-personal-names.mjs [--verbose] [--self-test]
//   (no mode)         the tracked files: what reaches a user's disk, and the public repository
//   --commit <file>   the staged lines, the identity and the message in <file> (hook commit-msg)
//   --push <remote>   every commit and tag the push would publish, refs on stdin (hook pre-push)
//   --release <file>  the tracked files, the commits not yet published, and the notes in <file>
// ════════════════════════════════════════
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';

// A push sends the real objects, so those are what must be read, never a replace ref's stand-in.
process.env.GIT_NO_REPLACE_OBJECTS = '1';
const ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
/** A git call that fails refuses the run: what could not be read was not checked. */
function git(...args) {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] });
  } catch {
    console.error(`✗ names gate: git ${args[0]} failed, so nothing is known to be clean.`);
    process.exit(1);
  }
}
const VERBOSE = process.argv.includes('--verbose');
const [MODE, TARGET] = process.argv.slice(2).filter((a) => a !== '--verbose');
if (MODE && !['--self-test', '--commit', '--push', '--release'].includes(MODE)) {
  console.error(`✗ names gate: ${MODE} is no mode of this check.`);
  process.exit(2);
}

// Corpus one: what reaches a user's disk
const SHIPPED = [
  /^packages\/[^/]+\/src\/.*\.(?:ts|tsx)$/,
  /^packages\/server\/src\/db\/migrations\/.*\.sql$/,
  /^packages\/server\/src\/tools\/docs\/.*\.md$/,
  /^templates\/.*\.md$/,
  /^deploy\/scripts\/.*$/,
  /^packages\/server\/scripts\/.*$/,
  /^voice-helper\/.*$/,
  /^screen-helper\/.*$/,
];

// Corpus two: what reaches the public repository
const PUBLIC = [
  /^README\.md$/,
  /^docs\/.*$/,
  /^packages\/[^/]+\/src\/.*(?:(?:^|\/)__tests__\/|\.(?:test|spec)\.tsx?$)/,
  /^watchdog\/src\/.*\.ts$/,
  /^deploy\/checks\/.*$/,
  /^deploy\/(?:[^/]+|launchd\/.+|pkg-resources\/.+|pkg-scripts\/.+)\.(?:sh|md|mjs|html|xml|plist)$/,
  /^deploy\/pkg-scripts\/[^/]+$/,
  /^menubar\/.*\.(?:swift|sh)$/,
];

function scannedFiles() {
  return git('ls-files', '-z')
    .split('\0').filter(Boolean)
    .filter((rel) => PUBLIC.some((re) => re.test(rel)) || SHIPPED.some((re) => re.test(rel)));
}

// Roles no longer in the product defaults, still naming rows on upgraded boxes and shipped migrations.
const RETIRED_ROLE_NAMES = ['Imaginer'];

function roleNames() {
  const src = fs.readFileSync(path.join(ROOT, 'packages/server/src/config/platform.ts'), 'utf8');
  const names = [...src.matchAll(/get\('\w+_agent_name',\s*'([A-Za-z]+)'\)/g)].map((m) => m[1]);
  if (names.length === 0) {
    console.error('✗ names gate: could not read the role-name defaults out of config/platform.ts: '
      + 'the exemption list is derived from them, and deriving nothing would flag the product\'s own '
      + 'vocabulary as a leak.');
    process.exit(1);
  }
  return new Set([...names, ...RETIRED_ROLE_NAMES].map((n) => n.toLowerCase()));
}
function gitConfig(key) {
  try {
    return execSync(`git config --get ${key}`, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return ''; }
}
/** The product's own org and repo; a branch without the file that names them has its remote. */
function publicSlug() {
  const file = path.join(ROOT, 'packages/server/src/report/repo.ts');
  const m = fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8').match(/DOJO_REPORT_REPO_DEFAULT\s*=\s*'([^']+)'/)
    : gitConfig('remote.origin.url').match(/github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?$/);
  return m ? m[1] : null;
}

// Words that occupy the handle position but name nobody: the gate's own placeholder vocabulary.
const HANDLE_PLACEHOLDERS = new Set([
  'you', 'your-user', 'your-handle', 'username', 'user', 'someone', 'somebody', 'me', 'owner',
  'the-owner', 'anyone', 'handle', 'account', 'redacted', 'example', 'org', 'repo',
]);

// Home-path placeholders: checked on the capture, so one can never flag the gate's own remedy.
const PATH_PLACEHOLDERS = new Set([
  'me', 'you', 'your-user', 'your-handle', 'username', 'user', 'a-user', 'the-user', 'someone',
  'somebody', 'anyone', 'owner', 'the-owner', 'an-owner', 'a-person', 'the-person', 'person',
  'redacted', 'example', 'name', 'firstname-lastname', 'nobody', 'shared', 'lodger', 'x.png',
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
    const v = gitConfig(key);
    if (v) out.add(key === 'user.email' ? v.split('@')[0] : v);
  }
  const login = os.userInfo().username;
  if (!PATH_PLACEHOLDERS.has(login.toLowerCase())) out.add(login);
  const slug = publicSlug();
  if (slug) for (const part of slug.split('/')) out.delete(part);
  return [...out].filter((n) => n.length >= 3 && /^[A-Za-z0-9._-]+$/.test(n));
}

const authorAddresses = [];
/** The owner's private values as matchers. A number is found in every way of writing it, a plain
 *  word only as a whole word. */
function neverPublish() {
  const file = process.env.DOJO_NEVER_PUBLISH || gitConfig('dojo.neverPublish');
  if (!file && MODE && MODE !== '--self-test') {
    console.error('✗ names gate: no never-publish file is configured here, so nothing is known to be clean.');
    process.exit(1);
  }
  if (!file) {
    console.log('  ⚠ names gate: no never-publish file is configured here, so only shapes are checked');
    return [];
  }
  const values = fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')) : [];
  if (values.length === 0) {
    console.error('✗ names gate: the never-publish file this checkout is configured with is missing or empty.');
    process.exit(1);
  }
  return values.map((line) => {
    const author = line.match(/^author\s+<?([^\s<>]+@[^\s<>]+)>?$/)?.[1];
    if (author) authorAddresses.push(author);
    const v = author ?? line;
    const digits = v.replace(/\D/g, '');
    if (digits.length >= 7 && !/[A-Za-z]/.test(v)) return new RegExp([...digits].join('[^0-9A-Za-z]{0,8}'), 'g');
    const literal = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(/^[A-Za-z]+$/.test(v) ? `\\b${literal}\\b` : literal, 'gi');
  });
}

// The pattern set: shapes only, never instances
const PATTERNS = [
  {
    id: 'home-path-username',
    // /Users/<name> or /home/<name> where <name> is not a placeholder, checked on the capture.
    re: /(?:\/Users|(?<![\w.])\/home)\/(?!<|\.\.\.)([A-Za-z][A-Za-z0-9._-]{1,31})(?![A-Za-z0-9._-])/g,
    why: 'a real account name in a home-directory path identifies the machine\'s owner',
  },
  {
    id: 'email-address',
    // A real-looking address; placeholder local parts, example domains, reserved TLDs and @2x pictures are
    // exempt. The bound on the local part keeps one long unbroken line from taking minutes.
    re: /\b(?!name@|user@|you@|someone@|anyone@|noreply@|no-reply@|git@)[A-Za-z0-9._%+-]{1,64}@(?![23]x\.(?:png|jpe?g|gif|webp|svg|icns)\b|[A-Za-z0-9.-]*example\.(?:com|org|net)\b|[A-Za-z0-9.-]*\.(?:test|example|invalid|localhost)\b|odata\.bind\b|anthropic\.com\b|users\.noreply\.github\.com\b|[a-z]\.com\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gi,
    // Case-insensitive so the exemptions read `Example.com` as well as `example.com`.
    why: 'an address that is not one of the documented example domains is somebody\'s real inbox',
  },
  {
    id: 'phone-number',
    // North American or international; 555 numbers, the reserved UK range and well-known integers are exempt.
    // Groups part by a dash or space, spaced or not; a dot or slash only unspaced, so a list of sizes passes.
    re: /(?:(?<![\w.+-])|(?<=[A-Za-z][-_]))(?!2147483\d{3}\b|(?:2166136261|4294967296|8589934592)\b)(?:\+?1(?: ?[-\u2010-\u2015 \u00a0] ?|[./])?)?\(?(?!555)[2-9]\d\d\)?(?: ?[-\u2010-\u2015 \u00a0] ?|[./])?(?!555)[2-9]\d\d(?: ?[-\u2010-\u2015 \u00a0] ?|[./])?\d{4}(?![\w-]|\.\d)|(?<!\w)\+(?!1|44[ \u00a0-]?7700[ \u00a0-]?900)(?!\d+ ?\(?\d{4}-\d\d-\d\d)[1-9](?:(?:[-\u2010-\u2015 \u00a0.]| ?\(|\)[- ]?)?\d){8,13}(?!\w)/g,
    why: 'a number that is not a made-up 555 one rings somebody\'s real phone',
  },
  {
    id: 'secret-key',
    // The issued forms at their issued lengths, so a made-up key in a test stays below them.
    re: /\bsk-(?:[A-Za-z0-9]{32,}|(?:ant|proj|or|svcacct)-[\w-]{60,})|\b[sr]k_(?:live_\w{20,}|[0-9a-f]{40,})|\bgh[pousr]_\w{30,}|\bgithub_pat_\w{30,}|\bAKIA(?!\w*EXAMPLE)[A-Z0-9]{16}\b|\bxox[abprs]-[\w-]{20,}|\bGOCSPX-[\w-]{20,}|\bAIza[\w-]{30,}|\b(?:AC|SK)[0-9a-f]{32}\b|^\s*-----BEGIN [A-Z ]*PRIVATE KEY-----\s*$|-----BEGIN [A-Z ]*PRIVATE KEY-----\s*[A-Za-z0-9+/]{40}/g,
    why: 'a key in a public repository is a key everybody has',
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
  ['// a repository owned by `someperson`: see <SLUG>', 'github-handle-beside-our-org'],
  ['// `<SLUG>`: arrives unlabelled. A `dojo-report` label sweep finds none of them, and', null],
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

  // A home folder without a closing slash, and `home` inside a longer path:
  ['HOME=/Users/qwertyuser', 'home-path-username'],
  ['on the Linux box: /home/qwertyuser/models', 'home-path-username'],
  ['const OLD = "/old/home/qwertyuser";', null],
  ['the file lives under /Users/you.', null],

  // Phone numbers: the ways of writing one, and the digits that are none:
  ['call me on (212) 867-5309', 'phone-number'],
  ['const to = "+12128675309";', 'phone-number'],
  ['sender: 2128675309', 'phone-number'],
  ['reach the office at +4930901820000', 'phone-number'],
  ['const to = "+12025550100"; // or 555-867-5309', null],
  ['const MAX = 2147483647; const at = 1766441234567; const id = 7f2128675309;', null],

  ['call 212 - 867 - 5309', 'phone-number'],
  ['call 212 \u2013 867 \u2013 5309', 'phone-number'],
  ['call 212\u00a0867\u00a05309', 'phone-number'],
  ['call 212/867/5309', 'phone-number'],
  ['reach the office at +49 30 9018 2000', 'phone-number'],
  ['the reserved range: +44 7700 900123', null],
  ['the sizes 600 / 800 / 1050 are no number', null],
  ['+12 (2026-12-22, two files) and +24883 -12000, net', null],
  ['reach the office at +49 (30) 9018-2000', 'phone-number'],
  ['From=%2B12128675309&To=x', 'phone-number'],
  ['chat imessage-+12128675309', 'phone-number'],
  ['saved as call-2128675309.wav', 'phone-number'],
  ['to=a.person%40somewhere.net', 'email-address'],
  ['file=%2FUsers%2Fqwertyuser%2Fnotes', 'home-path-username'],
  ['const WORD = 4294967296; const HEAP = 8589934592;', null],
  ['<img src="icon@2x.png" srcset="icon@3x.png 3x">', null],

  // Keys at their issued length, and the made-up ones a test writes:
  [`key: sk-ant-${'aB3d-'.repeat(16)}`, 'secret-key'],
  [`client_secret=GOCSPX-${'aB3d'.repeat(7)}`, 'secret-key'],
  [`token = ghp_${'aB3d'.repeat(9)}`, 'secret-key'],
  ['-----BEGIN RSA PRIVATE KEY-----', 'secret-key'],
  ['sk-live-not-a-key, sk-proj-Synthetic000000, AKIAIOSFODNN7EXAMPLE', null],
  ['a test may name the header `-----BEGIN PRIVATE KEY-----` in a sentence', null],

  // The addresses git itself writes:
  ['Author: someorg <1234567+someorg@users.noreply.github.com>', null],
  ['git clone git@github.com:someorg/their-tool.git', null],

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

/** Text out of a log, a web request or a page, read as what its encoded forms stand for. */
const WRITTEN = { '%2b': ' +', '%2f': '/', '%40': '@', '%20': ' ', '\\/': '/', '&nbsp;': ' ' };
const decoded = (text) => text.replace(/%(?:2[bf0]|40)|\\\/|&nbsp;/gi, (m) => WRITTEN[m.toLowerCase()]);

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
        const got = (m[1] ?? '').toLowerCase().replace(/[._-]+$/, '');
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

/** The fixture tables against the matchers: every row with --self-test, otherwise only the failed ones. */
function selfTest() {
  const slug = publicSlug() ?? 'org/repo';
  let bad = 0;
  const row = (got, want, line) => {
    if (got !== want) bad++;
    if (got !== want || MODE === '--self-test') console.log(`  ${got === want ? '✓' : '✗'} ${String(got).padEnd(24)} want ${String(want).padEnd(24)} ${line.slice(0, 62)}`);
  };
  for (const [raw, want] of FIXTURES) {
    const line = decoded(raw.replaceAll('<SLUG>', slug).replaceAll('<ORG>', slug.split('/')[0]));
    row(runPatterns(line, stripComments(line))[0]?.id ?? null, want, line);
  }
  for (const [line, name, want] of FIX_THROUGH_ESCAPE) row(new RegExp(`\\b${name}\\b`, 'i').test(unescapeForMatching(line)), want, line);
  for (const [line, name, want] of FIX_THROUGH_CASE_CLASS) row(new RegExp(`\\b${name}\\b`).test(unescapeForMatching(line)), want, line);
  return bad;
}

// The scan
console.log('── names gate ──');
const handles = derivedIdentities();
const privateValues = neverPublish();
const findings = [];

let previous = {};
/** One line of anything, wherever it was read. `shapes: false` looks for the private values only; an
 *  `identity` line is where this checkout's own identity belongs. */
function scanLine(rel, line, written, { codeLine = '', shapes = true, identity = false } = {}) {
  const rawLine = decoded(written);
  // A listed value may wrap: the end of the line before is read together with this one.
  const joined = previous.rel === rel && previous.line === line - 1 ? `${previous.text}\n${rawLine}`.slice(0, 200) : '';
  previous = { rel, line, text: rawLine.slice(-60) };
  let text = identity ? authorAddresses.reduce((l, a) => l.replaceAll(`<${a}>`, ''), rawLine) : rawLine;
  privateValues.forEach((re, i) => {
    const cut = text.replace(re, '[never-publish]');
    if (cut !== text) findings.push({ rel, line, kind: 'never-publish', detail: `value ${i + 1}`, text: '' });
    text = cut;
    if ([...joined.matchAll(re)].some((m) => m[0].includes('\n'))) findings.push({ rel, line, kind: 'never-publish', detail: `value ${i + 1}`, text: '' });
  });
  if (!shapes || /[\0-\x08\x0e-\x1a\x1c-\x1f]/.test(text)) return;   // bytes that are no text have no shape
  // A literal `\n` in a one-line string hides the name after it from a whole-word needle.
  const plain = unescapeForMatching(text);
  for (const h of identity ? [] : handles) {
    if (new RegExp(`\\b${h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(plain)) {
      findings.push({ rel, line, kind: 'derived-identity', detail: h, text: text.trim() });
    }
  }
  for (const h of runPatterns(plain, codeLine)) {
    findings.push({ rel, line, kind: h.id, detail: h.captured ?? h.match, text: text.trim() });
  }
}
const scanText = (rel, text) => text.split('\n').forEach((l, i) => scanLine(rel, i + 1, l));

/** Where a shape is not a defect: inside this file's own fixture table, and in the package lock,
 *  whose text is other people's published packages. */
function shapelessLines(rel, read) {
  if (rel === 'package-lock.json') return () => true;
  if (rel !== CORPUS_FENCE.file) return () => false;
  const lines = read().split('\n');
  const from = lines.findIndex((l) => l.includes(CORPUS_FENCE.open));
  const to = lines.findIndex((l) => l.includes(CORPUS_FENCE.close));
  return (line) => from >= 0 && line - 1 >= from && line - 1 <= to;
}

function scanTree() {
  const files = scannedFiles().filter((rel) => fs.existsSync(path.join(ROOT, rel)));
  for (const rel of files) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    // Comments stripped ONCE per file, newlines preserved, so `codeLines[i]` is still line i + 1.
    const codeLines = stripComments(text).split('\n');
    const shapeless = shapelessLines(rel, () => text);
    text.split('\n').forEach((l, i) => scanLine(rel, i + 1, l, { codeLine: codeLines[i], shapes: !shapeless(i + 1) }));
  }
  return `${files.length} tracked file(s)`;
}

const PATCH = ['-p', '-U0', '-M', '--text', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/'];
/** Every added line and new path of a patch, and with COMMIT_FORMAT every identity and message line. A
 *  merge shows only what none of its parents has: the rest is read in the commit it came from. */
function scanPatch(patch) {
  let commit = '', file = '', place = '', n = 0, inMessage = false, parents = 0, shapeless;
  for (const l of patch.split('\n')) {
    if (l.startsWith('\0C ')) { commit = l.slice(3); place = `commit ${commit.slice(0, 9)}, message`; n = -2; inMessage = true; continue; }
    if (l === '\0E') { inMessage = false; parents = 0; continue; }
    if (inMessage) { n++; scanLine(place, Math.max(n, 0), l, { identity: n < 1 }); continue; }
    if (l.startsWith('diff --')) {
      file = l.replace(/^diff --(?:git .* b\/|(?:cc|combined) )/, '');
      place = commit ? `${file} (commit ${commit.slice(0, 9)})` : file;
      shapeless = null;
      parents = 0;
    } else if (/^(?:new file mode|rename to) /.test(l)) {
      scanLine(place, 0, file);
    } else if (l.startsWith('@@')) {
      parents = l.match(/^@+/)[0].length - 1;
      n = Number(l.match(/ \+(\d+)/)[1]) - 1;
    } else if (parents && !/[-\\]/.test(l.slice(0, parents))) {
      n++;
      if (!l.startsWith('+'.repeat(parents))) continue;
      shapeless ??= shapelessLines(file, () => git('show', `${commit}:${file}`));
      scanLine(place, n, l.slice(parents), { shapes: !shapeless(n) });
    }
  }
}

const COMMIT_FORMAT = '--format=%x00C %H%n%an <%ae>%n%cn <%ce>%n%B%n%x00E';
/** The commits and tag objects that `tips` would add to `remote`, asked of the remote itself: the
 *  local copy of its refs may still hold a history it no longer has. */
function scanUnpublished(tips, remote) {
  const commits = tips.map(({ ref, sha }) => {
    scanLine('the ref name', 0, ref);
    let id = sha;
    while (git('cat-file', '-t', id).trim() === 'tag') {
      const tag = git('cat-file', 'tag', id);
      tag.split('\n').forEach((l, i) => scanLine(`tag ${ref}`, i + 1, l, { identity: l.startsWith('tagger ') }));
      id = tag.match(/^object (\w+)/)[1];
    }
    const type = git('cat-file', '-t', id).trim();
    if (type === 'commit') return id;
    findings.push({ rel: `tag ${ref}`, line: 0, kind: 'unread-tip', detail: `a ${type}, not a commit`, text: '' });
    return null;
  }).filter(Boolean);
  if (commits.length === 0) return 'nothing new';
  const published = git('ls-remote', '--heads', '--tags', remote).split('\n').filter(Boolean).map((l) => l.split('\t')[0]);
  const patch = git('-c', 'core.quotePath=false', '-c', 'log.showRoot=true', 'log', '--ignore-missing', '--cc', COMMIT_FORMAT, ...PATCH, ...commits, '--not', ...published, '--');
  scanPatch(patch);
  return `${patch.split('\0C ').length - 1} unpublished commit(s)`;
}

const read = [];
if (MODE === '--commit') {
  for (const who of ['AUTHOR', 'COMMITTER']) scanLine(`the ${who.toLowerCase()} line`, 0, git('var', `GIT_${who}_IDENT`), { identity: true });
  // Below the scissors line is the diff `git commit -v` shows, which is not part of the message.
  scanText('the commit message', fs.readFileSync(TARGET, 'utf8').split(/^# -+ >8 -+$/m)[0]);
  scanPatch(git('-c', 'core.quotePath=false', 'diff', '--cached', ...PATCH));
  read.push('the staged lines, the identity and the message');
} else if (MODE === '--push') {
  const refs = fs.readFileSync(0, 'utf8').split('\n').filter(Boolean).map((l) => l.split(' '));
  read.push(scanUnpublished(refs.filter(([, sha]) => !/^0+$/.test(sha)).map(([, sha, ref]) => ({ ref, sha })), TARGET));
} else {
  const selfTestBad = selfTest();
  if (selfTestBad > 0) {
    console.error(`\n✗ names gate: its OWN fixture table has ${selfTestBad} failure(s). A matcher that `
      + 'cannot pass its own table cannot be trusted to read the tree.');
    process.exit(1);
  }
  if (MODE === '--self-test') process.exit(0);
  read.push(scanTree());
  if (MODE === '--release') {
    read.push(scanUnpublished([{ ref: 'HEAD', sha: git('rev-parse', 'HEAD').trim() }], 'origin'));
    if (fs.existsSync(TARGET)) { scanText('the release notes', fs.readFileSync(TARGET, 'utf8')); read.push('the release notes'); }
  }
}

// The report gives file and line; the token only as a length and a class: this output gets pasted.
console.log(`  read: ${read.join(', ')}`);
console.log(`  looked for: every shape, ${handles.length} derived identit(y/ies), ${privateValues.length} never-publish value(s)`);

// Rule overlap is intended, so each (file, line, kind, detail) is reported once.
const deduped = [];
const seenFinding = new Set();
for (const f of findings) {
  const key = `${f.rel}\u0000${f.line}\u0000${f.kind}\u0000${f.detail}`;
  if (seenFinding.has(key)) continue;
  seenFinding.add(key);
  deduped.push(f);
}

const byFile = new Map();
for (const f of deduped) {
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
if (deduped.length === 0) {
  console.log('✓ nothing personal in what was read');
  process.exit(0);
}
console.error(`\n✗ names gate: ${deduped.length} finding(s) in ${byFile.size} place(s).`);
/** A path or ref name that is itself a finding is masked where it is printed as the place. */
const maskPlace = (place) => privateValues.reduce((p, re) => p.replace(re, '[never-publish]'),
  deduped.filter((f) => f.line === 0).reduce((p, f) => p.replaceAll(f.detail, `${f.detail[0]}…`), place));
for (const [rel, list] of byFile) {
  console.error(`  ${maskPlace(rel)}`);
  for (const f of list) {
    const shown = f.kind === 'never-publish' || f.kind === 'unread-tip' ? `${f.kind}, ${f.detail}`
      : VERBOSE ? `${f.kind} → ${f.detail}` : `${f.kind}, ${f.detail[0]}…, ${f.detail.length} chars`;
    console.error(`    :${f.line}  ${shown}`);
    if (VERBOSE && f.text) console.error(`        ${f.text.slice(0, 120)}`);
  }
}
console.error('\n  Comments SHIP: `tsconfig.base.json` does not set `removeComments`, so a note naming');
console.error('  an agent or a person reaches every user\'s disk, and this repository is public.');
console.error('  Replace the name with the ROLE it played: the primary agent, the harness bot, a');
console.error('  sub-agent, a contact, or with a placeholder. The doctrine never needs the name.');
console.error('  A commit not yet pushed is amended or rewritten; going round this check publishes for ever.');
console.error('  Re-run with --verbose to see the tokens (locally only; do not paste that output).');
process.exit(1);
