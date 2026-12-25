// The one version order, and it imports nothing: the boot sentinel (`settlePendingInstall` in
// install-tree.ts) needs it, and it runs from an unpacked release, where there is no node_modules.

// Parse "X.Y.Z" or "X.Y.Z-preflight.N"; `pre` is null for a stable release, else the ordinal.
function parseVersion(v: string): { base: number[]; pre: number | null } {
  const s = v.replace(/^v/, '');
  const dash = s.indexOf('-');
  const basePart = dash === -1 ? s : s.slice(0, dash);
  const preTag = dash === -1 ? '' : s.slice(dash + 1);
  // Non-numeric segments clamp to 0: NaN would scramble the preflight sort and slip past applyUpdate's
  // downgrade guard (`NaN <= 0` is false).
  const base = basePart.split('.').map(seg => {
    const n = Number(seg);
    return Number.isFinite(n) ? n : 0;
  });
  let pre: number | null = null;
  if (preTag) {
    const m = preTag.match(/(\d+)\s*$/);
    pre = m ? Number(m[1]) : 0;
  }
  return { base, pre };
}

// Semver precedence: a stable release outranks any pre-release of the same base (3.1.6 > 3.1.6-preflight.5),
// pre-releases compare by ordinal, and a higher base always wins.
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    const diff = (pa.base[i] ?? 0) - (pb.base[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (pa.pre === null && pb.pre === null) return 0;
  if (pa.pre === null) return 1;  // a stable, b pre-release
  if (pb.pre === null) return -1; // a pre-release, b stable
  return pa.pre - pb.pre;
}

/** What a Dojo older than 3.1.17 is told, by the installer and by the start: 4.0 has no steps for its data. */
export const TAKE_35_FIRST = 'Update to the latest 3.5 release first, then update again.';
