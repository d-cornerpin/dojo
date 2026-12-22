// The path leaf: brokers resolve paths here without importing permissions.ts, which re-exports them.

import path from 'node:path';
import fs from 'node:fs';
import { PROTECTED_IDENTITY_PATHS } from './sensei-policy.js';
import { foldPath } from './fs-case.js';
import { homeDir, dojoDir } from '../home.js';

/** Expand `~` / `~/…` / `~user` to a home-relative path; anything else passes through unchanged. */
export function resolveHomePath(inputPath: string): string {
  if (inputPath === '~') return homeDir();
  if (inputPath.startsWith('~/')) return path.join(homeDir(), inputPath.slice(2));
  if (inputPath.startsWith('~')) return path.join(homeDir(), '..', inputPath.slice(1));
  return inputPath;
}

export function expandTilde(pattern: string): string {
  const home = homeDir();
  if (pattern === '~') return home;
  if (pattern.startsWith('~/')) return home + pattern.slice(1);
  return pattern;
}

// expandTilde does NOT collapse '..': '~/Projects/../.dojo/secrets.yaml' string-matches an
// allowlist yet resolves to the protected target. path.resolve folds '..' so checks see the real file.
export function canonicalizeAgentPath(filePath: string): string {
  return path.resolve(expandTilde(filePath));
}

/** Whether two stats name the same file on disk: every name of a hard-linked file shares its dev and inode. */
export const sameFile = (a: fs.Stats | null | undefined, b: fs.Stats | null | undefined): boolean =>
  !!a && !!b && a.dev === b.dev && a.ino === b.ino;

/** A real path inside the home, spelled the way the home is spelled: a second root, another letter or a linked
 *  home all name the same folder, and every deny row compares against the home as spelled. */
function underHomeAsSpelled(real: string): string {
  const anchors = [dojoDir(), homeDir()].map((at) => ({ at, st: fs.statSync(at, { throwIfNoEntry: false }) }));
  for (let dir = real; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const st = fs.statSync(dir, { throwIfNoEntry: false });
    const anchor = anchors.find((a) => sameFile(a.st, st));
    if (anchor) return path.join(anchor.at, path.relative(dir, real));
  }
  return real;
}

// path.resolve is LEXICAL: a planted symlink under an allowed dir can point INTO a protected
// file and defeat the prefix match. Resolve the deepest EXISTING ancestor's real path (both
// realpathSync and existsSync follow links), re-append the tail. Errors return { resolved:false }.
function realResolveDeepest(lexicalAbs: string, depth = 0): { path: string; resolved: boolean } {
  // Link-loop guard: a chain of broken links re-enters this function per hop.
  if (depth > 8) return { path: lexicalAbs, resolved: false };
  let existing = lexicalAbs;
  const tail: string[] = [];
  while (!fs.existsSync(existing)) {
    // existsSync FOLLOWS links, so a BROKEN one reads as missing and the walk would step past it;
    // a write through it creates its target under a protected dir. lstat finds it; resolve its target.
    try {
      if (fs.lstatSync(existing, { throwIfNoEntry: false })?.isSymbolicLink()) {
        const target = path.resolve(path.dirname(existing), fs.readlinkSync(existing));
        return realResolveDeepest(path.join(target, ...tail), depth + 1);
      }
    } catch {
      return { path: lexicalAbs, resolved: false };
    }
    const parent = path.dirname(existing);
    if (parent === existing) return { path: lexicalAbs, resolved: true }; // nothing exists to resolve
    tail.unshift(path.basename(existing));
    existing = parent;
  }
  try {
    const real = underHomeAsSpelled(fs.realpathSync.native(existing));
    return { path: tail.length > 0 ? path.join(real, ...tail) : real, resolved: true };
  } catch {
    return { path: lexicalAbs, resolved: false };
  }
}

/** What is at a path, or null when nothing is. Lives in the fs leaf: its callers must not import node:fs themselves. */
export function statOf(inputPath: string): fs.Stats | null {
  try {
    return fs.statSync(resolveHomePath(inputPath));
  } catch {
    return null;
  }
}

/** The entries inside a directory by full path, empty when there is none: the leaf again, a caller off node:fs still needs what a folder holds. */
export const listInside = (inputDir: string): string[] => {
  try { const dir = resolveHomePath(inputDir); return fs.readdirSync(dir).map((name) => path.join(dir, name)); } catch { return []; }
};

