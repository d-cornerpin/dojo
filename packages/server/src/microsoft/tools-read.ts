// ════════════════════════════════════════
// Microsoft 365 READ Tools
// Available to: primary, trainer, ronin, apprentice
// NOT available to: PM agent
// ════════════════════════════════════════

import type { ToolDefinition } from '../agent/tools/types.js';
import { applyTextPagination } from '../agent/tools/pagination.js';
import { stripHtmlTags } from '../agent/html-text.js';
import { readAllPages, teamsBodyShown, teamsMessageText, type TeamsMessage } from './graph-pages.js';
import { msGraphRead, calendarPrefix, drivePrefix, graphFetch } from './client.js';
import { escapeGraphSearch, odataQuoted } from './odata.js';
import { downloadDriveFile } from './onedrive-chunk.js';
import { conversationLine } from './outlook-conversation.js';
import { isTextMime } from '../tools/text-mime.js';
import { eventReport, readEachCalendar } from '../services/calendar-window.js';

/** A list with no size of its own is read to its end, up to this many items. */
const LIST_READ_LIMIT = 500;

// ── Tool Definitions ──

export const microsoftReadToolDefinitions: ToolDefinition[] = [
  {
    name: 'outlook_search',
    description: 'Search Outlook email. Default returns one compact line per email (date | sender: subject + ID + unread flag). For previews on every result, pass verbose=true; for the full body of ONE email, use outlook_read(message_id).',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query. Use a plain keyword (invoice), a field filter (from:someone@example.com, subject:invoice), or a quoted phrase for an exact multi-word match (subject:"Weekly Brief"). Quotes and backslashes inside the query are escaped for you.' },
        max_results: { type: 'number', description: 'Maximum number of results (default: 10)' },
        verbose: { type: 'boolean', description: 'If true, include the body preview per email. Default false (one line per result).' },
      },
      required: ['query'],
    },
    concurrency: 'safe',
    maxResultTokens: 3000,
  },
  {
    name: 'outlook_read',
    description:
      'Read a specific Outlook email by message ID. Returns sender, recipients, subject, date, and plain-text body (HTML stripped). Body is paginated: defaults to first ~12K chars (~3K tokens). For long emails, use `offset` + `limit` (in characters): the pagination trailer tells you the exact next call.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        message_id: { type: 'string', description: 'Outlook message ID (from outlook_search or outlook_inbox results)' },
        offset: { type: 'number', description: 'Body character offset to start from (default 0). Use the value from the previous call\'s pagination trailer.' },
        limit: { type: 'number', description: 'Body characters to return (default 12000 ≈ 3K tokens). Don\'t exceed 16000.' },
      },
      required: ['message_id'],
    },
    concurrency: 'safe',
    maxResultTokens: 4000,
  },
  {
    name: 'outlook_inbox',
    description: "Show recent Outlook inbox messages, or those of another mail folder. Quick way to see what's new.",
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        max_results: { type: 'number', description: 'How many recent messages to show (default: 10)' },
        unread_only: { type: 'boolean', description: 'Only show unread messages (default: false)' },
        folder_id: { type: 'string', description: 'List this mail folder instead of the inbox (ID from outlook_list_folders)' },
      },
      required: [],
    },
    concurrency: 'safe',
    maxResultTokens: 3000,
  },
  {
    name: 'calendar_agenda_ms',
    description: "Show upcoming Microsoft Calendar events. Defaults to today's agenda on all your calendars. Pass calendar_id to read just one (use calendar_list_ms to find IDs). When a user asks about a specific local day (e.g. \"events for Wednesday\"), pass start_date + timezone so the window aligns to local midnight rather than UTC, otherwise late-evening events that have already crossed into the next day in UTC will be missed. For who is invited or how an event repeats, use calendar_read_ms.",
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        days: { type: 'number', description: 'How many days to span (1 = a single day, 7 = a week, default 1).' },
        timezone: { type: 'string', description: 'IANA timezone (e.g. "America/Los_Angeles"). Defaults to the system timezone. When set, the window snaps to local midnight in this timezone.' },
        start_date: { type: 'string', description: 'Anchor the window to a specific local date in YYYY-MM-DD (interpreted in `timezone`). Use this when the user asks about a specific day: compute the date, then pass it here. Omit to default to "today" in the given timezone.' },
        calendar_id: { type: 'string', description: 'Calendar to read from. Two forms: (1) a calendar UUID from calendar_list_ms, for own + accepted shared calendars; (2) an email address like "owner@example.com", for direct delegate access to someone else\'s calendar that has been shared with you (no Outlook UI acceptance required, just the share grant). Omit to read all your calendars.' },
      },
      required: [],
    },
    concurrency: 'safe',
    maxResultTokens: 2000,
  },
  {
    name: 'calendar_search_ms',
    description: 'Search Microsoft Calendar events by text in all your calendars; pass calendar_id to search only one. Pass start_date + timezone when constraining to a specific local day. For who is invited or how an event repeats, use calendar_read_ms.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search text to find in event subjects' },
        days_ahead: { type: 'number', description: 'How far ahead to search in days (default: 30)' },
        timezone: { type: 'string', description: 'IANA timezone for the search window (e.g. "America/Los_Angeles"). Defaults to system timezone.' },
        start_date: { type: 'string', description: 'Anchor the window to a specific local date in YYYY-MM-DD. Defaults to "today" in the given timezone.' },
        calendar_id: { type: 'string', description: 'Calendar to search. Calendar UUID OR an email for delegate access. Omit to search all your calendars.' },
      },
      required: ['query'],
    },
    concurrency: 'safe',
    maxResultTokens: 2000,
  },
  {
    name: 'calendar_read_ms',
    description: 'Read one Microsoft Calendar event: who organised it, who is invited and how each answered, and how it repeats. Pass the ID (and calendar_id, when shown) from calendar_agenda_ms or calendar_search_ms.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        event_id: { type: 'string', description: 'Event ID from calendar_agenda_ms or calendar_search_ms' },
        calendar_id: { type: 'string', description: 'The calendar_id shown with the event, when it has one' },
      },
      required: ['event_id'],
    },
    concurrency: 'safe',
    maxResultTokens: 3000,
  },
  {
    name: 'calendar_list_ms',
    description: 'List all Microsoft calendars you have access to, including shared calendars. Returns each calendar with its ID, name, owner, and your permissions (canEdit, canShare, canViewPrivateItems). Use the returned IDs with calendar_agenda_ms, calendar_create_ms, etc.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {},
      required: [],
    },
    concurrency: 'safe',
    maxResultTokens: 2000,
  },
  {
    name: 'calendar_share_invites_ms',
    description: 'List pending calendar-sharing invitation emails in your inbox (someone shared their calendar with you and you haven\'t accepted yet). Returns each invite\'s message ID, sender, subject, and shared-calendar info. Use calendar_accept_share_ms with a returned message_id to accept programmatically.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        max: { type: 'number', description: 'Max invites to return (default 20)' },
      },
      required: [],
    },
    concurrency: 'safe',
    maxResultTokens: 2000,
  },
  {
    name: 'onedrive_list',
    description: 'List files in OneDrive (your personal drive by default). Pass drive_id to list a shared OneDrive item or a SharePoint document library: get drive_ids from onedrive_list_shared, sharepoint_list_drives, or onedrive_list_drives. Default returns one compact line per item.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        folder_id: { type: 'string', description: 'Folder ID to list (omit for the drive root)' },
        max_results: { type: 'number', description: 'Maximum results (default: 20)' },
        verbose: { type: 'boolean', description: 'If true, include full mime type and webUrl per item. Default false (compact rows).' },
        drive_id: { type: 'string', description: 'Drive to list. Defaults to your personal OneDrive. Use a drive_id from onedrive_list_shared / sharepoint_list_drives to access a shared drive or SharePoint library.' },
      },
      required: [],
    },
    concurrency: 'safe',
    maxResultTokens: 3000,
  },
  {
    name: 'onedrive_read',
    description: 'Read the content or metadata of a file. Defaults to your personal OneDrive; pass drive_id to read from a shared drive or SharePoint library. Text content is paginated by character: defaults to first ~16K chars.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        file_id: { type: 'string', description: 'File ID (from onedrive_list / onedrive_search / onedrive_list_shared)' },
        offset: { type: 'number', description: 'Character offset to start from (default 0).' },
        limit: { type: 'number', description: 'Characters to return (default 16000 ≈ 4K tokens). Don\'t exceed 20000.' },
        drive_id: { type: 'string', description: 'Drive the file lives on. Defaults to your personal OneDrive.' },
      },
      required: ['file_id'],
    },
    concurrency: 'safe',
    maxResultTokens: 5000,
  },
  {
    name: 'onedrive_list_shared',
    description: 'List files shared with you on OneDrive (other people gave you access). Returns each item with its drive_id and file_id: pass both to onedrive_read / onedrive_list / onedrive_upload / etc. to operate on the shared file.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        max_results: { type: 'number', description: 'Maximum results (default: 30)' },
      },
      required: [],
    },
    concurrency: 'safe',
    maxResultTokens: 3000,
  },
  {
    name: 'onedrive_list_drives',
    description: 'List all drives you can access: your personal OneDrive plus any shared drives surfaced by Microsoft Graph. Returns each drive with its drive_id, name, and owner. For SharePoint document libraries use sharepoint_list_drives instead.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {},
      required: [],
    },
    concurrency: 'safe',
    maxResultTokens: 2000,
  },
  {
    name: 'teams_read_messages',
    description: 'Read recent Teams chat messages (DMs and group chats). Requires a Microsoft work/school account (Entra ID). Not available on personal Microsoft accounts.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        chat_id: { type: 'string', description: 'Teams chat ID. Omit to list available chats instead.' },
        max_results: { type: 'number', description: 'How many messages to show (default: 10)' },
      },
      required: [],
    },
    concurrency: 'safe',
    maxResultTokens: 3000,
  },
  {
    name: 'outlook_list_attachments',
    description: 'List attachments on an Outlook email. Use outlook_download_attachment to save one to disk.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        message_id: { type: 'string', description: 'Outlook message ID (from outlook_search or outlook_inbox results)' },
      },
      required: ['message_id'],
    },
    concurrency: 'safe',
    maxResultTokens: 1500,
  },
  {
    name: 'teams_list_attachments',
    description: 'List attachments on a Microsoft Teams chat message: name, contentType, and attachment ID for each. Requires a Microsoft work/school account (Entra ID). Use teams_download_attachment with one of these IDs to save to local disk.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        chat_id: { type: 'string', description: 'Teams chat ID (from teams_list_chats)' },
        message_id: { type: 'string', description: 'Teams message ID (from teams_read_messages)' },
      },
      required: ['chat_id', 'message_id'],
    },
    concurrency: 'safe',
    maxResultTokens: 1500,
  },
  {
    name: 'onedrive_search',
    description: 'Search for files and folders by name or content. Defaults to your personal OneDrive; pass drive_id to search a shared drive or SharePoint library.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query (filename, keyword, or phrase)' },
        max_results: { type: 'number', description: 'Maximum results (default: 20)' },
        drive_id: { type: 'string', description: 'Drive to search. Defaults to your personal OneDrive.' },
      },
      required: ['query'],
    },
    concurrency: 'safe',
    maxResultTokens: 3000,
  },
  {
    name: 'sharepoint_list_sites',
    description: 'List or search SharePoint sites you have access to. Pass query to filter; omit to list the sites a search finds. Returns each site with its site_id and webUrl. Use sharepoint_list_drives(site_id) to find document libraries inside a site.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional search text to filter sites by name.' },
        max_results: { type: 'number', description: 'Maximum results (default: 20)' },
      },
      required: [],
    },
    concurrency: 'safe',
    maxResultTokens: 2500,
  },
  {
    name: 'sharepoint_list_drives',
    description: 'List document libraries (drives) inside a SharePoint site. Returns each drive with its drive_id and name. Use the drive_id with onedrive_list / onedrive_read / onedrive_upload / etc. to operate on files in that library.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        site_id: { type: 'string', description: 'SharePoint site ID (from sharepoint_list_sites)' },
      },
      required: ['site_id'],
    },
    concurrency: 'safe',
    maxResultTokens: 2000,
  },
  {
    name: 'online_meeting_get',
    description: 'Get the full details of a Teams online meeting (including the join URL). Use online_meeting_create first or pass an existing meeting_id.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        meeting_id: { type: 'string', description: 'Online meeting ID (from online_meeting_create or a stored reference)' },
      },
      required: ['meeting_id'],
    },
    concurrency: 'safe',
    maxResultTokens: 1500,
  },
  {
    name: 'teams_list_teams',
    description: 'List all Microsoft Teams you are a member of. Requires Entra ID. Use teams_list_channels after to see channels inside a team.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {},
      required: [],
    },
    concurrency: 'safe',
    maxResultTokens: 2000,
  },
  {
    name: 'teams_list_channels',
    description: 'List all channels in a Microsoft Team. Requires Entra ID. Use teams_read_channel_messages or teams_send_channel_message with the channel ID.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        team_id: { type: 'string', description: 'Team ID (from teams_list_teams results)' },
      },
      required: ['team_id'],
    },
    concurrency: 'safe',
    maxResultTokens: 2000,
  },
  {
    name: 'teams_read_channel_messages',
    description: 'Read recent messages from a Microsoft Teams channel, each with the replies under it (a post with very many replies may not show them all). Requires Entra ID and channel membership.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        team_id: { type: 'string', description: 'Team ID (from teams_list_teams)' },
        channel_id: { type: 'string', description: 'Channel ID (from teams_list_channels)' },
        max_results: { type: 'number', description: 'How many posts to show, replies not counted (default: 10)' },
      },
      required: ['team_id', 'channel_id'],
    },
    concurrency: 'safe',
    maxResultTokens: 3000,
  },
  // ── Microsoft To Do (Tasks) ──
  {
    name: 'tasks_list_lists',
    description: 'List all of the user\'s Microsoft To Do task lists. Returns each list\'s ID, display name, and whether it\'s the default list. Most users have a single default list (often called "Tasks") plus any extra lists they created (e.g., "Groceries", "Work").',
    effects: [],
    input_schema: { type: 'object', properties: {}, required: [] },
    concurrency: 'safe',
    maxResultTokens: 1500,
  },
  {
    name: 'tasks_list',
    description: 'List tasks in a Microsoft To Do list. Defaults to the user\'s primary "Tasks" list; pass list_id to target a specific list (get IDs from tasks_list_lists). Filter by status to focus the result (e.g., status="notStarted" to see open tasks only).',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        list_id: { type: 'string', description: 'Task list ID (from tasks_list_lists). Omit to use the default list.' },
        status: { type: 'string', enum: ['notStarted', 'inProgress', 'completed', 'waitingOnOthers', 'deferred'], description: 'Optional status filter. Omit to show all tasks regardless of status.' },
        max_results: { type: 'number', description: 'Maximum tasks to return (default: 25, max: 100).' },
      },
      required: [],
    },
    concurrency: 'safe',
    maxResultTokens: 3000,
  },
  // ── Teams / Online Meetings discovery ──
  {
    name: 'teams_list_chats',
    description: 'List the user\'s Teams chats (1:1 and group). Returns each chat\'s display name (or member list), chat ID, and chat type. Use this to discover chats BEFORE teams_send_message - cleaner than calling teams_read_messages without a chat_id (which works as a workaround but reads weird).',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        max_results: { type: 'number', description: 'Maximum chats to return (default: 25, max: 50).' },
      },
      required: [],
    },
    concurrency: 'safe',
    maxResultTokens: 2000,
  },
  {
    name: 'online_meeting_list',
    description: 'List upcoming online meetings on the user\'s calendar (next 7 days by default) with their join links. The IDs are calendar event IDs (for calendar_update_ms), not the meeting IDs online_meeting_get takes.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        days_ahead: { type: 'number', description: 'How far ahead to search in days (default: 7).' },
      },
      required: [],
    },
    concurrency: 'safe',
    maxResultTokens: 2000,
  },
  // ── OneDrive version history ──
  {
    name: 'onedrive_versions_list',
    description: 'List the version history of a OneDrive file. OneDrive auto-versions on every edit and keeps versions indefinitely (subject to admin policy). Returns each version\'s ID, modified time, size, and who modified it.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        file_id: { type: 'string', description: 'OneDrive item (file) ID.' },
      },
      required: ['file_id'],
    },
    concurrency: 'safe',
    maxResultTokens: 2000,
  },
  // ── Calendar free/busy ──
  {
    name: 'calendar_freebusy_ms',
    description: 'Check free/busy availability for one or more people across Microsoft Calendars over a time window. Returns busy time blocks per attendee so you can pick a slot when everyone is free. Use this BEFORE proposing a meeting time - much cheaper than calendar_create_ms + retry on conflicts.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        attendees: { type: 'array', items: { type: 'string' }, description: 'Email addresses to check (include the user themselves if you want their schedule too).' },
        start: { type: 'string', description: "Window start datetime (ISO 8601, e.g., '2026-05-30T08:00:00')." },
        end: { type: 'string', description: 'Window end datetime (ISO 8601).' },
        interval_minutes: { type: 'number', description: 'Granularity of the availability view in minutes (default: 30).' },
      },
      required: ['attendees', 'start', 'end'],
    },
    concurrency: 'safe',
    maxResultTokens: 3000,
  },
  // ── Outlook mail folders ──
  {
    name: 'outlook_list_folders',
    description: 'List the user\'s top-level Outlook mail folders (Inbox, Sent Items, Drafts, plus any custom folders the user created there). Returns each folder\'s display name, ID, total message count, and unread count. Use this before outlook_move_to_folder so you target an actual folder.',
    effects: [],
    input_schema: { type: 'object', properties: {}, required: [] },
    concurrency: 'safe',
    maxResultTokens: 1500,
  },
  // ── Microsoft Contacts (People in the user's address book) ──
  {
    name: 'contacts_search',
    description: 'Search the user\'s Microsoft contacts (Outlook address book) by name, email, company, job title, or notes. Returns each match\'s display name, primary email, primary phone, company, and contact ID.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: "Search string (matches name, email, company, job title, notes). E.g., a first name, 'example.com', 'CFO'." },
        max_results: { type: 'number', description: 'Maximum results to return (default: 20, max: 100).' },
      },
      required: ['query'],
    },
    concurrency: 'safe',
    maxResultTokens: 2500,
  },
  {
    name: 'contacts_list',
    description: 'List the user\'s Microsoft contacts, newest-first. Useful when you don\'t have a specific search term. For lookup by name/email/company, prefer contacts_search.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        max_results: { type: 'number', description: 'Maximum contacts to return (default: 25, max: 100).' },
      },
      required: [],
    },
    concurrency: 'safe',
    maxResultTokens: 3000,
  },
  {
    name: 'contacts_get',
    description: 'Get the full record for a single Microsoft contact by ID. Returns all fields the user has set: every email, every phone, addresses, birthday, notes, categories.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        contact_id: { type: 'string', description: 'Contact ID (from contacts_search or contacts_list).' },
      },
      required: ['contact_id'],
    },
    concurrency: 'safe',
    maxResultTokens: 2000,
  },
  // ── Microsoft OneNote (notebooks > sections > pages) ──
  {
    name: 'onenote_list_notebooks',
    description: 'List all of the user\'s OneNote notebooks. Returns each notebook\'s display name, ID, and whether it is the default notebook. OneNote organizes content as notebooks > sections > pages; start here to discover what notebooks exist, then onenote_list_sections to drill in.',
    effects: [],
    input_schema: { type: 'object', properties: {}, required: [] },
    concurrency: 'safe',
    maxResultTokens: 1500,
  },
  {
    name: 'onenote_list_sections',
    description: 'List sections in a OneNote notebook. Pass notebook_id (from onenote_list_notebooks). Returns each section\'s display name and ID. Sections contain pages.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        notebook_id: { type: 'string', description: 'Notebook ID (from onenote_list_notebooks).' },
      },
      required: ['notebook_id'],
    },
    concurrency: 'safe',
    maxResultTokens: 2000,
  },
  {
    name: 'onenote_list_pages',
    description: 'List pages in a OneNote section. Pass section_id (from onenote_list_sections). Returns each page\'s title, ID, and last-modified timestamp, newest-first. Use onenote_read_page to fetch full content.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        section_id: { type: 'string', description: 'Section ID (from onenote_list_sections).' },
        max_results: { type: 'number', description: 'Maximum pages to return (default: 25, max: 100).' },
      },
      required: ['section_id'],
    },
    concurrency: 'safe',
    maxResultTokens: 2500,
  },
  {
    name: 'onenote_read_page',
    description: 'Read the full HTML content of a OneNote page by ID. OneNote stores pages as HTML; the response is plain HTML with text content visible inside tags. For long pages, the result may be paginated by character offset.',
    effects: [],
    input_schema: {
      type: 'object',
      properties: {
        page_id: { type: 'string', description: 'Page ID (from onenote_list_pages).' },
        offset: { type: 'number', description: 'Character offset for pagination (default: 0).' },
        limit: { type: 'number', description: 'Max characters to return (default: 16000).' },
      },
      required: ['page_id'],
    },
    concurrency: 'safe',
    maxResultTokens: 4000,
  },
];

