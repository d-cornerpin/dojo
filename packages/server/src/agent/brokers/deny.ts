// One deny table; each row names the tiers it shuts. A tier's answer must stay
// byte-for-byte what its pre-merge list gave, so the merge adds no refusal anywhere.

import path from 'node:path';
import { foldPath } from '../fs-case.js';
import { homeDir } from '../../home.js';
import { resolveHomePath, resolveRealPathHardened, statOf } from '../path-resolve.js';
import { lexShellLine, shellUnquoted, writtenIndices } from './shell-words.js';

/** The doors a rule can shut. One row may shut several. */
export type DenyTier = 'sensitive' | 'global_read' | 'global_write';

export interface DenyMatchContext {
  /** Case-folded absolute path (folded only where the filesystem folds). */
  readonly folded: string;
  /** Case-folded basename. */
  readonly base: string;
  /** Case-folded home directory. */
  readonly home: string;
}

export interface DenyRule {
  /** Stable identifier; it is what a refusal names, so it must survive edits. */
  readonly id: string;
  readonly tiers: readonly DenyTier[];
  /** What this row protects, in the words a removal would have to argue with. */
  readonly reason: string;
  /** A discipline row: it binds every agent EXCEPT the one named, who reads the path like any file. */
  readonly exceptFor?: 'main';
  /** A listing by the main agent passes this row: it returns names, sizes and types, never bytes. */
  readonly namesOpen?: true;
  readonly test: (ctx: DenyMatchContext) => boolean;
}

/** Who is asking, as far as a scoped row cares. Omitted means unknown and the row then
 *  applies, conservatively. A function viewer is asked only when a scoped row's path matches. */
export type DenyViewer = 'main' | 'healer' | 'other';
export type DenyViewerArg = DenyViewer | (() => DenyViewer);

// Entries are lower-case: every comparison runs through foldPath.
const SENSITIVE_BASENAMES: ReadonlySet<string> = new Set<string>([
  'secrets.yaml',
  'secrets.yml',
  'secrets.json',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
  'authorized_keys',
  'known_hosts',
  '.pypirc',
  '.netrc',
  'credentials',
]);

/** A project's own settings files: the main agent works with them, every other agent and every share does not. */
const PROJECT_KEY_FILES: ReadonlySet<string> = new Set(['.env', '.env.local', '.env.production', '.env.development', '.npmrc']);
const inSshFolder = ({ folded, base, home }: DenyMatchContext): boolean => folded.startsWith(path.join(home, '.ssh') + path.sep) && !base.endsWith('.pub');
/** The ssh files that hold no key: the settings file, the files it includes from config.d, and two public-key lists. */
const isSshSettingsFile = ({ folded, home }: DenyMatchContext): boolean => folded.startsWith(path.join(home, '.ssh', 'config.d') + path.sep)
  || ['config', 'known_hosts2', 'allowed_signers'].some((name) => folded === path.join(home, '.ssh', name));

/** No glob matcher lives here: importing permissions.ts's would close a cycle, so the
 *  rows below express containment with plain string ops that match each legacy glob. */
function underDir(folded: string, dir: string): boolean {
  return folded === dir || folded.startsWith(dir + path.sep);
}

/** `~/.dojo/data/<one segment>.db` and its `-wal`, `-shm` and `-journal` files, the same database's bytes. */
function isDojoDbFile(folded: string, home: string): boolean {
  const dataDir = path.join(home, '.dojo', 'data');
  if (!folded.startsWith(dataDir + path.sep)) return false;
  const rest = folded.slice(dataDir.length + 1);
  return !rest.includes(path.sep) && /\.db(?:-wal|-shm|-journal)?$/.test(rest);
}

/** The folders under ~/.dojo holding whole copies of the platform database; the shell door reads them too. */
export const DOJO_BACKUP_DIRS: readonly string[] = ['data/backups', 'backups'];

