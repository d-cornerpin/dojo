// ════════════════════════════════════════
// Microsoft 365 WRITE Tools
// ════════════════════════════════════════

import { formatForPlainTextChannel } from '@dojo/shared';
import { noteReplyTarget } from '../agent/v2/outbound.js';
import type { ToolDefinition } from '../agent/tools/types.js';
import { msGraphRead, msGraphWrite, calendarPrefix, drivePrefix, graphFetch } from './client.js';
import { writeToolReceipt } from '../receipts/store.js';
import { graphSendHeaders, recordPlatformSend } from '../services/platform-sends.js';
import { toRfc3339WithOffset } from '../services/rfc3339-offset.js';
import { sendMarkedDraft, draftRecipientsNote, draftRecipientsForReceipt } from './send-as-draft.js';
import { getPrimaryAgentName } from '../config/platform.js';
import { safeAttachmentName, saveReceivedAttachment } from '../services/safe-attachment-name.js';
import {
  type LocalAttachment,
  readLocalAttachments,
  partitionForOutlook,
  formatSize,
  currentMonthFolderName,
  ATTACHMENTS_ROOT_FOLDER,
} from '../services/email-attachments.js';
import type { AccountSlot } from './auth.js';
import { SIMPLE_UPLOAD_MAX_BYTES, downloadDriveFile, uploadDriveFile } from './onedrive-chunk.js';
import { moveToFolder } from './outlook-conversation.js';
import { CALENDAR_NOTHING_TO_CHANGE } from '../agent/tools/nothing-to-change.js';
import { ownCalendarNote, sendsAs } from '../agent/tools/sends-as.js';
import { eventTimesNote } from '../services/format-time.js';
import { odataQuoted } from './odata.js';
import { escapeHtml } from '../services/escape-html.js';

// ── Tool Definitions ──