// User-slot variants: every read tool gets a `user_*` counterpart wired to the User slot, always emitted so
// static importers (agent/tools/definitions.ts, surface.ts, index.ts) see the full surface at startup.
// Every read case threads the resolved `slot` into msGraphRead, so the variant reads the user's account
// and is gated by isMsToolEnabledByService (User slot connected AND service enabled). The base list is
// snapshotted so variants are not iterated.
const microsoftReadBaseTools = [...microsoftReadToolDefinitions];
for (const baseDef of microsoftReadBaseTools) {
  const canonical = baseDef.name;
  microsoftReadToolDefinitions.push({
    ...baseDef,
    name: `user_${canonical}`,
    description: `[USER'S Microsoft account variant of \`${canonical}\`] ${baseDef.description}\n\nThis variant reads from the user's connected Microsoft account (configured in Settings → Channels → User's Microsoft Accounts). The agent's own account is read by the unprefixed \`${canonical}\` tool. If the user has not connected a User account, this tool returns a friendly error pointing them at Settings.`,
  });
}

// Register concurrency and maxResultTokens with the v2 partitioner / cap registry; agent/tools/index.ts
// imports this module statically, so registration happens at app startup.
import { registerConcurrency, registerMaxResultTokens } from '../agent/v2/classifiers/concurrency.js';
import { outsideSpan } from '../tools/external-content.js';
import { compactCountNote } from '../agent/tool-helpers.js';
import { MORE_MAY_MATCH } from '../agent/tool-outcome.js';
for (const def of microsoftReadToolDefinitions) {
  if (def.concurrency) registerConcurrency(def.name, def.concurrency);
  if (def.maxResultTokens) registerMaxResultTokens(def.name, def.maxResultTokens);
}