export const DENY_RULES: readonly DenyRule[] = [
  { id:'browser-sign-ins',tiers:['sensitive','global_read'],namesOpen:true,reason:'Browser account state is private. Manage it in the browser panel.',
    test:({folded,home})=>(folded+path.sep).startsWith(path.join(home,'.dojo','browser-profiles')+path.sep) },
  {
    id: 'dojo-secrets-store',
    tiers: ['sensitive', 'global_read'],
    reason: '~/.dojo/secrets.yaml holds the platform API keys as plaintext, protected only by 0600 and by this deny: '
      + 'a read would return the keys in the clear into the conversation.',
    test: ({ folded, home }) => folded === path.join(home, '.dojo', 'secrets.yaml'),
  },
  {
    id: 'dojo-secrets-writes',
    tiers: ['global_write'],
    exceptFor: 'main',
    reason: 'overwriting the secrets file loses every saved key. The main agent is warned instead.',
    test: ({ folded, home }) => folded === path.join(home, '.dojo', 'secrets.yaml'),
  },
  {
    id: 'dojo-secret-prefixed-files',
    tiers: ['sensitive'],
    reason: 'anything under ~/.dojo whose basename starts with "secret" is the same store under another name.',
    test: ({ folded, base, home }) => underDir(folded, path.join(home, '.dojo')) && base.startsWith('secret'),
  },
  {
    id: 'sensitive-basenames',
    tiers: ['sensitive'],
    reason:
      'secrets files, SSH private keys, pypi/netrc credentials: secrets never appear in message content, tool results or summaries.',
    test: ({ base }) => SENSITIVE_BASENAMES.has(base),
  },
  {
    id: 'project-key-lookalikes',
    tiers: ['sensitive'],
    exceptFor: 'main',
    reason: 'dotenv and .npmrc files often hold a project\'s keys: the main agent works with them, no other agent reads them and no door sends them off the Mac.',
    test: ({ base }) => PROJECT_KEY_FILES.has(base),
  },
  {
    id: 'ssh-directory-except-public-keys',
    tiers: ['sensitive'],
    reason: 'everything under ~/.ssh except the settings files, the public-key lists and the .pub half of a key pair may be private key material: hidden from every agent.',
    test: (ctx) => inSshFolder(ctx) && !isSshSettingsFile(ctx),
  },
  {
    id: 'ssh-settings',
    tiers: ['sensitive'],
    exceptFor: 'main',
    reason: '~/.ssh/config, the files under ~/.ssh/config.d, known_hosts2 and allowed_signers name hosts, users and public keys but hold no private key: the main agent reads them; no other agent reads them and no door sends them off the Mac.',
    test: (ctx) => inSshFolder(ctx) && isSshSettingsFile(ctx),
  },
  {
    id: 'ssh-folder-writes',
    tiers: ['global_write'],
    exceptFor: 'main',
    reason: 'a file in ~/.ssh lets someone sign in to this Mac or decides whom it trusts; only the main agent changes it.',
    test: ({ folded, home }) => underDir(folded, path.join(home, '.ssh')),
  },
  {
    id: 'aws-credentials',
    tiers: ['sensitive'],
    reason: '~/.aws/credentials is a cloud credential file.',
    test: ({ folded, home }) => folded === path.join(home, '.aws', 'credentials'),
  },
  {
    id: 'gcloud-config',
    tiers: ['sensitive'],
    reason: '~/.config/gcloud holds Google Cloud application-default credentials.',
    test: ({ folded, home }) => folded.startsWith(path.join(home, '.config', 'gcloud') + path.sep),
  },
  {
    id: 'kube-config',
    tiers: ['sensitive'],
    reason: '~/.kube/config holds cluster credentials.',
    test: ({ folded, home }) => folded === path.join(home, '.kube', 'config'),
  },
  {
    id: 'plaud-and-cloudflare-tokens',
    tiers: ['sensitive'],
    reason: '~/.plaud/tokens.json and ~/.cloudflared hold account and tunnel credentials.',
    test: ({ folded, home }) => folded === path.join(home, '.plaud', 'tokens.json') || underDir(folded, path.join(home, '.cloudflared')),
  },
  {
    id: 'healer-log',
    tiers: ['global_read'],
    exceptFor: 'main',
    reason:
      'the Healer may ASK ABOUT its history but not via raw file reads: those bypass the engine helpers ' +
      'that cap response size and would choke its prompt. Use healer_recent_actions / healer_action_detail.',
    test: ({ folded, home }) => folded === path.join(home, '.dojo', 'logs', 'healer.log'),
  },
  {
    id: 'healer-report-log',
    tiers: ['global_read'],
    exceptFor: 'main',
    reason: 'same log discipline as healer.log.',
    test: ({ folded, home }) => folded === path.join(home, '.dojo', 'logs', 'healer-report.log'),
  },
  {
    id: 'healer-archives',
    tiers: ['global_read'],
    exceptFor: 'main',
    reason: 'same log discipline as healer.log, for the rotated archive tree.',
    test: ({ folded, home }) => folded.startsWith(path.join(home, '.dojo', 'logs', 'healer-archives') + path.sep),
  },
  {
    id: 'dojo-database-files',
    tiers: ['global_read'],
    reason: 'reading the platform database raw hands over its credential tables.',
    test: ({ folded, home }) => isDojoDbFile(folded, home),
  },
  {
    id: 'dojo-database-writes',
    tiers: ['global_write'],
    exceptFor: 'main',
    reason: 'the platform database is the spine: writing it directly corrupts every other guarantee. The main agent is warned instead.',
    test: ({ folded, home }) => isDojoDbFile(folded, home),
  },
  {
    id: 'dojo-database-backups',
    tiers: ['global_read'],
    namesOpen: true,
    reason: 'the backup folders hold whole copies of the platform database, credential tables included; the main agent may list the names inside.',
    test: ({ folded, home }) => DOJO_BACKUP_DIRS.some((dir) => folded.startsWith(path.join(home, '.dojo', dir) + path.sep)),
  },
  {
    id: 'soul-files',
    tiers: ['global_write'],
    exceptFor: 'main',
    reason:
      'only the main agent edits a Dojo soul; the glob covers every sensei soul ' +
      '(PM/TRAINER/HEALER/DREAMER-SOUL.md), not only SOUL.md.',
    // Folding the pattern as well as the value keeps the legacy behaviour on a
    // case-SENSITIVE volume, where only the exact spelling matched.
    // The Dojo's own souls only, under ~/.dojo/prompts (assembler.ts PROMPTS_DIR): a
    // SOUL.md in a project folder is an ordinary file and stays writable.
    test: ({ folded, base, home }) =>
      folded.startsWith(path.join(home, '.dojo', 'prompts') + path.sep)
      && (base === foldPath('SOUL.md') || base.endsWith(foldPath('-SOUL.md'))),
  },
  {
    id: 'kept-versions',
    tiers: ['global_write'],
    exceptFor: 'main',
    reason: 'the kept earlier versions of files are the engine\'s own copies; only the engine and the main agent change them.',
    test: ({ folded, home }) => folded.startsWith(path.join(home, '.dojo', 'kept') + path.sep),
  },
];

