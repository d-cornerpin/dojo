// Activity: what the agents brought the owner. A question put to the stored messages; nothing is stored for it but
// `messages.seen_at` and how far the welcome has greeted.

/** `open`: not seen yet, or waiting on him; `yours`: what waits on him alone. */
export type ActivityFilter = 'open' | 'all' | 'files' | 'yours';

export interface ActivityFile {
  name: string;
  /** Opens or downloads the file; a shared file's is `/api/upload/download/<file id>`. */
  url: string;
  path: string;
  /** The file is no longer on disk. */
  missing: boolean;
}

export interface ActivityItem {
  /** The message's own id. */
  id: string;
  /** The order of the list, and its paging cursor. */
  seq: number;
  agentId: string;
  agentName: string;
  /** The agent has ended: it can no longer be written to. */
  agentEnded: boolean;
  /** The message as written, markdown included, mood marker removed. */
  text: string;
  /** When it was said, epoch ms. */
  at: number;
  seen: boolean;
  /** The first message the owner linked to it, or that answered its question elsewhere, epoch ms; null when there is none. */
  repliedAt: number | null;
  /** He pressed Done on its question, epoch ms. */
  doneAt?: number;
  files: ActivityFile[];
  /** The agent waits on the owner here: all it asked with this message, and the channel. */
  asks?: { questions: string[]; channel: string };
  /** One of them is the browser's, which waits for his Return. */
  browser?: { id: string; reason: string };
  /** One of them hands him the Mac until his Return, or his answer. `live`: Screen Sharing is on in the Dojo, so he can open it here. */
  mac?: { live: boolean };
}

/** GET /api/activity?filter=&q=&before=<seq>: newest first. */
export interface ActivityPage {
  items: ActivityItem[];
  /** The `before` of the next page; null at the end. */
  next: number | null;
  /** All messages of Activity, whatever the filter or search. */
  total: number;
  /** All that `open` lists. */
  open: number;
}

/** GET /api/activity/summary */
export interface ActivitySummary {
  unread: number;
  /** Up to three new messages the welcome has not covered yet, newest first; empty means no welcome. */
  welcome: ActivityItem[];
  /** The newest seq `welcome` covers, for POST /api/activity/greeted; null when it is empty. */
  through: number | null;
}

/** POST /api/activity/seen: he opened them, he marked all up to a seq, or they were before him on screen.
 *  `live`: they arrived while the page was open; otherwise the newest message of a chat he came back to. */
export type ActivitySeen =
  | { ids: string[] }
  | { through: number }
  | { onScreen: string[]; live: boolean };