// Every Microsoft read tool can target a specific connected account of its kind via an `account` param
// (the account's email).
for (const def of microsoftReadToolDefinitions) {
  const schema = def.input_schema as { properties?: Record<string, unknown> };
  if (schema.properties && !schema.properties.account) {
    schema.properties.account = {
      type: 'string',
      description: "Which connected account to act on, by its email address. Omit to use the only connected account of this type; required when more than one is connected.",
    };
  }
}

// ── Tool Execution ──


// Shared per-account fetch helpers (mirror google/tools-read.ts): the narrow `calendar_agenda_ms` and
// `outlook_search` cases and the merged tools/unified-read.ts executors both call these, one fetch path and
// two renderers. The import direction is one-way (unified-read imports from here).

/** Normalized calendar event, provider-agnostic once times are parsed to Dates. */
export interface MsAgendaFetchItem {
  title: string;
  start: Date | null;
  end: Date | null;
  rawStart: string;
  rawEnd: string;
  allDay: boolean;
  location?: string;
  notes?: string;
  id: string;
  /** Set when the event is not on the account's default calendar. */
  calendarId?: string;
}

/** Normalized email row (metadata only) for search rendering. */
export interface MsMailFetchItem {
  id: string; conversationId?: string;
  from: string;
  to: string;
  subject: string;
  dateDisplay: string;
  dateSortMs: number;
  snippet: string;
  /** Raw Graph isRead flag. */
  read: boolean | undefined;
}

type MsAgendaRaw = { id: string; subject: string; start: { dateTime: string; timeZone?: string }; end: { dateTime: string; timeZone?: string }; location?: { displayName?: string }; bodyPreview?: string; isAllDay?: boolean };

/** Graph returns start and end as ISO with no offset, each with the zone that reads it (UTC when absent). */
async function agendaItem(e: MsAgendaRaw, calendarId: string | undefined): Promise<MsAgendaFetchItem> {
  const { parseFlexibleTime } = await import('../services/format-time.js');
  return {
    title: e.subject,
    start: parseFlexibleTime(e.start.dateTime, e.start.timeZone || 'UTC'),
    end: parseFlexibleTime(e.end.dateTime, e.end.timeZone || 'UTC'),
    rawStart: e.start.dateTime,
    rawEnd: e.end.dateTime,
    allDay: e.isAllDay === true,
    location: e.location?.displayName,
    notes: e.bodyPreview,
    id: e.id,
    calendarId,
  };
}

type MsPerson = { emailAddress?: { name?: string; address?: string } };
type MsEventDetail = MsAgendaRaw & {
  organizer?: MsPerson;
  attendees?: Array<MsPerson & { type?: string; status?: { response?: string } }>;
  seriesMasterId?: string | null;
};
interface MsRecurrence {
  pattern: { type: string; interval: number; daysOfWeek?: string[]; dayOfMonth?: number; month?: number; index?: string };
  range: { type: string; startDate: string; endDate?: string; numberOfOccurrences?: number };
}

const person = (p: MsPerson) => `${p.emailAddress?.name ?? ''} <${p.emailAddress?.address ?? ''}>`.trim();

/** Graph's repeat pattern and range in a line. */
function repeatLine({ pattern: p, range: r }: MsRecurrence): string {
  const unit = p.type.endsWith('Monthly') ? 'month' : p.type.endsWith('Yearly') ? 'year' : p.type === 'weekly' ? 'week' : 'day';
  const relative = p.type.startsWith('relative');
  const on = [
    relative ? p.index : undefined,
    p.type === 'weekly' || relative ? p.daysOfWeek?.join(', ') : undefined,
    p.type.startsWith('absolute') ? `day ${p.dayOfMonth}` : undefined,
    unit === 'year' ? `of month ${p.month}` : undefined,
  ].filter(Boolean).join(' ');
  const until = r.type === 'endDate' ? ` until ${r.endDate}` : r.type === 'numbered' ? `, ${r.numberOfOccurrences} times` : ', no end date';
  return `Repeats every ${p.interval > 1 ? `${p.interval} ${unit}s` : unit}${on ? ` on ${on}` : ''}, from ${r.startDate}${until}`;
}

/** Fetch + normalize one account's events for a window. `accountId` is the row id (slot). With no `calendarId`
 *  every calendar the account lists is read. */
export async function fetchAgendaItemsForAccountMs(
  accountId: string,
  window: { startISO: string; endISO: string; anchored: boolean },
  agentId: string,
  agentName: string,
  opts?: { calendarId?: string; days?: number; query?: string },
): Promise<{ ok: true; items: MsAgendaFetchItem[]; calendars: string[]; unread: Array<{ name: string; error: string }> } | { ok: false; error: string }> {
  let calendars: Array<{ id?: string; name: string }>;
  if (opts?.calendarId) {
    calendars = [{ id: opts.calendarId, name: opts.calendarId }];
  } else {
    const list = await readAllPages<{ id: string; name: string; isDefaultCalendar?: boolean }>(
      'me/calendars?$select=id,name,isDefaultCalendar', agentId, agentName, 'calendar_list_ms', {}, accountId,
    );
    if (!list.ok) return list;
    calendars = list.value.map(c => ({ id: c.isDefaultCalendar ? undefined : c.id, name: c.name }));
  }
  const tool = opts?.query ? 'calendar_search_ms' : 'calendar_agenda_ms';
  const narrowed = opts?.query ? `$filter=contains(subject,'${odataQuoted(opts.query)}')` : '$orderby=start/dateTime';
  return readEachCalendar<MsAgendaFetchItem>(calendars.map(({ id: calendarId, name }) => ({
    name,
    read: async () => {
      const result = await readAllPages<MsAgendaRaw>(
        `${calendarPrefix(calendarId)}calendarView?startDateTime=${window.startISO}&endDateTime=${window.endISO}&$top=100&${narrowed}&$select=id,subject,start,end,location,bodyPreview,isAllDay`,
        agentId, agentName, tool, { query: opts?.query, days: opts?.days, calendarId, anchored: window.anchored }, accountId,
      );
      if (!result.ok) return { ok: false, error: result.error };
      return { ok: true, items: await Promise.all(result.value.map(e => agendaItem(e, calendarId))) };
    },
  })));
}

/**
 * Map Graph's "Syntax error:" KQL/$search parser class (e.g. character '-' is
 * not valid at position N) to a corrective tool-error that names the accepted
 * syntax, so a floor-model retry converges in one step instead of re-sending
 * the same malformed phrase. Returns null for any other error class. The
 * returned sentence has no leading "Error:" because callers wrap it.
 */
function graphSearchSyntaxHelp(rawError: string | undefined): string | null {
  if (!rawError || !/syntax error/i.test(rawError)) return null;
  return 'that search text confused the Microsoft search parser (KQL). Retry with a plain keyword (invoice), a field filter (from:someone@example.com, subject:invoice), or a full quoted phrase for an exact multi-word match (subject:"Weekly Brief"). Avoid stray punctuation such as - or : outside a field filter.';
}

/** Search one account's Outlook mail, or only the mail it sent. */
export async function searchMailForAccountMs(
  accountId: string,
  query: string,
  maxResults: number,
  agentId: string,
  agentName: string,
  sentOnly = false,
): Promise<{ ok: true; items: MsMailFetchItem[] } | { ok: false; error: string }> {
  const result = await msGraphRead(
    `me/${sentOnly ? 'mailFolders/sentitems/' : ''}messages?$search="${encodeURIComponent(escapeGraphSearch(query))}"&$top=${maxResults}&$select=id,conversationId,from,subject,receivedDateTime,bodyPreview,isRead`,
    agentId, agentName, 'outlook_search', { query, maxResults }, accountId,
  );
  if (!result.ok) return { ok: false, error: graphSearchSyntaxHelp(result.error) ?? result.error ?? 'unknown error' };

  const data = result.data as { value?: Array<{ id: string; conversationId?: string; from: { emailAddress: { name: string; address: string } }; subject: string; receivedDateTime: string; bodyPreview: string; isRead: boolean }> };
  const { formatTimeForAgent } = await import('../services/format-time.js');
  const items: MsMailFetchItem[] = (data?.value ?? []).map(m => {
    const fromName = m.from?.emailAddress?.name ?? '';
    const fromAddr = m.from?.emailAddress?.address ?? '';
    return {
      id: m.id, conversationId: m.conversationId,
      from: `${fromName} <${fromAddr}>`,
      to: '',
      subject: m.subject,
      dateDisplay: formatTimeForAgent(m.receivedDateTime),
      dateSortMs: new Date(m.receivedDateTime).getTime() || 0,
      snippet: m.bodyPreview,
      read: m.isRead,
    };
  });
  return { ok: true, items };
}

// The narrow read cases below append the actual other-surface data (otherCalendarsAgendaSection and
// otherMailboxesCountSection, tools/unified-read.ts), so a narrow result never reads as the whole picture.

