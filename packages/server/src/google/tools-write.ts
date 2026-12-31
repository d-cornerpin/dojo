// ════════════════════════════════════════
// Google Workspace WRITE Tools, Native REST API
// ════════════════════════════════════════

import { formatForPlainTextChannel } from '@dojo/shared';
import { inOutboundScope, noteReplyTarget, outsideOutbound, recordAtDoor } from '../agent/v2/outbound.js';
import type { ToolDefinition } from '../agent/tools/types.js';
import { googleRead, googleWrite } from './client.js';
import { collectAttachmentParts, gmailHeader, type GmailMessagePart } from './gmail-attachments.js';
import { firstTabRange, NO_FIRST_TAB } from './sheets-first-tab.js';
import { extractGmailBodyText } from './gmail-body.js';
import { executeGmailLabel } from './gmail-label.js';
import { BATCH_MODIFY_IDS } from './gmail-limits.js';
import { writeToolReceipt } from '../receipts/store.js';
import { platformSendHeaderLines } from '../services/platform-sends.js';
import { safeAttachmentName, saveReceivedAttachment } from '../services/safe-attachment-name.js';
import {
  type LocalAttachment,
  readLocalAttachments,
  partitionForGmail,
  formatSize,
  currentMonthFolderName,
  ATTACHMENTS_ROOT_FOLDER,
} from '../services/email-attachments.js';
import type { AccountSlot } from './auth.js';
import { CALENDAR_NOTHING_TO_CHANGE } from '../agent/tools/nothing-to-change.js';
import { GMAIL_BASE } from './gmail-search.js';
import { eventTimesNote } from '../services/format-time.js';
import { invitesGuests, ownCalendarNote, sendsAs } from '../agent/tools/sends-as.js';

const CALENDAR_BASE = 'https://www.googleapis.com/calendar/v3';
const DRIVE_BASE = 'https://www.googleapis.com/drive/v3';
const DOCS_BASE = 'https://docs.googleapis.com/v1/documents';
const SHEETS_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';
const UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';

// ── Tool Definitions ──