/** Whether a command line names the secrets file, whatever its shape: a file_write deny cannot see a shell redirect. */
export const namesSecretsFile = (text: string): boolean => foldPath(text).includes('secrets.yaml');

function contextFor(absPath: string): DenyMatchContext {
  return {
    folded: foldPath(absPath),
    base: foldPath(path.basename(absPath)),
    home: foldPath(homeDir()),
  };
}

/** The viewer argument as its value; the one place a function viewer is asked. */
const resolveViewer = (viewer?: DenyViewerArg): DenyViewer | undefined =>
  typeof viewer === 'function' ? viewer() : viewer;

/** Does this rule bind this viewer? Unscoped rows bind all; an unknown viewer stays bound. */
const bindsViewer = (rule: DenyRule, viewer?: DenyViewerArg): boolean =>
  !rule.exceptFor || viewer === undefined || resolveViewer(viewer) !== rule.exceptFor;

/** Sensitive by name, but they list public keys only: a read returns them, every other door keeps them shut. */
const SSH_PUBLIC_LISTS: ReadonlySet<string> = new Set(['known_hosts', 'known_hosts.old', 'authorized_keys']);

/** The first rule that shuts `tier` on `absPath`, or null. `listing`: the call returns names only. */
export function denyRuleFor(absPath: string, tier: DenyTier, viewer?: DenyViewerArg, reading = false, listing = false): DenyRule | null {
  const ctx = contextFor(absPath);
  if (reading && tier === 'sensitive' && SSH_PUBLIC_LISTS.has(ctx.base)) return null;
  // A listing by the main agent passes a namesOpen row; a listing by anyone else does not.
  const mainListed = listing && resolveViewer(viewer) === 'main';
  for (const rule of DENY_RULES) {
    if (rule.tiers.includes(tier) && rule.test(ctx) && (!mainListed || !rule.namesOpen) && bindsViewer(rule, viewer)) return rule;
  }
  return null;
}

// The tier readers: the only deny shapes the rest of the tree uses.

/** Files that must NEVER appear in tool output or a published share URL.
 *  `path-guards.ts` re-exports this so none of its call sites had to move. */
export function isSensitivePath(absPath: string): boolean {
  return denyRuleFor(absPath, 'sensitive') !== null;
}