export async function executeMicrosoftReadTool(
  name: string,
  args: Record<string, unknown>,
  agentId: string,
  agentName: string,
): Promise<string> {
  // The user_ prefix selects the KIND; the `account` param selects which of
  // that kind's connected accounts. `slot` carries the resolved account id,
  // threaded into msGraphRead/Write.
  let kind: import('./auth.js').AccountSlot = 'agent';
  let canonicalName = name;
  if (name.startsWith('user_')) {
    kind = 'user';
    canonicalName = name.slice('user_'.length);
  }


  // READ resolver: a narrow read on a multi-account slot defaults to the primary connected account (the
  // write side keeps the ask-which-account error). With >1 connected account `labelAccount` is set so the
  // result names the account it read, and the "also checked" block surfaces the other accounts.
  const { resolveMicrosoftAccountForRead } = await import('./accounts.js');
  const resolved = resolveMicrosoftAccountForRead(kind, args.account as string | undefined);
  if ('error' in resolved) return `Error: ${resolved.error}`;
  const slot = resolved.account.id;
  const acctLabel = resolved.labelAccount ? (resolved.account.email ?? slot) : null;
  // A next-call line names this caller's own variant and account, so following it reaches the same item.
  const v = kind === 'user' ? 'user_' : '';
  const account = args.account ? { account: args.account as string } : {};
  const accountArg = args.account ? `, account="${args.account}"` : '';

  switch (canonicalName) {
    case 'outlook_search': {
      const query = args.query as string;
      const maxResults = (args.max_results as number) ?? 10;
      const verbose = args.verbose as boolean | undefined;

      const fetched = await searchMailForAccountMs(slot, query, maxResults, agentId, agentName);
      if (!fetched.ok) return `Error searching Outlook: ${fetched.error}`;

      // The SAME query run against every OTHER connected mailbox, counts only, so a single-mailbox
      // search never reads as the whole picture.
      const { otherMailboxesCountSection } = await import('../tools/unified-read.js');
      const others = await otherMailboxesCountSection({ provider: 'microsoft', accountId: slot }, query, 0, agentId, agentName);

      const inAcct = acctLabel ? ` in ${acctLabel}` : '';
      if (fetched.items.length === 0) return `No emails found matching that query${inAcct}.` + others;

      const emails = fetched.items.map(m => {
        // Tag UNREAD mail (outlook_inbox and the merged email_search use the same sense).
        const unread = m.read ? '' : ' [UNREAD]';
        if (verbose) return `${unread.trim()}ID: ${m.id}\nFrom: ${m.from}\nSubject: ${m.subject}\nDate: ${m.dateDisplay}\nPreview: ${m.snippet}${conversationLine(m.conversationId)}`;
        // Compact: one line per email, drops the preview body, keeps date+sender+subject+unread.
        return `-${unread} ${m.dateDisplay} | ${m.from}: ${m.subject}\n  ID: ${m.id}${conversationLine(m.conversationId, '\n  ')}`;
      });

      const cut = fetched.items.length >= maxResults ? `${MORE_MAY_MATCH}: this list was cut at max_results=${maxResults}; narrow the query or raise max_results.\n` : '';
      const header = `${cut}${fetched.items.length} email(s) listed${inAcct}:\n\n${emails.map((item) => outsideSpan(item)).join(verbose ? '\n\n---\n\n' : '\n')}`;
      if (verbose) return header + others;
      return `${header}\n\n${compactCountNote(emails.length)}. For full body of one: ${v}outlook_read(message_id=<id>${accountArg}). For previews on every result: re-call ${name} with verbose=true.${others}`;
    }

    case 'outlook_read': {
      const messageId = encodeURIComponent(args.message_id as string);
      const result = await msGraphRead(
        `me/messages/${messageId}?$select=id,conversationId,from,toRecipients,ccRecipients,subject,receivedDateTime,body,hasAttachments`,
        agentId, agentName, 'outlook_read', { messageId: args.message_id }, slot,
      );
      if (!result.ok) return `Error reading email: ${result.error}`;

      const m = result.data as {
        id: string; conversationId?: string;
        from: { emailAddress: { name: string; address: string } };
        toRecipients: Array<{ emailAddress: { name: string; address: string } }>;
        ccRecipients?: Array<{ emailAddress: { name: string; address: string } }>;
        subject: string;
        receivedDateTime: string;
        body: { contentType: string; content: string };
        hasAttachments: boolean;
      };

      const to = m.toRecipients?.map(r => `${r.emailAddress.name} <${r.emailAddress.address}>`).join(', ') ?? '';
      const cc = m.ccRecipients?.map(r => `${r.emailAddress.name} <${r.emailAddress.address}>`).join(', ') ?? '';
      // Strip HTML tags for readability
      let body = m.body?.content ?? '';
      if (m.body?.contentType === 'html') {
        body = stripHtmlTags(body, { keepLinks: true });
      }

      // Paginated body: headers are always included; the body slices to ~12K chars by default
      // (offset/limit).
      const pagedBody = applyTextPagination(
        body,
        name,
        { offset: args.offset as number | undefined, limit: args.limit as number | undefined },
        { message_id: args.message_id, ...account },
        12_000,
      );

      const { formatTimeForAgent: fmtTime1 } = await import('../services/format-time.js');
      // The headers and the body are the sender's; the paging trailer and the thread line are the
      // platform's.
      let output = `${outsideSpan(`From: ${m.from?.emailAddress?.name} <${m.from?.emailAddress?.address}>\nTo: ${to}${cc ? `\nCc: ${cc}` : ''}\nSubject: ${m.subject}\nDate: ${fmtTime1(m.receivedDateTime)}`)}\n\n${pagedBody}${conversationLine(m.conversationId, '\n\n')}`;
      if (m.hasAttachments) output += '\n\nAttachments: yes';
      return output;
    }

    case 'outlook_inbox': {
      const maxResults = (args.max_results as number) ?? 10;
      const unreadOnly = args.unread_only === true;
      // Graph requires every $orderby property to appear in $filter first (HTTP 400
      // InefficientFilter otherwise); the date test is simply "any date".
      const filter = unreadOnly ? "&$filter=receivedDateTime ge 1900-01-01T00:00:00Z and isRead eq false" : '';
      const folderId = args.folder_id as string | undefined;
      const result = await msGraphRead(
        `me/mailFolders/${folderId ? encodeURIComponent(folderId) : 'inbox'}/messages?$top=${maxResults}${filter}&$orderby=receivedDateTime desc&$select=id,conversationId,from,subject,receivedDateTime,bodyPreview,isRead`,
        agentId, agentName, 'outlook_inbox', { maxResults, unreadOnly, folderId }, slot,
      );
      const place = folderId ? 'folder' : 'inbox';
      if (!result.ok) return `Error fetching ${place}: ${result.error}`;

      const data = result.data as { value?: Array<{ id: string; conversationId?: string; from: { emailAddress: { name: string; address: string } }; subject: string; receivedDateTime: string; bodyPreview: string; isRead: boolean }> };
      if (!data?.value || data.value.length === 0) return unreadOnly ? `No unread messages in ${place}.` : `The ${place} is empty.`;

      const { formatTimeForAgent: fmtTime2 } = await import('../services/format-time.js');
      const emails = data.value.map(m => {
        const unread = m.isRead ? '' : ' [UNREAD]';
        return `${unread}ID: ${m.id} | From: ${m.from?.emailAddress?.name} <${m.from?.emailAddress?.address}> | Subject: ${m.subject} | Date: ${fmtTime2(m.receivedDateTime)}${conversationLine(m.conversationId, ' | ')}`;
      });

      return `${folderId ? 'Folder' : 'Inbox'}${acctLabel ? ` for ${acctLabel}` : ''} (${data.value.length} listed):\n\n${emails.map((item) => outsideSpan(item)).join('\n')}`;
    }

    case 'calendar_search_ms':
    case 'calendar_agenda_ms': {
      const searching = canonicalName === 'calendar_search_ms';
      const query = searching ? String(args.query ?? '') : undefined;
      const days = ((searching ? args.days_ahead : args.days) as number) ?? (searching ? 30 : 1);
      const calendarId = args.calendar_id as string | undefined;
      const startDate = args.start_date as string | undefined;
      const requestedTz = (args.timezone as string | undefined);
      const { computeCalendarWindow } = await import('../services/calendar-window.js');
      const window = computeCalendarWindow({ days, timezone: requestedTz, start_date: startDate });

      const fetched = await fetchAgendaItemsForAccountMs(slot, window, agentId, agentName, { calendarId, days, query });
      if (!fetched.ok) return `Error ${searching ? 'searching' : 'fetching'} calendar: ${fetched.error}`;

      // An agenda also fetches the SAME window from every OTHER connected calendar surface, compact and labeled,
      // so a single-calendar agenda never reads as the whole day.
      let others = '';
      if (!searching) {
        const tz = requestedTz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
        const { otherCalendarsAgendaSection } = await import('../tools/unified-read.js');
        others = await otherCalendarsAgendaSection({ provider: 'microsoft', accountId: slot }, window, tz, days, agentId, agentName);
      }

      const { events, unread } = eventReport(fetched, requestedTz);
      const match = searching ? ` matching "${query}"` : '';
      if (fetched.items.length === 0) return `No events${match} in the next ${days} day(s)${acctLabel ? ` for ${acctLabel}` : ''}${unread ? ' on the calendars that could be read' : ''}.` + unread + others;
      const header = searching
        ? `Found ${fetched.items.length} event(s)${match}${acctLabel ? ` in ${acctLabel}` : ''}:`
        : acctLabel ? `Calendar agenda for ${acctLabel} (next ${days} day(s)):` : `Calendar agenda (next ${days} day(s)):`;
      return `${header}\n\n${events}` + unread + others;
    }

    case 'calendar_read_ms': {
      const calendarId = args.calendar_id as string | undefined;
      const event = (id: string, select: string) => msGraphRead(
        `${calendarPrefix(calendarId)}events/${encodeURIComponent(id)}?$select=${select}`,
        agentId, agentName, 'calendar_read_ms', { eventId: id, calendarId }, slot,
      );
      const result = await event(args.event_id as string, 'id,subject,start,end,location,isAllDay,organizer,attendees,recurrence,seriesMasterId');
      if (!result.ok) return `Error reading event: ${result.error}`;
      const e = result.data as MsEventDetail & { recurrence?: MsRecurrence | null };

      // One date of a repeating event carries no pattern; its series does.
      let repeats = e.recurrence ? repeatLine(e.recurrence) : '';
      if (e.seriesMasterId) {
        const series = await event(e.seriesMasterId, 'recurrence');
        const rule = series.ok ? (series.data as { recurrence?: MsRecurrence | null }).recurrence : null;
        repeats = `${rule ? repeatLine(rule) : `Repeats (the pattern could not be read${series.ok ? '' : `: ${series.error}`})`}\nSeries ID: ${e.seriesMasterId}`;
      }

      const guests = (e.attendees ?? []).map(a =>
        `- ${person(a)}: ${a.status?.response ?? 'none'}${a.type && a.type !== 'required' ? ` (${a.type})` : ''}`);
      const details = [
        e.organizer ? `Organiser: ${person(e.organizer)}` : '',
        guests.length ? `Invited (${guests.length}):\n${guests.join('\n')}` : 'Nobody else is invited.',
        repeats,
      ].filter(Boolean).join('\n');
      const { events } = eventReport({ items: [await agendaItem(e, calendarId)], unread: [] }, undefined);
      return `${events}\n\n${outsideSpan(details)}`;
    }

    case 'calendar_list_ms': {
      const result = await readAllPages<{ id: string; name: string; owner?: { name?: string; address?: string }; canEdit?: boolean; canShare?: boolean; canViewPrivateItems?: boolean; isDefaultCalendar?: boolean }>(
        'me/calendars?$select=id,name,owner,canEdit,canShare,canViewPrivateItems,isDefaultCalendar,color',
        agentId, agentName, 'calendar_list_ms', {}, slot, LIST_READ_LIMIT,
      );
      if (!result.ok) return `Error listing calendars: ${result.error}`;
      const data = { value: result.value };
      if (data.value.length === 0) return 'No calendars accessible.';
      const lines = data.value.map(c => {
        const perms: string[] = [];
        if (c.isDefaultCalendar) perms.push('default');
        if (c.canEdit) perms.push('canEdit');
        if (c.canShare) perms.push('canShare');
        if (c.canViewPrivateItems) perms.push('canViewPrivateItems');
        const ownerStr = c.owner?.name || c.owner?.address ? ` (owner: ${c.owner.name ?? c.owner.address})` : '';
        return `- ${c.name}${ownerStr} [${perms.join(', ') || 'read-only'}]\n  ID: ${c.id}`;
      });
      return `${data.value.length} calendar(s)${acctLabel ? ` on ${acctLabel}` : ''}:\n\n${lines.map((item) => outsideSpan(item)).join('\n')}`;
    }

    case 'calendar_share_invites_ms': {
      const max = (args.max as number) ?? 20;
      // A sharing invitation is a message of class IPM.Sharing; Graph exposes the class only as MAPI property 0x001A.
      const sharing = "singleValueExtendedProperties/Any(ep: ep/id eq 'String 0x001A' and startswith(ep/value, 'IPM.Sharing'))";
      const result = await msGraphRead(
        `me/messages?$top=${max}&$filter=${encodeURIComponent(sharing)}&$select=id,subject,from,receivedDateTime,bodyPreview`,
        agentId, agentName, 'calendar_share_invites_ms', { max }, slot,
      );
      if (!result.ok) return `Error listing share invites: ${result.error}`;
      const data = result.data as { value?: Array<{ id: string; subject: string; from?: { emailAddress?: { name?: string; address?: string } }; receivedDateTime: string; bodyPreview?: string }> };
      if (!data?.value || data.value.length === 0) return 'No pending calendar share invitations in inbox.';
      const { formatTimeForAgent: fmtTime3 } = await import('../services/format-time.js');
      const lines = data.value.map(m => {
        const sender = m.from?.emailAddress?.name ?? m.from?.emailAddress?.address ?? 'unknown';
        return `- ${m.subject}\n  From: ${sender} (${m.from?.emailAddress?.address ?? '?'})\n  Received: ${fmtTime3(m.receivedDateTime)}\n  Message ID: ${m.id}${m.bodyPreview ? `\n  Preview: ${m.bodyPreview.slice(0, 200)}` : ''}`;
      });
      return `${data.value.length} pending calendar share invitation(s) listed:\n\n${outsideSpan(lines.join('\n\n'))}\n\nAccept one with ${v}calendar_accept_share_ms(message_id="<id from above>"${accountArg}).`;
    }

    case 'onedrive_list': {
      const folderId = args.folder_id as string | undefined;
      const maxResults = (args.max_results as number) ?? 20;
      const verbose = args.verbose as boolean | undefined;
      const driveId = args.drive_id as string | undefined;
      const prefix = drivePrefix(driveId);
      const endpoint = folderId
        ? `${prefix}items/${encodeURIComponent(folderId)}/children?$top=${maxResults}&$select=id,name,size,lastModifiedDateTime,file,folder,webUrl`
        : `${prefix}root/children?$top=${maxResults}&$select=id,name,size,lastModifiedDateTime,file,folder,webUrl`;

      const result = await msGraphRead(endpoint, agentId, agentName, 'onedrive_list', { folderId, maxResults, driveId }, slot);
      if (!result.ok) return `Error listing OneDrive: ${result.error}`;

      const data = result.data as { value?: Array<{ id: string; name: string; size?: number; lastModifiedDateTime: string; file?: { mimeType: string }; folder?: { childCount: number }; webUrl?: string }> };
      if (!data?.value || data.value.length === 0) return `No files found${acctLabel ? ` in ${acctLabel}` : ''}.`;

      const { formatTimeForAgent: fmtTime4 } = await import('../services/format-time.js');
      const files = data.value.map(f => {
        const size = f.size ? ` (${Math.round(f.size / 1024)}KB)` : '';
        if (verbose) {
          const type = f.folder ? `Folder (${f.folder.childCount} items)` : (f.file?.mimeType ?? 'File');
          let line = `- ${f.name}${size}\n  ID: ${f.id}\n  Type: ${type}\n  Modified: ${fmtTime4(f.lastModifiedDateTime)}`;
          if (f.webUrl) line += `\n  URL: ${f.webUrl}`;
          return line;
        }
        // Compact: one line per item. Date-only is fine here, there is no time-of-day ambiguity to misread.
        const shortType = f.folder ? `folder (${f.folder.childCount})`
          : (f.file?.mimeType?.includes('word') ? 'doc'
          : f.file?.mimeType?.includes('sheet') ? 'sheet'
          : f.file?.mimeType?.includes('presentation') ? 'slides'
          : f.file?.mimeType?.includes('pdf') ? 'pdf'
          : f.file?.mimeType?.startsWith('image/') ? 'image'
          : 'file');
        return `- ${f.name}${size} [${shortType}] (${f.id}), ${f.lastModifiedDateTime.slice(0, 10)}`;
      });

      const header = `${data.value.length} item(s) listed${acctLabel ? ` in ${acctLabel}` : ''}:\n\n${files.map((item) => outsideSpan(item)).join(verbose ? '\n\n' : '\n')}`;
      if (verbose) return header;
      return `${header}\n\n${compactCountNote(files.length)}. For file content: ${v}onedrive_read(file_id=<id>${driveId ? `, drive_id="${driveId}"` : ''}${accountArg}). For full mime types + URLs on every result: re-call ${name} with verbose=true.`;
    }

    case 'onedrive_read': {
      const fileId = encodeURIComponent(args.file_id as string);
      const driveId = args.drive_id as string | undefined;
      const prefix = drivePrefix(driveId);
      // First get metadata
      const meta = await msGraphRead(
        `${prefix}items/${fileId}?$select=id,name,size,file,webUrl`,
        agentId, agentName, 'onedrive_read', { fileId: args.file_id, driveId }, slot,
      );
      if (!meta.ok) return `Error reading file: ${meta.error}`;

      const metaData = meta.data as { id: string; name: string; size?: number; file?: { mimeType: string }; webUrl?: string };

      // For text-based files, download content. A failed download is REPORTED, not
      // swallowed: this file is text, so answering "(Binary file …)" here would hand
      // the agent a wrong reason for a 403/timeout/dead-token, and send it reaching
      // for a download tool that does not apply. The metadata fall-through below
      // stays for genuinely binary files only.
      const mimeType = metaData?.file?.mimeType ?? '';
      if (isTextMime(mimeType)) {
        try {
          const token = await (await import('./auth.js')).getValidAccessTokenForAccount(slot);
          if (!token) return `Error reading ${outsideSpan(metaData.name)}: not authenticated with Microsoft.`;
          const got = await downloadDriveFile(agentId, token, prefix, args.file_id as string, metaData.size);
          if (!got.ok) {
            return `Error reading ${outsideSpan(metaData.name)}: OneDrive answered HTTP ${got.status}.${got.detail ? ` ${outsideSpan(got.detail)}` : ''}`;
          }
          const text = got.bytes.toString();
          const paged = applyTextPagination(
            text,
            name,
            { offset: args.offset as number | undefined, limit: args.limit as number | undefined },
            { file_id: args.file_id, ...(driveId ? { drive_id: driveId } : {}), ...account },
            16_000,
          );
          return `File: ${outsideSpan(metaData.name)}\n\n${paged}`;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return `Error reading ${outsideSpan(metaData.name)}: ${msg}.`;
        }
      }

      return `File: ${outsideSpan(metaData.name)}\nSize: ${metaData.size ? Math.round(metaData.size / 1024) + 'KB' : 'unknown'}\nType: ${mimeType || 'unknown'}${metaData.webUrl ? `\nURL: ${metaData.webUrl}` : ''}\n\n(Binary file: this read tool reads text files only and cannot read the content of this one; save it on this Mac with ${v}onedrive_download(file_id="${args.file_id}"${driveId ? `, drive_id="${driveId}"` : ''}${accountArg}) and read the copy)`;
    }

    case 'teams_read_messages': {
      const chatId = args.chat_id as string | undefined;
      // Graph answers 400 above $top=50 on message reads, so a bigger ask is read page by page (the nextLink loop) until the requested count is in hand. A non-number falls back to the default 10.
      const rawTop = args.max_results;
      const maxResults = Math.max(Math.floor(Number.isFinite(rawTop) ? (rawTop as number) : 10), 1);
      const pageSize = Math.min(maxResults, 50);

      // If no chat_id, list available chats
      if (!chatId) {
        const result = await msGraphRead(
          `me/chats?$top=20&$select=id,topic,chatType,lastUpdatedDateTime`,
          agentId, agentName, 'teams_list_chats', {}, slot,
        );
        if (!result.ok) return `Error listing Teams chats: ${result.error}`;

        const data = result.data as { value?: Array<{ id: string; topic: string | null; chatType: string; lastUpdatedDateTime: string }> };
        if (!data?.value || data.value.length === 0) return 'No Teams chats found.';

        const { formatTimeForAgent: fmtTime5 } = await import('../services/format-time.js');
        const chats = data.value.map(c =>
          `- ${c.topic ?? '(untitled)'} [${c.chatType}]\n  ID: ${c.id}\n  Last updated: ${fmtTime5(c.lastUpdatedDateTime)}`
        );
        return `Teams chats:\n\n${chats.map((item) => outsideSpan(item)).join('\n\n')}\n\nUse ${name} with a chat_id to read messages.`;
      }

      const result = await readAllPages<TeamsMessage>(
        `chats/${encodeURIComponent(chatId)}/messages?$top=${pageSize}&$orderby=createdDateTime desc`,
        agentId, agentName, 'teams_read_messages', { chatId, maxResults }, slot, maxResults,
      );
      if (!result.ok) return `Error reading Teams messages: ${result.error}`;

      if (result.value.length === 0) return 'No messages in this chat.';

      const { formatTimeForAgent: fmtTime6 } = await import('../services/format-time.js');
      const messages = result.value.map(m => {
        const sender = m.from?.user?.displayName ?? 'Unknown';
        const body = teamsMessageText(m.body);
        // A quoted reply is listed by Graph as an attachment; it is no file.
        const attached = m.attachments?.some((a) => a.contentType !== 'messageReference') ? ', has attachments' : '';
        return `[${fmtTime6(m.createdDateTime)}] ${sender} (message_id: ${m.id}${attached}): ${teamsBodyShown(body)}`;
      });

      return `Teams messages:\n\n${messages.map((item) => outsideSpan(item)).join('\n\n')}`;
    }

    case 'teams_list_attachments': {
      const chatId = args.chat_id as string;
      const messageId = args.message_id as string;
      // Teams message attachments live on the message body, not at a
      // separate /attachments collection like Outlook. Fetch the
      // message and surface its attachments array.
      const result = await msGraphRead(
        `chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}?$select=id,attachments`,
        agentId, agentName, 'teams_list_attachments', { chatId, messageId }, slot,
      );
      if (!result.ok) return `Error listing Teams attachments: ${result.error}`;
      const data = result.data as {
        attachments?: Array<{ id: string; name?: string; contentType?: string; contentUrl?: string }>;
      };
      const atts = data?.attachments ?? [];
      if (atts.length === 0) return 'No attachments on this Teams message.';
      const items = atts.map(a =>
        `- ${a.name ?? '(unnamed)'} (${a.contentType ?? 'unknown type'})\n  ID: ${a.id}`,
      );
      return `Attachments (${atts.length}):\n\n${items.map((item) => outsideSpan(item)).join('\n\n')}\n\nUse ${v}teams_download_attachment with the chat_id, message_id, and attachment_id to save to local disk.`;
    }

    case 'outlook_list_attachments': {
      const messageId = encodeURIComponent(args.message_id as string);
      const result = await msGraphRead(
        `me/messages/${messageId}/attachments?$select=id,name,contentType,size,isInline`,
        agentId, agentName, 'outlook_list_attachments', { messageId: args.message_id }, slot,
      );
      if (!result.ok) return `Error listing attachments: ${result.error}`;

      const data = result.data as { value?: Array<{ id: string; name: string; contentType: string; size: number; isInline: boolean }> };
      if (!data?.value || data.value.length === 0) return 'No attachments on this email.';

      const items = data.value
        .filter(a => !a.isInline)
        .map(a => `- ${a.name} (${Math.round(a.size / 1024)}KB, ${a.contentType})\n  ID: ${a.id}`);

      if (items.length === 0) return 'No non-inline attachments on this email.';
      return `Attachments (${items.length}):\n\n${items.map((item) => outsideSpan(item)).join('\n\n')}\n\nUse ${v}outlook_download_attachment with the message ID and attachment ID to save to local disk.`;
    }

    case 'onedrive_search': {
      const query = args.query as string;
      const maxResults = (args.max_results as number) ?? 20;
      const driveId = args.drive_id as string | undefined;
      const prefix = drivePrefix(driveId);

      const result = await msGraphRead(
        `${prefix}root/search(q='${odataQuoted(query)}')?$top=${maxResults}&$select=id,name,size,lastModifiedDateTime,file,folder,webUrl`,
        agentId, agentName, 'onedrive_search', { query, maxResults, driveId },
      slot);
      if (!result.ok) return `Error searching OneDrive: ${result.error}`;

      const data = result.data as { value?: Array<{ id: string; name: string; size?: number; lastModifiedDateTime: string; file?: { mimeType: string }; folder?: { childCount: number }; webUrl?: string }> };
      if (!data?.value || data.value.length === 0) return `No files found matching "${query}".`;

      const files = data.value.map(f => {
        const type = f.folder ? `Folder (${f.folder.childCount} items)` : (f.file?.mimeType ?? 'File');
        const size = f.size ? ` (${Math.round(f.size / 1024)}KB)` : '';
        let line = `- ${f.name}${size}\n  ID: ${f.id}\n  Type: ${type}\n  Modified: ${f.lastModifiedDateTime}`;
        if (f.webUrl) line += `\n  URL: ${f.webUrl}`;
        return line;
      });

      return `${data.value.length} result(s) listed for "${query}":\n\n${files.map((item) => outsideSpan(item)).join('\n\n')}`;
    }

    case 'onedrive_list_shared': {
      const max = (args.max_results as number) ?? 30;
      const result = await msGraphRead(
        `me/drive/sharedWithMe?$top=${max}&$select=id,name,size,lastModifiedDateTime,file,folder,webUrl,remoteItem`,
        agentId, agentName, 'onedrive_list_shared', { max }, slot,
      );
      if (!result.ok) return `Error listing shared files: ${result.error}`;
      const data = result.data as { value?: Array<{ id: string; name: string; size?: number; lastModifiedDateTime: string; file?: { mimeType: string }; folder?: object; webUrl?: string; remoteItem?: { id: string; parentReference?: { driveId?: string; driveType?: string } } }> };
      if (!data?.value || data.value.length === 0) return 'No files have been shared with you.';
      const lines = data.value.map(f => {
        const type = f.folder ? 'Folder' : (f.file?.mimeType ?? 'File');
        const size = f.size ? ` (${Math.round(f.size / 1024)}KB)` : '';
        const driveId = f.remoteItem?.parentReference?.driveId ?? '(unknown)';
        const itemId = f.remoteItem?.id ?? f.id;
        return `- ${f.name}${size} [${type}]\n  drive_id: ${driveId}\n  file_id: ${itemId}${f.webUrl ? `\n  URL: ${f.webUrl}` : ''}`;
      });
      return `${data.value.length} shared item(s) listed:\n\n${lines.map((item) => outsideSpan(item)).join('\n\n')}\n\nUse drive_id + file_id together with ${v}onedrive_read / ${v}onedrive_list / etc. to operate on a shared file.`;
    }

    case 'onedrive_list_drives': {
      const result = await msGraphRead(
        'me/drives?$select=id,name,driveType,owner',
        agentId, agentName, 'onedrive_list_drives', {}, slot,
      );
      if (!result.ok) return `Error listing drives: ${result.error}`;
      const data = result.data as { value?: Array<{ id: string; name: string; driveType: string; owner?: { user?: { displayName?: string; email?: string } } }> };
      if (!data?.value || data.value.length === 0) return 'No drives found.';
      const lines = data.value.map(d => {
        const owner = d.owner?.user?.displayName ?? d.owner?.user?.email ?? 'unknown';
        return `- ${d.name} [${d.driveType}] (owner: ${owner})\n  drive_id: ${d.id}`;
      });
      return `${data.value.length} drive(s):\n\n${lines.map((item) => outsideSpan(item)).join('\n')}`;
    }

    case 'sharepoint_list_sites': {
      const query = args.query as string | undefined;
      const max = (args.max_results as number) ?? 20;
      // Delegated sign-in cannot read plain /sites, so no query searches for everything.
      const endpoint = `sites?search=${query ? encodeURIComponent(query) : '*'}&$top=${max}&$select=id,name,displayName,webUrl,description`;
      const result = await msGraphRead(endpoint, agentId, agentName, 'sharepoint_list_sites', { query, max }, slot);
      if (!result.ok) return `Error listing SharePoint sites: ${result.error}`;
      const data = result.data as { value?: Array<{ id: string; name: string; displayName?: string; webUrl: string; description?: string }> };
      if (!data?.value || data.value.length === 0) return query ? `No SharePoint sites matching "${query}".` : 'No SharePoint sites found.';
      const lines = data.value.map(s => {
        const name = s.displayName ?? s.name ?? '(unnamed)';
        const desc = s.description ? `\n  ${s.description.slice(0, 120)}` : '';
        return `- ${name}\n  site_id: ${s.id}\n  URL: ${s.webUrl}${desc}`;
      });
      return `${data.value.length} site(s) listed:\n\n${lines.map((item) => outsideSpan(item)).join('\n\n')}\n\nUse ${v}sharepoint_list_drives(site_id${accountArg}) to find document libraries inside a site.`;
    }

    case 'sharepoint_list_drives': {
      const siteId = args.site_id as string;
      const result = await msGraphRead(
        `sites/${encodeURIComponent(siteId)}/drives?$select=id,name,driveType,description`,
        agentId, agentName, 'sharepoint_list_drives', { siteId }, slot,
      );
      if (!result.ok) return `Error listing site drives: ${result.error}`;
      const data = result.data as { value?: Array<{ id: string; name: string; driveType: string; description?: string }> };
      if (!data?.value || data.value.length === 0) return 'No document libraries in this site.';
      const lines = data.value.map(d => {
        const desc = d.description ? `\n  ${d.description.slice(0, 120)}` : '';
        return `- ${d.name} [${d.driveType}]\n  drive_id: ${d.id}${desc}`;
      });
      return `${data.value.length} document librar${data.value.length === 1 ? 'y' : 'ies'}:\n\n${lines.map((item) => outsideSpan(item)).join('\n')}\n\nUse drive_id with ${v}onedrive_list / ${v}onedrive_read / ${v}onedrive_upload / etc. to operate on files in a library.`;
    }

    case 'online_meeting_get': {
      const meetingId = args.meeting_id as string;
      const result = await msGraphRead(
        `me/onlineMeetings/${encodeURIComponent(meetingId)}?$select=id,subject,joinWebUrl,startDateTime,endDateTime,videoTeleconferenceId`,
        agentId, agentName, 'online_meeting_get', { meetingId }, slot,
      );
      if (!result.ok) return `Error getting online meeting: ${result.error}`;
      const m = result.data as { id: string; subject?: string; joinWebUrl?: string; startDateTime?: string; endDateTime?: string; videoTeleconferenceId?: string };
      const lines = [
        `Online meeting: ${m.subject ?? '(no subject)'}`,
        `ID: ${m.id}`,
      ];
      if (m.startDateTime) lines.push(`Start: ${m.startDateTime}`);
      if (m.endDateTime) lines.push(`End: ${m.endDateTime}`);
      if (m.joinWebUrl) lines.push(`Join URL: ${m.joinWebUrl}`);
      if (m.videoTeleconferenceId) lines.push(`VTC dial-in ID: ${m.videoTeleconferenceId}`);
      return outsideSpan(lines.join('\n'));
    }

    case 'teams_list_teams': {
      const result = await readAllPages<{ id: string; displayName: string; description?: string }>(
        'me/joinedTeams?$select=id,displayName,description',
        agentId, agentName, 'teams_list_teams', {}, slot, LIST_READ_LIMIT,
      );
      if (!result.ok) return `Error listing Teams: ${result.error}`;

      const data = { value: result.value };
      if (data.value.length === 0) {
        return 'No Teams found. (Requires a Microsoft work/school account and membership in at least one Team.)';
      }

      const teams = data.value.map(t =>
        `- ${t.displayName}\n  ID: ${t.id}${t.description ? `\n  ${t.description}` : ''}`
      );
      return `Teams you are a member of:\n\n${outsideSpan(teams.join('\n\n'))}\n\nUse ${v}teams_list_channels with a team_id to see channels.`;
    }

    case 'teams_list_channels': {
      const teamId = encodeURIComponent(args.team_id as string);

      const result = await readAllPages<{ id: string; displayName: string; description?: string }>(
        `teams/${teamId}/channels?$select=id,displayName,description`,
        agentId, agentName, 'teams_list_channels', { teamId: args.team_id }, slot, LIST_READ_LIMIT,
      );
      if (!result.ok) return `Error listing channels: ${result.error}`;

      const data = { value: result.value };
      if (data.value.length === 0) return 'No channels found in this Team.';

      const channels = data.value.map(c =>
        `- ${c.displayName}\n  ID: ${c.id}${c.description ? `\n  ${c.description}` : ''}`
      );
      return `Channels:\n\n${outsideSpan(channels.join('\n\n'))}\n\nUse ${v}teams_read_channel_messages or ${v}teams_send_channel_message with both team_id and channel_id.`;
    }

    case 'teams_read_channel_messages': {
      const teamId = encodeURIComponent(args.team_id as string);
      const channelId = encodeURIComponent(args.channel_id as string);
      // Graph answers 400 above $top=50 on message reads, so a bigger ask is read page by page (the nextLink loop) until the requested count is in hand. A non-number falls back to the default 10.
      const rawTop = args.max_results;
      const maxResults = Math.max(Math.floor(Number.isFinite(rawTop) ? (rawTop as number) : 10), 1);
      const pageSize = Math.min(maxResults, 50);

      const result = await readAllPages<TeamsMessage>(
        `teams/${teamId}/channels/${channelId}/messages?$top=${pageSize}&$expand=replies`,
        agentId, agentName, 'teams_read_channel_messages', { teamId: args.team_id, channelId: args.channel_id, maxResults }, slot, maxResults,
      );
      if (!result.ok) return `Error reading channel messages: ${result.error}`;

      if (result.value.length === 0) return 'No messages in this channel.';

      const { formatTimeForAgent } = await import('../services/format-time.js');
      const line = (m: TeamsMessage) => `[${formatTimeForAgent(m.createdDateTime)}] ${m.from?.user?.displayName ?? 'Unknown'}: ${teamsBodyShown(teamsMessageText(m.body))}`;
      const messages = result.value.map(m => {
        const replies = [...(m.replies ?? [])].sort((a, b) => a.createdDateTime.localeCompare(b.createdDateTime));
        return `${line(m)}${replies.map(r => `\n  reply ${line(r)}`).join('')}`;
      });

      return `Channel messages (newest first):\n\n${messages.map((item) => outsideSpan(item)).join('\n\n')}`;
    }

    case 'teams_list_chats': {
      const maxResults = Math.min((args.max_results as number) ?? 25, 50);
      const result = await msGraphRead(
        `me/chats?$top=${maxResults}&$expand=members,lastMessagePreview&$orderby=${encodeURIComponent('lastMessagePreview/createdDateTime desc')}`,
        agentId, agentName, 'teams_list_chats', { maxResults }, slot,
      );
      if (!result.ok) return `Error listing chats: ${result.error}`;
      const data = result.data as { value?: Array<{ id: string; chatType: string; topic?: string; lastMessagePreview?: { createdDateTime?: string } | null; members?: Array<{ displayName?: string }> }> };
      const chats = data?.value ?? [];
      if (chats.length === 0) return `No Teams chats found. Use ${v}teams_create_chat to start one.`;
      const { formatTimeForAgent } = await import('../services/format-time.js');
      const lines = chats.map(c => {
        const label = c.topic
          ? `"${c.topic}"`
          : (c.members ?? []).map(m => m.displayName).filter(Boolean).join(', ') || '(no members visible)';
        const last = c.lastMessagePreview?.createdDateTime;
        const when = last ? ` | last message ${formatTimeForAgent(last)}` : '';
        return `- [${c.chatType}] ${label}${when}\n    ID: ${c.id}`;
      });
      return `${chats.length} chat(s) listed:\n\n${lines.map((item) => outsideSpan(item)).join('\n')}\n\nUse ${v}teams_send_message(chat_id, message${accountArg}) to send to one.`;
    }

    case 'online_meeting_list': {
      const days = (args.days_ahead as number) ?? 7;
      const now = new Date();
      const future = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
      // Graph cannot list online meetings by date; the calendar holds them.
      const result = await readAllPages<{ id: string; subject: string; start: { dateTime: string }; end: { dateTime: string }; isOnlineMeeting?: boolean; onlineMeeting?: { joinUrl?: string } | null }>(
        `me/calendarView?startDateTime=${now.toISOString()}&endDateTime=${future.toISOString()}&$top=100&$orderby=start/dateTime&$select=id,subject,start,end,isOnlineMeeting,onlineMeeting`,
        agentId, agentName, 'online_meeting_list', { daysAhead: days }, slot,
      );
      if (!result.ok) return `Error listing online meetings: ${result.error}`;
      const meetings = result.value.filter(m => m.isOnlineMeeting);
      if (meetings.length === 0) return `No online meetings scheduled in the next ${days} day(s).`;
      const { formatTimeForAgent } = await import('../services/format-time.js');
      const lines = meetings.map(m => {
        const join = m.onlineMeeting?.joinUrl ? `\n    Join: ${m.onlineMeeting.joinUrl}` : '';
        return `- "${m.subject}" | ${formatTimeForAgent(m.start.dateTime)} → ${formatTimeForAgent(m.end.dateTime)}\n    Event ID: ${m.id}${join}`;
      });
      return `${meetings.length} online meeting(s) in the next ${days} day(s):\n\n${lines.map((item) => outsideSpan(item)).join('\n')}`;
    }

    case 'onedrive_versions_list': {
      const fileId = encodeURIComponent(args.file_id as string);
      const result = await msGraphRead(
        `me/drive/items/${fileId}/versions?$select=id,size,lastModifiedDateTime,lastModifiedBy`,
        agentId, agentName, 'onedrive_versions_list', { fileId: args.file_id }, slot,
      );
      if (!result.ok) return `Error listing versions: ${result.error}`;
      const data = result.data as { value?: Array<{ id: string; size: number; lastModifiedDateTime: string; lastModifiedBy?: { user?: { displayName?: string } } }> };
      const versions = data?.value ?? [];
      if (versions.length === 0) return 'No version history available for this file.';
      const { formatTimeForAgent } = await import('../services/format-time.js');
      const lines = versions.map(v => {
        const who = v.lastModifiedBy?.user?.displayName ? ` by ${v.lastModifiedBy.user.displayName}` : '';
        return `- ${formatTimeForAgent(v.lastModifiedDateTime)}${who} | ${Math.round(v.size / 1024)}KB\n    ID: ${v.id}`;
      });
      return `${versions.length} version(s):\n\n${lines.map((item) => outsideSpan(item)).join('\n')}\n\nUse ${v}onedrive_versions_restore(file_id, version_id${accountArg}) to restore an old version (current version is also kept).`;
    }

    case 'calendar_freebusy_ms': {
      const attendees = args.attendees as string[];
      const start = args.start as string;
      const end = args.end as string;
      const interval = (args.interval_minutes as number) ?? 30;
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      // getSchedule is a POST that returns availability views. Use raw fetch
      // because msGraphRead is GET-only.
      const token = await (await import('./auth.js')).getValidAccessTokenForAccount(slot);
      if (!token) return 'Error: not authenticated with Microsoft.';
      try {
        const resp = await graphFetch(agentId, 'https://graph.microsoft.com/v1.0/me/calendar/getSchedule', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            schedules: attendees,
            startTime: { dateTime: start, timeZone: tz },
            endTime: { dateTime: end, timeZone: tz },
            availabilityViewInterval: interval,
          }),
          signal: AbortSignal.timeout(30_000),
        });
        if (!resp.ok) {
          const errText = await resp.text();
          return `Error checking free/busy: ${errText.slice(0, 300)}`;
        }
        const data = await resp.json() as { value?: Array<{ scheduleId: string; availabilityView?: string; scheduleItems?: Array<{ start: { dateTime: string }; end: { dateTime: string }; status: string; subject?: string }>; error?: { responseCode: string; message: string } }> };
        const results = data?.value ?? [];
        const { formatTimeForAgent } = await import('../services/format-time.js');
        const lines: string[] = [`Free/busy for ${start} to ${end} (${interval}min granularity):`];
        for (const email of attendees) {
          const r = results.find(e => e.scheduleId?.toLowerCase() === String(email).toLowerCase());
          if (r?.error) {
            lines.push(`\n${email}: ERROR - ${r.error.message} (${r.error.responseCode})`);
            continue;
          }
          const items = r?.scheduleItems;
          if (!items) {
            lines.push(`\n${email}: availability UNKNOWN, Outlook returned nothing for this calendar.`);
            continue;
          }
          if (items.length === 0) {
            lines.push(`\n${email}: FREE the entire window.`);
          } else {
            lines.push(`\n${email}: ${items.length} item(s):`);
            items.forEach(it => {
              const subj = it.subject ? ` "${it.subject}"` : '';
              lines.push(`  [${it.status}] ${formatTimeForAgent(it.start.dateTime)} → ${formatTimeForAgent(it.end.dateTime)}${subj}`);
            });
          }
          // The availabilityView string is a per-slot encoding: 0=free, 1=tentative, 2=busy, 3=oof, 4=workingElsewhere. Useful as a visual.
          if (r.availabilityView) {
            lines.push(`  view: ${r.availabilityView}  (0=free 1=tentative 2=busy 3=outOfOffice 4=workingElsewhere)`);
          }
        }
        return `${lines[0]}\n${outsideSpan(lines.slice(1).join('\n'))}`;
      } catch (err) {
        return `Error checking free/busy: ${err instanceof Error ? err.message : String(err)}`;
      }
    }

    case 'outlook_list_folders': {
      const result = await readAllPages<{ id: string; displayName: string; totalItemCount: number; unreadItemCount: number }>(
        'me/mailFolders?$top=100&$select=id,displayName,totalItemCount,unreadItemCount',
        agentId, agentName, 'outlook_list_folders', {}, slot, LIST_READ_LIMIT,
      );
      if (!result.ok) return `Error listing folders: ${result.error}`;
      const folders = result.value;
      if (folders.length === 0) return 'No mail folders found.';
      const lines = folders.map(f => {
        const unread = f.unreadItemCount > 0 ? ` | ${f.unreadItemCount} unread` : '';
        return `- ${f.displayName} (${f.totalItemCount} items${unread})\n    ID: ${f.id}`;
      });
      return `${folders.length} mail folder(s):\n\n${lines.join('\n')}\n\nUse ${v}outlook_move_to_folder(message_id, folder_id${accountArg}) to move email.`;
    }

    case 'tasks_list_lists': {
      const result = await readAllPages<{ id: string; displayName: string; wellknownListName?: string; isOwner?: boolean; isShared?: boolean }>(
        'me/todo/lists',
        agentId, agentName, 'tasks_list_lists', {}, slot, LIST_READ_LIMIT,
      );
      if (!result.ok) return `Error listing task lists: ${result.error}`;
      const lists = result.value;
      if (lists.length === 0) return 'No task lists found. The default list is created automatically the first time you use Microsoft To Do.';
      const lines = lists.map(l => {
        const tags: string[] = [];
        if (l.wellknownListName === 'defaultList') tags.push('DEFAULT');
        if (l.isShared) tags.push('shared');
        if (l.isOwner === false) tags.push('not-owner');
        const tagStr = tags.length > 0 ? ` [${tags.join(', ')}]` : '';
        return `- ${l.displayName}${tagStr}\n    ID: ${l.id}`;
      });
      return `${lists.length} task list(s):\n\n${outsideSpan(lines.join('\n'))}\n\nUse the list ID with ${v}tasks_list to see its contents.`;
    }

    case 'tasks_list': {
      // Resolve list_id: use provided one, else find the well-known default list.
      let listId = args.list_id as string | undefined;
      if (!listId) {
        const lookupUrl = "me/todo/lists?$filter=wellknownListName eq 'defaultList'&$top=1";
        const lookup = await msGraphRead(lookupUrl, agentId, agentName, 'tasks_list:default-lookup', {}, slot);
        if (!lookup.ok) return `Error resolving default task list: ${lookup.error}`;
        const lookupData = lookup.data as { value?: Array<{ id: string }> };
        listId = lookupData?.value?.[0]?.id;
        if (!listId) return `No default task list found. Call ${v}tasks_list_lists to see what lists exist and pass list_id explicitly.`;
      }
      const maxResults = Math.min((args.max_results as number) ?? 25, 100);
      const status = args.status as string | undefined;
      const params: string[] = [`$top=${maxResults}`];
      if (status) params.push(`$filter=${encodeURIComponent(`status eq '${status}'`)}`);
      params.push('$orderby=' + encodeURIComponent('lastModifiedDateTime desc'));
      const url = `me/todo/lists/${encodeURIComponent(listId)}/tasks?${params.join('&')}`;
      const result = await msGraphRead(url, agentId, agentName, 'tasks_list', { listId, status, maxResults }, slot);
      if (!result.ok) return `Error listing tasks: ${result.error}`;
      const data = result.data as { value?: Array<{ id: string; title: string; status: string; importance?: string; dueDateTime?: { dateTime: string; timeZone: string }; body?: { content: string; contentType: string }; completedDateTime?: { dateTime: string } }> };
      const tasks = data?.value ?? [];
      if (tasks.length === 0) return status ? `No tasks with status="${status}" in this list.` : 'No tasks in this list.';

      const { formatTimeForAgent } = await import('../services/format-time.js');
      const lines = tasks.map(t => {
        const flags: string[] = [t.status];
        if (t.importance && t.importance !== 'normal') flags.push(`${t.importance} priority`);
        const dueStr = t.dueDateTime?.dateTime ? ` | due ${formatTimeForAgent(t.dueDateTime.dateTime)}` : '';
        const completedStr = t.completedDateTime?.dateTime ? ` | done ${formatTimeForAgent(t.completedDateTime.dateTime)}` : '';
        const bodyPreview = t.body?.content
          ? `: ${t.body.content.replace(/\s+/g, ' ').trim().slice(0, 120)}${t.body.content.length > 120 ? '…' : ''}`
          : '';
        return `- [${flags.join(' | ')}] ${t.title}${dueStr}${completedStr}${bodyPreview}\n    ID: ${t.id}`;
      });
      const header = status ? `${tasks.length} ${status} task(s) listed:` : `${tasks.length} task(s) listed:`;
      return `${header}\n\n${outsideSpan(lines.join('\n'))}`;
    }

    case 'contacts_search': {
      const query = args.query as string;
      const maxResults = Math.min((args.max_results as number) ?? 20, 100);
      const url = `me/contacts?$search="${encodeURIComponent(escapeGraphSearch(query))}"&$top=${maxResults}&$select=id,displayName,givenName,surname,emailAddresses,mobilePhone,businessPhones,homePhones,companyName,jobTitle`;
      const result = await msGraphRead(url, agentId, agentName, 'contacts_search', { query, maxResults }, slot);
      if (!result.ok) return `Error searching contacts: ${graphSearchSyntaxHelp(result.error) ?? result.error}`;
      const data = result.data as { value?: Array<MicrosoftContact> };
      const contacts = data?.value ?? [];
      if (contacts.length === 0) return `No contacts matched "${query}".`;
      return `${contacts.length} contact(s) listed matching "${query}":\n\n${contacts.map(formatContactLine).join('\n')}\n\nUse ${v}contacts_get(contact_id${accountArg}) for the full record.`;
    }

    case 'contacts_list': {
      const maxResults = Math.min((args.max_results as number) ?? 25, 100);
      const url = `me/contacts?$top=${maxResults}&$orderby=${encodeURIComponent('lastModifiedDateTime desc')}&$select=id,displayName,givenName,surname,emailAddresses,mobilePhone,businessPhones,homePhones,companyName,jobTitle`;
      const result = await msGraphRead(url, agentId, agentName, 'contacts_list', { maxResults }, slot);
      if (!result.ok) return `Error listing contacts: ${result.error}`;
      const data = result.data as { value?: Array<MicrosoftContact> };
      const contacts = data?.value ?? [];
      if (contacts.length === 0) return 'No contacts found in your Microsoft address book.';
      return `${contacts.length} contact(s) listed:\n\n${contacts.map(formatContactLine).join('\n')}\n\nUse ${v}contacts_get(contact_id${accountArg}) for the full record, or ${v}contacts_search(query${accountArg}) for a targeted lookup.`;
    }

    case 'contacts_get': {
      const contactId = encodeURIComponent(args.contact_id as string);
      const result = await msGraphRead(`me/contacts/${contactId}`, agentId, agentName, 'contacts_get', { contactId: args.contact_id }, slot);
      if (!result.ok) return `Error fetching contact: ${result.error}`;
      const c = result.data as MicrosoftContact & { birthday?: string; personalNotes?: string; businessAddress?: { street?: string; city?: string; state?: string; postalCode?: string; countryOrRegion?: string }; homeAddress?: typeof c['businessAddress']; categories?: string[] };
      const lines: string[] = [];
      lines.push(`Name: ${c.displayName ?? `${c.givenName ?? ''} ${c.surname ?? ''}`.trim() ?? '(no name)'}`);
      if (c.companyName) lines.push(`Company: ${c.companyName}${c.jobTitle ? `, ${c.jobTitle}` : ''}`);
      if (c.emailAddresses && c.emailAddresses.length > 0) {
        lines.push(`Email(s): ${c.emailAddresses.map(e => e.address).filter(Boolean).join(', ')}`);
      }
      const phones: string[] = [];
      if (c.mobilePhone) phones.push(`mobile ${c.mobilePhone}`);
      if (c.businessPhones && c.businessPhones.length > 0) phones.push(...c.businessPhones.map(p => `work ${p}`));
      if (c.homePhones && c.homePhones.length > 0) phones.push(...c.homePhones.map(p => `home ${p}`));
      if (phones.length > 0) lines.push(`Phone(s): ${phones.join(', ')}`);
      const formatAddr = (a?: { street?: string; city?: string; state?: string; postalCode?: string; countryOrRegion?: string }) => {
        if (!a) return '';
        return [a.street, a.city, a.state, a.postalCode, a.countryOrRegion].filter(Boolean).join(', ');
      };
      const business = formatAddr(c.businessAddress);
      const home = formatAddr(c.homeAddress);
      if (business) lines.push(`Business address: ${business}`);
      if (home) lines.push(`Home address: ${home}`);
      if (c.birthday) lines.push(`Birthday: ${c.birthday.slice(0, 10)}`);
      if (c.categories && c.categories.length > 0) lines.push(`Categories: ${c.categories.join(', ')}`);
      if (c.personalNotes) lines.push(`Notes: ${c.personalNotes}`);
      lines.push(`ID: ${c.id}`);
      return lines.join('\n');
    }

    case 'onenote_list_notebooks': {
      const result = await readAllPages<{ id: string; displayName: string; isDefault?: boolean; isShared?: boolean }>(
        'me/onenote/notebooks?$select=id,displayName,isDefault,isShared,createdDateTime,lastModifiedDateTime',
        agentId, agentName, 'onenote_list_notebooks', {}, slot, LIST_READ_LIMIT,
      );
      if (!result.ok) return `Error listing notebooks: ${result.error}`;
      const books = result.value;
      if (books.length === 0) return 'No OneNote notebooks found.';
      const lines = books.map(n => {
        const tags: string[] = [];
        if (n.isDefault) tags.push('DEFAULT');
        if (n.isShared) tags.push('shared');
        const tagStr = tags.length > 0 ? ` [${tags.join(', ')}]` : '';
        return `- ${n.displayName}${tagStr}\n    ID: ${n.id}`;
      });
      return `${books.length} notebook(s):\n\n${lines.map((item) => outsideSpan(item)).join('\n')}\n\nUse ${v}onenote_list_sections(notebook_id${accountArg}) to see what's inside.`;
    }

    case 'onenote_list_sections': {
      const notebookId = encodeURIComponent(args.notebook_id as string);
      const result = await readAllPages<{ id: string; displayName: string }>(
        `me/onenote/notebooks/${notebookId}/sections?$select=id,displayName,createdDateTime,lastModifiedDateTime`,
        agentId, agentName, 'onenote_list_sections', { notebookId: args.notebook_id }, slot, LIST_READ_LIMIT,
      );
      if (!result.ok) return `Error listing sections: ${result.error}`;
      const sections = result.value;
      if (sections.length === 0) return 'No sections in this notebook.';
      return `${sections.length} section(s):\n\n${outsideSpan(sections.map(s => `- ${s.displayName}\n    ID: ${s.id}`).join('\n'))}\n\nUse ${v}onenote_list_pages(section_id${accountArg}) to see pages.`;
    }

    case 'onenote_list_pages': {
      const sectionId = encodeURIComponent(args.section_id as string);
      const maxResults = Math.min((args.max_results as number) ?? 25, 100);
      const result = await msGraphRead(
        `me/onenote/sections/${sectionId}/pages?$top=${maxResults}&$select=id,title,createdDateTime,lastModifiedDateTime&$orderby=${encodeURIComponent('lastModifiedDateTime desc')}`,
        agentId, agentName, 'onenote_list_pages', { sectionId: args.section_id, maxResults }, slot,
      );
      if (!result.ok) return `Error listing pages: ${result.error}`;
      const data = result.data as { value?: Array<{ id: string; title: string; lastModifiedDateTime: string }> };
      const pages = data?.value ?? [];
      if (pages.length === 0) return 'No pages in this section.';
      const { formatTimeForAgent } = await import('../services/format-time.js');
      const lines = pages.map(p => `- ${p.title || '(untitled)'} | modified ${formatTimeForAgent(p.lastModifiedDateTime)}\n    ID: ${p.id}`);
      return `${pages.length} page(s) listed:\n\n${lines.map((item) => outsideSpan(item)).join('\n')}\n\nUse ${v}onenote_read_page(page_id${accountArg}) for content.`;
    }

    case 'onenote_read_page': {
      const pageId = encodeURIComponent(args.page_id as string);
      const offset = Math.max((args.offset as number) ?? 0, 0);
      const limit = Math.min(Math.max((args.limit as number) ?? 16000, 100), 50000);
      // OneNote returns raw HTML from the `/content` endpoint, NOT JSON.
      // msGraphRead expects JSON, so use a raw fetch via the auth token here.
      const token = await (await import('./auth.js')).getValidAccessTokenForAccount(slot);
      if (!token) return 'Error: not authenticated with Microsoft.';
      try {
        const resp = await graphFetch(agentId, `https://graph.microsoft.com/v1.0/me/onenote/pages/${pageId}/content`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(30_000),
        });
        if (!resp.ok) {
          const errText = await resp.text();
          return `Error reading OneNote page: ${errText.slice(0, 300)}`;
        }
        const fullHtml = await resp.text();
        const total = fullHtml.length;
        const slice = fullHtml.slice(offset, offset + limit);
        const more = offset + limit < total
          ? `\n\n[... truncated. ${total - (offset + limit)} more characters. Next page: ${name}(page_id="${args.page_id}", offset=${offset + limit}, limit=${limit}${accountArg}) ...]`
          : '';
        return `Page content (chars ${offset}-${Math.min(offset + limit, total)} of ${total}):\n\n${outsideSpan(slice)}${more}`;
      } catch (err) {
        return `Error reading OneNote page: ${err instanceof Error ? err.message : String(err)}`;
      }
    }

    default:
      return `Unknown Microsoft read tool: ${name}`;
  }
}

interface MicrosoftContact {
  id: string;
  displayName?: string;
  givenName?: string;
  surname?: string;
  emailAddresses?: Array<{ address?: string; name?: string }>;
  mobilePhone?: string;
  businessPhones?: string[];
  homePhones?: string[];
  companyName?: string;
  jobTitle?: string;
}

function formatContactLine(c: MicrosoftContact): string {
  const name = c.displayName?.trim() || `${c.givenName ?? ''} ${c.surname ?? ''}`.trim() || '(no name)';
  const email = c.emailAddresses?.[0]?.address ?? '';
  const phone = c.mobilePhone ?? c.businessPhones?.[0] ?? c.homePhones?.[0] ?? '';
  const company = c.companyName ? ` | ${c.companyName}${c.jobTitle ? ` (${c.jobTitle})` : ''}` : '';
  const contact = [email, phone].filter(Boolean).join(' / ');
  return `- ${name}${contact ? ` <${contact}>` : ''}${company}\n    ID: ${c.id}`;
}