export const googleWriteToolDefinitions: ToolDefinition[] = [
  {
    name: 'gmail_send',
    description: 'Send an email from the connected Google account. Supports attachments, pass an array of absolute local file paths. Files totalling up to 25MB go inline; anything over auto-uploads to your Google Drive (folder "DOJO Email Attachments/<YYYY-MM>") and the recipient gets a shareable link appended to the body.',
    effects: [{ kind: 'send', from: 'args.to' }, { kind: 'fs_read', from: 'args.attachments[]', leaves: true }],
    input_schema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient email address (or comma-separated list)' },
        subject: { type: 'string', description: 'Email subject line' },
        body: { type: 'string', description: 'Email body text' },
        cc: { type: 'string', description: 'CC recipients (comma-separated)' },
        bcc: { type: 'string', description: 'BCC recipients (comma-separated)' },
        attachments: { type: 'array', items: { type: 'string' }, description: 'Optional array of absolute local file paths to attach (e.g., ["/Users/me/.dojo/uploads/<agent-id>/report.pdf"]). Combined cap of 25MB inline; larger spill to Drive automatically.' },
      },
      required: ['to', 'subject', 'body'],
    },
  },
  {
    name: 'gmail_reply',
    description: 'Reply to an existing email thread. When the mail that started this turn came to your own mailbox from a known contact, new or a reply, do not call this for it: your written reply is sent on its thread. Call it for any other mail or thread, or for attachments or reply_all. Supports attachments, same rules as gmail_send (25MB inline cap, overflow to Drive link).',
    effects: [
      { kind: 'send', from: 'derived:the Reply-To or sender of args.message_id, or its recipients when the mailbox sent it' },
      { kind: 'fs_read', from: 'args.attachments[]', leaves: true },
    ],
    input_schema: {
      type: 'object',
      properties: {
        message_id: { type: 'string', description: 'Message ID to reply to' },
        body: { type: 'string', description: 'Reply body text' },
        reply_all: { type: 'boolean', description: 'Reply to all recipients (default: false)' },
        attachments: { type: 'array', items: { type: 'string' }, description: 'Optional array of absolute local file paths to attach. Combined cap of 25MB inline; larger spill to Drive automatically.' },
      },
      required: ['message_id', 'body'],
    },
  },
  {
    name: 'gmail_forward',
    description: 'Forward an email to new recipients. The original message\'s attachments are preserved automatically. You can also add NEW attachments via the `attachments` parameter; same 25MB inline cap applies to the combined total (original + new), with Drive spillover for any overflow.',
    effects: [{ kind: 'send', from: 'args.to' }, { kind: 'fs_read', from: 'args.attachments[]', leaves: true }],
    input_schema: {
      type: 'object',
      properties: {
        message_id: { type: 'string', description: 'Message ID to forward' },
        to: { type: 'string', description: 'Forward to this email address' },
        body: { type: 'string', description: 'Additional text to include' },
        attachments: { type: 'array', items: { type: 'string' }, description: 'Optional array of absolute local file paths to attach ALONGSIDE the original message\'s attachments. Combined cap of 25MB inline; larger spill to Drive automatically.' },
      },
      required: ['message_id', 'to'],
    },
  },
  {
    // A DRAFT IS NOT A SEND: this tool reaches nobody. It writes into the account's own
    // Drafts folder, so it passes the integration WRITE grant and consults no channel grant
    // (`agent/access/channels.ts` answers `null` for any name outside `SEND_TO_PEOPLE`). An agent with a
    // full account grant and "Can talk to people" off can draft all day and send nothing.
    name: 'gmail_draft',
    description: 'Create a DRAFT email in the connected Google account\'s Drafts folder. This sends nothing: the draft sits in Drafts until a person opens it and presses Send themselves. Use it to prepare a message for the user to review and send, and whenever you want a mail written but the decision to send it left with them. For a NEW message pass `to` and `subject`. To draft a REPLY on an existing thread pass `reply_to_message_id` instead: the recipient, the "Re:" subject and the threading are taken from that message, so the draft opens inside the conversation. Supports attachments on the same rules as gmail_send (25MB inline cap, overflow auto-uploads to Drive and appends a link).',
    effects: [{ kind: 'fs_read', from: 'args.attachments[]', leaves: true }],
    input_schema: {
      type: 'object',
      properties: {
        body: { type: 'string', description: 'Draft body text' },
        to: { type: 'string', description: 'Recipient email address (or comma-separated list). Required for a NEW draft; taken from the original message when replying.' },
        subject: { type: 'string', description: 'Subject line. Required for a NEW draft; taken from the original message (as "Re: ...") when replying.' },
        reply_to_message_id: { type: 'string', description: 'Draft a reply on this message\'s thread instead of starting a new one. The draft is threaded and pre-addressed from that message.' },
        reply_all: { type: 'boolean', description: 'When replying, address every recipient of the original, not just its sender (default: false)' },
        cc: { type: 'string', description: 'CC recipients (comma-separated)' },
        bcc: { type: 'string', description: 'BCC recipients (comma-separated)' },
        attachments: { type: 'array', items: { type: 'string' }, description: 'Optional array of absolute local file paths to attach. Combined cap of 25MB inline; larger spill to Drive automatically.' },
      },
      required: ['body'],
    },
  },
  {
    name: 'gmail_read_attachment',
    description:
      'Download an attachment from a Gmail message to local disk. Use gmail_list_attachments (or gmail_read, which lists them) to find the attachment_id first. Saves to ~/.dojo/uploads/<your-agent-id>/ by default; override with save_path. Returns the absolute path so you can pass it to file_read, show_to_user, etc.',
    effects: [
      { kind: 'fs_write', from: 'args.save_path', aside: true },
      { kind: 'fs_write', from: 'derived:the calling agent uploads directory', aside: true, scope: { at: 'tree', template: '~/.dojo/uploads/<agentId>' } },
    ],
    nonEffects: {
      filename: 'a bare NAME reduced to one path component; without save_path the file lands in the agent uploads directory the effect above declares',
    },
    input_schema: {
      type: 'object',
      properties: {
        message_id: { type: 'string', description: 'Gmail message ID' },
        attachment_id: { type: 'string', description: 'Attachment ID (from gmail_list_attachments or gmail_read)' },
        filename: { type: 'string', description: 'Filename to save as (defaults to "attachment-<id>.bin" if you don\'t know the original name)' },
        save_path: { type: 'string', description: 'Absolute path to save the file (defaults to ~/.dojo/uploads/<agent-id>/<filename>)' },
      },
      required: ['message_id', 'attachment_id'],
    },
    concurrency: 'serial',
    maxResultTokens: 500,
  },
  {
    name: 'gmail_label',
    description: 'Add or remove labels on an email. Archiving (removing INBOX) acts on the WHOLE conversation by default, because Gmail keeps a conversation in the inbox while any message in it is there. This holds for message_ids too: each message named is archived with its whole conversation. Pass this_message_only=true to archive only the messages themselves. Any other label change is made to each message on its own. Pass thread_id instead of message_id to act on a conversation directly. To change many at once, pass message_ids (any number) and/or thread_ids (whole conversations) in ONE call instead of one call per item. To change every message of a search, pass query instead of ids: the first call tells how many it matches and changes nothing, the same call with that number as count changes them all, every page. A call with no add_labels and no remove_labels changes nothing and is refused. Call gmail_list_labels first if you do not know what custom labels exist on the account.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        message_id: { type: 'string', description: 'Message ID' },
        message_ids: { type: 'array', items: { type: 'string' }, description: 'Several message IDs in one call. Archiving takes each one\'s whole conversation unless this_message_only=true; any other change is made to each message on its own.' },
        thread_id: { type: 'string', description: 'Conversation (thread) ID, instead of message_id' },
        thread_ids: { type: 'array', items: { type: 'string' }, description: 'Several conversation (thread) IDs in one call' },
        query: { type: 'string', description: 'A Gmail search, instead of ids: every message it matches' },
        count: { type: 'number', description: 'With query: the number of messages the first call told' },
        this_message_only: { type: 'boolean', description: 'Archive only the message or messages named, not their conversations' },
        add_labels: { type: 'array', items: { type: 'string' }, description: "Labels to add (e.g., 'IMPORTANT', 'STARRED', or a custom label name from gmail_list_labels)" },
        remove_labels: { type: 'array', items: { type: 'string' }, description: "Labels to remove (e.g., 'INBOX' to archive)" },
      },
      required: [],
    },
    scale: { batch: { arg: 'message_ids', max: BATCH_MODIFY_IDS }, note: 'one call labels up to {max} messages (message_ids), or several conversations (thread_ids), or a whole search of any size (query)' },
  },
  {
    name: 'gmail_create_label',
    description: 'Create a new Gmail label (the agent-equivalent of "make a new folder"). Returns the label\'s ID so you can pin further work to it. Use sparingly; check gmail_list_labels first to avoid duplicates.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Label name (nest with "/" for sublabels, e.g., "Projects/Foo").' },
      },
      required: ['name'],
    },
  },
  {
    name: 'gmail_delete_label',
    description: 'Delete a Gmail label. Removes the label from every email that has it (the emails themselves are NOT deleted). Permanent. Use gmail_list_labels to find the label ID first.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        label_id: { type: 'string', description: 'Label ID (from gmail_list_labels). NOT the label name.' },
      },
      required: ['label_id'],
    },
  },
  {
    name: 'calendar_create',
    description: 'Create a new calendar event. Defaults to your primary calendar; pass calendar_id to add to a shared calendar where you have write access (use calendar_list to find IDs and check accessRole). Pass the event name as `title` (preferred) - `summary` (Google API name) and `subject` (Microsoft API name) are also accepted as aliases.',
    effects: [{ kind: 'send', from: 'args.attendees[]' }],
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Event title (preferred). Aliases `summary` and `subject` also accepted.' },
        summary: { type: 'string', description: 'Alias for `title` (matches Google Calendar API field name).' },
        subject: { type: 'string', description: 'Alias for `title` (matches Microsoft Graph field name; accepted for cross-provider portability).' },
        start: { type: 'string', description: "Start datetime. Timed event: ISO 8601 WITH a UTC offset, e.g. '2026-03-25T10:00:00-07:00' (or pass an offset-less time plus `timezone`). All-day event: a date-only string, e.g. '2026-03-25'." },
        end: { type: 'string', description: "End datetime, same format as `start`. For an all-day event this is the EXCLUSIVE end date; for a single-day all-day event omit it or set it equal to `start`." },
        timezone: { type: 'string', description: "Optional IANA timezone (e.g. 'America/Los_Angeles') applied to offset-less `start`/`end` values. Defaults to the host timezone. Ignored for all-day (date-only) events." },
        description: { type: 'string', description: 'Event description' },
        attendees: { type: 'array', items: { type: 'string' }, description: 'Attendee email addresses' },
        notify_guests: { type: 'boolean', description: 'Email each guest an invitation from this account (default true). Pass false to add the guests without telling them.' },
        location: { type: 'string', description: 'Event location' },
        calendar_id: { type: 'string', description: 'Calendar ID. Defaults to "primary" (your own).' },
      },
      // `end` is optional on purpose: the description promises "omit it" for a
      // single-day all-day event, and the executor derives a missing end
      // (all-day: start + 1 day exclusive; timed: start + 1 hour) instead of
      // bouncing the call back for a value it can infer.
      required: ['start'],
    },
  },
  {
    name: 'calendar_update',
    description: 'Update an existing calendar event. Pass calendar_id if the event lives on a shared calendar. Pass the new event name as `title` (preferred); `summary` and `subject` are accepted aliases.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        event_id: { type: 'string', description: 'Calendar event ID' },
        title: { type: 'string', description: 'New event title (preferred). Aliases `summary` and `subject` also accepted.' },
        summary: { type: 'string', description: 'Alias for `title`.' },
        subject: { type: 'string', description: 'Alias for `title`.' },
        start: { type: 'string', description: "New start datetime. Timed: ISO 8601 with a UTC offset (or offset-less plus `timezone`). All-day: a date-only string, e.g. '2026-03-25'. Only what you pass changes, so to move an all-day or several-day event pass both `start` and `end`." },
        end: { type: 'string', description: "New end datetime, same format as `start`. All-day end date is EXCLUSIVE." },
        timezone: { type: 'string', description: "Optional IANA timezone applied to offset-less `start`/`end` values. Defaults to the host timezone." },
        description: { type: 'string', description: 'New event description' },
        calendar_id: { type: 'string', description: 'Calendar ID. Defaults to "primary".' },
      },
      required: ['event_id'],
    },
  },
  {
    name: 'calendar_delete',
    description: 'Delete a calendar event. Pass calendar_id if the event lives on a shared calendar.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        event_id: { type: 'string', description: 'Calendar event ID to delete' },
        calendar_id: { type: 'string', description: 'Calendar ID. Defaults to "primary".' },
      },
      required: ['event_id'],
    },
  },
  {
    name: 'calendar_respond_invite',
    description: 'Accept, decline, or tentatively accept a Google Calendar meeting invite (RSVP to an event you were invited to). For accepting access to someone else\'s SHARED CALENDAR, use calendar_subscribe instead.',
    effects: [{ kind: 'send', from: 'derived:the organizer of args.event_id' }],
    input_schema: {
      type: 'object',
      properties: {
        event_id: { type: 'string', description: 'Calendar event ID (from calendar_agenda or calendar_search)' },
        response: { type: 'string', enum: ['accepted', 'declined', 'tentative'], description: 'Your response to the invite' },
        attendee_email: { type: 'string', description: 'The email address you are RSVPing as. Required so we can find your row in the attendees array.' },
        comment: { type: 'string', description: 'Optional comment to set on your response (Google adds this to your attendee record).' },
        calendar_id: { type: 'string', description: 'Calendar ID where the event lives. Defaults to "primary".' },
      },
      required: ['event_id', 'response', 'attendee_email'],
    },
  },
  {
    name: 'calendar_subscribe',
    description: "Subscribe to a Google calendar that's been shared with you (adds it to your calendar list so calendar_list shows it and read/write tools can target it). The owner must have already shared the calendar with this account; this tool just accepts/registers that share. To find the calendar_id, look in the share-invitation email, it's typically the owner's email address or a specific calendar ID. For RSVPing to meeting invites use calendar_respond_invite instead.",
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        calendar_id: { type: 'string', description: "ID of the calendar to subscribe to (often the owner's email address, e.g., 'someone@example.com', or a calendar ID like 'group.calendar.google.com')" },
      },
      required: ['calendar_id'],
    },
  },
  {
    name: 'calendar_unsubscribe',
    description: 'Remove a calendar from your calendar list (you stop seeing/syncing it). Does NOT delete the calendar, only removes the subscription. Re-subscribe later with calendar_subscribe.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        calendar_id: { type: 'string', description: 'Calendar ID to unsubscribe from (from calendar_list).' },
      },
      required: ['calendar_id'],
    },
  },
  {
    name: 'drive_upload',
    description: 'Upload a file from the local machine to Google Drive. If this file is a deliverable meant for the user/owner, prefer user_drive_upload so it lands directly in their Drive where they can see it.',
    effects: [{ kind: 'fs_read', from: 'args.file_path', leaves: true }],
    input_schema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Local file path to upload' },
        name: { type: 'string', description: 'Name for the file in Drive (defaults to local filename)' },
        folder_id: { type: 'string', description: 'Upload to a specific Drive folder' },
      },
      required: ['file_path'],
    },
  },
  {
    name: 'drive_create_folder',
    description: 'Create a folder in Google Drive (get-or-create: if a folder with the same name already exists under the same parent, that existing folder is returned instead of making a duplicate). Returns the folder ID and its shareable URL.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Folder name.' },
        parent_id: { type: 'string', description: 'Optional parent folder ID. Omit to create in the Drive root.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'drive_share',
    description: 'Share a Google Drive file or folder.\n\nFor "anyone with the link" sharing: pass audience: "anyone", DO NOT pass "anyone" as the email value, that will fail. Email-share is only used when audience is "user" (the default).\n\nExamples:\n  • Share with a specific person:  { file_id, email: "someone@example.com", role: "reader" }\n  • Share via link (no email):     { file_id, audience: "anyone", role: "reader" }',
    effects: [{ kind: 'send', from: 'args.email' }],
    input_schema: {
      type: 'object',
      properties: {
        file_id: { type: 'string', description: 'File or folder ID to share' },
        audience: {
          type: 'string',
          enum: ['user', 'anyone'],
          description: '"user" (default) shares with a specific email, `email` is required. "anyone" turns on link-share, anyone with the URL can access at the given role, no email needed. Aliases accepted: "public", "link", "everyone" all map to "anyone".',
        },
        email: { type: 'string', description: 'Email address to share with. Required when audience is "user" (the default). Ignored for "anyone". Do NOT pass "anyone"/"public"/"everyone" here, use the `audience` parameter instead.' },
        role: { type: 'string', description: "Permission level: 'reader' (default), 'writer', or 'commenter'." },
        discoverable: { type: 'boolean', description: 'Only relevant when audience is "anyone". When true, the file appears in Google Drive search results for anyone (broad public). Default false, the file is link-share only and not discoverable via search.' },
      },
      required: ['file_id'],
    },
  },
  {
    name: 'drive_delete',
    description: 'Delete a Google Drive file (or folder). Works for any Drive file: docs, sheets, slides, forms, uploads. Defaults to TRASH (recoverable for 30 days from the Drive trash UI). Pass permanent: true to skip trash and delete immediately, irreversible.\n\nNote: Forms are stored as Drive files. To delete a form, pass its form_id as file_id here. The Forms API itself has no delete endpoint.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        file_id: { type: 'string', description: 'File or folder ID to delete (for forms, this is the form_id)' },
        permanent: { type: 'boolean', description: 'true = permanently delete (no recovery). false (default) = move to Drive trash (user can restore for 30 days).' },
      },
      required: ['file_id'],
    },
  },
  {
    name: 'drive_rename',
    description: 'Rename a Google Drive file or folder. Pass file_id and new_name. Cosmetic - does not change the file ID or path. Use drive_move to relocate.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        file_id: { type: 'string', description: 'File or folder ID to rename.' },
        new_name: { type: 'string', description: 'New file/folder name.' },
      },
      required: ['file_id', 'new_name'],
    },
  },
  {
    name: 'drive_move',
    description: 'Move a Google Drive file or folder to a different parent folder. Pass file_id plus new_parent_id (the destination folder ID). Optionally pass old_parent_id to remove from a specific folder (if not provided, Drive removes from all current parents - simpler in 99% of cases).',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        file_id: { type: 'string', description: 'File or folder ID to move.' },
        new_parent_id: { type: 'string', description: 'Destination folder ID. Use drive_list with a query to find folder IDs.' },
        old_parent_id: { type: 'string', description: 'Optional source folder to remove the file from. Omit to remove from all current parents (most common case).' },
      },
      required: ['file_id', 'new_parent_id'],
    },
  },
  {
    name: 'docs_create',
    description: 'Create a new Google Doc with optional initial content. If the doc is a deliverable meant for the user/owner, prefer user_docs_create so it lands directly in their Drive where they can see it.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Document title' },
        content: { type: 'string', description: 'Initial text content for the document' },
      },
      required: ['title'],
    },
  },
  {
    name: 'docs_find_replace',
    description: 'Find and replace text in a Google Doc, globally. All occurrences of `find` are replaced with `replace`. Optional match_case (default false = case-insensitive). Returns the number of replacements made.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        document_id: { type: 'string', description: 'Google Doc ID.' },
        find: { type: 'string', description: 'Exact text to search for.' },
        replace: { type: 'string', description: 'Text to substitute. Can be empty to delete the matched text.' },
        match_case: { type: 'boolean', description: 'If true, match is case-sensitive. Default false.' },
      },
      required: ['document_id', 'find', 'replace'],
    },
  },
  {
    name: 'docs_insert_text',
    description: 'Insert text into a Google Doc at a specific character index. Index 1 is the very start of the body. To append, use docs_edit (simpler) or pass a high index. Get current document length by reading the doc first.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        document_id: { type: 'string', description: 'Google Doc ID.' },
        text: { type: 'string', description: 'Text to insert.' },
        index: { type: 'number', description: 'Character index for insertion. Body starts at index 1.' },
      },
      required: ['document_id', 'text', 'index'],
    },
  },
  {
    name: 'docs_delete_range',
    description: 'Delete a range of content from a Google Doc by character indices. The body starts at index 1. Inclusive of start, exclusive of end (matches Google Docs convention).',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        document_id: { type: 'string', description: 'Google Doc ID.' },
        start_index: { type: 'number', description: 'Inclusive start index.' },
        end_index: { type: 'number', description: 'Exclusive end index.' },
      },
      required: ['document_id', 'start_index', 'end_index'],
    },
  },
  {
    name: 'docs_edit',
    description: 'Append text to an existing Google Doc.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        document_id: { type: 'string', description: 'Google Doc ID' },
        content: { type: 'string', description: 'Text to append to the document' },
      },
      required: ['document_id', 'content'],
    },
  },
  {
    name: 'sheets_create',
    description: 'Create a new Google Sheets spreadsheet. If the sheet is a deliverable meant for the user/owner, prefer user_sheets_create so it lands directly in their Drive where they can see it.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Spreadsheet title' },
        headers: { type: 'array', items: { type: 'string' }, description: 'Column headers for the first row' },
      },
      required: ['title'],
    },
  },
  {
    name: 'sheets_add_sheet',
    description: 'Add a new sheet (tab) to an existing Google Sheets spreadsheet. Returns the new sheet ID, which you need for sheets_delete_sheet or sheets_format calls that target this tab.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        spreadsheet_id: { type: 'string', description: 'Spreadsheet ID.' },
        title: { type: 'string', description: 'Name of the new sheet/tab.' },
      },
      required: ['spreadsheet_id', 'title'],
    },
  },
  {
    name: 'sheets_delete_sheet',
    description: 'Delete a sheet (tab) from a Google Sheets spreadsheet. Pass the numeric sheet_id (NOT the tab name). To find sheet IDs, read the spreadsheet metadata via sheets_read or sheets_add_sheet (which returns IDs).',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        spreadsheet_id: { type: 'string', description: 'Spreadsheet ID.' },
        sheet_id: { type: 'number', description: 'Numeric sheet ID (the tab to delete).' },
      },
      required: ['spreadsheet_id', 'sheet_id'],
    },
  },
  {
    name: 'sheets_format',
    description: 'Apply formatting to a range of cells in Google Sheets. Supports bold/italic/underline, text color, background color (hex strings like "#FF0000"), horizontal alignment, and number format. Pass only the properties you want to change; others are left alone.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        spreadsheet_id: { type: 'string', description: 'Spreadsheet ID.' },
        range: { type: 'string', description: "Cell range in A1 notation (e.g., 'Sheet1!A1:D10')." },
        bold: { type: 'boolean', description: 'Make text bold.' },
        italic: { type: 'boolean', description: 'Make text italic.' },
        underline: { type: 'boolean', description: 'Underline text.' },
        text_color: { type: 'string', description: 'Text color as hex (e.g., "#000000"). Accepts shortcut hex like "#000".' },
        background_color: { type: 'string', description: 'Cell background color as hex.' },
        horizontal_alignment: { type: 'string', enum: ['LEFT', 'CENTER', 'RIGHT'], description: 'Horizontal text alignment.' },
        number_format: { type: 'string', enum: ['NUMBER', 'CURRENCY', 'PERCENT', 'DATE', 'TIME', 'DATETIME', 'TEXT'], description: 'Number format type. Uses sensible defaults per type.' },
      },
      required: ['spreadsheet_id', 'range'],
    },
  },
  {
    name: 'sheets_append',
    description: 'Append a row of data to a Google Sheets spreadsheet.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        spreadsheet_id: { type: 'string', description: 'Spreadsheet ID' },
        values: { type: 'string', description: 'Comma-separated values for ONE new row. A comma inside a value splits it into two cells (no quoting is possible here); to put a value that contains a comma in a single cell, use sheets_write instead.' },
        range: { type: 'string', description: "Sheet name or range (default: the first tab)" },
      },
      required: ['spreadsheet_id', 'values'],
    },
  },
  {
    name: 'sheets_write',
    description: 'Write data to specific cells in a Google Sheets spreadsheet.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        spreadsheet_id: { type: 'string', description: 'Spreadsheet ID' },
        range: { type: 'string', description: "Cell range (e.g., 'Sheet1!A1:C3')" },
        values: { type: 'array', items: { type: 'array', items: { type: 'string' } }, description: '2D array of cell values' },
      },
      required: ['spreadsheet_id', 'range', 'values'],
    },
  },
];