export const microsoftWriteToolDefinitions: ToolDefinition[] = [
  {
    name: 'outlook_send',
    description: 'Send an email from the connected Microsoft account (Outlook). Supports attachments, pass an array of absolute local file paths. Files go inline while their total stays within 3MB; any file over 3MB, or past that total, is uploaded to OneDrive (folder "DOJO Email Attachments/<YYYY-MM>") and the recipient gets a shareable link appended to the body.',
    effects: [{ kind: 'send', from: 'args.to' }, { kind: 'fs_read', from: 'args.attachments[]', leaves: true }],
    input_schema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient email address (or comma-separated list)' },
        subject: { type: 'string', description: 'Email subject line' },
        body: { type: 'string', description: 'Email body text' },
        cc: { type: 'string', description: 'CC recipients (comma-separated)' },
        attachments: { type: 'array', items: { type: 'string' }, description: 'Optional array of absolute local file paths to attach. Files go inline while their total stays within 3MB; any file over 3MB, or past that total, is sent as a OneDrive link.' },
      },
      required: ['to', 'subject', 'body'],
    },
  },
  {
    name: 'outlook_reply',
    description: 'Reply to an existing Outlook email thread. When the mail that started this turn came to your own mailbox from a known contact, new or a reply, do not call this for it: your written reply is sent on its thread. Call it for any other mail or thread, or for attachments or reply_all. Supports attachments, same rules as outlook_send (files go inline while their total stays within 3MB; any file over 3MB, or past that total, is sent as a OneDrive link).',
    effects: [
      { kind: 'send', from: 'derived:the sender of args.message_id' },
      { kind: 'fs_read', from: 'args.attachments[]', leaves: true },
    ],
    input_schema: {
      type: 'object',
      properties: {
        message_id: { type: 'string', description: 'Message ID to reply to' },
        body: { type: 'string', description: 'Reply body text' },
        reply_all: { type: 'boolean', description: 'Reply to all recipients (default: false)' },
        attachments: { type: 'array', items: { type: 'string' }, description: 'Optional array of absolute local file paths to attach. Files go inline while their total stays within 3MB; any file over 3MB, or past that total, is sent as a OneDrive link.' },
      },
      required: ['message_id', 'body'],
    },
  },
  {
    name: 'outlook_forward',
    description: 'Forward an Outlook email to new recipients. The original message\'s attachments are preserved automatically by Graph. You can also add NEW attachments via the `attachments` parameter; same rule applies: files go inline while their total stays within 3MB; any file over 3MB, or past that total, is sent as a OneDrive link.',
    effects: [{ kind: 'send', from: 'args.to' }, { kind: 'fs_read', from: 'args.attachments[]', leaves: true }],
    input_schema: {
      type: 'object',
      properties: {
        message_id: { type: 'string', description: 'Message ID to forward' },
        to: { type: 'string', description: 'Forward to this email address' },
        body: { type: 'string', description: 'Additional text to include' },
        attachments: { type: 'array', items: { type: 'string' }, description: 'Optional array of absolute local file paths to attach IN ADDITION to the original message\'s attachments (which Graph preserves automatically). Files go inline while their total stays within 3MB; any file over 3MB, or past that total, is sent as a OneDrive link.' },
      },
      required: ['message_id', 'to'],
    },
  },
  {
    // See the twin note on `gmail_draft`: this reaches
    // nobody. It creates a draft in the mailbox and stops, so it passes the
    // integration WRITE grant and consults no channel grant.
    name: 'outlook_draft',
    description: 'Create a DRAFT email in the connected Microsoft account\'s Drafts folder. This sends nothing: the draft sits in Drafts until a person opens it and presses Send themselves. Use it to prepare a message for the user to review and send, and whenever you want a mail written but the decision to send it left with them. For a NEW message pass `to` and `subject`. To draft a REPLY on an existing thread pass `reply_to_message_id` instead: Outlook builds the reply draft on that conversation, pre-addressed and quoting the original. Supports attachments on the same rules as outlook_send (files go inline while their total stays within 3MB; any file over 3MB, or past that total, is sent as a OneDrive link).',
    effects: [{ kind: 'fs_read', from: 'args.attachments[]', leaves: true }],
    input_schema: {
      type: 'object',
      properties: {
        body: { type: 'string', description: 'Draft body text' },
        to: { type: 'string', description: 'Recipient email address (or comma-separated list). Required for a NEW draft; Outlook fills it from the original message when replying.' },
        subject: { type: 'string', description: 'Subject line. Required for a NEW draft; Outlook fills it from the original message when replying.' },
        reply_to_message_id: { type: 'string', description: 'Draft a reply on this message\'s conversation instead of starting a new one.' },
        reply_all: { type: 'boolean', description: 'When replying, address every recipient of the original, not just its sender (default: false)' },
        cc: { type: 'string', description: 'CC recipients (comma-separated). New drafts only.' },
        attachments: { type: 'array', items: { type: 'string' }, description: 'Optional array of absolute local file paths to attach. Files go inline while their total stays within 3MB; any file over 3MB, or past that total, is sent as a OneDrive link.' },
      },
      required: ['body'],
    },
  },
  {
    name: 'calendar_create_ms',
    description: 'Create a new Microsoft Calendar event. Defaults to your default calendar; pass calendar_id to add to a shared calendar where you have write access (use calendar_list_ms to find IDs and check canEdit). Pass the event name as `title` (preferred) - `subject` (Microsoft API field name) and `summary` (Google API field name) are also accepted as aliases.',
    effects: [{ kind: 'send', from: 'args.attendees[]' }],
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Event title (preferred). Aliases `subject` and `summary` also accepted.' },
        subject: { type: 'string', description: 'Alias for `title` (matches Microsoft Graph field name).' },
        summary: { type: 'string', description: 'Alias for `title` (matches Google Calendar field name; accepted for cross-provider portability).' },
        start: { type: 'string', description: "Start datetime (ISO 8601, e.g., '2026-03-25T10:00:00')" },
        end: { type: 'string', description: 'End datetime (ISO 8601)' },
        timezone: { type: 'string', description: "Optional IANA timezone (e.g. 'America/Los_Angeles') applied to `start`/`end`. Defaults to the host timezone." },
        description: { type: 'string', description: 'Event description' },
        attendees: { type: 'array', items: { type: 'string' }, description: 'Attendee email addresses' },
        location: { type: 'string', description: 'Event location' },
        calendar_id: { type: 'string', description: 'Calendar to target. Two forms: (1) a calendar UUID from calendar_list_ms; (2) an email address for direct delegate access to a shared calendar (e.g., "owner@example.com"). Defaults to your default calendar.' },
      },
      required: ['start', 'end'],
    },
  },
  {
    name: 'calendar_update_ms',
    description: 'Update an existing Microsoft Calendar event. Pass calendar_id if the event lives on a shared calendar. Pass the new event name as `title` (preferred); `subject` and `summary` are accepted aliases.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        event_id: { type: 'string', description: 'Calendar event ID' },
        title: { type: 'string', description: 'New event title (preferred). Aliases `subject` and `summary` also accepted.' },
        subject: { type: 'string', description: 'Alias for `title`.' },
        summary: { type: 'string', description: 'Alias for `title`.' },
        start: { type: 'string', description: 'New start datetime' },
        end: { type: 'string', description: 'New end datetime' },
        timezone: { type: 'string', description: "Optional IANA timezone (e.g. 'America/Los_Angeles') applied to `start`/`end`. Defaults to the host timezone." },
        description: { type: 'string', description: 'New description' },
        calendar_id: { type: 'string', description: 'Calendar to target. Two forms: (1) a calendar UUID from calendar_list_ms; (2) an email address for direct delegate access to a shared calendar (e.g., "owner@example.com"). Defaults to your default calendar.' },
      },
      required: ['event_id'],
    },
  },
  {
    name: 'calendar_delete_ms',
    description: 'Delete a Microsoft Calendar event. Pass calendar_id if the event lives on a shared calendar.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        event_id: { type: 'string', description: 'Calendar event ID to delete' },
        calendar_id: { type: 'string', description: 'Calendar to target. Two forms: (1) a calendar UUID from calendar_list_ms; (2) an email address for direct delegate access to a shared calendar (e.g., "owner@example.com"). Defaults to your default calendar.' },
      },
      required: ['event_id'],
    },
  },
  {
    name: 'onedrive_create_folder',
    description: 'Create a new folder. Defaults to your personal OneDrive root; pass drive_id to create in a shared OneDrive item or SharePoint document library.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Folder name to create' },
        parent_folder_id: { type: 'string', description: 'ID of the parent folder to create inside (omit to create in the drive root)' },
        drive_id: { type: 'string', description: 'Drive to create the folder in. Defaults to your personal OneDrive.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'onedrive_upload',
    description: 'Upload a file. Defaults to your personal OneDrive; pass drive_id to upload to a shared drive or SharePoint library. Handles files of any size using resumable upload sessions.',
    effects: [{ kind: 'fs_read', from: 'args.file_path', leaves: true }],
    input_schema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Local file path to upload' },
        name: { type: 'string', description: 'Name for the file in OneDrive (defaults to local filename)' },
        folder_id: { type: 'string', description: 'Upload to a specific folder (omit for the drive root)' },
        drive_id: { type: 'string', description: 'Drive to upload to. Defaults to your personal OneDrive.' },
      },
      required: ['file_path'],
    },
  },
  {
    name: 'teams_create_chat',
    description: 'Create a new Teams 1:1 or group chat. Returns the chat_id so you can immediately send a message with teams_send_message. Use this when you need to message someone for the first time and do not have a chat_id yet. Requires a Microsoft work/school account (Entra ID).',
    effects: [{ kind: 'send', from: 'args.members[]' }],
    input_schema: {
      type: 'object',
      properties: {
        members: {
          type: 'array',
          items: { type: 'string' },
          description: 'Email address(es) of the person or people to add to the chat. For a 1:1 chat, provide exactly one email. For a group chat, provide two or more.',
        },
        topic: {
          type: 'string',
          description: 'Chat topic/name (required for group chats, optional for 1:1)',
        },
      },
      required: ['members'],
    },
  },
  {
    name: 'teams_send_message',
    description: 'Send a message to a Teams chat. **Replies to inbound Teams DMs auto-route via the engine, you do NOT need to call this tool to reply.** Just write your reply text; the engine sends it back to the inbound chat.\n\n**DEFAULT-CHANNEL RULE, When the person you are talking to is on the dashboard, their reply belongs in the dashboard.** Do not call this tool to "also share this on Teams" unless they asked for Teams or you judge it is warranted. The [Turn context] block says who you are talking to and where your written reply goes.\n\nCall this tool only when:\n\n- **Starting a new chat** with someone (use teams_create_chat first if you don\'t have a chat_id)\n- **Replying to a DIFFERENT chat** than the inbound that triggered this turn\n- **Sending in a group chat** where you\'ve decided to participate proactively\n- **PROACTIVE outreach** where the turn was NOT triggered by a user message at all (scheduled task, watchdog event, etc.), "proactive" does NOT mean "I am choosing to additionally send via another channel"\n\nRequires a Microsoft work/school account (Entra ID). Not available on personal Microsoft accounts.',
    effects: [{ kind: 'send', from: 'derived:the members of args.chat_id' }],
    input_schema: {
      type: 'object',
      properties: {
        chat_id: { type: 'string', description: 'Teams chat ID (from teams_read_messages or teams_create_chat)' },
        message: { type: 'string', description: 'Message text to send' },
      },
      required: ['chat_id', 'message'],
    },
  },
  {
    name: 'onedrive_share',
    description: 'Share a file or folder with someone via a sharing link or direct permission. Defaults to your personal OneDrive; pass drive_id to share an item on a shared drive or SharePoint library (subject to your permissions there).',
    effects: [{ kind: 'send', from: 'args.email' }],
    input_schema: {
      type: 'object',
      properties: {
        file_id: { type: 'string', description: 'File or folder ID to share' },
        email: { type: 'string', description: 'Email address to share with: that person is added and emailed an invitation. Omit for an anonymous link.' },
        role: { type: 'string', enum: ['read', 'write'], description: "Permission level (default: 'read')" },
        type: { type: 'string', enum: ['link', 'invite'], description: "Share method (default: 'link'). With an email, both invite that person. Without one, 'link' makes an anonymous link and 'invite' is an error." },
        drive_id: { type: 'string', description: 'Drive the item lives on. Defaults to your personal OneDrive.' },
      },
      required: ['file_id'],
    },
  },
  {
    name: 'outlook_mark_read',
    description: 'Mark an Outlook email as read or unread.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        message_id: { type: 'string', description: 'Outlook message ID' },
        is_read: { type: 'boolean', description: 'true to mark as read, false to mark as unread (default: true)' },
      },
      required: ['message_id'],
    },
  },
  {
    name: 'outlook_delete',
    description: 'Delete an Outlook email (moves to Deleted Items, not permanent).',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        message_id: { type: 'string', description: 'Outlook message ID to delete' },
      },
      required: ['message_id'],
    },
  },
  {
    name: 'outlook_download_attachment',
    description: 'Download an email attachment to local disk. Use outlook_list_attachments first to get the attachment ID.',
    effects: [{ kind: 'fs_write', from: 'args.save_path', aside: true }],
    input_schema: {
      type: 'object',
      properties: {
        message_id: { type: 'string', description: 'Outlook message ID' },
        attachment_id: { type: 'string', description: 'Attachment ID (from outlook_list_attachments)' },
        save_path: { type: 'string', description: 'Local path to save the file (defaults to ~/.dojo/uploads/<agent>/{filename})' },
      },
      required: ['message_id', 'attachment_id'],
    },
  },
  {
    name: 'teams_download_attachment',
    description: 'Download a Teams chat-message attachment to local disk. Most Teams attachments are SharePoint-backed file references; this tool resolves the share link and saves the bytes. Use teams_list_attachments first to discover the attachment ID. Returns the saved path plus a follow-up hint based on file type.',
    effects: [{ kind: 'fs_write', from: 'args.save_path', aside: true }],
    input_schema: {
      type: 'object',
      properties: {
        chat_id: { type: 'string', description: 'Teams chat ID (from teams_list_chats)' },
        message_id: { type: 'string', description: 'Teams message ID (from teams_read_messages)' },
        attachment_id: { type: 'string', description: 'Attachment ID (from teams_list_attachments)' },
        save_path: { type: 'string', description: 'Local path to save the file (defaults to ~/.dojo/uploads/<agent>/{filename})' },
      },
      required: ['chat_id', 'message_id', 'attachment_id'],
    },
  },
  {
    name: 'onedrive_download',
    description: 'Save any OneDrive file (PDF, picture, Word, Excel, any type) onto this Mac so file_read and the local tools can work on it. Reads from the account\'s own drive, or from the shared drive or SharePoint library named by drive_id. To change a Word, Excel or PowerPoint file, use the Office tools with file_id (and drive_id) instead of downloading a copy.',
    effects: [{ kind: 'fs_write', from: 'args.save_path', aside: true }],
    input_schema: {
      type: 'object',
      properties: {
        file_id: { type: 'string', description: 'OneDrive file ID (from onedrive_list or onedrive_search)' },
        drive_id: { type: 'string', description: 'Drive the file lives on. Defaults to your personal OneDrive.' },
        save_path: { type: 'string', description: 'Local path to save the file (defaults to ~/.dojo/uploads/<agent>/{filename})' },
      },
      required: ['file_id'],
    },
  },
  {
    name: 'calendar_respond_invite_ms',
    description: 'Accept, decline, or tentatively accept a Microsoft Calendar meeting invite (RSVP to an event you were invited to). For accepting access to someone else\'s SHARED CALENDAR, use calendar_accept_share_ms instead.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        event_id: { type: 'string', description: 'Calendar event ID (from calendar_agenda_ms or calendar_search_ms)' },
        response: { type: 'string', enum: ['accept', 'decline', 'tentative'], description: 'Your response to the invite' },
        comment: { type: 'string', description: 'Optional message to include with your response' },
      },
      required: ['event_id', 'response'],
    },
  },
  {
    name: 'calendar_accept_share_ms',
    description: "Accept a pending calendar-sharing invitation email (someone shared their calendar with you). Use calendar_share_invites_ms first to find the message_id of the pending invite. After accepting, the shared calendar appears in calendar_list_ms and can be operated on via the calendar_id parameter on the other Microsoft calendar tools. Microsoft Graph's programmatic acceptance support is limited, if this tool returns an unsupported error, the user will need to accept via the Outlook web/desktop UI; once accepted there, the calendar is accessible via the same tools.",
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        message_id: { type: 'string', description: 'ID of the calendar-share invitation email (from calendar_share_invites_ms)' },
      },
      required: ['message_id'],
    },
  },
  {
    name: 'onedrive_delete',
    description: 'Delete a file or folder. Defaults to your personal OneDrive; pass drive_id for a shared drive or SharePoint library.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        file_id: { type: 'string', description: 'File or folder ID to delete' },
        drive_id: { type: 'string', description: 'Drive the item lives on. Defaults to your personal OneDrive.' },
      },
      required: ['file_id'],
    },
  },
  {
    name: 'onedrive_move',
    description: 'Move or rename a file or folder. Provide new_name to rename, new_parent_id to move, or both. Defaults to your personal OneDrive.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        file_id: { type: 'string', description: 'File or folder ID' },
        new_name: { type: 'string', description: 'New name for the item (omit to keep current name)' },
        new_parent_id: { type: 'string', description: 'ID of the destination folder (omit to keep in current location)' },
        drive_id: { type: 'string', description: 'Drive the item lives on. Defaults to your personal OneDrive.' },
      },
      required: ['file_id'],
    },
  },
  {
    name: 'onedrive_upload_batch',
    description: 'Upload multiple files in a single tool call. Defaults to your personal OneDrive; pass drive_id to upload to a shared drive or SharePoint library. Handles files of any size. Returns a summary of successes and failures.',
    effects: [{ kind: 'fs_read', from: 'args.file_paths[]', leaves: true }],
    input_schema: {
      type: 'object',
      properties: {
        file_paths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Array of local file paths to upload',
        },
        folder_id: { type: 'string', description: 'Upload to a specific folder ID (omit for the drive root)' },
        drive_id: { type: 'string', description: 'Drive to upload to. Defaults to your personal OneDrive.' },
      },
      required: ['file_paths'],
    },
  },
  {
    name: 'online_meeting_create',
    description: "Create a Teams online meeting and get a join URL. Use this when you need to give someone a Teams link, typically right before calendar_create_ms so the meeting URL can be added to the event description. Subject, start, and end are required.",
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        subject: { type: 'string', description: 'Meeting subject / title' },
        start: { type: 'string', description: "Start datetime (ISO 8601, e.g., '2026-05-10T14:00:00Z')" },
        end: { type: 'string', description: 'End datetime (ISO 8601)' },
      },
      required: ['subject', 'start', 'end'],
    },
  },
  {
    name: 'online_meeting_update',
    description: 'Update a Teams online meeting (subject, start, end). The join URL stays the same.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        meeting_id: { type: 'string', description: 'Online meeting ID (from online_meeting_create or online_meeting_get)' },
        subject: { type: 'string', description: 'New subject' },
        start: { type: 'string', description: 'New start datetime (ISO 8601)' },
        end: { type: 'string', description: 'New end datetime (ISO 8601)' },
      },
      required: ['meeting_id'],
    },
  },
  {
    name: 'online_meeting_delete',
    description: 'Delete a Teams online meeting. The join URL becomes invalid. Use this when canceling a meeting you previously created with online_meeting_create.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        meeting_id: { type: 'string', description: 'Online meeting ID to delete' },
      },
      required: ['meeting_id'],
    },
  },
  {
    name: 'teams_send_channel_message',
    description: 'Post a message to a Microsoft Teams channel. Requires Entra ID. Use teams_list_teams then teams_list_channels to get the IDs.',
    effects: [{ kind: 'send', from: 'derived:the members of args.channel_id' }],
    input_schema: {
      type: 'object',
      properties: {
        team_id: { type: 'string', description: 'Team ID (from teams_list_teams)' },
        channel_id: { type: 'string', description: 'Channel ID (from teams_list_channels)' },
        message: { type: 'string', description: 'Message text to post' },
      },
      required: ['team_id', 'channel_id', 'message'],
    },
  },
  // ── Outlook categories (colored tags) ──
  {
    name: 'outlook_categories_set',
    description: 'Set the Outlook color categories on an email. Replaces all existing categories on the message with the list you provide; pass an empty array to clear all categories. Category names are user-defined; common defaults include "Red Category", "Yellow Category", etc. Categories work cross-Outlook (web, desktop, mobile).',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        message_id: { type: 'string', description: 'Outlook message ID.' },
        categories: { type: 'array', items: { type: 'string' }, description: 'Category names to set on the message. Empty array clears all categories.' },
      },
      required: ['message_id', 'categories'],
    },
    fields: { categories: { allowEmpty: true } },   // [] clears all categories
  },
  // ── OneDrive version history ──
  {
    name: 'onedrive_versions_restore',
    description: 'Restore an old version of a OneDrive file. The current version is preserved as a new version, so this is non-destructive. Use onedrive_versions_list to find version IDs.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        file_id: { type: 'string', description: 'OneDrive item ID.' },
        version_id: { type: 'string', description: 'Version ID to restore (from onedrive_versions_list).' },
      },
      required: ['file_id', 'version_id'],
    },
  },
  // ── Outlook mail folders ──
  {
    name: 'outlook_create_folder',
    description: 'Create a new mail folder in Outlook. Pass `name` for the display name; optionally pass `parent_folder_id` to nest it inside an existing folder (otherwise it lives at the top level). Use outlook_list_folders to find parent IDs.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Folder display name (e.g., "Receipts").' },
        parent_folder_id: { type: 'string', description: 'Optional parent folder ID. Omit to create at top level.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'outlook_move_to_folder',
    description: 'Move an Outlook email into a specific folder. Get folder IDs from outlook_list_folders. Moving to archive or deleteditems takes the message\'s conversation, the messages in the same folder as it (sent copies and drafts stay put); pass this_message_only=true for just one message; any other folder moves one message unless you pass conversation_id (the "Conversation:" id the mail reads print; every message of it moves, except that to archive or deleteditems the sent copies and drafts stay put). Moved messages get new IDs.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        message_id: { type: 'string', description: 'Outlook message ID to move. A move to archive or deleteditems takes the message\'s conversation (the messages in its folder) unless this_message_only is true.' },
        conversation_id: { type: 'string', description: 'Move this whole conversation (the "Conversation:" id the mail reads print) instead of one message. To archive or deleteditems, Sent Items and Drafts copies stay put. Give this or message_id.' },
        this_message_only: { type: 'boolean', description: 'true = move just this one message even to archive or deleteditems.' },
        folder_id: { type: 'string', description: 'Destination folder ID (from outlook_list_folders), or archive / deleteditems.' },
      },
      required: ['folder_id'],
    },
  },
  // ── Microsoft To Do (Tasks) ──
  {
    name: 'tasks_create_list',
    description: 'Create a new Microsoft To Do task list (e.g., "Groceries", "Project Foo"). Returns the new list ID for immediate use with tasks_create. Use sparingly: most users only need their default list plus a small number of named lists.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Display name for the new task list.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'tasks_create',
    description: 'Create a Microsoft To Do task. Defaults to the user\'s primary "Tasks" list; pass list_id to target a specific list (get IDs from tasks_list_lists). Title accepts aliases `title`, `summary`, `subject`. Optionally set body (description), due date (ISO 8601), and importance (low/normal/high).',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Task title (preferred). Aliases `summary` and `subject` also accepted.' },
        summary: { type: 'string', description: 'Alias for `title`.' },
        subject: { type: 'string', description: 'Alias for `title`.' },
        body: { type: 'string', description: 'Optional task body / description text.' },
        due: { type: 'string', description: "Optional due datetime (ISO 8601, e.g., '2026-05-30T17:00:00')." },
        importance: { type: 'string', enum: ['low', 'normal', 'high'], description: 'Optional priority (default: normal).' },
        list_id: { type: 'string', description: 'Task list to create the task in. Omit to use the default list.' },
      },
      required: [],
    },
  },
  {
    name: 'tasks_update',
    description: 'Update a Microsoft To Do task. Pass list_id (or omit to use the default list) plus task_id, then any fields you want to change. Title accepts aliases `title`/`summary`/`subject`. To set a status (notStarted/inProgress/completed/waitingOnOthers/deferred), use the `status` field; to mark complete from "open", tasks_complete is shorter.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        task_id: { type: 'string', description: 'Task ID to update (from tasks_list).' },
        list_id: { type: 'string', description: 'Task list the task lives on. Omit to use the default list.' },
        title: { type: 'string', description: 'New title (preferred). Aliases `summary` and `subject` also accepted.' },
        summary: { type: 'string', description: 'Alias for `title`.' },
        subject: { type: 'string', description: 'Alias for `title`.' },
        body: { type: 'string', description: 'New body / description text.' },
        due: { type: 'string', description: 'New due datetime (ISO 8601). Pass empty string to clear the due date.' },
        importance: { type: 'string', enum: ['low', 'normal', 'high'], description: 'New priority.' },
        status: { type: 'string', enum: ['notStarted', 'inProgress', 'completed', 'waitingOnOthers', 'deferred'], description: 'New status.' },
      },
      required: ['task_id'],
    },
  },
  {
    name: 'tasks_complete',
    description: 'Mark a Microsoft To Do task as completed. Pass task_id and (optionally) list_id. Convenience wrapper around tasks_update with status="completed".',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        task_id: { type: 'string', description: 'Task ID to complete (from tasks_list).' },
        list_id: { type: 'string', description: 'Task list the task lives on. Omit to use the default list.' },
      },
      required: ['task_id'],
    },
  },
  {
    name: 'tasks_delete',
    description: 'Delete a Microsoft To Do task. Pass task_id and (optionally) list_id. Deletion is permanent; if you might want it back, use tasks_complete instead.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        task_id: { type: 'string', description: 'Task ID to delete (from tasks_list).' },
        list_id: { type: 'string', description: 'Task list the task lives on. Omit to use the default list.' },
      },
      required: ['task_id'],
    },
  },
  // ── Microsoft Contacts (Outlook address book) ──
  {
    name: 'contacts_create',
    description: 'Create a contact in the user\'s Microsoft Outlook address book. Provide at minimum a name (use `name`, `display_name`, or first_name + last_name). Email and phone accept either a single string (most common - sets the primary entry) or an array for multiples. Company, job title, and notes optional.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Full display name. Alias: `display_name`. If omitted, the contact name is built from first_name + last_name.' },
        display_name: { type: 'string', description: 'Alias for `name`.' },
        first_name: { type: 'string', description: 'Given (first) name. Optional if `name` is set.' },
        last_name: { type: 'string', description: 'Surname (last) name. Optional if `name` is set.' },
        email: { type: 'string', description: 'Primary email address. For multiple, use `emails` instead.' },
        emails: { type: 'array', items: { type: 'string' }, description: 'Multiple email addresses (alternative to single `email`).' },
        phone: { type: 'string', description: 'Primary phone (saved as mobile). For multiple, use `phones` to set business phones.' },
        phones: { type: 'array', items: { type: 'string' }, description: 'Multiple phone numbers (saved as business phones; primary `phone` is still saved as mobile if provided).' },
        company: { type: 'string', description: 'Company name.' },
        job_title: { type: 'string', description: 'Job title.' },
        notes: { type: 'string', description: 'Personal notes about the contact.' },
      },
      required: [],
    },
  },
  {
    name: 'contacts_update',
    description: 'Update an existing Microsoft contact by ID. Same field rules as contacts_create. Only pass the fields you want to change; everything else is left alone. Pass `email=""` (or similar empty) to CLEAR a field.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        contact_id: { type: 'string', description: 'Contact ID (from contacts_search or contacts_list).' },
        name: { type: 'string', description: 'New display name. Alias: `display_name`.' },
        display_name: { type: 'string', description: 'Alias for `name`.' },
        first_name: { type: 'string', description: 'New given name.' },
        last_name: { type: 'string', description: 'New surname.' },
        email: { type: 'string', description: 'New primary email; the other addresses stay (empty string removes only the primary).' },
        emails: { type: 'array', items: { type: 'string' }, description: 'Replace all email addresses with this list.' },
        phone: { type: 'string', description: 'New mobile phone (or empty string to clear).' },
        phones: { type: 'array', items: { type: 'string' }, description: 'Replace business phones with this list.' },
        company: { type: 'string', description: 'New company name.' },
        job_title: { type: 'string', description: 'New job title.' },
        notes: { type: 'string', description: 'New personal notes.' },
      },
      required: ['contact_id'],
    },
  },
  {
    name: 'contacts_delete',
    description: 'Delete a contact from the user\'s Microsoft Outlook address book. Permanent.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        contact_id: { type: 'string', description: 'Contact ID to delete (from contacts_search or contacts_list).' },
      },
      required: ['contact_id'],
    },
  },
  // ── Microsoft OneNote (write side) ──
  {
    name: 'onenote_create_page',
    description: 'Create a new page in a OneNote section. Pass section_id (from onenote_list_sections) plus a title and the body. Body can be either plain text (auto-wrapped as a paragraph) or raw HTML (use html=true to skip wrapping). OneNote stores pages as HTML; the title shows up as the page heading.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        section_id: { type: 'string', description: 'Section to create the page in (from onenote_list_sections).' },
        title: { type: 'string', description: 'Page title (also becomes the visible H1 at the top of the page).' },
        body: { type: 'string', description: 'Page body. Plain text is auto-wrapped in a paragraph; pass html=true to provide raw HTML instead.' },
        html: { type: 'boolean', description: 'If true, `body` is treated as raw HTML (you control the markup). If false or omitted, body is wrapped as a plain-text paragraph.' },
      },
      required: ['section_id', 'title'],
    },
  },
  {
    name: 'onenote_append_page',
    description: 'Append content to an existing OneNote page. OneNote uses a PATCH command pattern: pass the page_id and the content to append (plain text or HTML). Useful for journals, ongoing notes, status logs. Pass html=true to append raw HTML, otherwise body is wrapped as a plain-text paragraph.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        page_id: { type: 'string', description: 'Page ID to append to (from onenote_list_pages).' },
        body: { type: 'string', description: 'Content to append. Plain text is auto-wrapped; pass html=true for raw HTML.' },
        html: { type: 'boolean', description: 'If true, `body` is treated as raw HTML. Default false (text is wrapped as a paragraph).' },
      },
      required: ['page_id', 'body'],
    },
  },
];

