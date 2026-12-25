// The installer run on the new Mac after an import: the core tools this Dojo uses, then what the restored
// techniques declare in dependencies.json (brew/apt/choco, npm/pip/gem/cargo/go, git repos, downloads).
//
// SAFETY: built ONLY from the structured manifest fields, and every value that reaches a command is validated
// against a strict allow-list, so a tampered manifest cannot inject shell. A value that fails is named and
// counted as a failed step. The script continues past failures; each step is guarded so re-running is safe.
import path from 'node:path';
import { getDb } from '../db/connection.js';
import { readDependencyManifest } from '../techniques/dependencies.js';
import { createLogger } from '../logger.js';
import { expandTilde } from '../agent/path-resolve.js';

const logger = createLogger('dependency-script');

// Package names / refs: letters, digits, and a small set of safe punctuation.
const SAFE_TOKEN = /^[A-Za-z0-9._@/+:=~-]+$/;
// URLs: http(s) only, no shell metacharacters.
const SAFE_URL = /^https?:\/\/[^\s"'`$;&|<>()]+$/;
// Relative paths inside a technique dir: no absolute paths, no traversal, no
// shell metacharacters.
const SAFE_RELPATH = /^[A-Za-z0-9._/-]+$/;
// One release with no operator or wildcard; a leading 'v' is left out of the capture.
const PLAIN_VERSION = /^v?(\d(?![^]*\.x\b)[\w.+-]*)$/i;

function safeToken(v: string | undefined | null): string | null {
  if (!v) return null;
  const t = v.trim();
  return SAFE_TOKEN.test(t) ? t : null;
}
function safeUrl(v: string | undefined | null): string | null {
  if (!v) return null;
  const t = v.trim();
  return SAFE_URL.test(t) ? t : null;
}
function safeRel(v: string | undefined | null): string | null {
  if (!v) return null;
  const t = v.trim();
  if (t.includes('..')) return null;
  return SAFE_RELPATH.test(t) ? t : null;
}

// Free text inside a double-quoted shell string: nothing left that the shell would expand or that ends it.
function shellText(s: string): string {
  return s.replace(/"/g, "'").replace(/[$`\\]/g, '');
}

function sysInstallCmd(manager: string, pkg: string): string | null {
  switch (manager) {
    case 'brew': return `brew install ${pkg}`;
    case 'apt': return `sudo apt-get install -y ${pkg}`;
    case 'choco': return `choco install -y ${pkg}`;
    case 'winget': return `winget install -e --id ${pkg}`;
    default: return null;
  }
}
function langInstallCmd(manager: string, pkg: string, local: boolean, version: string | null): string | null {
  // A scoped npm name starts with '@'; a later one already names a version.
  const at = version && !pkg.includes('@', 1) ? `@${version}` : '';
  switch (manager) {
    case 'npm': return `npm install ${local ? '' : '-g '}${pkg}${at}`;
    case 'pip':
    case 'pip3': return `pip3 install ${local ? '--target . ' : ''}${version && !/[=~@]/.test(pkg) ? `${pkg}==${version}` : pkg}`;
    case 'gem': return `gem install ${pkg}${version ? ` -v ${version}` : ''}`;
    // Cargo takes a version of one or two numbers only with an operator.
    case 'cargo': return `cargo install ${pkg}${/^\d+(\.\d+)?$/.test(version ?? '') ? at.replace('@', '@~') : at}`;
    case 'go': return `go install ${pkg}${pkg.includes('@') ? '' : `@${/^\d+(\.|$)/.test(version ?? '') ? 'v' : ''}${version ?? 'latest'}`}`;
    default: return null;
  }
}

// A step that cannot be run safely is said and fails the run, never dropped.
const skipped = (what: string): string => `echo "  ! SKIPPED, do this by hand: ${shellText(what)}"; FAILED=1`;

/** One block of commands per technique that declares anything. */
function techniqueBlocks(): string[] {
  const techs = getDb()
    .prepare('SELECT name, directory_path FROM techniques WHERE directory_path IS NOT NULL ORDER BY name')
    .all() as Array<{ name: string; directory_path: string | null }>;

  const blocks: string[] = [];

  for (const t of techs) {
    if (!t.directory_path) continue;
    // The technique dir resolves under $HOME on the NEW machine.
    const techBase = `"$HOME/.dojo/techniques/${path.basename(t.directory_path)}"`;
    const dir = expandTilde(t.directory_path);
    // Something odd in one technique's file costs that technique only.
    try {
      const manifest = readDependencyManifest(dir, true);

      const lines: string[] = [];

      for (const p of manifest.system_packages) {
        const pkg = safeToken(p.package);
        if (!pkg) { lines.push(skipped(`unsafe system package name ${JSON.stringify(p.package)}`)); continue; }
        const cmd = sysInstallCmd(p.manager, pkg);
        if (!cmd) { lines.push(`echo "  MANUAL: install system package ${pkg} with ${shellText(p.manager)}"`); continue; }
        lines.push(`run ${cmd}`);
      }
      for (const p of manifest.language_packages) {
        const pkg = safeToken(p.package);
        if (!pkg) { lines.push(skipped(`unsafe package name ${JSON.stringify(p.package)}`)); continue; }
        const installIn = safeRel(p.install_in);
        // A folder asked for and unusable must not turn into a global install.
        if (p.install_in && !installIn) { lines.push(skipped(`install ${pkg} in the folder ${JSON.stringify(p.install_in)}, whose name cannot be used in a command`)); continue; }
        // npm reads ranges and tags itself; the other tools get a plain version or the newest.
        const declared = String(p.version ?? '').trim().replace(/^==?\s*/, '');
        // A package that is an address or a folder names its own source; only a Go package is always written as a path.
        const ownSource = p.manager !== 'go' && /:|^[^@]*\//.test(pkg);
        const wanted = ownSource || /^latest$/i.test(declared) ? '' : declared;
        const version = p.manager === 'npm' ? safeToken(wanted) : PLAIN_VERSION.exec(wanted)?.[1] ?? null;
        if (wanted && !version) lines.push(`# version not usable in a command, taking the newest: ${JSON.stringify(p.version)}`);
        const cmd = langInstallCmd(p.manager, pkg, !!installIn, version);
        if (!cmd) { lines.push(`echo "  MANUAL: install ${shellText(p.manager)} package ${pkg}"`); continue; }
        if (installIn) {
          lines.push(`( cd ${techBase}/${installIn} 2>/dev/null || { echo "  ! dir missing: ${installIn}"; exit 1; }; run ${cmd}; exit $FAILED ) || FAILED=1`);
        } else {
          lines.push(`run ${cmd}`);
        }
      }
      for (const r of manifest.repos) {
        const url = safeUrl(r.url);
        if (!url) { lines.push(skipped(`unsafe repo url ${JSON.stringify(r.url)}`)); continue; }
        const into = r.install_to ? safeRel(r.install_to) : path.basename(url).replace(/\.git$/, '');
        if (!into) { lines.push(skipped(`clone ${url} into the folder ${JSON.stringify(r.install_to)}, whose name cannot be used in a command`)); continue; }
        const ref = safeToken(r.ref);
        const dest = `${techBase}/${into}`;
        const clone = ref ? `git clone --branch ${ref} ${url} ${dest}` : `git clone ${url} ${dest}`;
        lines.push(`[ -d ${dest} ] || run ${clone}`);
      }
      for (const a of manifest.models_or_assets) {
        const url = safeUrl(a.url);
        const dest = safeRel(a.destination);
        if (!url || !dest) { lines.push(skipped(`unsafe download address or destination ${JSON.stringify(a.url)}`)); continue; }
        const target = `${techBase}/${dest}`;
        const digest = String(a.sha256 ?? '').trim().toLowerCase();
        const sha = /^[0-9a-f]{64}$/.test(digest) ? ` ${digest}` : '';
        lines.push(`whole ${target}${sha} || run fetch ${url} ${target}${sha}`);
      }
      for (const step of manifest.manual_steps) {
        lines.push(`echo "  MANUAL: ${shellText(step)}"`);
      }

      if (lines.length) blocks.push(`note "${shellText(t.name)}"\n${lines.join('\n')}`);
    } catch (err) {
      blocks.push(skipped(`the installs of the technique ${t.name}: ${String(err)}`));
    }
  }

  return blocks;
}

export function usesOllama(): boolean {
  return !!getDb().prepare("SELECT 1 FROM providers WHERE type = 'ollama' LIMIT 1").get();
}

// Each core tool is guarded by `command -v`. Ollama MODEL downloads are left out (runPostMigrationChecks starts
// them once Ollama is on PATH). Output streams through the run-dependency-setup route.
export function buildCombinedInstaller(): string {
  let needOllama = false;
  let needCloudflared = false;
  try {
    needOllama = usesOllama();
    // cloudflared: a tunnel was enabled on the source machine.
    const tunnelRow = getDb()
      .prepare("SELECT value FROM config WHERE key = 'tunnel_enabled'")
      .get() as { value: string } | undefined;
    needCloudflared = tunnelRow?.value === 'true';
  } catch { /* fresh/partial db: install nothing extra */ }

  const pre: string[] = [];
  if (needOllama || needCloudflared) {
    pre.push('note "Core tools"');
    pre.push('if ! command -v brew >/dev/null 2>&1; then');
    pre.push('  echo "  ! Homebrew not found: install it from https://brew.sh, then re-run."; FAILED=1');
    pre.push('fi');
    if (needOllama) {
      pre.push('command -v ollama >/dev/null 2>&1 || run brew install ollama');
    }
    if (needCloudflared) {
      pre.push('command -v cloudflared >/dev/null 2>&1 || run brew install cloudflared');
    }
  }

  const header = [
    '#!/usr/bin/env bash',
    '# DOJO combined dependency installer (core tools + technique deps).',
    'set -u',
    'FAILED=0',
    'note() { printf "\\n=== %s ===\\n" "$1"; }',
    'run()  { echo "+ $*"; eval "$@" || { echo "  ! FAILED: $*"; FAILED=1; }; }',
    // A download takes the file's own name only when whole: it arrived, and matches its sha256 where one is declared.
    'whole() { [ -f "$1" ] && { [ -z "${2:-}" ] || [ "$(shasum -a 256 < "$1" | cut -c1-64)" = "$2" ]; }; }',
    'fetch() { curl -fL --create-dirs "$1" -o "$2.part" && whole "$2.part" "${3:-}" && mv "$2.part" "$2"; }',
    '',
    'echo "Setting up your migrated Dojo..."',
    '',
  ].join('\n');

  const footer = [
    '',
    'if [ "$FAILED" = "1" ]; then',
    '  echo ""; echo "Some steps failed (see ! lines above). Install those manually, then re-run."',
    '  exit 1',
    'else',
    '  echo ""; echo "All setup steps completed."',
    'fi',
    '',
  ].join('\n');

  // A techniques table that cannot be read costs the technique steps, never the core tools.
  try { pre.push(...techniqueBlocks()); } catch (err) { pre.push(skipped(`the technique installs: ${String(err)}`)); }

  return `${header}\n${pre.join('\n')}\n${footer}`;
}