// ── user_* send tool variants ──
//
// Mirror of the read-side USER_SLOT_READ_TOOLS pattern. Send/reply/forward from the user slot is gated by the
// account's own send switch (`sendEmail`), see the executor for the refusal path. The toggle defaults OFF so
// connecting a personal Gmail doesn't silently grant the agent permission to send mail from it.
const USER_SLOT_SEND_TOOLS: readonly string[] = ['gmail_send', 'gmail_reply', 'gmail_forward'];
for (const canonical of USER_SLOT_SEND_TOOLS) {
  const baseDef = googleWriteToolDefinitions.find(d => d.name === canonical);
  if (!baseDef) continue;
  googleWriteToolDefinitions.push({
    ...baseDef,
    name: `user_${canonical}`,
    description: `[USER'S Google account variant of \`${canonical}\`] ${baseDef.description}\n\nSends from the user's connected Google account (Settings → Channels → User's Google Accounts). Off by default: the user must turn on "The agent may send as me" on that account's card. If the toggle is off or the slot isn't connected, the tool returns a friendly error.`,
  });
}

// ── user_* variants for ALL remaining write tools ──
//
// The send tools above carry a bespoke description (email-send toggle). Every
// OTHER write tool (calendar/drive/docs/sheets writes) gets a generic user_
// variant here. These route through the per-slot SERVICE toggle via
// isToolEnabledByService in agent/tools/surface.ts: a user_ variant is only
// exposed when the User slot is connected AND that service is enabled for it.
// Every write executor case threads the resolved `slot` into
// googleRead/googleWrite, so a user_ variant always acts on the user's
// account, never the agent's. Snapshot the base list first so we don't iterate over variants we
// append, and skip any name that already has a variant (the send tools).
const googleWriteBaseTools = [...googleWriteToolDefinitions];
for (const baseDef of googleWriteBaseTools) {
  const canonical = baseDef.name;
  if (canonical.startsWith('user_')) continue;
  if (googleWriteToolDefinitions.some(d => d.name === `user_${canonical}`)) continue;
  googleWriteToolDefinitions.push({
    ...baseDef,
    name: `user_${canonical}`,
    description: `[USER'S Google account variant of \`${canonical}\`] ${baseDef.description}\n\nActs on the user's connected Google account (Settings → Channels → User's Google Accounts), gated by that slot's service toggle. The agent's own account is the unprefixed \`${canonical}\` tool. If the User slot isn't connected or the service is off, the tool returns a friendly error.`,
  });
}

// ── Helpers ──