// ── user_* send tool variants ──
// Mirrors USER_SLOT_SEND_TOOLS in google/tools-write.ts. Gated by
// isMsEmailSendingEnabled('user') in the executor below. Off by default.
const USER_SLOT_SEND_TOOLS: readonly string[] = ['outlook_send', 'outlook_reply', 'outlook_forward'];
for (const canonical of USER_SLOT_SEND_TOOLS) {
  const baseDef = microsoftWriteToolDefinitions.find(d => d.name === canonical);
  if (!baseDef) continue;
  microsoftWriteToolDefinitions.push({
    ...baseDef,
    name: `user_${canonical}`,
    description: `[USER'S Microsoft account variant of \`${canonical}\`] ${baseDef.description}\n\nSends from the user's connected Microsoft account (Settings → Channels → User's Microsoft Accounts). Off by default: the user must turn on "The agent may send as me" on that account's card. If the toggle is off or the slot isn't connected, the tool returns a friendly error.`,
  });
}

// ── user_* variants for all remaining write tools ──
// Every non-send tool gets a generic user_ variant: the executor passes the resolved account into each Graph call,
// and isMsToolEnabledByService gates it per account. Names that already have a variant (the sends) are skipped.
const microsoftWriteBaseTools = [...microsoftWriteToolDefinitions];
for (const baseDef of microsoftWriteBaseTools) {
  const canonical = baseDef.name;
  if (canonical.startsWith('user_')) continue;
  if (microsoftWriteToolDefinitions.some(d => d.name === `user_${canonical}`)) continue;
  microsoftWriteToolDefinitions.push({
    ...baseDef,
    name: `user_${canonical}`,
    description: `[USER'S Microsoft account variant of \`${canonical}\`] ${baseDef.description}\n\nActs on the user's connected Microsoft account (Settings → Channels → User's Microsoft Accounts), gated by that slot's service toggle. The agent's own account is the unprefixed \`${canonical}\` tool. If the User slot isn't connected or the service is off, the tool returns a friendly error.`,
  });
}

// ── Helpers ──

/** What Graph emails for the agent (an invitation, a cancellation, a meeting reply) is a send: recorded with whom, and whether an id came back. */
function recordInvitation(agentId: string, tool: string, id: string | undefined, guests: string[]): void {
  writeToolReceipt({ agentId, tool, tier: 1, verified: !!id, basis: id ? 'provider-id' : 'http-status', providerId: id, recipient: guests.join(', ') || null, detail: { invited: true } });
}

type GraphAttendee = { emailAddress?: { address?: string } };
const guestAddresses = (list?: GraphAttendee[]): string[] => (list ?? []).flatMap((a) => a.emailAddress?.address ?? []);

function parseRecipients(str: string): Array<{ emailAddress: { address: string } }> {
  return str.split(',').map(s => s.trim()).filter(Boolean).map(address => ({
    emailAddress: { address },
  }));
}

// ── Attachment helpers ──
//
// Graph's `attachments` array on a sendMail/reply/forward message accepts
// fileAttachment items with base64-encoded `contentBytes`. Practical
// per-message limit is around 4MB before the JSON payload itself becomes
// unwieldy; project policy is 3MB per file. Anything larger uploads to
// OneDrive and the share URL is appended to the body.

interface GraphFileAttachment {
  '@odata.type': '#microsoft.graph.fileAttachment';
  name: string;
  contentType: string;
  contentBytes: string;
}

function toGraphAttachments(items: readonly LocalAttachment[]): GraphFileAttachment[] {
  return items.map(att => ({
    '@odata.type': '#microsoft.graph.fileAttachment',
    name: att.name,
    contentType: att.mimeType,
    contentBytes: att.content.toString('base64'),
  }));
}

function loadUserAttachmentsForOutlook(
  paths: readonly string[] | undefined,
): { ok: true; attachments: LocalAttachment[] } | { ok: false; error: string } {
  if (!paths || paths.length === 0) return { ok: true, attachments: [] };
  return readLocalAttachments(paths);
}

