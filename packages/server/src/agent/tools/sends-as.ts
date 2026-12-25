// The one answer to "what does this call send to people from its account", for both families.
import { ownerMailboxes, type MailboxProvider } from '../../services/owner-mailboxes.js';

/** A create with guests emails them an invitation unless the agent passed notify_guests: false. */
export const invitesGuests = (args: Record<string, unknown>): boolean =>
  Array.isArray(args.attendees) && args.attendees.length > 0 && args.notify_guests !== false;

/** Graph has no notify switch, so a create with guests always emails them. */
export const hasAttendees = (args: Record<string, unknown>): boolean =>
  Array.isArray(args.attendees) && args.attendees.length > 0;

/** What a call sends to people from its account, or null when it sends nothing. */
export function sendsAs(canonicalName: string, args: Record<string, unknown>): string | null {
  if (canonicalName === 'gmail_send' || canonicalName === 'gmail_reply' || canonicalName === 'gmail_forward') return 'email';
  if (canonicalName === 'outlook_send' || canonicalName === 'outlook_reply' || canonicalName === 'outlook_forward') return 'email';
  if (canonicalName === 'calendar_respond_invite' || canonicalName === 'calendar_respond_invite_ms') return 'meeting reply';
  if (canonicalName === 'calendar_create' && invitesGuests(args)) return 'invitation to the guests';
  if (canonicalName === 'calendar_create_ms' && hasAttendees(args)) return 'invitation to the guests';
  if (canonicalName === 'onedrive_share' && typeof args.email === 'string' && args.email) return 'file invitation';
  if (canonicalName === 'teams_send_message' || canonicalName === 'teams_send_channel_message') return 'Teams post';
  return null;
}

/** What a create on the agent's own calendar adds to its answer when the owner, who has a calendar account of
 *  their own, is no guest of the event and so does not see it. */
export function ownCalendarNote(provider: MailboxProvider, creator: string | null, guests: unknown): string {
  const theirs = ownerMailboxes();
  const there = [creator, ...(Array.isArray(guests) ? guests : [])].map((a) => String(a).trim().toLowerCase());
  if (theirs.length === 0 || theirs.some((m) => there.includes(m.address))) return '';
  const mailbox = theirs.find((m) => m.provider === provider) ?? theirs[0];
  const userTool = mailbox.provider === 'google' ? 'user_calendar_create' : 'user_calendar_create_ms';
  return `\nThis is on the agent's own calendar, not the owner's. If it is the owner's appointment, create it with ${userTool}.`;
}