function sanitizeFilename(name: string): string {
  // Strip quotes and CR/LF that would break the Content-Disposition header.
  return name.replace(/["\r\n]/g, '_');
}

// RFC 2047 encoded-word for non-ASCII header values (Subject, To, Cc names).
// Without this, an em-dash in a subject line shows up as mojibake in the
// recipient's inbox because RFC 2822 headers are ASCII-only by spec.
function encodeHeaderValue(value: string): string {
  if (/^[\x00-\x7F]*$/.test(value)) return value;
  return `=?utf-8?B?${Buffer.from(value, 'utf-8').toString('base64')}?=`;
}

// To/Cc/Bcc: only a display name may be an encoded word; the address and the commas stay plain.
function encodeAddressHeader(value: string): string {
  if (/^[\x00-\x7F]*$/.test(value)) return value;
  return splitAddressList(value).map((entry) => {
    const m = entry.match(/^(.*?)\s*(<[^>]*>)$/s);
    const name = m ? m[1].replace(/^"(.*)"$/s, '$1') : '';
    if (!m || /^[\x00-\x7F]*$/.test(name)) return entry;
    return `${encodeHeaderValue(name)} ${m[2]}`;
  }).join(', ');
}

function chunkBase64(b64: string, width = 76): string {
  return b64.match(new RegExp(`.{1,${width}}`, 'g'))?.join('\r\n') ?? b64;
}

function buildRfc2822Email(
  to: string,
  subject: string,
  body: string,
  options?: {
    cc?: string;
    bcc?: string;
    inReplyTo?: string;
    references?: string;
    threadId?: string;
    attachments?: readonly LocalAttachment[];
  },
): string {
  // A line break inside a value would start a header of its own.
  const oneLine = (value: string): string => String(value).replace(/[\r\n]+/g, ' ');
  const headers: string[] = [];
  headers.push(`To: ${encodeAddressHeader(oneLine(to))}`, ...platformSendHeaderLines());   // every send carries a recorded id
  headers.push(`Subject: ${encodeHeaderValue(oneLine(subject))}`);
  if (options?.cc) headers.push(`Cc: ${encodeAddressHeader(oneLine(options.cc))}`);
  if (options?.bcc) headers.push(`Bcc: ${encodeAddressHeader(oneLine(options.bcc))}`);
  if (options?.inReplyTo) headers.push(`In-Reply-To: ${oneLine(options.inReplyTo)}`);
  if (options?.references) headers.push(`References: ${oneLine(options.references)}`);

  const attachments = options?.attachments ?? [];
  if (attachments.length === 0) {
    // Plain text, original behavior, kept identical for non-attachment sends.
    headers.push('Content-Type: text/plain; charset=utf-8');
    headers.push('');
    return Buffer.from(headers.join('\r\n') + '\r\n' + body).toString('base64url');
  }

  // multipart/mixed: one text/plain body part + one base64-encoded part per
  // attachment. Boundary is random per message, Gmail tolerates any boundary
  // that doesn't collide with the parts' contents.
  const boundary = `=_dojo_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  headers.push('MIME-Version: 1.0');
  headers.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
  headers.push('');

  const parts: string[] = [];
  parts.push(`--${boundary}`);
  parts.push('Content-Type: text/plain; charset=utf-8');
  parts.push('Content-Transfer-Encoding: 7bit');
  parts.push('');
  parts.push(body);

  for (const att of attachments) {
    const safeName = sanitizeFilename(att.name);
    const headerName = encodeHeaderValue(safeName);
    // A name outside ASCII is percent-encoded in filename*= (RFC 2231), which also reserves ' ( ) *.
    const fileName = headerName === safeName ? `filename="${safeName}"`
      : `filename*=UTF-8''${encodeURIComponent(safeName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
    parts.push(`--${boundary}`);
    parts.push(`Content-Type: ${att.mimeType}; name="${headerName}"`);
    parts.push('Content-Transfer-Encoding: base64');
    parts.push(`Content-Disposition: attachment; ${fileName}`);
    parts.push('');
    parts.push(chunkBase64(att.content.toString('base64')));
  }
  parts.push(`--${boundary}--`);

  return Buffer.from(headers.join('\r\n') + '\r\n' + parts.join('\r\n')).toString('base64url');
}

// ── THE REPLY THREADING, IN ONE PLACE ──
//
// `gmail_reply` and `gmail_draft` put the SAME message on the SAME thread; they differ only in the Gmail
// endpoint (`messages/send` versus `drafts`). Everything that makes it a reply (the original's thread id,
// its `Message-ID` for `In-Reply-To` / `References`, the recipient set under `reply_all`, the `Re:`
// subject) is read HERE, once, so both callers thread identically. A second copy would be two threading
// rules free to drift, and a draft that lands off-thread is invisible until the owner opens it.
interface GmailReplyContext {
  threadId: string;
  replyTo: string;
  replyCc: string;
  replySubject: string;
  msgIdHeader: string;
}

// A reply-all addresses the original From plus every To and Cc, minus the
// mailbox that is sending it (an agent replying on its own thread must not
// email itself), with duplicates collapsed. The bare address inside
// `Name <addr@x>` is the comparison key (case-insensitive); the original
// display form is what goes out.
function bareAddress(addr: string): string {
  const m = addr.match(/<([^>]*)>/);
  return (m ? m[1] : addr).trim();
}

/** Split a comma-separated header value into individual addresses, honoring
 *  angle brackets and quoted display names (a comma inside `"Last, First"` is
 *  not a separator). */
function splitAddressList(value: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inAngle = false;
  let inQuote = false;
  for (const ch of value) {
    if (ch === '"' && !inAngle) inQuote = !inQuote;
    else if (ch === '<' && !inQuote) inAngle = true;
    else if (ch === '>' && inAngle) inAngle = false;
    if (ch === ',' && !inAngle && !inQuote) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** A reply's recipients. A message the mailbox itself sent is answered to its
 *  original To minus itself; any other to `primary`. A reply-all adds Cc: the
 *  original To and Cc, minus the own address and everything already on To.
 *  Lists keep the display form, deduped case-insensitively by bare address. */
function replyRecipients(replyAll: boolean, from: string, to: string, cc: string, ownEmail: string | null, primary: string): { to: string; cc: string } {
  const own = ownEmail?.trim().toLowerCase() ?? '';
  const ownFrom = own !== '' && bareAddress(from).toLowerCase() === own;
  if (!replyAll && !ownFrom) return { to: primary, cc: '' };
  const seen = new Set<string>();
  const keptTo: string[] = [];
  const keptCc: string[] = [];
  for (const addr of ownFrom ? splitAddressList(to) : splitAddressList(primary)) {
    const bare = bareAddress(addr);
    if (!bare) continue;
    const key = bare.toLowerCase();
    if (own && key === own) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    keptTo.push(addr);
  }
  for (const addr of [...splitAddressList(to), ...splitAddressList(cc)]) {
    const bare = bareAddress(addr);
    if (!bare) continue;
    const key = bare.toLowerCase();
    if (own && key === own) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    keptCc.push(addr);
  }
  // A note to itself has nobody else on To.
  return { to: keptTo.join(', ') || primary, cc: replyAll ? keptCc.join(', ') : '' };
}

export async function gmailReplyContext(
  messageId: string,
  replyAll: boolean,
  agentId: string,
  agentName: string,
  slot: string,
  action: string,
  ownEmail: string | null,
): Promise<{ ok: true; ctx: GmailReplyContext } | { ok: false; error: string }> {
  const origUrl = `${GMAIL_BASE}/messages/${encodeURIComponent(messageId)}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject&metadataHeaders=Message-ID&metadataHeaders=Reply-To`;
  const orig = await googleRead(origUrl, agentId, agentName, action, { messageId, slot }, slot);
  if (!orig.ok) return { ok: false, error: `Error fetching original message: ${orig.error}` };

  const origData = orig.data as { threadId: string; payload?: { headers?: Array<{ name: string; value: string }> } };
  const headers = origData?.payload?.headers ?? [];
  const header = (name: string): string => gmailHeader(headers, name) ?? '';
  const from = header('From');
  const subject = header('Subject');
  const recipients = replyRecipients(replyAll, from, header('To'), header('Cc'), ownEmail, header('Reply-To') || from);
  return {
    ok: true,
    ctx: {
      threadId: origData.threadId,
      replyTo: recipients.to,
      replyCc: recipients.cc,
      replySubject: /^re:/i.test(subject.trim()) ? subject : `Re: ${subject}`,
      msgIdHeader: header('Message-ID'),
    },
  };
}

// ── THE ATTACHMENT LADDER, ALSO IN ONE PLACE ──
//
// Load, split at Gmail's 25MB inline ceiling, push the overflow to Drive, and append the share links to
// the body. `gmail_send`, `gmail_reply` and `gmail_draft` all use it. (`gmail_forward` is NOT a caller: it
// also merges the ORIGINAL message's attachments, a different ladder, and keeps its own.)
async function gmailAttachmentsWithOverflow(
  paths: readonly string[] | undefined,
  body: string,
  agentId: string,
  agentName: string,
  slot: string,
): Promise<
  | { ok: true; inline: LocalAttachment[]; overflowCount: number; body: string }
  | { ok: false; error: string }
> {
  const loaded = loadUserAttachmentsForGmail(paths as string[] | undefined);
  if (!loaded.ok) return { ok: false, error: loaded.error };

  const { inline, overflow } = partitionForGmail(loaded.attachments);
  const overflowLines: string[] = [];
  for (const att of overflow) {
    const up = await uploadAttachmentToDrive(att, agentId, agentName, slot);
    if (!up.ok) return { ok: false, error: `Error uploading attachment "${att.name}" to Drive: ${up.error}` };
    overflowLines.push(`  • ${up.name} (${formatSize(att.size)}), ${up.url}`);
  }
  return {
    ok: true,
    inline,
    overflowCount: overflow.length,
    body: overflowLines.length > 0
      ? `${body}\n\nAttached via Google Drive (file too large to inline):\n${overflowLines.join('\n')}`
      : body,
  };
}

/** The "with N attachments" tail every mail-writing tool ends its result with. */
const gmailAttachSummary = (inlineCount: number, overflowCount: number): string =>
  (inlineCount + overflowCount) === 0 ? '' :
    ` with ${inlineCount} inline attachment(s)${overflowCount > 0 ? ` and ${overflowCount} Drive link(s)` : ''}`;

// ── Drive overflow helpers ──
//
// When user-supplied attachments exceed Gmail's 25MB inline ceiling, upload
// the overflow files to a stable folder in the agent's (or user's) Drive
// and append a shareable "anyone with link" URL to the message body. Folder
// layout: "DOJO Email Attachments/<YYYY-MM>/<filename>". Folders are
// created on demand if they don't exist.

type FolderResult = { ok: true; id: string } | { ok: false; error: string };

async function getOrCreateDriveFolder(
  name: string,
  parentId: string | undefined,
  agentId: string,
  agentName: string,
  slot: string,
  action: 'gmail_attachment_folder' | 'drive_folder',
): Promise<FolderResult> {
  const escapedName = name.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const parentClause = parentId ? ` and '${parentId}' in parents` : " and 'root' in parents";
  const q = `name='${escapedName}' and mimeType='application/vnd.google-apps.folder' and trashed=false${parentClause}`;
  const searchUrl = `${DRIVE_BASE}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=1`;
  const lookup = await googleRead(
    searchUrl, agentId, agentName, `${action}_lookup`,
    { name, parentId }, slot,
  );
  if (!lookup.ok) return { ok: false, error: `could not check whether the folder already exists (${lookup.error ?? 'unknown error'}), so none was made. Try again.` };
  const existing = (lookup.data as { files?: Array<{ id?: string }> } | null)?.files?.[0]?.id;
  if (existing) return { ok: true, id: existing };

  const metadata: Record<string, unknown> = {
    name,
    mimeType: 'application/vnd.google-apps.folder',
  };
  if (parentId) metadata.parents = [parentId];
  const create = await googleWrite(
    'POST', `${DRIVE_BASE}/files?fields=id,name`,
    metadata,
    agentId, agentName, `${action}_create`,
    { name, parentId },
    undefined, slot,
  );
  if (!create.ok) return { ok: false, error: create.error ?? 'unknown error creating folder' };
  const data = create.data as { id?: string } | null;
  if (!data?.id) return { ok: false, error: 'folder created but Drive returned no ID' };
  return { ok: true, id: data.id };
}

// The Drive copy is not the mail: its calls record no send, and its failure records that the mail did not go.
async function uploadAttachmentToDrive(
  att: LocalAttachment,
  agentId: string,
  agentName: string,
  slot: string,
): ReturnType<typeof copyToDrive> {
  const up = await outsideOutbound(() => copyToDrive(att, agentId, agentName, slot));
  if (!up.ok && inOutboundScope()) recordAtDoor({ outcome: 'failed', channel: 'email', provider: 'gmail', detail: up.error });
  return up;
}

async function copyToDrive(
  att: LocalAttachment,
  agentId: string,
  agentName: string,
  slot: string,
): Promise<{ ok: true; url: string; name: string } | { ok: false; error: string }> {
  const rootFolder = await getOrCreateDriveFolder(ATTACHMENTS_ROOT_FOLDER, undefined, agentId, agentName, slot, 'gmail_attachment_folder');
  if (!rootFolder.ok) return { ok: false, error: `couldn't prepare Drive folder: ${rootFolder.error}` };
  const monthFolder = await getOrCreateDriveFolder(currentMonthFolderName(), rootFolder.id, agentId, agentName, slot, 'gmail_attachment_folder');
  if (!monthFolder.ok) return { ok: false, error: `couldn't prepare Drive month folder: ${monthFolder.error}` };

  // Multipart upload: metadata JSON + raw bytes, mirrors drive_upload's pattern.
  const boundary = `---dojo-attach-${Date.now().toString(36)}---`;
  const metadata = { name: att.name, parents: [monthFolder.id] };
  const headerBlock = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    `Content-Type: ${att.mimeType}`,
    '',
  ].join('\r\n');

  const bodyBuffer = Buffer.concat([
    Buffer.from(headerBlock + '\r\n'),
    att.content,
    Buffer.from(`\r\n--${boundary}--`),
  ]);

  const upload = await googleWrite(
    'POST',
    `${UPLOAD_BASE}/files?uploadType=multipart&fields=id,name,webViewLink`,
    bodyBuffer,
    agentId, agentName, 'gmail_attachment_drive_upload',
    { fileName: att.name, size: att.size, folderId: monthFolder.id },
    `multipart/related; boundary=${boundary}`,
    slot,
  );
  if (!upload.ok) return { ok: false, error: upload.error ?? 'unknown upload error' };
  const fileData = upload.data as { id?: string; name?: string; webViewLink?: string } | null;
  if (!fileData?.id) return { ok: false, error: 'upload succeeded but Drive returned no file ID' };

  // An unguessable "anyone with link, viewer" share: Drive refuses a share by address
  // for a recipient with no Google account, and the mail would not go out.
  const share = await googleWrite(
    'POST',
    `${DRIVE_BASE}/files/${encodeURIComponent(fileData.id)}/permissions?supportsAllDrives=true&sendNotificationEmail=false`,
    { role: 'reader', type: 'anyone', allowFileDiscovery: false },
    agentId, agentName, 'gmail_attachment_drive_share',
    { fileId: fileData.id },
    undefined, slot,
  );
  if (!share.ok) return { ok: false, error: `uploaded but share failed: ${share.error}` };

  const url = fileData.webViewLink ?? `https://drive.google.com/file/d/${fileData.id}/view`;
  return { ok: true, url, name: fileData.name ?? att.name };
}

// ── Forward-attachment extraction ──
//
// Gmail's message payload is a tree of MIME parts. Attachment parts have a
// non-empty `filename` and either inline data (small) or an `attachmentId`
// that requires a separate fetch. Walk the tree, fetch each attachment's
// bytes, and return as LocalAttachment so the forward path can re-encode
// them into the outgoing multipart body.

async function fetchOriginalAttachments(
  messageId: string,
  payload: GmailMessagePart,
  agentId: string,
  agentName: string,
  slot: string,
): Promise<{ ok: true; attachments: LocalAttachment[] } | { ok: false; error: string }> {
  const parts: GmailMessagePart[] = [];
  collectAttachmentParts(payload, parts);

  const out: LocalAttachment[] = [];
  for (const part of parts) {
    const filename = part.filename ?? `attachment-${Date.now()}.bin`;
    const mimeType = part.mimeType ?? 'application/octet-stream';
    let bytes: Buffer | null = null;

    if (part.body?.data) {
      bytes = Buffer.from(part.body.data, 'base64url');
    } else if (part.body?.attachmentId) {
      const url = `${GMAIL_BASE}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(part.body.attachmentId)}`;
      const fetched = await googleRead(
        url, agentId, agentName, 'gmail_forward_attachment_fetch',
        { messageId, attachmentId: part.body.attachmentId, filename }, slot,
      );
      if (!fetched.ok) {
        return { ok: false, error: `failed to fetch forwarded attachment "${filename}": ${fetched.error}` };
      }
      const data = fetched.data as { data?: string } | null;
      if (!data?.data) {
        return { ok: false, error: `forwarded attachment "${filename}" has no downloadable data` };
      }
      bytes = Buffer.from(data.data, 'base64url');
    }

    if (!bytes) continue;
    out.push({
      path: '<original-message-attachment>',
      name: filename,
      size: bytes.length,
      mimeType,
      content: bytes,
    });
  }
  return { ok: true, attachments: out };
}

/**
 * Read and partition user-provided attachment paths for Gmail. Returns the
 * inline-eligible set and the overflow set that needs Drive upload. On any
 * file-read error, returns the error string so the caller can return it as
 * the tool result (fail-fast, no partial sends).
 */
function loadUserAttachmentsForGmail(
  paths: readonly string[] | undefined,
): { ok: true; attachments: LocalAttachment[] } | { ok: false; error: string } {
  if (!paths || paths.length === 0) return { ok: true, attachments: [] };
  return readLocalAttachments(paths);
}

// Every Google write tool can target a connected account of its kind via an `account` param (its email);
// omit it to use the only connected one. Injected once: base and user_ variants share one input_schema.
// Each write is marked here, so the account door asks for the full level.
for (const def of googleWriteToolDefinitions) {
  // Downloading an attachment only reads the mailbox.
  if (!def.name.endsWith('gmail_read_attachment')) def.writes = true;
  const schema = def.input_schema as { properties?: Record<string, unknown> };
  if (schema.properties && !schema.properties.account) {
    schema.properties.account = {
      type: 'string',
      description: "Which connected account to act on, by its email address. Omit to use the only connected account of this type; required when more than one is connected.",
    };
  }
}

// ── Tool Execution ──

// ── Calendar time helpers ──
//
// Google Calendar rejects offset-less datetimes and needs a distinct shape for
// all-day events. These normalize agent-supplied strings:
//   - date-only "YYYY-MM-DD"    → { date } all-day (Google's end date is EXCLUSIVE)
//   - offset-less datetime      → { dateTime, timeZone } so Google knows the zone
//   - offset-carrying datetime  → { dateTime } as-is
// The host-timezone default matches services/format-time.ts and get_current_time.
const HOST_TIMEZONE = (() => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone; }
  catch { return 'UTC'; }
})();

export function isDateOnly(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}

export function hasUtcOffset(value: string): boolean {
  // Trailing 'Z' or +/-HH:MM (colon optional) marks an explicit offset.
  return /(?:Z|[+-]\d{2}:?\d{2})$/.test(value.trim());
}

export function addOneCalendarDay(dateOnly: string): string {
  const [y, m, d] = dateOnly.trim().split('-').map(n => parseInt(n, 10));
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.toISOString().slice(0, 10);
}

// Build the start/end objects for a Calendar event/patch. Only the fields the
// caller actually supplied come back set, so this serves both create (both
// present) and update (either present).
function buildCalendarTimes(
  start: string | undefined,
  end: string | undefined,
  timezoneOverride: string | undefined,
  // Create derives a missing end (`end` is optional there); update must not
  // invent one, a patch that only moves the start keeps the event's end.
  deriveMissingEnd = false,
): { start?: Record<string, string>; end?: Record<string, string> } {
  const tz = (timezoneOverride && timezoneOverride.trim()) || HOST_TIMEZONE;
  const out: { start?: Record<string, string>; end?: Record<string, string> } = {};
  const startTrim = start?.trim();
  const endTrim = end?.trim();
  const startIsDateOnly = startTrim ? isDateOnly(startTrim) : false;

  if (startTrim) {
    out.start = startIsDateOnly
      ? { date: startTrim }
      : { dateTime: startTrim, ...(hasUtcOffset(startTrim) ? {} : { timeZone: tz }) };
  }

  if (endTrim) {
    if (isDateOnly(endTrim)) {
      // Google's all-day end date is EXCLUSIVE. A same-day (or earlier) end for
      // a date-only event yields a zero/negative span Google rejects, so bump
      // to start+1 for a proper one-day all-day event.
      const endDate = (startIsDateOnly && startTrim && endTrim <= startTrim)
        ? addOneCalendarDay(startTrim)
        : endTrim;
      out.end = { date: endDate };
    } else {
      out.end = { dateTime: endTrim, ...(hasUtcOffset(endTrim) ? {} : { timeZone: tz }) };
    }
  } else if (deriveMissingEnd && startIsDateOnly && startTrim) {
    // Date-only start, no end → a one-day all-day event (exclusive end).
    out.end = { date: addOneCalendarDay(startTrim) };
  } else if (deriveMissingEnd && startTrim && out.start?.dateTime) {
    // Timed start with no end on CREATE: default to a one-hour event rather
    // than bouncing the call (Google requires an end on inserts). Add the hour in
    // the same zone semantics the start was given.
    if (hasUtcOffset(startTrim)) {
      // The start pins an exact instant, so a real +1h on that instant is correct.
      const startMs = new Date(startTrim).getTime();
      if (!isNaN(startMs)) {
        const endDate = new Date(startMs + 60 * 60 * 1000);
        out.end = { dateTime: endDate.toISOString() };
      }
    } else {
      // Offset-less start is a wall-clock time in `tz` (it went out as-is with
      // timeZone: tz), so the end is that same wall clock +1h. Do the math on the
      // text itself (parse as if UTC, add an hour, read the UTC fields back as an
      // offset-less string) so the end never depends on the host zone or a host
      // DST change, and still carries `tz` like the start.
      const wallMs = Date.parse(`${startTrim}Z`);
      if (!isNaN(wallMs)) {
        out.end = {
          dateTime: new Date(wallMs + 60 * 60 * 1000).toISOString().slice(0, 19),
          timeZone: tz,
        };
      }
    }
  }

  return out;
}

// ── Drive share helpers ──
//
// Single place that grants a specific email a permission on a Drive file. Used
// by both the drive_share tool and the owner-reachability floor below, so the
// permissions call isn't duplicated.
async function shareDriveFileWithEmail(
  fileId: string,
  email: string,
  role: 'reader' | 'writer' | 'commenter',
  agentId: string,
  agentName: string,
  slot: string,
): Promise<{ ok: boolean; error?: string }> {
  const url = `${DRIVE_BASE}/files/${encodeURIComponent(fileId)}/permissions?supportsAllDrives=true&sendNotificationEmail=false`;
  const result = await googleWrite(
    'POST', url,
    { role, type: 'user', emailAddress: email },
    agentId, agentName, 'drive_share',
    { fileId, email, role },
    undefined, slot,
  );
  return { ok: result.ok, error: result.error };
}

// Owner reachability floor. A create/upload on the AGENT slot lands the file in
// the agent's own Drive, where the human owner cannot see it. If a user-slot
// Google account is connected, auto-share the new file with that owner email so
// the deliverable is actually reachable. The user_ variants already write into
// the owner's Drive, so they skip this. Returns a trailer fragment to append to
// the tool result (empty when there is nothing to do).
export async function shareCreatedFileWithOwner(
  fileId: string,
  kind: AccountSlot,
  slot: string,
  creatorEmail: string | null | undefined,
  agentId: string,
  agentName: string,
): Promise<string> {
  if (kind !== 'agent') return '';
  const { getPrimaryGoogleAccount } = await import('./accounts.js');
  const ownerEmail = getPrimaryGoogleAccount('user')?.email?.trim();
  if (!ownerEmail) return '';
  // Already reachable when the file was created in the owner's own account.
  if (creatorEmail && creatorEmail.trim().toLowerCase() === ownerEmail.toLowerCase()) return '';
  const share = await shareDriveFileWithEmail(fileId, ownerEmail, 'reader', agentId, agentName, slot);
  if (share.ok) return " Shared with the owner's account.";
  return ` (Could not auto-share with the owner's account: ${share.error ?? 'unknown error'}. Send them the link above.)`;
}

type GoogleAttendee = { email?: string; self?: boolean; responseStatus?: string; comment?: string };
const NOT_EMAILED = '. Its guests were not emailed: sending is off for this account.';
/** Whom Google emails about an event: the people on the list but the mailbox itself. */
const guestsTold = (list?: GoogleAttendee[]): string => (list ?? []).flatMap((a) => (a.self ? [] : a.email ?? [])).join(', ');

export async function executeGoogleWriteTool(
  name: string,
  args: Record<string, unknown>,
  agentId: string,
  agentName: string,
): Promise<string> {
  // The user_ prefix selects the KIND (the permission boundary); the `account`
  // param selects WHICH of that kind's connected accounts. `kind` drives
  // permission/service checks; `slot` carries the resolved account id and is
  // threaded into every client/helper call.
  let kind: AccountSlot = 'agent';
  let canonicalName = name;
  if (name.startsWith('user_')) {
    kind = 'user';
    canonicalName = name.slice('user_'.length);
  }


  const { resolveGoogleAccountForTool } = await import('./accounts.js');
  const resolved = resolveGoogleAccountForTool(kind, args.account as string | undefined);
  if ('error' in resolved) return `Error: ${resolved.error}`;
  const slot = resolved.account.id;
  /** What this call's sibling tools are called on the same account. */
  const prefix = kind === 'user' ? 'user_' : '';

  // The account's one send switch covers everything a call sends from it.
  const sends = sendsAs(canonicalName, args);
  if (sends && !resolved.account.sendEmail) {
    const who = resolved.account.email ?? (kind === 'user' ? "the user's Google account" : "the agent's Google account");
    const sendSwitch = kind === 'user' ? 'The agent may send as me' : 'The agent may send from this account';
    return `Error: "${sendSwitch}" is off for ${who}, and this ${sends} would be sent from it. Turn it on in Settings → Channels (the Google cards), then try again.`;
  }

  // Whether a change or a cancellation is mailed to an event's guests follows the send switch.
  const guestMail = resolved.account.sendEmail ? 'all' : 'none';

  // Mail goes as plain text, so the agent's own words lose their markdown; a forwarded mail is added later.
  if (/^gmail_(send|reply|draft|forward)$/.test(canonicalName) && typeof args.body === 'string') args = { ...args, body: formatForPlainTextChannel(args.body) };

  switch (canonicalName) {
    case 'gmail_send': {
      const to = args.to as string;
      const subject = args.subject as string;

      const prepared = await gmailAttachmentsWithOverflow(args.attachments as string[] | undefined, args.body as string, agentId, agentName, slot);
      if (!prepared.ok) return prepared.error;
      const { inline, body } = prepared;
      const overflow = { length: prepared.overflowCount };

      const raw = buildRfc2822Email(to, subject, body, {
        cc: args.cc as string | undefined,
        bcc: args.bcc as string | undefined,
        attachments: inline,
      });

      const result = await googleWrite('POST', `${GMAIL_BASE}/messages/send`, { raw }, agentId, agentName, 'gmail_send', { to, subject, slot, inlineAttachments: inline.length, driveAttachments: overflow.length }, undefined, slot);
      if (!result.ok) return `Error sending email: ${result.error}${result.unknown ? ' Look in Sent before you send it again.' : ''}`;

      // Capture the provider id the Gmail API returned. A 2xx with no message id means we cannot confirm the
      // send; fail the turn and write an unverified receipt so the gate blocks close.
      const sendData = result.data as { id?: string; threadId?: string } | null;
      const gmailSentText = `${subject}: ${String(args.body ?? '')}`;
      if (!sendData?.id) {
        writeToolReceipt({ agentId, tool: 'gmail_send', tier: 1, verified: false, basis: 'http-status', recipient: to, sentText: gmailSentText, detail: { anomaly: 'gmail send 2xx but no message id', threadId: sendData?.threadId ?? null } });
        return `Error: the Gmail API accepted the request but returned no message id, so the send to ${to} could not be verified. It may still have gone out: check the Sent folder FIRST, and re-send only if it is not there.`;
      }
      writeToolReceipt({ agentId, tool: 'gmail_send', tier: 1, verified: true, basis: 'provider-id', providerId: sendData.id, threadId: sendData.threadId ?? null, recipient: to, sentText: gmailSentText, detail: { status: 'sent' } });

      return `Email sent to ${to} with subject "${subject}"${gmailAttachSummary(inline.length, overflow.length)}`;
    }

    case 'gmail_reply': {
      const messageId = args.message_id as string;
      const replyAll = args.reply_all === true;

      const context = await gmailReplyContext(messageId, replyAll, agentId, agentName, slot, 'gmail_reply_fetch', resolved.account.email ?? null);
      if (!context.ok) return context.error;
      const { threadId, replyTo, replyCc, replySubject, msgIdHeader } = context.ctx;

      const prepared = await gmailAttachmentsWithOverflow(args.attachments as string[] | undefined, args.body as string, agentId, agentName, slot);
      if (!prepared.ok) return prepared.error;
      const { inline, body } = prepared;
      const overflow = { length: prepared.overflowCount };

      const raw = buildRfc2822Email(replyTo, replySubject, body, {
        cc: replyCc || undefined,
        inReplyTo: msgIdHeader,
        references: msgIdHeader,
        attachments: inline,
      });

      const result = await googleWrite('POST', `${GMAIL_BASE}/messages/send`, { raw, threadId }, agentId, agentName, 'gmail_reply', { messageId, replyAll, slot, inlineAttachments: inline.length, driveAttachments: overflow.length }, undefined, slot);
      noteReplyTarget(messageId, bareAddress(splitAddressList(replyTo)[0] ?? ''), threadId);
      if (!result.ok) return `Error replying to email: ${result.error}${result.unknown ? ' Look in Sent before you send it again.' : ''}`;

      // Capture the provider id; a missing id fails the turn.
      const replyData = result.data as { id?: string; threadId?: string } | null;
      if (!replyData?.id) {
        writeToolReceipt({ agentId, tool: 'gmail_reply', tier: 1, verified: false, basis: 'http-status', recipient: replyTo, detail: { anomaly: 'gmail reply 2xx but no message id', threadId: replyData?.threadId ?? threadId ?? null } });
        return `Error: the Gmail API accepted the reply but returned no message id, so the reply to message ${messageId} could not be verified. It may still have gone out: check the thread / Sent folder FIRST, and re-send only if it is not there.`;
      }
      writeToolReceipt({ agentId, tool: 'gmail_reply', tier: 1, verified: true, basis: 'provider-id', providerId: replyData.id, threadId: replyData.threadId ?? threadId ?? null, recipient: replyTo, detail: { status: 'sent' } });

      return `Reply sent${replyAll ? ' (to all)' : ''} to message ${messageId}. To: ${replyTo}${replyCc ? `; Cc: ${replyCc}` : ''}${gmailAttachSummary(inline.length, overflow.length)}`;
    }

    // ── THE DRAFT. Same message, same thread, a different endpoint. ──
    //
    // Three things this case deliberately does NOT do, each of them the reason the tool
    // exists rather than an oversight:
    //   • It does not consult `resolved.account.sendEmail`. That switch governs whether
    //     mail may LEAVE this account; a draft never leaves it. An owner who has kept
    //     sending off still gets drafts, which is exactly the use this tool serves.
    //   • It writes NO send receipt. `receipts/store.ts` tiers deliveries to people;
    //     a draft delivers to nobody, and a receipt claiming otherwise would be a lie
    //     in the one ledger the close-gate reads.
    //   • It opens no outbound scope and writes no delivery row, because
    //     `channelOfSendTool('gmail_draft')` is null. Nothing to switch off: the
    //     machinery is keyed on the send surface this tool is not on.
    case 'gmail_draft': {
      const replyToId = args.reply_to_message_id as string | undefined;
      let to = args.to as string | undefined;
      let subject = args.subject as string | undefined;
      let threadId: string | undefined;
      let msgIdHeader: string | undefined;
      let replyCc: string | undefined;

      if (replyToId) {
        const context = await gmailReplyContext(replyToId, args.reply_all === true, agentId, agentName, slot, 'gmail_draft_fetch', resolved.account.email ?? null);
        if (!context.ok) return context.error;
        replyCc = to === undefined ? (context.ctx.replyCc || undefined) : undefined;
        to = to ?? context.ctx.replyTo;
        subject = subject ?? context.ctx.replySubject;
        threadId = context.ctx.threadId;
        msgIdHeader = context.ctx.msgIdHeader;
      }
      if (!to || !subject) {
        return 'Error: a new draft needs both `to` and `subject`. To draft a REPLY on an existing thread, pass `reply_to_message_id` instead and both are taken from that message.';
      }

      const prepared = await gmailAttachmentsWithOverflow(args.attachments as string[] | undefined, args.body as string, agentId, agentName, slot);
      if (!prepared.ok) return prepared.error;

      const draftCc = (args.cc as string | undefined) ?? replyCc;
      const raw = buildRfc2822Email(to, subject, prepared.body, {
        cc: draftCc,
        bcc: args.bcc as string | undefined,
        ...(msgIdHeader ? { inReplyTo: msgIdHeader, references: msgIdHeader } : {}),
        attachments: prepared.inline,
      });

      const message: Record<string, unknown> = { raw };
      if (threadId) message.threadId = threadId;

      const result = await googleWrite('POST', `${GMAIL_BASE}/drafts`, { message }, agentId, agentName, 'gmail_draft', { to, subject, slot, threaded: Boolean(threadId), inlineAttachments: prepared.inline.length, driveAttachments: prepared.overflowCount }, undefined, slot);
      if (!result.ok) return `Error creating draft: ${result.error}`;

      const draftData = result.data as { id?: string; message?: { id?: string; threadId?: string } } | null;
      const where = resolved.account.email ? `${resolved.account.email}'s Drafts folder` : 'the Drafts folder';
      const threaded = threadId ? ' on the existing thread' : '';
      const idNote = draftData?.id ? ` Draft id: ${draftData.id}.` : '';
      return `Draft saved in ${where}${threaded}, addressed to ${to}${draftCc ? ` (Cc: ${draftCc})` : ''} with subject "${subject}"${gmailAttachSummary(prepared.inline.length, prepared.overflowCount)}. NOTHING HAS BEEN SENT: it stays in Drafts until a person opens it and presses Send.${idNote}`;
    }

    case 'gmail_forward': {
      const messageId = args.message_id as string;
      const to = args.to as string;
      const additionalBody = (args.body as string) ?? '';

      // Fetch original message in full so we can preserve attachments.
      const origUrl = `${GMAIL_BASE}/messages/${encodeURIComponent(messageId)}?format=full`;
      const orig = await googleRead(origUrl, agentId, agentName, 'gmail_forward_fetch', { messageId, slot }, slot);
      if (!orig.ok) return `Error fetching original message: ${orig.error}`;

      const origData = orig.data as { payload?: GmailMessagePart };
      const headers = origData?.payload?.headers ?? [];
      const origSubject = gmailHeader(headers, 'Subject') ?? '';
      const origFrom = gmailHeader(headers, 'From') ?? '';

      const origBody = extractGmailBodyText(origData?.payload);

      // The forward keeps the original message's attachments.
      let origAttachments: LocalAttachment[] = [];
      if (origData?.payload) {
        const fetched = await fetchOriginalAttachments(messageId, origData.payload, agentId, agentName, slot);
        if (!fetched.ok) return `Error preserving original attachments: ${fetched.error}`;
        origAttachments = fetched.attachments;
      }

      // Plus any new attachments the caller wants to add.
      const loaded = loadUserAttachmentsForGmail(args.attachments as string[] | undefined);
      if (!loaded.ok) return loaded.error;

      const allAttachments = [...origAttachments, ...loaded.attachments];
      const { inline, overflow } = partitionForGmail(allAttachments);

      let fwdBody = `${additionalBody}\n\n---------- Forwarded message ----------\nFrom: ${origFrom}\nSubject: ${origSubject}\n\n${origBody}`;

      const overflowLines: string[] = [];
      for (const att of overflow) {
        const up = await uploadAttachmentToDrive(att, agentId, agentName, slot);
        if (!up.ok) return `Error uploading attachment "${att.name}" to Drive: ${up.error}`;
        overflowLines.push(`  • ${up.name} (${formatSize(att.size)}), ${up.url}`);
      }
      if (overflowLines.length > 0) {
        fwdBody += `\n\nAttached via Google Drive (file too large to inline):\n${overflowLines.join('\n')}`;
      }

      const fwdSubject = origSubject.startsWith('Fwd:') ? origSubject : `Fwd: ${origSubject}`;
      const raw = buildRfc2822Email(to, fwdSubject, fwdBody, { attachments: inline });
      const result = await googleWrite('POST', `${GMAIL_BASE}/messages/send`, { raw }, agentId, agentName, 'gmail_forward', { messageId, to, slot, inlineAttachments: inline.length, driveAttachments: overflow.length, preservedFromOriginal: origAttachments.length }, undefined, slot);
      if (!result.ok) return `Error forwarding email: ${result.error}${result.unknown ? ' Look in Sent before you send it again.' : ''}`;

      // Capture the provider id; a missing id fails the turn.
      const fwdData = result.data as { id?: string; threadId?: string } | null;
      if (!fwdData?.id) {
        writeToolReceipt({ agentId, tool: 'gmail_forward', tier: 1, verified: false, basis: 'http-status', recipient: to, detail: { anomaly: 'gmail forward 2xx but no message id', threadId: fwdData?.threadId ?? null } });
        return `Error: the Gmail API accepted the forward but returned no message id, so the forward to ${to} could not be verified. It may still have gone out: check the Sent folder FIRST, and re-send only if it is not there.`;
      }
      writeToolReceipt({ agentId, tool: 'gmail_forward', tier: 1, verified: true, basis: 'provider-id', providerId: fwdData.id, threadId: fwdData.threadId ?? null, recipient: to, detail: { status: 'sent' } });

      const attachSummary = allAttachments.length === 0 ? '' :
        ` (${inline.length} inline, ${overflow.length} via Drive link; ${origAttachments.length} preserved from original)`;
      return `Email forwarded to ${to}${attachSummary}`;
    }

    case 'gmail_read_attachment': {
      const messageId = args.message_id as string;
      const attachmentId = args.attachment_id as string;
      const url = `${GMAIL_BASE}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`;
      const result = await googleRead(url, agentId, agentName, 'gmail_read_attachment', { messageId, attachmentId }, slot);
      if (!result.ok) return `Error fetching attachment: ${result.error}`;
      const att = result.data as { size?: number; data?: string };
      if (!att?.data) return 'Error: attachment has no downloadable data (may be inline or removed).';

      // The name usually copies the sender's file name, so it is reduced to
      // one path component: `../../x` must not move the save out of the uploads dir.
      const filenameArg = safeAttachmentName(args.filename as string | undefined, `attachment-${attachmentId.slice(0, 12)}.bin`);
      const content = Buffer.from(att.data, 'base64url');
      const { outPath, hint } = saveReceivedAttachment(agentId, filenameArg, content, args.save_path as string | undefined);
      return `Attachment saved to ${outPath} (${Math.round(content.length / 1024)}KB). ${hint}`;
    }

    case 'gmail_label':
      return executeGmailLabel(args, GMAIL_BASE, agentId, agentName, slot);

    case 'gmail_create_label': {
      const labelName = (args.name as string | undefined)?.trim();
      if (!labelName) return 'Error: name is required.';
      const result = await googleWrite(
        'POST',
        `${GMAIL_BASE}/labels`,
        { name: labelName, labelListVisibility: 'labelShow', messageListVisibility: 'show' },
        agentId, agentName, 'gmail_create_label', { name: labelName },
      undefined, slot);
      if (!result.ok) return `Error creating label: ${result.error}`;
      const data = result.data as { id?: string; name?: string };
      return `Gmail label "${data?.name ?? labelName}" created${data?.id ? ` (ID: ${data.id})` : ''}`;
    }

    case 'gmail_delete_label': {
      const labelId = args.label_id as string;
      const result = await googleWrite('DELETE', `${GMAIL_BASE}/labels/${encodeURIComponent(labelId)}`, undefined, agentId, agentName, 'gmail_delete_label', { labelId }, undefined, slot);
      if (!result.ok) return `Error deleting label: ${result.error}`;
      return `Gmail label ${labelId} deleted (any emails that had it are unchanged)`;
    }

    case 'calendar_create': {
      const calendarId = (args.calendar_id as string | undefined) ?? 'primary';
      // Accept title under any of three aliases: title (preferred), summary
      // (Google API name) or subject (Microsoft API name).
      const resolvedTitle = (args.title ?? args.summary ?? args.subject) as string | undefined;
      if (!resolvedTitle || typeof resolvedTitle !== 'string' || !resolvedTitle.trim()) {
        return 'Error: event title is required. Pass it as `title` (preferred), or as `summary` / `subject` (aliases).';
      }
      // Normalize the datetimes: attach the host (or caller-supplied) timezone
      // to offset-less values, and map date-only strings to all-day semantics.
      // deriveMissingEnd: create fills in an omitted end (all-day +1 day,
      // timed +1 hour) since Google requires one on insert.
      const times = buildCalendarTimes(
        args.start as string | undefined,
        args.end as string | undefined,
        args.timezone as string | undefined,
        true,
      );
      const event: Record<string, unknown> = {
        summary: resolvedTitle,
        ...times,
      };
      if (args.description) event.description = args.description;
      if (args.location) event.location = args.location;
      if (args.attendees) {
        event.attendees = (args.attendees as string[]).map(email => ({ email }));
      }

      const url = `${CALENDAR_BASE}/calendars/${encodeURIComponent(calendarId)}/events${invitesGuests(args) ? '?sendUpdates=all' : ''}`;
      const result = await googleWrite('POST', url, event, agentId, agentName, 'calendar_create', { title: resolvedTitle, start: args.start, end: args.end, calendarId }, undefined, slot);
      if (!result.ok) return `Error creating event: ${result.error}`;

      const data = result.data as { id?: string; htmlLink?: string };
      // The event id confirms the create landed. A 2xx with no id fails the turn.
      if (!data?.id) {
        writeToolReceipt({ agentId, tool: 'calendar_create', tier: 1, verified: false, basis: 'http-status', detail: { anomaly: 'calendar create 2xx but no event id', calendarId } });
        return `Error: the Calendar API accepted the request but returned no event id, so the event "${resolvedTitle}" could not be verified as created. It may still exist: check the calendar FIRST, and re-create only if it is not there.`;
      }
      const guests = invitesGuests(args) ? (args.attendees as string[]).join(', ') : null;   // who the invitation was emailed to
      writeToolReceipt({ agentId, tool: 'calendar_create', tier: 1, verified: true, basis: 'provider-id', providerId: data.id, recipient: guests, detail: { calendarId, htmlLink: data.htmlLink ?? null, ...(guests ? { invited: true } : {}) } });
      // The account's own address names its main calendar too.
      const main = calendarId === 'primary' || calendarId.toLowerCase() === resolved.account.email?.toLowerCase();
      const note = kind === 'agent' && main ? ownCalendarNote('google', resolved.account.email, args.attendees) : '';
      return `Calendar event "${resolvedTitle}" created (ID: ${data.id})${data?.htmlLink ? `\nLink: ${data.htmlLink}` : ''}${note}`;
    }

    case 'calendar_update': {
      const eventId = args.event_id as string;
      const calendarId = (args.calendar_id as string | undefined) ?? 'primary';
      const resolvedTitle = (args.title ?? args.summary ?? args.subject) as string | undefined;
      const patch: Record<string, unknown> = {};
      if (resolvedTitle) patch.summary = resolvedTitle;
      // Same timezone / all-day normalization as calendar_create; only the
      // fields the caller supplied get patched.
      const times = buildCalendarTimes(
        args.start as string | undefined,
        args.end as string | undefined,
        args.timezone as string | undefined,
      );
      if (times.start) patch.start = times.start;
      if (times.end) patch.end = times.end;
      if (args.description) patch.description = args.description;
      if (Object.keys(patch).length === 0) return CALENDAR_NOTHING_TO_CHANGE;

      const url = `${CALENDAR_BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`;
      const result = await googleWrite('PATCH', `${url}?sendUpdates=${guestMail}`, patch, agentId, agentName, 'calendar_update', { eventId, calendarId, ...patch }, undefined, slot);
      if (!result.ok) return `Error updating event: ${result.error}`;

      // Google returns the patched event with its id; confirm it echoes back.
      const updData = result.data as { id?: string; htmlLink?: string; start?: Record<string, string>; end?: Record<string, string>; organizer?: { self?: boolean }; guestsCanModify?: boolean; attendees?: GoogleAttendee[] } | null;
      if (!updData?.id) {
        writeToolReceipt({ agentId, tool: 'calendar_update', tier: 1, verified: false, basis: 'http-status', detail: { anomaly: 'calendar update 2xx but no event id', eventId, calendarId } });
        return `Error: the Calendar API accepted the update but returned no event id, so the change to event ${eventId} could not be verified. It may still have applied: check the event on the calendar FIRST, and re-apply only if it did not.`;
      }
      // A guest's change stays on their own copy unless the guests may modify the event.
      const guests = updData.organizer?.self || updData.guestsCanModify ? guestsTold(updData.attendees) : '';
      const told = guestMail === 'all' ? guests : '';   // whom the update was emailed to
      writeToolReceipt({ agentId, tool: 'calendar_update', tier: 1, verified: true, basis: 'provider-id', providerId: updData.id, recipient: told || null, detail: { eventId, calendarId, htmlLink: updData.htmlLink ?? null, ...(told ? { invited: true } : {}) } });
      return `Calendar event ${eventId} updated${eventTimesNote(updData.start, updData.end)}${guests && !told ? NOT_EMAILED : ''}`;
    }

    case 'calendar_delete': {
      const eventId = args.event_id as string;
      const calendarId = (args.calendar_id as string | undefined) ?? 'primary';
      const url = `${CALENDAR_BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`;
      // The deletion's answer is empty, so the guests are read first.
      const event = (await googleRead(url, agentId, agentName, 'calendar_delete:read', { eventId, calendarId }, slot)).data as { organizer?: { self?: boolean }; attendees?: GoogleAttendee[] } | null;
      const result = await googleWrite('DELETE', `${url}?sendUpdates=${guestMail}`, undefined, agentId, agentName, 'calendar_delete', { eventId, calendarId }, undefined, slot);
      if (!result.ok) return `Error deleting event: ${result.error}`;
      const guests = event?.organizer?.self ? guestsTold(event.attendees) : '';
      const told = guestMail === 'all' ? guests : '';
      if (told) writeToolReceipt({ agentId, tool: 'calendar_delete', tier: 1, verified: false, basis: 'http-status', recipient: told, detail: { eventId, calendarId, invited: true } });
      return `Calendar event ${eventId} deleted${guests && !told ? NOT_EMAILED : ''}`;
    }

    case 'calendar_respond_invite': {
      const eventId = args.event_id as string;
      const response = args.response as 'accepted' | 'declined' | 'tentative';
      const attendeeEmail = (args.attendee_email as string).toLowerCase();
      const comment = args.comment as string | undefined;
      const calendarId = (args.calendar_id as string | undefined) ?? 'primary';

      // Read the event so we can find the attendee row to update.
      // Google's PATCH replaces the whole attendees array, so we need to
      // round-trip the existing list with our row modified.
      const readUrl = `${CALENDAR_BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`;
      const readResult = await googleRead(readUrl, agentId, agentName, 'calendar_respond_invite:read', { eventId, calendarId }, slot);
      if (!readResult.ok) return `Error fetching event: ${readResult.error}`;

      const event = readResult.data as { organizer?: GoogleAttendee; attendees?: GoogleAttendee[] };
      const attendees = event.attendees ?? [];
      // Google marks this calendar's own row; the typed address picks one only when no row has the mark.
      const own = attendees.findIndex(a => a.self);
      const named = attendees.findIndex(a => (a.email ?? '').toLowerCase() === attendeeEmail);
      if (own >= 0 && named >= 0 && named !== own) {
        return `Error: ${args.attendee_email} is another guest of this event, and only this account's own answer can be given. Its row is ${attendees[own].email}: pass that as attendee_email.`;
      }
      const idx = own >= 0 ? own : named;
      if (idx < 0) {
        return `Error: ${args.attendee_email} is not on this event's attendee list. Confirm the email or check whether the invite is for a different account.`;
      }
      attendees[idx] = {
        ...attendees[idx],
        responseStatus: response,
        ...(comment ? { comment } : {}),
      };

      const url = `${CALENDAR_BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}?sendUpdates=all`;
      const result = await googleWrite('PATCH', url, { attendees }, agentId, agentName, 'calendar_respond_invite', { eventId, response, attendeeEmail: attendees[idx].email, calendarId }, undefined, slot);
      if (!result.ok) return `Error responding to invite: ${result.error}`;
      const told = guestsTold(event.organizer ? [event.organizer] : []);   // the answer is emailed to the organizer
      if (told) writeToolReceipt({ agentId, tool: 'calendar_respond_invite', tier: 1, verified: false, basis: 'http-status', recipient: told, detail: { eventId, calendarId, invited: true } });
      return `Responded "${response}" to event ${eventId} as ${attendees[idx].email}.`;
    }

    case 'calendar_subscribe': {
      const calendarId = args.calendar_id as string;
      const url = `${CALENDAR_BASE}/users/me/calendarList`;
      const result = await googleWrite('POST', url, { id: calendarId }, agentId, agentName, 'calendar_subscribe', { calendarId }, undefined, slot);
      if (!result.ok) return `Error subscribing to calendar: ${result.error}`;
      const data = result.data as { id?: string; summary?: string; accessRole?: string };
      return `Subscribed to "${data?.summary ?? calendarId}" (access: ${data?.accessRole ?? 'unknown'}). It now appears in ${prefix}calendar_list.`;
    }

    case 'calendar_unsubscribe': {
      const calendarId = args.calendar_id as string;
      const url = `${CALENDAR_BASE}/users/me/calendarList/${encodeURIComponent(calendarId)}`;
      const result = await googleWrite('DELETE', url, undefined, agentId, agentName, 'calendar_unsubscribe', { calendarId }, undefined, slot);
      if (!result.ok) return `Error unsubscribing: ${result.error}`;
      return `Unsubscribed from calendar ${calendarId}. The calendar itself was not deleted.`;
    }

    case 'drive_upload': {
      const filePath = args.file_path as string;
      const fileName = (args.name as string) ?? filePath.split('/').pop() ?? 'upload';
      const folderId = args.folder_id as string | undefined;

      // Read file
      const fs = await import('node:fs');
      if (!fs.existsSync(filePath)) return `Error: File not found: ${filePath}`;
      const fileContent = fs.readFileSync(filePath);

      // Create file metadata
      const metadata: Record<string, unknown> = { name: fileName };
      if (folderId) metadata.parents = [folderId];

      // Use multipart upload
      const boundary = '---dojo-upload-boundary---';
      const metadataPart = JSON.stringify(metadata);
      const multipartBody = [
        `--${boundary}`,
        'Content-Type: application/json; charset=UTF-8',
        '',
        metadataPart,
        `--${boundary}`,
        'Content-Type: application/octet-stream',
        '',
      ].join('\r\n');

      const bodyBuffer = Buffer.concat([
        Buffer.from(multipartBody + '\r\n'),
        fileContent,
        Buffer.from(`\r\n--${boundary}--`),
      ]);

      // Pass the multipart body as a raw Buffer: Google rejects a base64 string under multipart/related
      // with 400 because it expects raw bytes. The Google client passes Uint8Array/Buffer to fetch as-is.
      // Ask Drive for the shareable webViewLink in the response (same fields
      // trick uploadAttachmentToDrive uses) so we can hand the user a link
      // instead of a bare file ID they cannot open.
      const result = await googleWrite(
        'POST',
        `${UPLOAD_BASE}/files?uploadType=multipart&fields=id,name,webViewLink`,
        bodyBuffer,
        agentId, agentName, 'drive_upload',
        { filePath, name: fileName, folderId },
        `multipart/related; boundary=${boundary}`,
      slot);

      if (!result.ok) {
        return `Error uploading file: ${result.error}`;
      }

      const data = result.data as { id?: string; name?: string; webViewLink?: string };
      const uploadLink = data?.webViewLink ?? (data?.id ? `https://drive.google.com/file/d/${data.id}/view` : undefined);
      const uploadOwnerNote = data?.id
        ? await shareCreatedFileWithOwner(data.id, kind, slot, resolved.account.email, agentId, agentName)
        : '';
      const uploadTrailer = uploadLink ? '\n\nGive the person you are talking to this link so they can open the file.' : '';
      return `File uploaded to Drive${data?.name ? `: ${data.name}` : ''}${data?.id ? ` (ID: ${data.id})` : ''}${uploadLink ? `\nLink: ${uploadLink}` : ''}${uploadOwnerNote}${uploadTrailer}`;
    }

    case 'drive_create_folder': {
      // Get-or-create semantics (getOrCreateDriveFolder): a same-named folder
      // under the same parent is reused rather than duplicated. Encodes the
      // requirement that repeat calls don't litter Drive with duplicate folders.
      const folderName = args.name as string;
      const parentId = args.parent_id as string | undefined;
      const folder = await getOrCreateDriveFolder(folderName, parentId, agentId, agentName, slot, 'drive_folder');
      if (!folder.ok) return `Error creating folder: ${folder.error}`;
      const folderUrl = `https://drive.google.com/drive/folders/${folder.id}`;
      const folderOwnerNote = await shareCreatedFileWithOwner(folder.id, kind, slot, resolved.account.email, agentId, agentName);
      return `Folder "${folderName}" ready (ID: ${folder.id})\nLink: ${folderUrl}${folderOwnerNote}\n\nGive the person you are talking to this link so they can open the folder.`;
    }

    case 'drive_share': {
      const fileId = args.file_id as string;
      const role = (args.role as string) ?? 'reader';
      if (!['reader', 'writer', 'commenter'].includes(role)) {
        return `Error: role must be 'reader', 'writer', or 'commenter' (got ${role}).`;
      }

      // Resolve audience, accepting common synonyms for "anyone", including
      // one passed in the email slot.
      const ANYONE_ALIASES = new Set(['anyone', 'public', 'link', 'everyone', 'world', '*']);
      let audience = ((args.audience as string | undefined) ?? '').toLowerCase().trim();
      if (ANYONE_ALIASES.has(audience)) audience = 'anyone';

      const rawEmail = (args.email as string | undefined)?.trim() ?? '';
      const emailLooksLikeAudienceKeyword = rawEmail.length > 0 && !rawEmail.includes('@') && ANYONE_ALIASES.has(rawEmail.toLowerCase());

      // If audience wasn't set explicitly but `email` carries an audience
      // keyword, treat it as a link-share request rather than failing.
      if (!audience && emailLooksLikeAudienceKeyword) {
        audience = 'anyone';
      }
      if (!audience) audience = 'user';

      if (!['user', 'anyone'].includes(audience)) {
        return `Error: audience must be 'user' or 'anyone' (got '${audience}'). Aliases accepted: public/link/everyone → anyone.`;
      }

      const url = `${DRIVE_BASE}/files/${encodeURIComponent(fileId)}/permissions?supportsAllDrives=true&sendNotificationEmail=false`;

      if (audience === 'anyone') {
        // "Anyone with the link" public share, so a deck can be delivered when no recipient email is known.
        const discoverable = args.discoverable === true;
        const result = await googleWrite(
          'POST', url,
          { role, type: 'anyone', allowFileDiscovery: discoverable },
          agentId, agentName, 'drive_share',
          { fileId, audience: 'anyone', role, discoverable },
        undefined, slot);
        if (!result.ok) return `Error sharing file: ${result.error}`;
        const accessNote = discoverable ? 'discoverable via Drive search' : 'link-share only (not discoverable)';
        const correctedNote = emailLooksLikeAudienceKeyword && !args.audience
          ? ` (Note: the call was read as audience: "anyone"; pass audience next time.)`
          : '';
        return `File ${fileId} is now accessible to anyone with the link as ${role} (${accessNote}). Share the file's URL directly, no email required.${correctedNote}`;
      }

      // Default: share with a specific email.
      if (!rawEmail) {
        return `Error: email is required when audience is "user". Either pass a real email address, or set audience: "anyone" to enable link-share (no email required).`;
      }
      if (!rawEmail.includes('@')) {
        return `Error: "${rawEmail}" is not a valid email address. For link-share use audience: "anyone" instead, DO NOT pass "anyone"/"public"/"everyone" as the email value.`;
      }
      const share = await shareDriveFileWithEmail(fileId, rawEmail, role as 'reader' | 'writer' | 'commenter', agentId, agentName, slot);
      if (!share.ok) return `Error sharing file: ${share.error}`;
      return `File ${fileId} shared with ${rawEmail} as ${role}.`;
    }

    case 'drive_delete': {
      const fileId = args.file_id as string;
      if (!fileId) return 'Error: file_id is required';
      const permanent = args.permanent === true;
      // Drive API: DELETE /files/{id} permanently removes; PATCH /files/{id}
      // with {trashed: true} sends to trash (recoverable for 30 days).
      // Default to trash so a wrong-id mistake doesn't destroy data outright.
      if (permanent) {
        const result = await googleWrite(
          'DELETE',
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
          undefined,
          agentId, agentName, 'drive_delete',
          { fileId, permanent: true },
        undefined, slot);
        if (!result.ok) return `Error permanently deleting file: ${result.error}`;
        return `File ${fileId} permanently deleted.`;
      } else {
        const result = await googleWrite(
          'PATCH',
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
          { trashed: true },
          agentId, agentName, 'drive_delete',
          { fileId, permanent: false },
        undefined, slot);
        if (!result.ok) return `Error trashing file: ${result.error}`;
        return `File ${fileId} moved to Drive trash (recoverable for 30 days).`;
      }
    }

    case 'drive_rename': {
      const fileId = args.file_id as string;
      const newName = (args.new_name as string | undefined)?.trim();
      if (!newName) return 'Error: new_name is required and cannot be empty.';
      const result = await googleWrite(
        'PATCH',
        `${DRIVE_BASE}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=id,name`,
        { name: newName },
        agentId, agentName, 'drive_rename',
        { fileId, newName },
      undefined, slot);
      if (!result.ok) return `Error renaming file: ${result.error}`;
      return `File ${fileId} renamed to "${newName}".`;
    }

    case 'drive_move': {
      const fileId = args.file_id as string;
      const newParentId = args.new_parent_id as string;
      const oldParentId = args.old_parent_id as string | undefined;
      // Drive API requires the move via addParents/removeParents query params.
      // If old_parent_id wasn't supplied, fetch current parents and remove
      // them all so the file ends up in only the new folder.
      let removeParents = oldParentId;
      if (!removeParents) {
        const current = await googleRead(
          `${DRIVE_BASE}/files/${encodeURIComponent(fileId)}?fields=parents&supportsAllDrives=true`,
          agentId, agentName, 'drive_move:lookup-parents', { fileId }, slot,
        );
        if (!current.ok) return `Error looking up current parents: ${current.error}`;
        const parents = (current.data as { parents?: string[] }).parents ?? [];
        removeParents = parents.join(',');
      }
      const qs = new URLSearchParams({
        addParents: newParentId,
        supportsAllDrives: 'true',
        fields: 'id,name,parents',
      });
      if (removeParents) qs.set('removeParents', removeParents);
      const result = await googleWrite(
        'PATCH',
        `${DRIVE_BASE}/files/${encodeURIComponent(fileId)}?${qs.toString()}`,
        {},
        agentId, agentName, 'drive_move',
        { fileId, newParentId, removeParents },
      undefined, slot);
      if (!result.ok) return `Error moving file: ${result.error}`;
      const data = result.data as { name?: string };
      return `File ${fileId}${data?.name ? ` ("${data.name}")` : ''} moved into folder ${newParentId}.`;
    }

    case 'docs_create': {
      const title = args.title as string;
      const result = await googleWrite('POST', DOCS_BASE, { title }, agentId, agentName, 'docs_create', { title }, undefined, slot);
      if (!result.ok) return `Error creating document: ${result.error}`;

      const data = result.data as { documentId?: string };
      const docId = data?.documentId;

      // If initial content provided, append it
      if (docId && args.content) {
        const content = args.content as string;
        const batchUrl = `${DOCS_BASE}/${docId}:batchUpdate`;
        const writeResult = await googleWrite('POST', batchUrl, {
          requests: [{ insertText: { location: { index: 1 }, text: content } }],
        }, agentId, agentName, 'docs_edit', { documentId: docId, contentLength: content.length }, undefined, slot);

        if (!writeResult.ok) {
          return `Error: Google Doc "${title}" was created (ID: ${docId}) but its text could not be written: ${writeResult.error}. The empty document exists; add the text with ${prefix}docs_edit on this ID instead of creating another.`;
        }
      }

      // Docs have a deterministic edit URL. Hand it back (plus an owner-reach
      // note) so the deliverable is actually reachable, not a bare ID.
      const docLink = docId ? `https://docs.google.com/document/d/${docId}/edit` : undefined;
      const docOwnerNote = docId
        ? await shareCreatedFileWithOwner(docId, kind, slot, resolved.account.email, agentId, agentName)
        : '';
      const docTrailer = docLink ? '\n\nGive the person you are talking to this link so they can open the doc.' : '';
      return `Google Doc "${title}" created${docId ? ` (ID: ${docId})` : ''}${docLink ? `\nLink: ${docLink}` : ''}${docOwnerNote}${docTrailer}`;
    }

    case 'docs_edit': {
      const docId = args.document_id as string;
      const content = args.content as string;

      // Get document length to append at the end
      const docUrl = `${DOCS_BASE}/${encodeURIComponent(docId)}`;
      const doc = await googleRead(docUrl, agentId, agentName, 'docs_edit_fetch', { documentId: docId }, slot);
      if (!doc.ok) return `Error reading document: ${doc.error}`;

      const docData = doc.data as { body?: { content?: Array<{ endIndex?: number }> } };
      const endIndex = docData?.body?.content?.reduce((max, c) => Math.max(max, c.endIndex ?? 0), 0) ?? 1;

      const batchUrl = `${DOCS_BASE}/${encodeURIComponent(docId)}:batchUpdate`;
      const result = await googleWrite('POST', batchUrl, {
        requests: [{ insertText: { location: { index: Math.max(endIndex - 1, 1) }, text: '\n' + content } }],
      }, agentId, agentName, 'docs_edit', { documentId: docId, contentLength: content.length }, undefined, slot);

      if (!result.ok) return `Error editing document: ${result.error}`;
      return `Text appended to document ${docId}`;
    }

    case 'docs_find_replace': {
      const docId = args.document_id as string;
      const find = args.find as string;
      const replace = args.replace as string;
      const matchCase = args.match_case === true;
      const batchUrl = `${DOCS_BASE}/${encodeURIComponent(docId)}:batchUpdate`;
      const result = await googleWrite('POST', batchUrl, {
        requests: [{ replaceAllText: { containsText: { text: find, matchCase }, replaceText: replace } }],
      }, agentId, agentName, 'docs_find_replace', { documentId: docId, find, matchCase }, undefined, slot);
      if (!result.ok) return `Error in find/replace: ${result.error}`;
      const data = result.data as { replies?: Array<{ replaceAllText?: { occurrencesChanged?: number } }> };
      const count = data?.replies?.[0]?.replaceAllText?.occurrencesChanged ?? 0;
      return `Replaced ${count} occurrence(s) of "${find}" with "${replace}" in document ${docId}.`;
    }

    case 'docs_insert_text': {
      const docId = args.document_id as string;
      const text = args.text as string;
      const index = args.index as number;
      const batchUrl = `${DOCS_BASE}/${encodeURIComponent(docId)}:batchUpdate`;
      const result = await googleWrite('POST', batchUrl, {
        requests: [{ insertText: { location: { index }, text } }],
      }, agentId, agentName, 'docs_insert_text', { documentId: docId, index, length: text.length }, undefined, slot);
      if (!result.ok) return `Error inserting text: ${result.error}`;
      return `Inserted ${text.length} character(s) at index ${index} in document ${docId}.`;
    }

    case 'docs_delete_range': {
      const docId = args.document_id as string;
      const startIndex = args.start_index as number;
      const endIndex = args.end_index as number;
      const batchUrl = `${DOCS_BASE}/${encodeURIComponent(docId)}:batchUpdate`;
      const result = await googleWrite('POST', batchUrl, {
        requests: [{ deleteContentRange: { range: { startIndex, endIndex } } }],
      }, agentId, agentName, 'docs_delete_range', { documentId: docId, startIndex, endIndex }, undefined, slot);
      if (!result.ok) return `Error deleting range: ${result.error}`;
      return `Deleted content from index ${startIndex} to ${endIndex} in document ${docId}.`;
    }

    case 'sheets_create': {
      const title = args.title as string;
      const result = await googleWrite('POST', SHEETS_BASE, { properties: { title } }, agentId, agentName, 'sheets_create', { title }, undefined, slot);
      if (!result.ok) return `Error creating spreadsheet: ${result.error}`;

      // The create response carries spreadsheetUrl, so hand the user a real link.
      const data = result.data as { spreadsheetId?: string; spreadsheetUrl?: string };
      const sheetId = data?.spreadsheetId;

      // Write the header row to the first tab by a bare range (no tab name, so a
      // non-English default tab name can't make the write fail), and report a
      // failure instead of claiming the headers are in the sheet.
      let sheetHeaderNote = '';
      if (sheetId && args.headers) {
        const headers = args.headers as string[];
        const valuesUrl = `${SHEETS_BASE}/${sheetId}/values/A1?valueInputOption=USER_ENTERED`;
        const headerResult = await googleWrite('PUT', valuesUrl, { values: [headers] }, agentId, agentName, 'sheets_write', { spreadsheetId: sheetId, headers }, undefined, slot);
        if (!headerResult.ok) {
          sheetHeaderNote = ` The spreadsheet exists, but writing the header row failed: ${headerResult.error ?? 'unknown error'}.`;
        }
      }

      const sheetLink = data?.spreadsheetUrl ?? (sheetId ? `https://docs.google.com/spreadsheets/d/${sheetId}/edit` : undefined);
      const sheetOwnerNote = sheetId
        ? await shareCreatedFileWithOwner(sheetId, kind, slot, resolved.account.email, agentId, agentName)
        : '';
      const sheetTrailer = sheetLink ? '\n\nGive the person you are talking to this link so they can open the sheet.' : '';
      // A failed header write is a real failure: lead with "Error:" so the engine
      // fails the turn, but keep the id/link so the agent fills the existing sheet.
      const sheetBody = `Spreadsheet "${title}" created${sheetId ? ` (ID: ${sheetId})` : ''}${sheetLink ? `\nLink: ${sheetLink}` : ''}${sheetHeaderNote}${sheetOwnerNote}${sheetTrailer}`;
      return sheetHeaderNote ? `Error: ${sheetBody}` : sheetBody;
    }

    case 'sheets_append': {
      const sheetId = args.spreadsheet_id as string;
      const range = (args.range as string) ?? await firstTabRange(sheetId, agentId, agentName, slot);
      if (range === null) return NO_FIRST_TAB;
      const values = (args.values as string).split(',').map(v => v.trim());

      const url = `${SHEETS_BASE}/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED`;
      const result = await googleWrite('POST', url, { values: [values] }, agentId, agentName, 'sheets_append', { spreadsheetId: sheetId, range, valueCount: values.length }, undefined, slot);
      if (!result.ok) return `Error appending to spreadsheet: ${result.error}`;
      const at = (result.data as { updates?: { updatedRange?: string } } | null)?.updates?.updatedRange;
      return `Row appended to spreadsheet ${sheetId}${at ? ` at ${at}` : ''}`;
    }

    case 'sheets_write': {
      const sheetId = args.spreadsheet_id as string;
      const range = args.range as string;
      const values = args.values as string[][];

      const url = `${SHEETS_BASE}/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`;
      const result = await googleWrite('PUT', url, { values }, agentId, agentName, 'sheets_write', { spreadsheetId: sheetId, range, rows: values.length }, undefined, slot);
      if (!result.ok) return `Error writing to spreadsheet: ${result.error}`;
      return `Data written to ${range} in spreadsheet ${sheetId}`;
    }

    case 'sheets_add_sheet': {
      const sheetId = args.spreadsheet_id as string;
      const title = args.title as string;
      const url = `${SHEETS_BASE}/${encodeURIComponent(sheetId)}:batchUpdate`;
      const result = await googleWrite('POST', url, {
        requests: [{ addSheet: { properties: { title } } }],
      }, agentId, agentName, 'sheets_add_sheet', { spreadsheetId: sheetId, title }, undefined, slot);
      if (!result.ok) return `Error adding sheet: ${result.error}`;
      const data = result.data as { replies?: Array<{ addSheet?: { properties?: { sheetId?: number; title?: string } } }> };
      const newSheet = data?.replies?.[0]?.addSheet?.properties;
      return `Sheet "${newSheet?.title ?? title}" added${newSheet?.sheetId !== undefined ? ` (sheet_id: ${newSheet.sheetId})` : ''}`;
    }

    case 'sheets_delete_sheet': {
      const spreadsheetId = args.spreadsheet_id as string;
      const sheetIdNum = args.sheet_id as number;
      const url = `${SHEETS_BASE}/${encodeURIComponent(spreadsheetId)}:batchUpdate`;
      const result = await googleWrite('POST', url, {
        requests: [{ deleteSheet: { sheetId: sheetIdNum } }],
      }, agentId, agentName, 'sheets_delete_sheet', { spreadsheetId, sheetId: sheetIdNum }, undefined, slot);
      if (!result.ok) return `Error deleting sheet: ${result.error}`;
      return `Sheet ${sheetIdNum} deleted from spreadsheet ${spreadsheetId}.`;
    }

    case 'sheets_format': {
      const sheetId = args.spreadsheet_id as string;
      const range = args.range as string;
      // Resolve the range into a GridRange via the Sheets metadata.
      // Range is in A1 notation like 'Sheet1!A1:D10'; we need sheet ID + indices.
      const metaUrl = `${SHEETS_BASE}/${encodeURIComponent(sheetId)}?fields=sheets.properties(sheetId,title)`;
      const meta = await googleRead(metaUrl, agentId, agentName, 'sheets_format:meta', { spreadsheetId: sheetId }, slot);
      if (!meta.ok) return `Error reading spreadsheet metadata: ${meta.error}`;
      const sheets = (meta.data as { sheets?: Array<{ properties: { sheetId: number; title: string } }> }).sheets ?? [];
      const gridRange = a1ToGridRange(range, sheets);
      if ('error' in gridRange) return `Error parsing range "${range}": ${gridRange.error}`;

      const cellFormat: Record<string, unknown> = {};
      const textFormat: Record<string, unknown> = {};
      const fieldsList: string[] = [];

      if (typeof args.bold === 'boolean') { textFormat.bold = args.bold; fieldsList.push('userEnteredFormat.textFormat.bold'); }
      if (typeof args.italic === 'boolean') { textFormat.italic = args.italic; fieldsList.push('userEnteredFormat.textFormat.italic'); }
      if (typeof args.underline === 'boolean') { textFormat.underline = args.underline; fieldsList.push('userEnteredFormat.textFormat.underline'); }
      if (typeof args.text_color === 'string') {
        const rgb = hexToRgb(args.text_color);
        if (rgb) { textFormat.foregroundColor = rgb; fieldsList.push('userEnteredFormat.textFormat.foregroundColor'); }
      }
      if (Object.keys(textFormat).length > 0) cellFormat.textFormat = textFormat;
      if (typeof args.background_color === 'string') {
        const rgb = hexToRgb(args.background_color);
        if (rgb) { cellFormat.backgroundColor = rgb; fieldsList.push('userEnteredFormat.backgroundColor'); }
      }
      if (typeof args.horizontal_alignment === 'string') {
        cellFormat.horizontalAlignment = args.horizontal_alignment;
        fieldsList.push('userEnteredFormat.horizontalAlignment');
      }
      if (typeof args.number_format === 'string') {
        const patterns: Record<string, string> = {
          NUMBER: '#,##0.00', CURRENCY: '"$"#,##0.00', PERCENT: '0.00%',
          DATE: 'yyyy-mm-dd', TIME: 'hh:mm:ss', DATETIME: 'yyyy-mm-dd hh:mm:ss', TEXT: '@',
        };
        // The Sheets API spells the date-and-time type DATE_TIME.
        const type = args.number_format === 'DATETIME' ? 'DATE_TIME' : args.number_format;
        cellFormat.numberFormat = { type, pattern: patterns[args.number_format] ?? '' };
        fieldsList.push('userEnteredFormat.numberFormat');
      }

      if (Object.keys(cellFormat).length === 0) {
        return 'Error: no formatting properties were set. Pass at least one of bold/italic/underline/text_color/background_color/horizontal_alignment/number_format.';
      }

      const url = `${SHEETS_BASE}/${encodeURIComponent(sheetId)}:batchUpdate`;
      const result = await googleWrite('POST', url, {
        requests: [{
          repeatCell: {
            range: gridRange,
            cell: { userEnteredFormat: cellFormat },
            fields: fieldsList.join(','),
          },
        }],
      }, agentId, agentName, 'sheets_format', { spreadsheetId: sheetId, range, fields: fieldsList }, undefined, slot);
      if (!result.ok) return `Error formatting cells: ${result.error}`;
      return `Formatted range ${range} (applied: ${fieldsList.map(f => f.split('.').pop()).join(', ')}).`;
    }

    default:
      return `Unknown Google write tool: ${name}`;
  }
}

// ── Helpers for sheets_format ──

export function hexToRgb(hex: string): { red: number; green: number; blue: number } | null {
  let h = hex.trim().replace(/^#/, '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  return {
    red: parseInt(h.slice(0, 2), 16) / 255,
    green: parseInt(h.slice(2, 4), 16) / 255,
    blue: parseInt(h.slice(4, 6), 16) / 255,
  };
}

function colLettersToIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) {
    n = n * 26 + (ch.charCodeAt(0) - 64);
  }
  return n - 1;
}

