// One set of Full Disk Access words for every surface. They name the exact Node that runs the server.

export const FULL_DISK_ACCESS_PANE =
  'System Settings > Privacy & Security > Full Disk Access';

/** With no execPath it says so rather than guessing: a wrong path would grant a program that does not read. */
export function fullDiskAccessInstructions(execPath?: string | null): string {
  const path = execPath?.trim()
    ? `this path: ${execPath}.`
    : "the Dojo's Node path. The Dojo reports its exact path on this screen once it is running.";
  return (
    `Open ${FULL_DISK_ACCESS_PANE}, click "+", press Cmd+Shift+G and paste ${path} ` +
    'Grant that exact file, not Terminal and not another "node". Then restart the Dojo.'
  );
}

export function fullDiskAccessWhy(): string {
  return 'It needs Full Disk Access to read your Messages, granted to the Node that runs the Dojo, not Terminal.';
}

export const FULL_DISK_ACCESS_VERIFY =
  'A green check means the Dojo really read your Messages. A new grant counts only after a restart.';