async function getOrCreateOneDriveFolder(
  name: string,
  parentId: string | 'root',
  token: string, agentId?: string,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const parent = parentId === 'root' ? 'me/drive/root' : `me/drive/items/${encodeURIComponent(parentId)}`;
  try {
    // Looked up by path: a 404 is the only answer that means there is no such folder.
    const lookup = await graphFetch(agentId, `https://graph.microsoft.com/v1.0/${parent}:/${encodeURIComponent(name)}?$select=id,folder`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (lookup.ok) {
      const found = await lookup.json() as { id?: string; folder?: object };
      if (found.folder && found.id) return { ok: true, id: found.id };
    } else if (lookup.status !== 404) {
      return { ok: false, error: `could not check whether the folder already exists (HTTP ${lookup.status}), so none was made` };
    }
  } catch (err) {
    return { ok: false, error: `could not check whether the folder already exists (${err instanceof Error ? err.message : String(err)}), so none was made` };
  }

  try {
    const createResp = await graphFetch(agentId, `https://graph.microsoft.com/v1.0/${parent}/children`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        folder: {},
        '@microsoft.graph.conflictBehavior': 'rename',
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!createResp.ok) {
      const err = await createResp.text();
      return { ok: false, error: `folder create failed: ${err.slice(0, 200)}` };
    }
    const data = await createResp.json() as { id?: string };
    if (!data.id) return { ok: false, error: 'folder created but Graph returned no ID' };
    return { ok: true, id: data.id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function uploadAttachmentToOneDrive(
  att: LocalAttachment,
  slot: string, agentId?: string,
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const token = await (await import('./auth.js')).getValidAccessTokenForAccount(slot);
  if (!token) return { ok: false, error: 'not authenticated with Microsoft' };

  const root = await getOrCreateOneDriveFolder(ATTACHMENTS_ROOT_FOLDER, 'root', token, agentId);
  if (!root.ok) return { ok: false, error: `couldn't prepare OneDrive folder: ${root.error}` };
  const monthFolder = await getOrCreateOneDriveFolder(currentMonthFolderName(), root.id, token, agentId);
  if (!monthFolder.ok) return { ok: false, error: `couldn't prepare OneDrive month folder: ${monthFolder.error}` };

  // Upload. Files we route here are >3MB; some may be ≤4MB (the simple-PUT
  // boundary) and some larger. uploadDriveFile picks the branch by size. A file of the same name keeps its
  // place: links to it are already in people's mail.
  const upload = await uploadDriveFile(agentId, token, drivePrefix(undefined), monthFolder.id, att.name, att.content, att.mimeType, 'rename');
  if (!upload.ok) return { ok: false, error: `upload failed: ${upload.error}` };
  const uploadedItem = upload.item;
  if (!uploadedItem.id) return { ok: false, error: 'upload completed but Graph returned no item ID' };

  // Create an anonymous view link.
  try {
    const linkResp = await graphFetch(agentId, `https://graph.microsoft.com/v1.0/me/drive/items/${encodeURIComponent(uploadedItem.id)}/createLink`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'view', scope: 'anonymous' }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!linkResp.ok) {
      const err = await linkResp.text();
      return { ok: false, error: `uploaded but share-link creation failed: ${err.slice(0, 200)}` };
    }
    const linkData = await linkResp.json() as { link?: { webUrl?: string } };
    const url = linkData.link?.webUrl ?? uploadedItem.webUrl;
    if (!url) return { ok: false, error: 'uploaded and shared but no URL returned' };
    return { ok: true, url };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Walk user-provided attachments, partition into inline (≤3MB) vs. overflow
 * (>3MB), upload overflow to OneDrive, and return both the Graph-shaped
 * inline-attachment array AND the body-appended link block. Fail-fast: any
 * upload error aborts the whole send.
 */
async function prepareOutlookAttachments(
  paths: readonly string[] | undefined,
  slot: string, agentId?: string,
): Promise<{
  ok: true;
  inline: GraphFileAttachment[];
  inlineCount: number;
  overflowCount: number;
  bodySuffix: string;
} | { ok: false; error: string }> {
  const loaded = loadUserAttachmentsForOutlook(paths);
  if (!loaded.ok) return loaded;

  const { inline, overflow } = partitionForOutlook(loaded.attachments);
  const overflowLines: string[] = [];
  for (const att of overflow) {
    const up = await uploadAttachmentToOneDrive(att, slot, agentId);
    if (!up.ok) return { ok: false, error: `Error uploading attachment "${att.name}" to OneDrive: ${up.error}` };
    overflowLines.push(`  • ${att.name} (${formatSize(att.size)}), ${up.url}`);
  }

  const bodySuffix = overflowLines.length > 0
    ? `\n\nAttached via OneDrive (file too large to inline):\n${overflowLines.join('\n')}`
    : '';

  return {
    ok: true,
    inline: toGraphAttachments(inline),
    inlineCount: inline.length,
    overflowCount: overflow.length,
    bodySuffix,
  };
}

// ── Tool Execution ──

// Every tool here can target a connected account of its kind via an `account` param (the account's email).
// All but the downloads, which change nothing in the account, are writes and need the full level.
const DOWNLOAD_TOOLS = new Set(['outlook_download_attachment', 'teams_download_attachment', 'onedrive_download']);
for (const def of microsoftWriteToolDefinitions) {
  if (!DOWNLOAD_TOOLS.has(def.name.replace(/^user_/, ''))) def.writes = true;
  const schema = def.input_schema as { properties?: Record<string, unknown> };
  if (schema.properties && !schema.properties.account) {
    schema.properties.account = {
      type: 'string',
      description: "Which connected account to act on, by its email address. Omit to use the only connected account of this type; required when more than one is connected.",
    };
  }
}

// Graph's send calls answer 202 with no body, so a send is verified by reading Sent Items (never re-sending), tried
// twice because Graph indexes late. A draft that was sent is known by its Message-ID; a `sendMail` by its subject and
// all its recipients, sent since the call began. Null = unverified.
type SentMatch = { messageId: string } | { subject: string; recipients: string[]; since: number };
const CLOCK_SLACK_MS = 30_000;

async function refetchOutlookSentId(agentId: string, agentName: string, slot: string, match: SentMatch): Promise<string | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await new Promise(r => setTimeout(r, 3000));
    const res = await msGraphRead(
      `me/mailFolders/sentitems/messages?$top=20&$orderby=sentDateTime desc&$select=id,subject,toRecipients,sentDateTime,internetMessageId`,
      agentId, agentName, 'outlook_send_verify', {}, slot,
    );
    if (!res.ok) continue;
    const value = (res.data as { value?: Array<{ id?: string; subject?: string; sentDateTime?: string; internetMessageId?: string; toRecipients?: Array<{ emailAddress?: { address?: string } }> }> } | null)?.value ?? [];
    const found = value.find((m) => {
      if ('messageId' in match) return m.internetMessageId === match.messageId;
      const addrs = (m.toRecipients ?? []).map(r => (r.emailAddress?.address ?? '').toLowerCase());
      return new Date(m.sentDateTime ?? '').getTime() >= match.since - CLOCK_SLACK_MS
        && (m.subject ?? '').trim() === match.subject.trim()
        && match.recipients.every(w => addrs.includes(w.toLowerCase()));
    });
    if (found?.id) {
      recordPlatformSend(found.internetMessageId);   // the sent copy's Message-ID is a second record of the send
      return found.id;
    }
  }
  return null;
}

export async function executeMicrosoftWriteTool(
  name: string,
  args: Record<string, unknown>,
  agentId: string,
  agentName: string,
): Promise<string> {
  // The user_ prefix selects the KIND (permission boundary); the `account`
  // param selects which of that kind's connected accounts. `kind` drives
  // permission checks; `slot` carries the resolved account id, threaded into
  // every msGraph/helper call.
  let kind: AccountSlot = 'agent';
  let canonicalName = name;
  if (name.startsWith('user_')) {
    kind = 'user';
    canonicalName = name.slice('user_'.length);
  }
  const v = kind === 'user' ? 'user_' : '';

  const { resolveMicrosoftAccountForTool } = await import('./accounts.js');
  const resolved = resolveMicrosoftAccountForTool(kind, args.account as string | undefined);
  if ('error' in resolved) return `Error: ${resolved.error}`;
  const slot = resolved.account.id;

  // The account's one send switch covers everything a call sends from it.
  const sends = sendsAs(canonicalName, args);
  const who = resolved.account.email ?? (kind === 'user' ? "the user's Microsoft account" : "the agent's Microsoft account");
  const label = kind === 'user' ? 'The agent may send as me' : 'The agent may send from this account';
  const switchedOff = (what: string): string =>
    `Error: "${label}" is off for ${who}, and this ${what} would be sent from it. Turn it on in Settings → Channels (the Microsoft cards), then try again.`;
  if (sends && !resolved.account.sendEmail) return switchedOff(sends);

  /** Whom Graph emails when this event is changed or cancelled (the organizer's guests; there is no switch in the
   *  request to stop it, so they are read first), or the refusal when sending is off. */
  const guestsGraphEmails = async (endpoint: string, action: string, eventId: unknown, what: string): Promise<string[] | string> => {
    const read = await msGraphRead(`${endpoint}?$select=isOrganizer,attendees`, agentId, agentName, `${action}:read`, { eventId }, slot);
    const event = read.data as { isOrganizer?: boolean; attendees?: GraphAttendee[] } | null;
    const guests = event?.isOrganizer ? guestAddresses(event.attendees) : [];
    if (resolved.account.sendEmail) return guests;
    if (!read.ok) return `Error: the event could not be read to see whether it has guests (${read.error}), and "${label}" is off for ${who}, so nothing was changed.`;
    return guests.length > 0 ? switchedOff(what) : guests;
  };

  // Mail and Teams take plain text, so the agent's own words lose their markdown; quoted mail is added later.
  const own = /^teams_send_/.test(canonicalName) ? 'message' : /^outlook_(send|reply|draft|forward)$/.test(canonicalName) ? 'body' : null;
  if (own && typeof args[own] === 'string') args = { ...args, [own]: formatForPlainTextChannel(args[own]) };

  switch (canonicalName) {
    case 'outlook_send': {
      const toRecipients = parseRecipients(args.to as string);

      const prepared = await prepareOutlookAttachments(args.attachments as string[] | undefined, slot, agentId);
      if (!prepared.ok) return prepared.error;

      const bodyText = (args.body as string) + prepared.bodySuffix;
      const message: Record<string, unknown> = {
        subject: args.subject,
        body: { contentType: 'Text', content: bodyText },
        toRecipients, internetMessageHeaders: graphSendHeaders(),   // recorded before it goes out
      };
      if (args.cc) message.ccRecipients = parseRecipients(args.cc as string);
      if (prepared.inline.length > 0) message.attachments = prepared.inline;

      // Set display name from primary agent
      const displayName = getPrimaryAgentName();
      if (displayName) {
        // Graph API doesn't let you override the From display name on send,
        // but we can set it in the message object for clients that honor it
        message.from = { emailAddress: { name: displayName, address: '' } };
      }

      const sentFrom = Date.now();
      const result = await msGraphWrite('POST', 'me/sendMail', { message }, agentId, agentName, 'outlook_send', {
        to: args.to, subject: args.subject, slot, inlineAttachments: prepared.inlineCount, onedriveAttachments: prepared.overflowCount,
      }, slot);
      if (!result.ok) return `Error sending email: ${result.error}${result.unknown ? ' Look in Sent Items before you send it again.' : ''}`;

      // Found in Sent Items = verified; not found = accepted but unverified, and the turn does not fail.
      {
        const recips = parseRecipients(args.to as string).map(r => r.emailAddress.address);
        const foundId = await refetchOutlookSentId(agentId, agentName, slot, { subject: String(args.subject ?? ''), recipients: recips, since: sentFrom });
        // Subject plus the first 300 characters of the body (the store bounds it further).
        const outlookSentText = `${String(args.subject ?? '')}: ${String(args.body ?? '').slice(0, 300)}`;
        if (foundId) {
          writeToolReceipt({ agentId, tool: 'outlook_send', tier: 2, verified: true, basis: 'refetch', providerId: foundId, recipient: args.to as string, sentText: outlookSentText, detail: { status: 'sent' } });
        } else {
          writeToolReceipt({ agentId, tool: 'outlook_send', tier: 2, verified: false, basis: 'http-status', recipient: args.to as string, sentText: outlookSentText, detail: { status: 202, accepted: true } });
        }
      }

      const attachSummary = (prepared.inlineCount + prepared.overflowCount) === 0 ? '' :
        ` with ${prepared.inlineCount} inline attachment(s)${prepared.overflowCount > 0 ? ` and ${prepared.overflowCount} OneDrive link(s)` : ''}`;
      return `Email sent to ${args.to} with subject "${args.subject}"${attachSummary}`;
    }

    case 'outlook_reply': {
      const messageId = encodeURIComponent(args.message_id as string);
      const replyAll = args.reply_all === true;

      const prepared = await prepareOutlookAttachments(args.attachments as string[] | undefined, slot, agentId);
      if (!prepared.ok) return prepared.error;

      const bodyText = (args.body as string) + prepared.bodySuffix;

      // The text is always `comment`: Graph keeps the quoted thread only then (`message.body` would REPLACE the body it
      // builds, as with a forward). `message` carries only the attachments (and, in sendMarkedDraft, the marker headers).
      const requestBody: Record<string, unknown> = { comment: bodyText };
      if (prepared.inline.length > 0) requestBody.message = { attachments: prepared.inline };

      const result = await sendMarkedDraft(replyAll ? 'replyAll' : 'reply', messageId, requestBody, agentId, agentName, 'outlook_reply', {
        messageId: args.message_id, replyAll, slot, inlineAttachments: prepared.inlineCount, onedriveAttachments: prepared.overflowCount,
      }, slot);
      const first = result.recipients?.to[0];
      noteReplyTarget(args.message_id as string, first && (/<([^>]*)>/.exec(first)?.[1] ?? first), result.conversationId);
      if (!result.ok) return `Error replying to email: ${result.error}`;

      // The sent subject is not known without another read of the original, so a reply is recorded as accepted
      // and unverified.
      writeToolReceipt({ agentId, tool: 'outlook_reply', tier: 2, verified: false, basis: 'http-status', recipient: draftRecipientsForReceipt(result.recipients) ?? (args.message_id as string), detail: { status: 202, accepted: true, note: 'reply target subject not re-fetched' } });

      const attachSummary = (prepared.inlineCount + prepared.overflowCount) === 0 ? '' :
        ` with ${prepared.inlineCount} inline attachment(s)${prepared.overflowCount > 0 ? ` and ${prepared.overflowCount} OneDrive link(s)` : ''}`;
      return `Reply sent${replyAll ? ' (to all)' : ''} to message ${args.message_id}${draftRecipientsNote(result.recipients)}${attachSummary}`;
    }

    // ── The draft: the same two Graph shapes `outlook_send` / `outlook_reply`
    // build, pointed at the endpoints that STOP at the mailbox. ──
    //
    // What it deliberately does not do, and why, is identical to `gmail_draft`: it never
    // reads `resolved.account.sendEmail` (that switch governs mail LEAVING the account,
    // and nothing leaves), it writes no send receipt (a draft delivers to nobody), and it
    // opens no outbound scope (`channelOfSendTool` answers null for it).
    //
    // REPLY DRAFTS REUSE `outlook_reply`'S OWN REQUEST BODY, verbatim in shape: Graph's
    // `createReply` / `createReplyAll` take the same `{ comment }` or
    // `{ comment, message: { attachments } }` payload as `reply` / `replyAll` and differ only
    // in returning the draft instead of queueing the send. The
    // threading is Graph's, from the conversation the original message is on, so there is
    // no second threading rule here to drift from the first.
    case 'outlook_draft': {
      const replyToId = args.reply_to_message_id as string | undefined;
      if (!replyToId && (!args.to || !args.subject)) {
        return 'Error: a new draft needs both `to` and `subject`. To draft a REPLY on an existing conversation, pass `reply_to_message_id` instead and Outlook fills both from that message.';
      }
      const prepared = await prepareOutlookAttachments(args.attachments as string[] | undefined, slot, agentId);
      if (!prepared.ok) return prepared.error;
      const bodyText = (args.body as string) + prepared.bodySuffix;

      let endpoint: string;
      let requestBody: Record<string, unknown>;
      let describe: string;

      if (replyToId) {
        const replyAll = args.reply_all === true;
        endpoint = `me/messages/${encodeURIComponent(replyToId)}/${replyAll ? 'createReplyAll' : 'createReply'}`;
        requestBody = prepared.inline.length > 0
          ? { comment: bodyText, message: { attachments: prepared.inline } }   // text as `comment` keeps the quoted thread; message.body would replace it
          : { comment: bodyText };
        describe = `a reply${replyAll ? ' to all' : ''} on the conversation of message ${replyToId}`;
      } else {
        const message: Record<string, unknown> = {
          subject: args.subject,
          body: { contentType: 'Text', content: bodyText },
          toRecipients: parseRecipients(args.to as string),
        };
        if (args.cc) message.ccRecipients = parseRecipients(args.cc as string);
        if (prepared.inline.length > 0) message.attachments = prepared.inline;
        endpoint = 'me/messages';
        requestBody = message;
        describe = `addressed to ${args.to} with subject "${args.subject}"`;
      }

      const result = await msGraphWrite('POST', endpoint, requestBody, agentId, agentName, 'outlook_draft', {
        to: args.to, subject: args.subject, replyTo: replyToId ?? null, slot,
        inlineAttachments: prepared.inlineCount, onedriveAttachments: prepared.overflowCount,
      }, slot);
      if (!result.ok) return `Error creating draft: ${result.error}`;

      const draftData = result.data as { id?: string } | null;
      const where = resolved.account.email ? `${resolved.account.email}'s Drafts folder` : 'the Drafts folder';
      const attachSummary = (prepared.inlineCount + prepared.overflowCount) === 0 ? '' :
        ` with ${prepared.inlineCount} inline attachment(s)${prepared.overflowCount > 0 ? ` and ${prepared.overflowCount} OneDrive link(s)` : ''}`;
      const idNote = draftData?.id ? ` Draft id: ${draftData.id}.` : '';
      return `Draft saved in ${where}, ${describe}${attachSummary}. NOTHING HAS BEEN SENT: it stays in Drafts until a person opens it and presses Send.${idNote}`;
    }

    case 'outlook_forward': {
      const messageId = encodeURIComponent(args.message_id as string);
      const toRecipients = parseRecipients(args.to as string);

      const prepared = await prepareOutlookAttachments(args.attachments as string[] | undefined, slot, agentId);
      if (!prepared.ok) return prepared.error;

      const additionalText = ((args.body as string) ?? '') + prepared.bodySuffix;

      // Graph's createForward keeps the original message (its quoted text and its attachments) only when the
      // custom text rides as `comment`; `message.body` REPLACES the body Graph builds, and Graph takes `comment`
      // OR `message.body`, never both. So the text is always `comment`, and `message` carries only the NEW
      // attachments (the marker's headers join it in sendMarkedDraft). Recipients: the action's own, once.
      const requestBody: Record<string, unknown> = { toRecipients };
      if (additionalText.trim().length > 0) requestBody.comment = additionalText;
      if (prepared.inline.length > 0) requestBody.message = { attachments: prepared.inline };

      const result = await sendMarkedDraft('forward', messageId, requestBody, agentId, agentName, 'outlook_forward', {
        messageId: args.message_id, to: args.to, slot, inlineAttachments: prepared.inlineCount, onedriveAttachments: prepared.overflowCount,
      }, slot);
      if (!result.ok) return `Error forwarding email: ${result.error}`;

      // The sent copy keeps the draft's Message-ID; with none, the forward stays accepted and unverified.
      {
        const foundId = result.messageId ? await refetchOutlookSentId(agentId, agentName, slot, { messageId: result.messageId }) : null;
        if (foundId) {
          writeToolReceipt({ agentId, tool: 'outlook_forward', tier: 2, verified: true, basis: 'refetch', providerId: foundId, recipient: args.to as string, detail: { status: 'sent' } });
        } else {
          writeToolReceipt({ agentId, tool: 'outlook_forward', tier: 2, verified: false, basis: 'http-status', recipient: args.to as string, detail: { status: 202, accepted: true } });
        }
      }

      const attachSummary = (prepared.inlineCount + prepared.overflowCount) === 0 ? '' :
        ` with ${prepared.inlineCount} new inline attachment(s)${prepared.overflowCount > 0 ? ` and ${prepared.overflowCount} OneDrive link(s)` : ''} (original attachments preserved automatically)`;
      return `Email forwarded to ${draftRecipientsForReceipt(result.recipients) ?? args.to}${attachSummary}`;
    }

    case 'calendar_create_ms': {
      const tz = (typeof args.timezone === 'string' && args.timezone.trim()) || Intl.DateTimeFormat().resolvedOptions().timeZone;
      // Only a caller-named zone needs the check; the host zone is always valid.
      if (typeof args.timezone === 'string' && args.timezone.trim()) {
        try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); }
        catch { return `Error: "${tz}" is not a time zone name I recognize; use an IANA name such as America/Los_Angeles.`; }
      }
      const calendarId = args.calendar_id as string | undefined;
      // The title is taken under any of its three names.
      const resolvedTitle = (args.title ?? args.subject ?? args.summary) as string | undefined;
      if (!resolvedTitle || typeof resolvedTitle !== 'string' || !resolvedTitle.trim()) {
        return 'Error: event title is required. Pass it as `title` (preferred), or as `subject` / `summary` (aliases).';
      }
      const event: Record<string, unknown> = {
        subject: resolvedTitle,
        start: { dateTime: args.start, timeZone: tz },
        end: { dateTime: args.end, timeZone: tz },
      };
      if (args.description) event.body = { contentType: 'Text', content: args.description };
      if (args.location) event.location = { displayName: args.location };
      if (args.attendees) {
        event.attendees = (args.attendees as string[]).map(email => ({
          emailAddress: { address: email },
          type: 'required',
        }));
      }

      const endpoint = `${calendarPrefix(calendarId)}events`;
      const result = await msGraphWrite('POST', endpoint, event, agentId, agentName, 'calendar_create_ms', {
        title: resolvedTitle, start: args.start, end: args.end, calendarId,
      }, slot);
      if (!result.ok) return `Error creating event: ${result.error}`;

      const data = result.data as { id?: string; webLink?: string };
      if (sendsAs('calendar_create_ms', args) !== null) recordInvitation(agentId, 'calendar_create_ms', data?.id, args.attendees as string[]);
      const note = kind === 'agent' && !calendarId ? ownCalendarNote('microsoft', resolved.account.email, args.attendees) : '';
      return `Calendar event "${resolvedTitle}" created${data?.id ? ` (ID: ${data.id})` : ''}${data?.webLink ? `\nLink: ${data.webLink}` : ''}${note}`;
    }

    case 'calendar_update_ms': {
      const eventId = encodeURIComponent(args.event_id as string);
      const tz = (typeof args.timezone === 'string' && args.timezone.trim()) || Intl.DateTimeFormat().resolvedOptions().timeZone;
      // Only a caller-named zone needs the check; the host zone is always valid.
      if (typeof args.timezone === 'string' && args.timezone.trim()) {
        try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); }
        catch { return `Error: "${tz}" is not a time zone name I recognize; use an IANA name such as America/Los_Angeles.`; }
      }
      const calendarId = args.calendar_id as string | undefined;
      const resolvedTitle = (args.title ?? args.subject ?? args.summary) as string | undefined;
      const patch: Record<string, unknown> = {};
      if (resolvedTitle) patch.subject = resolvedTitle;
      if (args.start) patch.start = { dateTime: args.start, timeZone: tz };
      if (args.end) patch.end = { dateTime: args.end, timeZone: tz };
      if (args.description) patch.body = { contentType: 'Text', content: args.description };
      if (Object.keys(patch).length === 0) return CALENDAR_NOTHING_TO_CHANGE;

      const endpoint = calendarId ? `${calendarPrefix(calendarId)}events/${eventId}` : `me/events/${eventId}`;
      const guests = await guestsGraphEmails(endpoint, 'calendar_update_ms', args.event_id, 'meeting update to the guests');
      if (typeof guests === 'string') return guests;
      const result = await msGraphWrite('PATCH', endpoint, patch, agentId, agentName, 'calendar_update_ms', {
        eventId: args.event_id, calendarId,
      }, slot);
      if (!result.ok) return `Error updating event: ${result.error}`;
      const updated = result.data as { id?: string; isAllDay?: boolean; start?: { dateTime?: string; timeZone?: string }; end?: { dateTime?: string; timeZone?: string } } | null;
      if (guests.length > 0) recordInvitation(agentId, 'calendar_update_ms', updated?.id, guests);
      return `Calendar event ${args.event_id} updated${eventTimesNote(updated?.start, updated?.end, updated?.isAllDay === true)}`;
    }

    case 'calendar_delete_ms': {
      const eventId = encodeURIComponent(args.event_id as string);
      const calendarId = args.calendar_id as string | undefined;
      const endpoint = calendarId ? `${calendarPrefix(calendarId)}events/${eventId}` : `me/events/${eventId}`;
      const guests = await guestsGraphEmails(endpoint, 'calendar_delete_ms', args.event_id, 'cancellation to the guests');
      if (typeof guests === 'string') return guests;
      const result = await msGraphWrite('DELETE', endpoint, undefined, agentId, agentName, 'calendar_delete_ms', {
        eventId: args.event_id, calendarId,
      }, slot);
      if (!result.ok) return `Error deleting event: ${result.error}`;
      if (guests.length > 0) recordInvitation(agentId, 'calendar_delete_ms', undefined, guests);
      return `Calendar event ${args.event_id} deleted`;
    }

    case 'onedrive_create_folder': {
      const folderName = args.name as string;
      const parentFolderId = args.parent_folder_id as string | undefined;
      const driveId = args.drive_id as string | undefined;
      const prefix = drivePrefix(driveId);

      const endpoint = parentFolderId
        ? `${prefix}items/${encodeURIComponent(parentFolderId)}/children`
        : `${prefix}root/children`;

      const result = await msGraphWrite('POST', endpoint, {
        name: folderName,
        folder: {},
        '@microsoft.graph.conflictBehavior': 'rename',
      }, agentId, agentName, 'onedrive_create_folder', { folderName, parentFolderId, driveId }, slot);

      if (!result.ok) return `Error creating folder: ${result.error}`;
      const folder = result.data as { id?: string; name?: string; webUrl?: string };
      return `Folder "${folder.name ?? folderName}" created in OneDrive${folder.id ? ` (ID: ${folder.id})` : ''}${folder.webUrl ? `\nLink: ${folder.webUrl}` : ''}`;
    }

    case 'onedrive_upload': {
      const filePath = args.file_path as string;
      const fileName = (args.name as string) ?? filePath.split('/').pop() ?? 'upload';
      const folderId = args.folder_id as string | undefined;
      const driveId = args.drive_id as string | undefined;
      const prefix = drivePrefix(driveId);

      const fs = await import('node:fs');
      if (!fs.existsSync(filePath)) return `Error: File not found at ${filePath}`;

      const fileSize = fs.statSync(filePath).size;

      const token = await (await import('./auth.js')).getValidAccessTokenForAccount(slot);
      if (!token) return 'Error: Not authenticated with Microsoft';

      const result = await uploadDriveFile(agentId, token, prefix, folderId, fileName, filePath);
      if (!result.ok) return result.error;
      const item = result.item;
      const sizeMB = Math.round(fileSize / 1024 / 1024 * 10) / 10;
      const sizeNote = fileSize > SIMPLE_UPLOAD_MAX_BYTES ? ` (${sizeMB}MB)` : '';
      return `File uploaded to OneDrive: ${item.name ?? fileName}${sizeNote}${item.id ? ` (ID: ${item.id})` : ''}${item.webUrl ? `\nLink: ${item.webUrl}` : ''}`;
    }

    case 'onedrive_download': {
      const rawId = args.file_id as string;
      const driveId = args.drive_id as string | undefined;
      const prefix = drivePrefix(driveId);

      // The name, size and parent folder come from the item itself: the saved name and the
      // "put the changed copy back" note both work without a second listing.
      const meta = await msGraphRead(
        `${prefix}items/${encodeURIComponent(rawId)}?$select=name,size,folder,parentReference`,
        agentId, agentName, 'onedrive_download', { fileId: rawId, driveId }, slot,
      );
      if (!meta.ok) return `Error reading file metadata: ${meta.error}`;
      const item = meta.data as { name?: string; size?: number; folder?: unknown; parentReference?: { id?: string } };
      if (item?.folder) return `Error: "${item.name ?? rawId}" is a folder, not a file. Use ${v}onedrive_list to see what is inside.`;

      const fileName = safeAttachmentName(item?.name, `onedrive-${rawId.slice(0, 12)}.bin`);
      const token = await (await import('./auth.js')).getValidAccessTokenForAccount(slot);
      if (!token) return 'Error: not authenticated with Microsoft.';
      const got = await downloadDriveFile(agentId, token, prefix, rawId, item?.size);
      if (!got.ok) return `Error downloading "${fileName}" from OneDrive: HTTP ${got.status}${got.detail ? ` ${got.detail}` : ''}`;

      const { outPath, hint } = saveReceivedAttachment(agentId, fileName, got.bytes, args.save_path as string | undefined);
      const parent = item?.parentReference?.id;
      const putBack = `To put a changed copy back: ${v}onedrive_upload(file_path="${outPath}", name="${fileName}"${parent ? `, folder_id="${parent}"` : ''}${driveId ? `, drive_id="${driveId}"` : ''}${resolved.account.email ? `, account="${resolved.account.email}"` : ''}).`;
      return `"${fileName}" saved to ${outPath} (${Math.round(got.bytes.length / 1024)}KB). ${hint} ${putBack}`;
    }

    case 'teams_create_chat': {
      const memberEmails = args.members as string[];
      if (!memberEmails || memberEmails.length === 0) {
        return 'Error: at least one member email is required';
      }

      const chatType = memberEmails.length === 1 ? 'oneOnOne' : 'group';

      // Pass UPNs (emails) directly in the bind URL, no directory lookup needed.
      // The signed-in user is included automatically by Graph when using /chats,
      // but we add them explicitly as owner to satisfy the API requirement.
      const meResult = await msGraphRead('me?$select=id', agentId, agentName, 'teams_create_chat_me', {}, slot);
      if (!meResult.ok) return `Error fetching signed-in user: ${meResult.error}`;
      const me = meResult.data as { id?: string };
      if (!me?.id) return 'Error: could not determine signed-in user ID';

      const members: Record<string, unknown>[] = [
        {
          '@odata.type': '#microsoft.graph.aadUserConversationMember',
          'user@odata.bind': `https://graph.microsoft.com/v1.0/users('${me.id}')`,
          roles: ['owner'],
        },
        ...memberEmails.map(email => ({
          '@odata.type': '#microsoft.graph.aadUserConversationMember',
          'user@odata.bind': `https://graph.microsoft.com/v1.0/users('${odataQuoted(email)}')`,
          roles: ['owner'],
        })),
      ];

      const chatBody: Record<string, unknown> = { chatType, members };
      if (chatType === 'group' && args.topic) chatBody.topic = args.topic as string;

      const result = await msGraphWrite('POST', 'chats', chatBody, agentId, agentName, 'teams_create_chat', {
        chatType, members: memberEmails,
      }, slot);

      if (!result.ok) return `Error creating Teams chat: ${result.error}`;
      const chat = result.data as { id?: string };
      if (!chat?.id) return 'Error: chat created but no ID returned';

      const memberList = memberEmails.join(', ');
      return `Teams ${chatType} chat created with ${memberList}\nChat ID: ${chat.id}\n\nYou can now use ${v}teams_send_message with this chat_id to send a message.`;
    }

    case 'teams_send_message': {
      const chatId = encodeURIComponent(args.chat_id as string);
      const message = args.message as string;

      const result = await msGraphWrite('POST', `chats/${chatId}/messages`, {
        body: { content: message },
      }, agentId, agentName, 'teams_send_message', { chatId: args.chat_id }, slot);

      if (!result.ok) return `Error sending Teams message: ${result.error}`;
      // Graph returns the created message with its id; a 2xx without one is unverifiable and reported as an error.
      const tmData = result.data as { id?: string } | null;
      if (!tmData?.id) {
        writeToolReceipt({ agentId, tool: 'teams_send_message', tier: 1, verified: false, basis: 'http-status', recipient: args.chat_id as string, detail: { anomaly: 'teams message 2xx but no message id' } });
        return `Error: Graph accepted the Teams message but returned no message id, so the send to chat ${args.chat_id} could not be verified. It may still have posted: check the chat FIRST, and re-send only if it is not there.`;
      }
      writeToolReceipt({ agentId, tool: 'teams_send_message', tier: 1, verified: true, basis: 'provider-id', providerId: tmData.id, recipient: args.chat_id as string, detail: { status: 'sent' } });
      return `Teams message sent to chat ${args.chat_id}`;
    }

    case 'onedrive_share': {
      const fileId = encodeURIComponent(args.file_id as string);
      const email = args.email as string | undefined;
      const role = (args.role as string) ?? 'read';
      const shareType = (args.type as string) ?? 'link';
      const driveId = args.drive_id as string | undefined;
      const prefix = drivePrefix(driveId);

      if (email) {
        // A named person is added by an invitation for either type: a 'users' link alone adds nobody.
        const result = await msGraphWrite('POST', `${prefix}items/${fileId}/invite`, {
          recipients: [{ email }],
          roles: [role === 'write' ? 'write' : 'read'],
          requireSignIn: true,
          sendInvitation: true,
        }, agentId, agentName, 'onedrive_share', { fileId: args.file_id, email, role, driveId }, slot);

        if (!result.ok) return `Error sharing file: ${result.error}`;
        const granted = (result.data as { value?: Array<{ id?: string }> } | null)?.value;
        recordInvitation(agentId, 'onedrive_share', granted?.[0]?.id, [email]);
        return `File shared with ${email} (${role} access). They'll receive an email invitation.`;
      }
      if (shareType === 'invite') return 'Error: type invite needs an email.';

      const result = await msGraphWrite('POST', `${prefix}items/${fileId}/createLink`, {
        type: role === 'write' ? 'edit' : 'view',
        scope: 'anonymous',
      }, agentId, agentName, 'onedrive_share', { fileId: args.file_id, role, scope: 'anonymous', driveId }, slot);

      if (!result.ok) return `Error creating sharing link: ${result.error}`;
      const data = result.data as { link?: { webUrl?: string } };
      return `Sharing link created: ${data?.link?.webUrl ?? '(no URL returned)'}`;
    }

    case 'outlook_mark_read': {
      const messageId = encodeURIComponent(args.message_id as string);
      const isRead = args.is_read !== false; // default: true (mark as read)

      const result = await msGraphWrite('PATCH', `me/messages/${messageId}`, { isRead }, agentId, agentName, 'outlook_mark_read', {
        messageId: args.message_id, isRead,
      }, slot);
      if (!result.ok) return `Error marking email: ${result.error}`;
      return `Email marked as ${isRead ? 'read' : 'unread'}`;
    }

    case 'outlook_delete': {
      const messageId = encodeURIComponent(args.message_id as string);

      const result = await msGraphWrite('DELETE', `me/messages/${messageId}`, undefined, agentId, agentName, 'outlook_delete', {
        messageId: args.message_id,
      }, slot);
      if (!result.ok) return `Error deleting email: ${result.error}`;
      return `Email moved to Deleted Items`;
    }

    case 'outlook_categories_set': {
      const messageId = encodeURIComponent(args.message_id as string);
      const categories = (args.categories as string[]) ?? [];
      const result = await msGraphWrite('PATCH', `me/messages/${messageId}`, { categories }, agentId, agentName, 'outlook_categories_set', {
        messageId: args.message_id, categories,
      }, slot);
      if (!result.ok) return `Error setting categories: ${result.error}`;
      return categories.length === 0
        ? `All categories cleared from message ${args.message_id}.`
        : `Categories set on message ${args.message_id}: ${categories.join(', ')}.`;
    }

    case 'onedrive_versions_restore': {
      const fileId = encodeURIComponent(args.file_id as string);
      const versionId = encodeURIComponent(args.version_id as string);
      const result = await msGraphWrite(
        'POST',
        `me/drive/items/${fileId}/versions/${versionId}/restoreVersion`,
        {},
        agentId, agentName, 'onedrive_versions_restore',
        { fileId: args.file_id, versionId: args.version_id },
      slot);
      if (!result.ok) return `Error restoring version: ${result.error}`;
      return `Version ${args.version_id} restored as the current version of file ${args.file_id}. The previous current version is now in the version history.`;
    }

    case 'outlook_create_folder': {
      const folderName = (args.name as string | undefined)?.trim();
      if (!folderName) return 'Error: name is required.';
      const parentFolderId = args.parent_folder_id as string | undefined;
      const endpoint = parentFolderId
        ? `me/mailFolders/${encodeURIComponent(parentFolderId)}/childFolders`
        : 'me/mailFolders';
      const result = await msGraphWrite('POST', endpoint, { displayName: folderName }, agentId, agentName, 'outlook_create_folder', { name: folderName, parentFolderId }, slot);
      if (!result.ok) return `Error creating folder: ${result.error}`;
      const data = result.data as { id?: string; displayName?: string };
      return `Outlook folder "${data?.displayName ?? folderName}" created${data?.id ? ` (ID: ${data.id})` : ''}`;
    }

    case 'outlook_move_to_folder':
      return moveToFolder(args, { agentId, agentName, slot });

    case 'outlook_download_attachment': {
      const messageId = encodeURIComponent(args.message_id as string);
      const attachmentId = encodeURIComponent(args.attachment_id as string);

      const result = await msGraphRead(
        `me/messages/${messageId}/attachments/${attachmentId}`,
        agentId, agentName, 'outlook_download_attachment', { messageId: args.message_id, attachmentId: args.attachment_id },
      slot);
      if (!result.ok) return `Error fetching attachment: ${result.error}`;

      const att = result.data as { name?: string; contentType?: string; contentBytes?: string; size?: number };
      if (!att?.contentBytes) return 'Error: attachment has no downloadable content (may be an inline image or reference attachment)';

      // The name comes from the sender, so it is reduced to one path
      // component: `../../x` must not move the save out of the uploads dir.
      const fileName = safeAttachmentName(att.name, 'attachment');
      const content = Buffer.from(att.contentBytes, 'base64');
      const { outPath, hint } = saveReceivedAttachment(agentId, fileName, content, args.save_path as string | undefined);
      return `Attachment "${fileName}" saved to ${outPath} (${Math.round(content.length / 1024)}KB). ${hint}`;
    }

    case 'teams_download_attachment': {
      const chatId = args.chat_id as string;
      const messageId = args.message_id as string;
      const attachmentId = args.attachment_id as string;

      // 1. Fetch the message to find the attachment metadata. Teams
      //    attachments live as an array on the message body, not at a
      //    dedicated /attachments collection.
      const msgResult = await msGraphRead(
        `chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}?$select=id,attachments`,
        agentId, agentName, 'teams_download_attachment',
        { chatId, messageId, attachmentId, stage: 'lookup' },
      slot);
      if (!msgResult.ok) return `Error fetching Teams message: ${msgResult.error}`;
      const msgData = msgResult.data as {
        attachments?: Array<{ id: string; name?: string; contentType?: string; contentUrl?: string }>;
      };
      const atts = msgData?.attachments ?? [];
      const att = atts.find(a => a.id === attachmentId);
      if (!att) {
        return `Error: no attachment ${attachmentId} on message ${messageId}. Use ${v}teams_list_attachments to see available IDs.`;
      }
      if (!att.contentUrl) {
        return `Error: attachment "${att.name ?? attachmentId}" has no contentUrl (may be an inline card or unsupported type).`;
      }

      // 2. Resolve to bytes. Most Teams file attachments are SharePoint
      //    references (contentType: "reference"). For those, hit Graph's
      //    /shares endpoint to translate the sharing URL into a drive
      //    item we can read /content from. For other contentTypes (e.g.
      //    inline messages) fall back to fetching the contentUrl with
      //    the access token directly.
      const token = await (await import('./auth.js')).getValidAccessTokenForAccount(slot);
      if (!token) return 'Error: not authenticated with Microsoft.';

      const isSharePointReference =
        (att.contentType ?? '').toLowerCase() === 'reference' ||
        att.contentUrl.includes('sharepoint.com') ||
        att.contentUrl.includes('1drv.ms');

      let bytes: Buffer;
      try {
        if (isSharePointReference) {
          // Encode the sharing URL into a base64url-safe "u!" share id
          // and resolve through Graph. This works regardless of whether
          // the underlying file lives in OneDrive or SharePoint.
          const shareId = `u!${Buffer.from(att.contentUrl)
            .toString('base64')
            .replace(/=+$/, '')
            .replace(/\+/g, '-')
            .replace(/\//g, '_')}`;
          const resp = await graphFetch(agentId, 
            `https://graph.microsoft.com/v1.0/shares/${shareId}/driveItem/content`,
            {
              method: 'GET',
              headers: { Authorization: `Bearer ${token}` },
              redirect: 'follow',
            },
          );
          if (!resp.ok) {
            const errText = await resp.text().catch(() => '');
            return `Error downloading via Graph share resolver: HTTP ${resp.status} ${errText.slice(0, 200)}`;
          }
          bytes = Buffer.from(await resp.arrayBuffer());
        } else {
          // Non-SharePoint attachment: a direct GET with the auth header,
          // but the link comes from the message's sender, so the token
          // goes only to a genuine Graph URL.
          let target: URL | null = null;
          try { target = new URL(att.contentUrl); } catch { /* not a URL */ }
          if (!target || target.protocol !== 'https:' || target.hostname !== 'graph.microsoft.com' || target.port !== '') {
            return `Error: attachment "${att.name ?? attachmentId}" was not downloaded. Its link is not hosted on Microsoft Graph or SharePoint/OneDrive, and the Microsoft sign-in token is only ever sent to Microsoft Graph.`;
          }
          const resp = await graphFetch(agentId, att.contentUrl, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}` },
          });
          if (!resp.ok) {
            const errText = await resp.text().catch(() => '');
            return `Error downloading attachment: HTTP ${resp.status} ${errText.slice(0, 200)}`;
          }
          bytes = Buffer.from(await resp.arrayBuffer());
        }
      } catch (err) {
        return `Error downloading attachment: ${err instanceof Error ? err.message : String(err)}`;
      }

      // 3. Save to disk in the agent's uploads dir by default (matching
      //    gmail_read_attachment / outlook_download_attachment), so
      //    transcribe_audio can read the path directly without a move.
      // Sender-chosen name, reduced to one path component (see Outlook above).
      const fileName = safeAttachmentName(att.name, `teams-attachment-${attachmentId.slice(0, 12)}.bin`);
      const { outPath, hint } = saveReceivedAttachment(agentId, fileName, bytes, args.save_path as string | undefined);
      return `Teams attachment "${fileName}" saved to ${outPath} (${Math.round(bytes.length / 1024)}KB). ${hint}`;
    }

    case 'calendar_respond_invite_ms': {
      const eventId = encodeURIComponent(args.event_id as string);
      const response = args.response as string;

      const endpointMap: Record<string, string> = {
        accept: 'accept',
        decline: 'decline',
        tentative: 'tentativelyAccept',
      };
      const action = endpointMap[response];
      if (!action) return 'Error: response must be "accept", "decline", or "tentative"';
      const pastTense: Record<string, string> = { accept: 'accepted', decline: 'declined', tentative: 'tentatively accepted' };

      // The answer is mailed to the organizer; a declined event may leave the calendar, so the organizer is read first.
      const event = (await msGraphRead(`me/events/${eventId}?$select=organizer`, agentId, agentName, 'calendar_respond_invite_ms:read', { eventId: args.event_id }, slot)).data as { organizer?: GraphAttendee } | null;
      const result = await msGraphWrite('POST', `me/events/${eventId}/${action}`, {
        comment: (args.comment as string) ?? '',
        sendResponse: true,
      }, agentId, agentName, 'calendar_respond_invite_ms', { eventId: args.event_id, response }, slot);

      if (!result.ok) return `Error responding to invite: ${result.error}`;
      recordInvitation(agentId, 'calendar_respond_invite_ms', undefined, guestAddresses(event?.organizer ? [event.organizer] : []));
      return `Meeting invite ${pastTense[response]}${args.comment ? ` with comment: "${args.comment}"` : ''}`;
    }

    case 'calendar_accept_share_ms': {
      const rawMessageId = args.message_id as string;
      const messageId = encodeURIComponent(rawMessageId);

      // Step 1: read the share-invitation message to extract the owner's
      // email. Microsoft Graph doesn't expose a reliable "accept share"
      // endpoint, but the share itself was already granted server-side
      // when the owner sent it. With Calendars.ReadWrite.Shared scope we
      // can directly access the owner's calendar via /users/{email}/...
      //, no UI acceptance required. So "accepting" reduces to verifying
      // delegate access works and handing the agent the owner's email
      // to use as calendar_id on subsequent calls.
      const msg = await msGraphRead(
        `me/messages/${messageId}?$select=from,subject`,
        agentId, agentName, 'calendar_accept_share_ms:read', { messageId: rawMessageId },
      slot);
      if (!msg.ok) return `Error reading share-invitation message: ${msg.error}`;

      const m = msg.data as { from?: { emailAddress?: { address?: string; name?: string } }; subject?: string };
      const ownerEmail = m.from?.emailAddress?.address;
      const ownerName = m.from?.emailAddress?.name;
      if (!ownerEmail) {
        return `Error: could not determine the calendar owner's email from message ${rawMessageId}. Subject: "${m.subject ?? '(none)'}". The message may not be a calendar share invitation.`;
      }

      // Step 2: verify direct delegate access works.
      const verify = await msGraphRead(
        `users/${encodeURIComponent(ownerEmail)}/calendar?$select=id,name,owner`,
        agentId, agentName, 'calendar_accept_share_ms:verify', { ownerEmail },
      slot);
      if (!verify.ok) {
        const errStr = String(verify.error ?? '');
        if (/403|Forbidden|AccessDenied/i.test(errStr)) {
          return `Could not access ${ownerName ?? ownerEmail}'s calendar (HTTP 403). The share permission may not be active yet, may have been revoked, or the Calendars.ReadWrite.Shared scope was not granted at OAuth time. Ask ${ownerName ?? ownerEmail} to re-share, or reconnect Microsoft to refresh scopes.`;
        }
        return `Could not access ${ownerName ?? ownerEmail}'s calendar: ${errStr}`;
      }

      // Step 3: try the experimental Graph endpoint to add it to the
      // user's calendar list (so it shows up in calendar_list_ms too).
      // Best-effort, failure here doesn't affect direct access.
      const addResult = await msGraphWrite(
        'POST',
        `me/messages/${messageId}/microsoft.graph.calendarSharingMessage/accept`,
        {},
        agentId, agentName, 'calendar_accept_share_ms:add', { messageId: rawMessageId },
      slot);
      const addedToList = addResult.ok;

      const cal = verify.data as { id?: string; name?: string };
      return `Calendar share accepted for ${ownerName ?? ownerEmail}. ` +
        `Calendar name: "${cal.name ?? 'Calendar'}". ` +
        `Use calendar_id="${ownerEmail}" with ${v}calendar_agenda_ms / ${v}calendar_create_ms / etc. to operate on it. ` +
        (addedToList
          ? `Also added to your personal calendar list, ${v}calendar_list_ms will show it.`
          : 'Note: could not add to your personal calendar list (Microsoft Graph limitation). Direct access via the email above still works.');
    }

    case 'onedrive_delete': {
      const fileId = encodeURIComponent(args.file_id as string);
      const driveId = args.drive_id as string | undefined;
      const prefix = drivePrefix(driveId);

      const result = await msGraphWrite('DELETE', `${prefix}items/${fileId}`, undefined, agentId, agentName, 'onedrive_delete', {
        fileId: args.file_id, driveId,
      }, slot);
      if (!result.ok) return `Error deleting from OneDrive: ${result.error}`;
      return `Item deleted from OneDrive`;
    }

    case 'onedrive_move': {
      const fileId = encodeURIComponent(args.file_id as string);
      const driveId = args.drive_id as string | undefined;
      const prefix = drivePrefix(driveId);
      const patch: Record<string, unknown> = {};
      if (args.new_name) patch.name = args.new_name as string;
      if (args.new_parent_id) patch.parentReference = { id: args.new_parent_id as string };

      if (Object.keys(patch).length === 0) return 'Error: provide new_name and/or new_parent_id';

      const result = await msGraphWrite('PATCH', `${prefix}items/${fileId}`, patch, agentId, agentName, 'onedrive_move', {
        fileId: args.file_id, newName: args.new_name, newParentId: args.new_parent_id, driveId,
      }, slot);
      if (!result.ok) return `Error moving/renaming OneDrive item: ${result.error}`;
      const data = result.data as { name?: string };
      return `OneDrive item updated${data?.name ? `: now named "${data.name}"` : ''}`;
    }

    case 'onedrive_upload_batch': {
      const filePaths = args.file_paths as string[];
      const folderId = args.folder_id as string | undefined;
      const driveId = args.drive_id as string | undefined;
      const prefix = drivePrefix(driveId);

      if (!filePaths || filePaths.length === 0) return 'Error: file_paths must be a non-empty array';
      // OneDrive does not tell capital letters apart, and a file of the same name replaces the earlier one.
      const byName = new Map<string, string[]>();
      for (const p of new Set(filePaths)) {
        const name = p.slice(p.lastIndexOf('/') + 1).toLowerCase();
        byName.set(name, [...(byName.get(name) ?? []), p]);
      }
      const clashes = [...byName.values()].filter((paths) => paths.length > 1);
      if (clashes.length > 0) return `Error: nothing was uploaded: these paths share a file name, so one would replace the other: ${clashes.map((paths) => paths.join(', ')).join('; ')}. Rename one, or upload them to different folders.`;

      const fs = await import('node:fs');
      const token = await (await import('./auth.js')).getValidAccessTokenForAccount(slot);
      if (!token) return 'Error: Not authenticated with Microsoft';

      type UploadResult = { path: string; ok: boolean; message: string };

      const uploadOne = async (filePath: string): Promise<UploadResult> => {
        if (!fs.existsSync(filePath)) return { path: filePath, ok: false, message: 'File not found' };

        const fileName = filePath.split('/').pop() ?? 'upload';
        const fileSize = fs.statSync(filePath).size;

        const result = await uploadDriveFile(agentId, token, prefix, folderId, fileName, filePath);
        if (!result.ok) return { path: filePath, ok: false, message: result.error };
        const sizeNote = fileSize > SIMPLE_UPLOAD_MAX_BYTES ? ` (${Math.round(fileSize / 1024 / 1024 * 10) / 10}MB)` : '';
        return { path: filePath, ok: true, message: `${fileName}${sizeNote}` };
      };

      // Upload in batches of 5 to avoid overwhelming the Graph API
      const results: UploadResult[] = [];
      const BATCH = 5;
      for (let i = 0; i < filePaths.length; i += BATCH) {
        const chunk = filePaths.slice(i, i + BATCH);
        const settled = await Promise.allSettled(chunk.map(uploadOne));
        for (const s of settled) {
          if (s.status === 'fulfilled') results.push(s.value);
          else results.push({ path: '?', ok: false, message: String(s.reason) });
        }
      }

      const succeeded = results.filter(r => r.ok);
      const failed = results.filter(r => !r.ok);

      const summary = `Batch upload: ${succeeded.length}/${filePaths.length} files uploaded successfully.`;
      if (failed.length === 0) return summary;
      // The engine reads failure from the first word (agent/tools/index.ts), so a partly-failed
      // batch leads with `Error: `, same rule as Gmail's batch label. Every word stays.
      return `Error: ${summary}\n\nFailed (${failed.length}):\n` + failed.map(f => `- ${f.path}: ${f.message}`).join('\n');
    }

    case 'teams_send_channel_message': {
      const teamId = encodeURIComponent(args.team_id as string);
      const channelId = encodeURIComponent(args.channel_id as string);

      const result = await msGraphWrite('POST', `teams/${teamId}/channels/${channelId}/messages`, {
        body: { content: args.message as string },
      }, agentId, agentName, 'teams_send_channel_message', { teamId: args.team_id, channelId: args.channel_id }, slot);

      if (!result.ok) return `Error sending channel message: ${result.error}`;
      // The returned message id is the proof that it was posted.
      const tcmData = result.data as { id?: string } | null;
      if (!tcmData?.id) {
        writeToolReceipt({ agentId, tool: 'teams_send_channel_message', tier: 1, verified: false, basis: 'http-status', recipient: args.channel_id as string, detail: { anomaly: 'teams channel message 2xx but no message id', teamId: args.team_id } });
        return `Error: Graph accepted the channel message but returned no message id, so it could not be verified as posted. It may still have posted: check the channel FIRST, and re-post only if it is not there.`;
      }
      writeToolReceipt({ agentId, tool: 'teams_send_channel_message', tier: 1, verified: true, basis: 'provider-id', providerId: tcmData.id, recipient: args.channel_id as string, detail: { status: 'posted', teamId: args.team_id } });
      return `Message posted to channel`;
    }

    case 'online_meeting_create': {
      const subject = args.subject as string;
      // Graph reads a startDateTime/endDateTime WITHOUT an offset as UTC, so an
      // offset-less '2026-05-10T14:00:00' would land hours off for the owner.
      // Re-emit it as an exact UTC instant from host-local time (same rule as
      // the Google freebusy tool).
      const start = toRfc3339WithOffset(args.start as string);
      const end = toRfc3339WithOffset(args.end as string);
      const result = await msGraphWrite('POST', 'me/onlineMeetings', {
        subject,
        startDateTime: start,
        endDateTime: end,
      }, agentId, agentName, 'online_meeting_create', { subject, start, end }, slot);
      if (!result.ok) return `Error creating online meeting: ${result.error}`;
      const m = result.data as { id?: string; joinWebUrl?: string };
      const lines = [
        `Online meeting "${subject}" created.`,
        m.id ? `ID: ${m.id}` : null,
        m.joinWebUrl ? `Join URL: ${m.joinWebUrl}` : null,
        '',
        'To attach this meeting to a calendar event, include the join URL in the description when calling calendar_create_ms.',
      ].filter(Boolean);
      return lines.join('\n');
    }

    case 'online_meeting_update': {
      const meetingId = encodeURIComponent(args.meeting_id as string);
      const patch: Record<string, unknown> = {};
      if (args.subject) patch.subject = args.subject as string;
      if (args.start) patch.startDateTime = toRfc3339WithOffset(args.start as string);
      if (args.end) patch.endDateTime = toRfc3339WithOffset(args.end as string);
      if (Object.keys(patch).length === 0) return 'Error: provide at least one of subject, start, end';
      const result = await msGraphWrite('PATCH', `me/onlineMeetings/${meetingId}`, patch, agentId, agentName, 'online_meeting_update', { meetingId: args.meeting_id, ...patch }, slot);
      if (!result.ok) return `Error updating online meeting: ${result.error}`;
      return `Online meeting ${args.meeting_id} updated. Join URL is unchanged.`;
    }

    case 'online_meeting_delete': {
      const meetingId = encodeURIComponent(args.meeting_id as string);
      const result = await msGraphWrite('DELETE', `me/onlineMeetings/${meetingId}`, undefined, agentId, agentName, 'online_meeting_delete', { meetingId: args.meeting_id }, slot);
      if (!result.ok) return `Error deleting online meeting: ${result.error}`;
      return `Online meeting ${args.meeting_id} deleted. The join URL is now invalid.`;
    }

    // ── Microsoft To Do (Tasks) ──
    case 'tasks_create_list': {
      const listName = (args.name as string | undefined)?.trim();
      if (!listName) return 'Error: name is required for tasks_create_list.';
      const result = await msGraphWrite('POST', 'me/todo/lists', { displayName: listName }, agentId, agentName, 'tasks_create_list', { name: listName }, slot);
      if (!result.ok) return `Error creating task list: ${result.error}`;
      const data = result.data as { id?: string; displayName?: string };
      return `Task list "${data?.displayName ?? listName}" created${data?.id ? ` (ID: ${data.id})` : ''}`;
    }

    case 'tasks_create': {
      // Resolve title under any of the three aliases. Same pattern as
      // calendar_create_ms so a model that knows Graph's `subject` field
      // gets through cleanly.
      const resolvedTitle = (args.title ?? args.summary ?? args.subject) as string | undefined;
      if (!resolvedTitle || typeof resolvedTitle !== 'string' || !resolvedTitle.trim()) {
        return 'Error: task title is required. Pass it as `title` (preferred), or as `summary` / `subject` (aliases).';
      }
      let listId = args.list_id as string | undefined;
      if (!listId) {
        const lookup = await msGraphRead("me/todo/lists?$filter=wellknownListName eq 'defaultList'&$top=1", agentId, agentName, 'tasks_create:default-lookup', {}, slot);
        if (!lookup.ok) return `Error resolving default task list: ${lookup.error}`;
        const lookupData = lookup.data as { value?: Array<{ id: string }> };
        listId = lookupData?.value?.[0]?.id;
        if (!listId) return `No default task list found. Call ${v}tasks_list_lists to see what lists exist and pass list_id explicitly.`;
      }
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const task: Record<string, unknown> = { title: resolvedTitle };
      if (args.body) task.body = { contentType: 'text', content: args.body as string };
      if (args.due) task.dueDateTime = { dateTime: args.due as string, timeZone: tz };
      if (args.importance) task.importance = args.importance as string;

      const result = await msGraphWrite('POST', `me/todo/lists/${encodeURIComponent(listId)}/tasks`, task, agentId, agentName, 'tasks_create', {
        title: resolvedTitle, listId, due: args.due, importance: args.importance,
      }, slot);
      if (!result.ok) return `Error creating task: ${result.error}`;
      const data = result.data as { id?: string };
      return `Task "${resolvedTitle}" created${data?.id ? ` (ID: ${data.id})` : ''}`;
    }

    case 'tasks_update': {
      const taskId = args.task_id as string;
      let listId = args.list_id as string | undefined;
      if (!listId) {
        const lookup = await msGraphRead("me/todo/lists?$filter=wellknownListName eq 'defaultList'&$top=1", agentId, agentName, 'tasks_update:default-lookup', {}, slot);
        if (!lookup.ok) return `Error resolving default task list: ${lookup.error}`;
        const lookupData = lookup.data as { value?: Array<{ id: string }> };
        listId = lookupData?.value?.[0]?.id;
        if (!listId) return `No default task list found. Call ${v}tasks_list_lists to see what lists exist and pass list_id explicitly.`;
      }
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const resolvedTitle = (args.title ?? args.summary ?? args.subject) as string | undefined;
      const patch: Record<string, unknown> = {};
      if (resolvedTitle) patch.title = resolvedTitle;
      if (args.body !== undefined) patch.body = { contentType: 'text', content: args.body as string };
      if (args.due !== undefined) {
        // Empty string = clear due date. Graph requires explicit null.
        patch.dueDateTime = (args.due as string).trim() === '' ? null : { dateTime: args.due as string, timeZone: tz };
      }
      if (args.importance) patch.importance = args.importance as string;
      if (args.status) patch.status = args.status as string;
      if (Object.keys(patch).length === 0) return 'Error: no updates provided. Pass at least one of title/body/due/importance/status.';

      const result = await msGraphWrite('PATCH', `me/todo/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(taskId)}`, patch, agentId, agentName, 'tasks_update', {
        taskId, listId, ...patch,
      }, slot);
      if (!result.ok) return `Error updating task: ${result.error}`;
      return `Task ${taskId} updated`;
    }

    case 'tasks_complete': {
      const taskId = args.task_id as string;
      let listId = args.list_id as string | undefined;
      if (!listId) {
        const lookup = await msGraphRead("me/todo/lists?$filter=wellknownListName eq 'defaultList'&$top=1", agentId, agentName, 'tasks_complete:default-lookup', {}, slot);
        if (!lookup.ok) return `Error resolving default task list: ${lookup.error}`;
        const lookupData = lookup.data as { value?: Array<{ id: string }> };
        listId = lookupData?.value?.[0]?.id;
        if (!listId) return `No default task list found. Call ${v}tasks_list_lists to see what lists exist and pass list_id explicitly.`;
      }
      const result = await msGraphWrite('PATCH', `me/todo/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(taskId)}`, { status: 'completed' }, agentId, agentName, 'tasks_complete', { taskId, listId }, slot);
      if (!result.ok) return `Error completing task: ${result.error}`;
      return `Task ${taskId} marked complete`;
    }

    case 'tasks_delete': {
      const taskId = args.task_id as string;
      let listId = args.list_id as string | undefined;
      if (!listId) {
        const lookup = await msGraphRead("me/todo/lists?$filter=wellknownListName eq 'defaultList'&$top=1", agentId, agentName, 'tasks_delete:default-lookup', {}, slot);
        if (!lookup.ok) return `Error resolving default task list: ${lookup.error}`;
        const lookupData = lookup.data as { value?: Array<{ id: string }> };
        listId = lookupData?.value?.[0]?.id;
        if (!listId) return `No default task list found. Call ${v}tasks_list_lists to see what lists exist and pass list_id explicitly.`;
      }
      const result = await msGraphWrite('DELETE', `me/todo/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(taskId)}`, undefined, agentId, agentName, 'tasks_delete', { taskId, listId }, slot);
      if (!result.ok) return `Error deleting task: ${result.error}`;
      return `Task ${taskId} deleted`;
    }

    // ── Microsoft Contacts (Outlook address book) ──
    case 'contacts_create': {
      const body = buildContactBody(args);
      if ('error' in body) return body.error;
      if (Object.keys(body.payload).length === 0) {
        return 'Error: provide at least a name (or first_name/last_name) plus optionally email/phone/company/etc.';
      }
      const result = await msGraphWrite('POST', 'me/contacts', body.payload, agentId, agentName, 'contacts_create', {
        name: body.payload.displayName, hasEmail: Array.isArray(body.payload.emailAddresses),
      }, slot);
      if (!result.ok) return `Error creating contact: ${result.error}`;
      const data = result.data as { id?: string; displayName?: string };
      return `Contact "${data?.displayName ?? body.payload.displayName ?? 'new contact'}" created${data?.id ? ` (ID: ${data.id})` : ''}`;
    }

    case 'contacts_update': {
      const contactId = encodeURIComponent(args.contact_id as string);
      // One name part alone would become the whole display name, so the other is read from the contact first.
      // A new primary address keeps the contact's other addresses, so those are read as well.
      let named = args;
      const halfName = (args.name ?? args.display_name) === undefined && (args.first_name === undefined) !== (args.last_name === undefined);
      const oneEmail = typeof args.email === 'string' && !Array.isArray(args.emails) ? args.email.trim().toLowerCase() : undefined;
      let otherEmails: Array<{ address?: string }> = [];
      if (halfName || oneEmail !== undefined) {
        const current = await msGraphRead(`me/contacts/${contactId}?$select=givenName,surname,emailAddresses`, agentId, agentName, 'contacts_update', { contactId: args.contact_id }, slot);
        if (!current.ok) return `Error reading contact: ${current.error}`;
        const now = current.data as { givenName?: string | null; surname?: string | null; emailAddresses?: Array<{ address?: string }> };
        if (halfName) named = { first_name: now.givenName ?? undefined, last_name: now.surname ?? undefined, ...args };
        const kept = now.emailAddresses ?? [];
        const others = kept.filter((e) => e.address?.toLowerCase() !== oneEmail);
        otherEmails = others.length < kept.length ? others : kept.slice(1);
      }
      const body = buildContactBody(named);
      if ('error' in body) return body.error;
      if (Object.keys(body.payload).length === 0) {
        return 'Error: no updates provided. Pass at least one of name/first_name/last_name/email/phone/company/job_title/notes.';
      }
      if (oneEmail !== undefined) body.payload.emailAddresses = [...(body.payload.emailAddresses as unknown[]), ...otherEmails];
      const result = await msGraphWrite('PATCH', `me/contacts/${contactId}`, body.payload, agentId, agentName, 'contacts_update', {
        contactId: args.contact_id, fields: Object.keys(body.payload),
      }, slot);
      if (!result.ok) return `Error updating contact: ${result.error}`;
      return `Contact ${args.contact_id} updated`;
    }

    case 'contacts_delete': {
      const contactId = encodeURIComponent(args.contact_id as string);
      const result = await msGraphWrite('DELETE', `me/contacts/${contactId}`, undefined, agentId, agentName, 'contacts_delete', { contactId: args.contact_id }, slot);
      if (!result.ok) return `Error deleting contact: ${result.error}`;
      return `Contact ${args.contact_id} deleted`;
    }

    // ── Microsoft OneNote ──
    case 'onenote_create_page': {
      const sectionId = encodeURIComponent(args.section_id as string);
      const title = (args.title as string).trim();
      const body = (args.body as string | undefined) ?? '';
      const isHtml = args.html === true;
      // OneNote pages are POSTed as raw HTML (Content-Type: text/html or
      // application/xhtml+xml). The title becomes the H1 at the top of the
      // page. If the caller passes plain text, wrap it in a paragraph so
      // the page renders sensibly.
      const escapedTitle = escapeHtml(title);
      const bodyHtml = isHtml ? body : `<p>${escapeHtml(body).replace(/\n/g, '<br>')}</p>`;
      const html = `<!DOCTYPE html><html><head><title>${escapedTitle}</title></head><body>${bodyHtml}</body></html>`;

      const token = await (await import('./auth.js')).getValidAccessTokenForAccount(slot);
      if (!token) return 'Error: not authenticated with Microsoft.';
      try {
        const resp = await graphFetch(agentId, `https://graph.microsoft.com/v1.0/me/onenote/sections/${sectionId}/pages`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/xhtml+xml' },
          body: html,
          signal: AbortSignal.timeout(30_000),
        });
        if (!resp.ok) {
          const errText = await resp.text();
          return `Error creating OneNote page: ${errText.slice(0, 300)}`;
        }
        const data = await resp.json() as { id?: string; title?: string; links?: { oneNoteWebUrl?: { href: string } } };
        const link = data.links?.oneNoteWebUrl?.href ? `\nLink: ${data.links.oneNoteWebUrl.href}` : '';
        return `OneNote page "${data?.title ?? title}" created${data?.id ? ` (ID: ${data.id})` : ''}${link}`;
      } catch (err) {
        return `Error creating OneNote page: ${err instanceof Error ? err.message : String(err)}`;
      }
    }

    case 'onenote_append_page': {
      const pageId = encodeURIComponent(args.page_id as string);
      const body = args.body as string;
      const isHtml = args.html === true;
      // OneNote append uses the /content endpoint with a PATCH and a
      // JSON command array. `target: 'body'` + `action: 'append'` appends
      // the content at the end of the page body.
      const contentHtml = isHtml ? body : `<p>${escapeHtml(body).replace(/\n/g, '<br>')}</p>`;
      const commands = [{ target: 'body', action: 'append', content: contentHtml }];

      const token = await (await import('./auth.js')).getValidAccessTokenForAccount(slot);
      if (!token) return 'Error: not authenticated with Microsoft.';
      try {
        const resp = await graphFetch(agentId, `https://graph.microsoft.com/v1.0/me/onenote/pages/${pageId}/content`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(commands),
          signal: AbortSignal.timeout(30_000),
        });
        if (!resp.ok) {
          const errText = await resp.text();
          return `Error appending to OneNote page: ${errText.slice(0, 300)}`;
        }
        return `Content appended to OneNote page ${args.page_id}`;
      } catch (err) {
        return `Error appending to OneNote page: ${err instanceof Error ? err.message : String(err)}`;
      }
    }

    default:
      return `Unknown Microsoft write tool: ${name}`;
  }
}

