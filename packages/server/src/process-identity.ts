// Process identity (pid and start time) so a reused pid is never signalled (toolbox-ledger.ts). The command line
// is no part of it: a shell whose last command replaces it keeps its pid and start time under another command.
// One fixed program (`ps`), argv form, no shell; the only input is an integer process id.
import { execFile, execFileSync } from 'node:child_process';

/** Start time of a live pid; null when it is not running. */
export function identityOfPid(pid: number): string | null {
  try {
    const out = execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 2_000 }).trim();
    return out === '' ? null : out;
  } catch { return null; }
}

function parseMembers(out: string, pgid: number): string[] {
  const members: string[] = [];
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (m && Number(m[2]) === pgid) members.push(`${m[1]} ${m[3]}`);
  }
  return members;
}

const MEMBER_COLUMNS = ['-A', '-o', 'pid=,pgid=,lstart='];

/** Each live member of a process group as "pid lstart" (e.g. "5151 Mon Oct 26 06:00:00 2026"). */
export function membersOfGroup(pgid: number): string[] {
  try {
    return parseMembers(execFileSync('/bin/ps', MEMBER_COLUMNS, { encoding: 'utf8', timeout: 5_000 }), pgid);
  } catch { return []; }
}

/** Same as `membersOfGroup`, without holding the event loop while `ps` runs. */
export function membersOfGroupAsync(pgid: number): Promise<string[]> {
  return new Promise((resolve) => {
    try {
      execFile('/bin/ps', MEMBER_COLUMNS, { encoding: 'utf8', timeout: 5_000 }, (err, out) => resolve(err ? [] : parseMembers(out, pgid)));
    } catch { resolve([]); }
  });
}