/** A file's text when it is a regular file under `maxBytes`, else null: the fs leaf, for blanking what a command printed. */
export function readSmallFile(inputPath: string, maxBytes: number): string | null {
  const stat = statOf(inputPath);
  if (!stat?.isFile() || stat.size >= maxBytes) return null;
  try { return fs.readFileSync(resolveHomePath(inputPath), 'utf8'); } catch { return null; }
}

// For outside callers: canonicalize, THEN resolve links. { resolved:false } means the caller MUST fail closed.
export function resolveRealPathHardened(filePath: string): { path: string; resolved: boolean } {
  const lexical = realResolveDeepest(canonicalizeAgentPath(filePath));
  const typed = path.isAbsolute(expandTilde(filePath)) ? expandTilde(filePath) : `${process.cwd()}${path.sep}${filePath}`;
  if (!lexical.resolved || !typed.split(path.sep).includes('..')) return lexical;
  // `..` after a link: the disk opens another file than the text names, so the path is that file and names none safely.
  const onDisk = realResolveDeepest(typed);
  return onDisk.path === lexical.path ? lexical : { path: onDisk.path, resolved: false };
}

// The protected-identity tier lives entirely under ~/.dojo; a candidate under that
// root whose symlinks cannot be resolved is treated as protected (fail-closed).
function isUnderProtectedRoot(lexicalAbs: string): boolean {
  const root = foldPath(canonicalizeAgentPath('~/.dojo'));
  const candidate = foldPath(lexicalAbs);
  return candidate === root || candidate.startsWith(root + path.sep);
}

// Identity/config file check: canonicalize FIRST (collapse '..') so a traversal resolves before
// the prefix match, then re-check through symlinks; FAIL-CLOSED: unresolvable under ~/.dojo = protected.
export function isProtectedIdentityPath(filePath: string): boolean {
  const lexical = canonicalizeAgentPath(filePath);
  if (PROTECTED_IDENTITY_PATHS.some(pattern => matchAgentPathGlob(pattern, lexical))) return true;
  const { path: real, resolved } = realResolveDeepest(lexical);
  if (!resolved) return isUnderProtectedRoot(lexical);
  return PROTECTED_IDENTITY_PATHS.some(pattern => matchAgentPathGlob(pattern, real));
}

/** Glob matcher: * = within one segment (any text when starCrossesSlash, for command lines),
 *  ** = any number of segments, ? = one character. */
export function matchAgentGlob(pattern: string, value: string, starCrossesSlash = false): boolean {
  const expandedPattern = expandTilde(pattern);
  const expandedValue = expandTilde(value);

  let regex = '';
  let i = 0;
  while (i < expandedPattern.length) {
    const ch = expandedPattern[i];

    if (ch === '*') {
      if (i + 1 < expandedPattern.length && expandedPattern[i + 1] === '*') {
        i += 2;
        if (i < expandedPattern.length && expandedPattern[i] === '/') {
          regex += '(?:.*/)?';
          i++;
        } else {
          regex += '.*';
        }
      } else {
        regex += starCrossesSlash ? '[\\s\\S]*' : '[^/]*';
        i++;
      }
    } else if (ch === '?') {
      regex += '[^/]';
      i++;
    } else if (ch === '.') {
      regex += '\\.';
      i++;
    } else if (ch === '(' || ch === ')' || ch === '[' || ch === ']' || ch === '{' || ch === '}' || ch === '+' || ch === '^' || ch === '$' || ch === '|' || ch === '\\') {
      regex += '\\' + ch;
      i++;
    } else {
      regex += ch;
      i++;
    }
  }

  try {
    return new RegExp('^' + regex + '$').test(expandedValue);
  } catch {
    return expandedPattern === expandedValue;
  }
}

// The glob regex is case-SENSITIVE, so on APFS '~/.dojo/Secrets.yaml' slips every deny pattern
// while opening the same bytes. Expand '~' on BOTH sides first, then fold; exec deny stays strict.
export function matchAgentPathGlob(pattern: string, value: string): boolean {
  return matchAgentGlob(foldPath(expandTilde(pattern)), foldPath(expandTilde(value)));
}