// Translate the friendly contacts_create/update args into a Microsoft Graph
// contact payload. Accepts aliases (name vs display_name), single-string
// shortcuts for email/phone, and the array forms for multiples. Returns
// either { payload } for the body or { error } for a clean refusal.
function buildContactBody(args: Record<string, unknown>): { payload: Record<string, unknown> } | { error: string } {
  const payload: Record<string, unknown> = {};

  // Display name resolution: explicit `name`/`display_name` wins; else
  // assemble from first_name + last_name; else leave unset (caller checks
  // whether anything was provided).
  const displayName = (args.name ?? args.display_name) as string | undefined;
  const firstName = args.first_name as string | undefined;
  const lastName = args.last_name as string | undefined;
  if (displayName !== undefined) payload.displayName = displayName;
  else if (firstName || lastName) {
    payload.displayName = [firstName, lastName].filter(Boolean).join(' ').trim();
  }
  if (firstName !== undefined) payload.givenName = firstName;
  if (lastName !== undefined) payload.surname = lastName;

  // Email: accept either single `email` or array `emails`. Empty string on
  // single clears the field (Graph accepts emailAddresses: []).
  if (Array.isArray(args.emails)) {
    payload.emailAddresses = (args.emails as string[])
      .filter(e => typeof e === 'string' && e.trim())
      .map(address => ({ address }));
  } else if (typeof args.email === 'string') {
    if (args.email.trim() === '') {
      payload.emailAddresses = [];
    } else {
      payload.emailAddresses = [{ address: args.email }];
    }
  }

  // Phone: `phone` → mobilePhone; `phones` → businessPhones array. Empty
  // string on `phone` clears mobilePhone.
  if (typeof args.phone === 'string') {
    payload.mobilePhone = args.phone.trim() === '' ? null : args.phone;
  }
  if (Array.isArray(args.phones)) {
    payload.businessPhones = (args.phones as string[]).filter(p => typeof p === 'string' && p.trim());
  }

  if (typeof args.company === 'string') payload.companyName = args.company;
  if (typeof args.job_title === 'string') payload.jobTitle = args.job_title;
  if (typeof args.notes === 'string') payload.personalNotes = args.notes;

  return { payload };
}
