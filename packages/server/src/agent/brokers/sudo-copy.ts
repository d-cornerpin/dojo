// The administrator-rights copy: a LEAF, so sudo-policy.ts and process-run.ts can both read it.

/** Refusal for a privilege token the grammar cannot place: fail closed by construction. */
export const SUDO_UNPLACEABLE_REASON =
  'Global deny: this line contains `sudo` (or `doas`) somewhere the permission broker cannot place: '
  + 'inside a substitution, a nested quote or a construct it does not parse. A line whose structure '
  + 'cannot be read is not run as root. Write the privileged command as its own plain line so the '
  + 'floor and your grants can both see it.';

/** The role wall: only the primary ever gets sudo; no setting reaches it, so it speaks as the floor. */
export const SUDO_NOT_PRIMARY_REASON =
  'Global deny: sudo is reserved to the primary agent and no permission setting changes that. This '
  + 'is a role boundary, not a grant you can be given. If the work genuinely needs administrator '
  + 'rights, hand it to the primary agent (send_to_agent) and let it decide.';

/** sudo's own words when it wanted a password and had none (sudo 1.8 and 1.9). */
export const SUDO_WANTS_PASSWORD = /sudo: a password is required|a terminal is required to read the password/;

/** Scoped to the USER, not a command list: with a half-list, sudo still wants the password for every command left off it. */
export function sudoersDropInLine(username: string): string {
  return `${username} ALL=(ALL) NOPASSWD: ALL`;
}

/** Said after a sudo line failed for want of a password. The Dojo never writes /etc/sudoers.d: the line is stated, never run. */
export function sudoPasswordPromptMessage(username: string): string {
  return 'sudo on this Mac wants a password. If the owner saved his Mac password in Saved logins (name `mac`, field `password`), '
    + `run it again with the shell tool (the line has a pipe) as: printf '%s\\n' "{{cred:mac.password}}" | sudo -S <the command>. The Dojo types the password in `
    + 'for you and you never see it. If nothing is saved, ask him to save it there once, or to let sudo run without a password '
    + `with this line in /etc/sudoers.d/dojo (mode 0440): \`${sudoersDropInLine(username)}\`. The Dojo never writes that file.`;
}