const KEYS_ROW = DENY_RULES.find((r) => r.id === 'dojo-secrets-store') as DenyRule;

/** The hidden locations a word may name as a folder: a line naming one is refused to every agent but the
 *  main one, as a file inside it is. A test pairs each entry with a row. */
export const SENSITIVE_LOCATIONS: readonly string[] = ['.dojo/secrets.yaml', '.ssh', '.aws/credentials', '.config/gcloud', '.kube/config', '.plaud/tokens.json', '.cloudflared'];

/** Each path a line names: its words as the shell unquotes them, split where a script inside a word may start a
 *  path, resolved where the line runs (`cwd`, moved by a leading `cd X`). A bare name, or a name directly under `/`,
 *  counts only when that file exists there. `written`: that word is where the line writes, not what it reads. */
function pathsNamed(line: string, cwd?: string): Array<{ piece: string; abs: string; spelledWhole: boolean; written: boolean }> {
  const segments = lexShellLine(line)?.segments ?? [];
  const written = writtenIndices(segments.map((seg) => seg.words));
  const words: Array<{ value: string; written: boolean }> = segments.length
    ? segments.flatMap((seg) => seg.words).map((w, i) => ({ value: w.value, written: written.has(i) }))
    : [{ value: line, written: false }];
  const expand = (p: string): string => resolveHomePath(p.replace(/^\$\{?HOME\}?(?=\/|$)/, homeDir()));
  const [first, next] = segments;
  const cdTo = first?.words.length === 2 && first.words[0].value === 'cd' && next && !next.pipedIn ? expand(first.words[1].value) : '';
  const here = path.resolve(cwd ?? '', cdTo);
  return words.flatMap(({ value, written }) => value.split(/[\s'"()=,:>]+/).filter(Boolean).flatMap((piece) => {
    const expanded = expand(piece);
    const spelledWhole = path.isAbsolute(expanded);
    const abs = path.resolve(here, expanded);
    const mustExist = !expanded.includes('/') || (spelledWhole && path.dirname(abs) === path.parse(abs).root);
    return mustExist && !statOf(abs) ? [] : [{ piece, abs, spelledWhole, written }];
  }));
}

/** The hidden files a command line names, directly or through a link, so their real contents are blanked in what it prints. */
export const secretFilesNamed = (line: string, cwd?: string): string[] =>
  pathsNamed(line, cwd).flatMap(({ abs }) => {
    const real = resolveRealPathHardened(abs).path;
    return [abs, real].some((p) => denyRuleFor(p, 'sensitive', 'main', true)) ? [real] : [];
  });

/** Why a shell line is refused for naming a hidden file, or null. The main agent: only a word that is the Dojo's
 *  keys file by `~`, `$HOME` or an absolute path. Any other agent: the keys file anywhere in the line, or a word
 *  naming a hidden file or location; a folder above one is not refused, as what it prints is blanked. */
export function shellLineNamesHidden(line: string, viewer: DenyViewer, cwd?: string): string | null {
  const keys = 'the line names secrets.yaml, the Dojo\'s keys file. Keys are changed in Settings → Providers on the dashboard, or by the owner';
  if (viewer === 'main') return pathsNamed(line).some(({ abs, spelledWhole }) => spelledWhole && KEYS_ROW.test(contextFor(abs))) ? keys : null;
  if (namesSecretsFile(line) || namesSecretsFile(shellUnquoted(line) ?? '')) return keys;
  for (const { piece, abs, written } of pathsNamed(line, cwd)) {
    // A word the line writes to is not a read: the public-key lists stay readable, never writable for this agent.
    if (denyRuleFor(abs, 'sensitive', viewer, !written)) return written && !denyRuleFor(abs, 'sensitive', viewer, true) ? `writing "${piece}" is on the sensitive-files block list` : `"${piece}" is on the sensitive-files block list`;
    if (SENSITIVE_LOCATIONS.some((rel) => foldPath(path.join(homeDir(), rel)) === foldPath(abs))) return `"${piece}" is a folder on the sensitive-files block list`;
  }
  return null;
}

/** Which tiers an effect kind consults. Stated once so the brokers cannot drift. */
export function tiersForKind(kind: 'fs_read' | 'fs_write'): readonly DenyTier[] {
  switch (kind) {
    case 'fs_read': return ['global_read', 'sensitive'];
    // The sensitive tier stays out of fs_write on purpose: widening it here would
    // refuse writes the platform allows today.
    case 'fs_write': return ['global_write'];
  }
}