export function a1ToGridRange(
  a1: string,
  sheets: Array<{ properties: { sheetId: number; title: string } }>,
): { sheetId: number; startRowIndex: number; endRowIndex: number; startColumnIndex: number; endColumnIndex: number } | { error: string } {
  // A1 form: 'SheetName!A1:D10' or just 'A1:D10' (defaults to first sheet)
  const m = a1.match(/^(?:(?:'((?:[^']|'')+)'|([^'!]+))!)?([A-Za-z]+)(\d+)(?::([A-Za-z]+)(\d+))?$/);
  if (!m) return { error: `could not parse "${a1}" - expected A1 notation like "Sheet1!A1:D10".` };
  const [, quotedName, unquotedName, startCol, startRow, endCol, endRow] = m;
  const sheetName = quotedName !== undefined ? quotedName.replace(/''/g, "'") : unquotedName;
  const sheet = sheetName
    ? sheets.find(s => s.properties.title === sheetName)
    : sheets[0];
  if (!sheet) return { error: `sheet "${sheetName ?? '<default>'}" not found in spreadsheet.` };
  const startRowIdx = parseInt(startRow, 10) - 1;
  const startColIdx = colLettersToIndex(startCol);
  const endRowIdx = endRow ? parseInt(endRow, 10) : startRowIdx + 1;
  const endColIdx = endCol ? colLettersToIndex(endCol) + 1 : startColIdx + 1;
  return {
    sheetId: sheet.properties.sheetId,
    startRowIndex: startRowIdx,
    endRowIndex: endRowIdx,
    startColumnIndex: startColIdx,
    endColumnIndex: endColIdx,
  };
}
