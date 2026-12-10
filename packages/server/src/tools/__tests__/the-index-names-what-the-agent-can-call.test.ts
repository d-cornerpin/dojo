// generateToolIndex must name every tool the agent can actually call, including the
// `user_` twins that stand in for withheld canonical names, in declared category order.
import { describe, it, expect } from 'vitest';
import type { ToolDefinition } from '../../agent/tools/types.js';
import { generateToolIndex, TOOL_CATEGORIES } from '../categories.js';
import { INDEX_NOTES } from '../index-notes.js';

function makeTool(name: string): ToolDefinition {
  return {
    name,
    description: `test tool ${name}`,
    input_schema: { type: 'object', properties: {}, required: [] },
    effects: [],
  };
}

function makeTools(names: string[]): ToolDefinition[] {
  return names.map(makeTool);
}

// Checks each name backtick-wrapped, as the renderer emits it, and reports every miss.
function assertEveryNameAppearsLiterally(tools: ToolDefinition[], index: string): void {
  const missing = tools
    .map(t => t.name)
    .filter(name => !index.includes(`\`${name}\``));
  expect(missing, `tool name(s) held by this agent but absent from the generated index: ${missing.join(', ')}`).toEqual([]);
}


const GMAIL_ALL = ['gmail_search', 'gmail_read', 'gmail_inbox', 'gmail_send', 'gmail_reply', 'gmail_forward', 'gmail_draft', 'gmail_label', 'gmail_list_labels', 'gmail_create_label', 'gmail_delete_label', 'gmail_list_attachments', 'gmail_read_attachment'];
const CALENDAR_ALL = ['calendar_agenda', 'calendar_search', 'calendar_list', 'calendar_create', 'calendar_update', 'calendar_delete', 'calendar_respond_invite', 'calendar_subscribe', 'calendar_unsubscribe', 'calendar_freebusy'];

const ALL_ACCESS_MIRRORED_NAMES = [
  'load_tool_docs',
  'file_read', 'file_list', 'exec',
  'web_search', 'web_fetch',
  ...GMAIL_ALL,
  ...GMAIL_ALL.map(n => `user_${n}`),
  ...CALENDAR_ALL,
  ...CALENDAR_ALL.map(n => `user_${n}`),
  'list_agents', 'spawn_agent',
];
const ALWAYS_LOADED_MIRRORED = ['load_tool_docs', 'file_read'];

// Byte-exact expected output: on a mismatch, fix generateToolIndex, never edit this string.
const PRE_T80B_OUTPUT = "## Available Tools\n\nTools listed below by category. Always-loaded tools are callable immediately; for any other tool, call `load_tool_docs` first to get the full schema.\n**Before defaulting to `exec`**, scan the index below for a purpose-built tool that fits the task, file/web/office/forms/tracker/vault/chat-recall all have dedicated tools. **If you feel disoriented or have just been compacted/model-switched**, call `recall_recent_thread` first. **When sharing a URL or file path with the user**: paste the literal string from the most recent tool result, ONCE, surrounded by spaces. Never wrap a URL in backticks (the closing tick gets sucked into the href and breaks the link). Never write the same URL twice in a row. Never paraphrase, truncate, or type a URL from memory, if you don't have the full string, call the source tool again.\n\n**Always-loaded tools**: load_tool_docs, file_read\n\n**Meta:** `load_tool_docs`\n\n**File & System:** `file_read`, `file_list`, `exec`\n\n**Web:** `web_search`, `web_fetch`\n\n**Managing Other Agents:** `list_agents`, `spawn_agent`\n\n**Gmail:** `gmail_search`, `gmail_read`, `gmail_inbox`, `gmail_send`, `gmail_reply`, `gmail_forward`, `gmail_draft`, `gmail_label`, `gmail_list_labels`, `gmail_create_label`, `gmail_delete_label`, `gmail_list_attachments`, `gmail_read_attachment`\n\n**Google Calendar:** `calendar_agenda`, `calendar_search`, `calendar_list`, `calendar_create`, `calendar_update`, `calendar_delete`, `calendar_respond_invite`, `calendar_subscribe`, `calendar_unsubscribe`, `calendar_freebusy`\n\n**User-account variants (23):** these act on the OWNER's personal account instead of your agent account, each the twin of the tool above with the same name after `user_`. Call `load_tool_docs` on the `user_` name exactly as you would the base tool: `user_gmail_search`, `user_gmail_read`, `user_gmail_inbox`, `user_gmail_send`, `user_gmail_reply`, `user_gmail_forward`, `user_gmail_draft`, `user_gmail_label`, `user_gmail_list_labels`, `user_gmail_create_label`, `user_gmail_delete_label`, `user_gmail_list_attachments`, `user_gmail_read_attachment`, `user_calendar_agenda`, `user_calendar_search`, `user_calendar_list`, `user_calendar_create`, `user_calendar_update`, `user_calendar_delete`, `user_calendar_respond_invite`, `user_calendar_subscribe`, `user_calendar_unsubscribe`, `user_calendar_freebusy`\n";

describe('PART 1 — the cache gate: a full-access agent gets byte-identical output', () => {
  it('THE CACHE GATE: renders ALL_ACCESS_MIRRORED byte-identically to the captured pre-T80b output', () => {
    const output = generateToolIndex(makeTools(ALL_ACCESS_MIRRORED_NAMES), ALWAYS_LOADED_MIRRORED);
    expect(output).toBe(PRE_T80B_OUTPUT);
  });

  it('test-2 rank 7: the pattern sentence is retired; the twins are named, never "e.g." examples', () => {
    const output = generateToolIndex(makeTools(ALL_ACCESS_MIRRORED_NAMES), ALWAYS_LOADED_MIRRORED);
    expect(output).not.toContain('every Gmail / Google / Microsoft tool above also has a `user_`-prefixed twin');
    expect(output).not.toContain('(e.g. `user_gmail_send`');
    expect(output).toContain('`user_gmail_list_labels`');
  });
});

// A withheld canonical name is replaced by the held `user_` twin, never dropped.

describe('PART 2 — substitution: user-slot-only renders the family, in declared order', () => {
  // Scrambled on purpose: rendered order comes from TOOL_CATEGORIES, not input order.
  const USER_SLOT_ONLY_SCRAMBLED = makeTools([
    'user_gmail_label',
    'user_calendar_create',
    'user_gmail_send',
    'file_read',
    'user_gmail_inbox',
    'load_tool_docs',
    'user_gmail_search',
    'user_gmail_read',
  ]);
  const output = generateToolIndex(USER_SLOT_ONLY_SCRAMBLED, ['load_tool_docs']);

  it('renders user_gmail_label under a Gmail line and does not hide the family (THE INCIDENT)', () => {
    expect(output).toMatch(/\*\*Gmail:\*\*/);
    expect(output).toContain('`user_gmail_label`');
  });

  it('renders every held Gmail user_ tool in the category\'s DECLARED order (search, read, inbox, send, label) — not input order', () => {
    const gmailLine = output.split('\n').find(l => l.startsWith('**Gmail:**'));
    expect(gmailLine).toBeDefined();
    expect(gmailLine).toBe('**Gmail:** `user_gmail_search`, `user_gmail_read`, `user_gmail_inbox`, `user_gmail_send`, `user_gmail_label`');
  });

  it('renders the lone held Calendar tool under its category line too', () => {
    expect(output).toContain('**Google Calendar:** `user_calendar_create`');
  });

  it('never falls back to canonical names that are not actually held', () => {
    for (const canonical of ['gmail_search', 'gmail_read', 'gmail_send', 'gmail_label', 'calendar_create']) {
      expect(output).not.toContain(`\`${canonical}\``);
    }
  });

  it('leaves nothing unaccounted for — no leftover "User-account variants" sentence, because everything held was substituted into a category line', () => {
    expect(output).not.toContain('User-account variants');
  });
});

describe('PART 2 — substitution: a mixed map shows canonical where held and user_ where not, WITHIN the same category', () => {
  const MIXED = makeTools([
    'load_tool_docs',
    'gmail_search', // canonical held
    'gmail_read',
    'user_gmail_send', // only the user_ twin held
    'user_gmail_label',
  ]);
  const output = generateToolIndex(MIXED, ['load_tool_docs']);

  it('interleaves canonical and user_ names on the same Gmail line, in declared order', () => {
    expect(output).toContain('**Gmail:** `gmail_search`, `gmail_read`, `user_gmail_send`, `user_gmail_label`');
  });
});

// Once a category renders `user_` names, the "every tool above" claim must stop.

describe('PART 3 — the summary sentence stops claiming "above" once a family was rendered as user_ names', () => {
  const MIRROR_PLUS_SUBSTITUTION = makeTools([
    'load_tool_docs',
    'gmail_inbox',
    'user_gmail_inbox', // also held: the mirror left over after the canonical wins the slot
    'user_calendar_create', // forces a substitution in another category
  ]);
  const output = generateToolIndex(MIRROR_PLUS_SUBSTITUTION, ['load_tool_docs']);

  it('still shows the canonical name for the mirrored tool', () => {
    expect(output).toContain('**Gmail:** `gmail_inbox`');
  });

  it('substitutes the user_ twin for the category that had no canonical held', () => {
    expect(output).toContain('**Google Calendar:** `user_calendar_create`');
  });

  it('reports exactly the one leftover mirrored tool', () => {
    expect(output).toMatch(/\*\*User-account variants \(1\):\*\*/);
  });

  it('does NOT use the old blanket "every ... tool above" wording once a substitution happened', () => {
    expect(output).not.toContain('every Gmail / Google / Microsoft tool above also has a `user_`-prefixed twin');
  });

  it('test-2 rank 7: the leftover mirrored twin is named literally', () => {
    expect(output).toMatch(/\*\*User-account variants \(1\):\*\*[^\n]*`user_gmail_inbox`$/m);
  });
});

describe('PART 3 — a pure user-slot-only world needs no summary sentence at all (vacuously true, not falsely worded)', () => {
  it('emits nothing about "User-account variants" when nothing was left unaccounted for', () => {
    const output = generateToolIndex(makeTools(['load_tool_docs', 'user_gmail_search', 'user_gmail_label']), ['load_tool_docs']);
    expect(output).not.toContain('User-account variants');
  });
});


const ALL_ACCESS_PRIMARY = makeTools([
  'load_tool_docs', 'file_read', 'file_write', 'exec',
  'web_search', 'web_fetch',
  'canvas_render', 'image_create', 'pdf_read',
  'contact_remember', 'credential_list', 'vault_remember', 'recall_recent_thread',
  'work_open', 'work_update', 'squad_share',
  'list_agents', 'spawn_agent', 'complete_task',
  'save_technique', 'show_to_user', 'set_user_presence', 'cost_summary', 'healer_log_action', 'tunnel',
  'email_search',
  'gmail_search', 'gmail_send',
  'calendar_create',
  'drive_list', 'tasks_list', 'slides_create_presentation', 'forms_create_form',
  'outlook_read', 'sms_send', 'contacts_search', 'calendar_agenda_ms',
  'onedrive_list', 'onenote_list_notebooks', 'sharepoint_list_sites',
  'online_meeting_create', 'teams_read_messages', 'office_create_word_document',
  'plaud_list_recordings',
]);

const USER_SLOT_ONLY = makeTools([
  'load_tool_docs', 'file_read',
  'user_gmail_search', 'user_gmail_read', 'user_gmail_inbox', 'user_gmail_send', 'user_gmail_label',
  'user_calendar_create', 'user_calendar_agenda',
]);

// The planted twin has no canonical in any category, so it must land in the literal Other bucket.
const MIXED = makeTools([
  'load_tool_docs', 'file_read',
  'gmail_search', 'gmail_read',
  'user_gmail_send', 'user_gmail_label', // user_ twin held, no canonical
  'user_zzz_totally_uncategorized_ping',
  'totally_made_up_non_user_tool', // uncategorized control, unrelated to user_ handling
]);

const MINIMAL_SUB_AGENT = makeTools(['load_tool_docs', 'file_read', 'work_open', 'work_update', 'complete_task']);

const R6_MAPS: Array<[string, ToolDefinition[]]> = [
  ['all-access primary', ALL_ACCESS_PRIMARY],
  ['user-slot-only (the incident shape)', USER_SLOT_ONLY],
  ['mixed, with a planted uncategorized user_ orphan', MIXED],
  ['minimal sub-agent', MINIMAL_SUB_AGENT],
];

describe('PART 4 — R6 completeness invariant: every held tool name appears literally in the index', () => {
  for (const [label, tools] of R6_MAPS) {
    it(`${label}: no tool name is missing from the generated index (set-difference, not a spot check)`, () => {
      const output = generateToolIndex(tools, ['load_tool_docs']);
      assertEveryNameAppearsLiterally(tools, output);
    });
  }

  it('THE PLANTED ORPHAN specifically: user_zzz_totally_uncategorized_ping is named in an Other line, not swallowed by the pattern sentence', () => {
    const output = generateToolIndex(MIXED, ['load_tool_docs']);
    expect(output).toContain('**Other:** `user_zzz_totally_uncategorized_ping`, `totally_made_up_non_user_tool`');
  });

  it('CONTROL — deleting the orphan/mirror split would make the invariant bite: an orphan swallowed by the old pattern-only bucket would NOT be named literally', () => {
    // Control: the pattern-sentence rule names none of these, so the planted orphan must miss.
    const oldStyleUserVariants = MIXED.filter(t => t.name.startsWith('user_') && !['user_gmail_send', 'user_gmail_label'].includes(t.name));
    const oldStyleOutput = oldStyleUserVariants.length > 0
      ? `**User-account variants (${oldStyleUserVariants.length}):** every Gmail / Google / Microsoft tool above also has a \`user_\`-prefixed twin (e.g. \`user_gmail_send\`, \`user_calendar_create\`, \`user_outlook_inbox\`) that acts on the OWNER's personal account instead of your agent account.`
      : '';
    expect(oldStyleOutput).not.toContain('`user_zzz_totally_uncategorized_ping`');
  });

  it('sanity: the registry categories actually used above are non-empty (guards against an empty TOOL_CATEGORIES import)', () => {
    expect(TOOL_CATEGORIES.length).toBeGreaterThan(10);
  });
});

// Only the names in INDEX_NOTES are annotated; every other entry stays names-only.

/** Each phrase the annotation must convey, with the reason it is load-bearing. */
const INDEX_NOTE_ANCHORS: readonly [string, string][] = [
  ['it is a REPORT, not a diagnosis or a fix', 'report'],
  ['the subject is the DOJO ITSELF — the discriminator the live run got wrong', 'the Dojo itself'],
  ['a PROBLEM, the word a user reaches for before "bug" or "issue"', 'problem'],
  ['...and WHO receives it, which is what makes filing it the answer', 'the people who build it'],
];

describe('PART 5 — the index says what `dojo_report` is for, not just that it exists', () => {
  const META_HOLDER = makeTools(['load_tool_docs', 'dojo_report', 'file_read']);

  it('annotates the entry — a bare name is what the live run failed on', () => {
    const output = generateToolIndex(META_HOLDER, ['load_tool_docs']);
    const meta = output.split('\n').find(l => l.startsWith('**Meta:**'));
    expect(meta, 'no Meta line in the index — this part is blind').toBeTruthy();
    expect(meta, 'the Meta line lists `dojo_report` as a bare name again, which is the exact '
      + 'state the T8 live run failed in: at decision time the agent has no cue what it is for')
      .not.toBe('**Meta:** `load_tool_docs`, `dojo_report`');
    for (const [why, phrase] of INDEX_NOTE_ANCHORS) {
      expect(meta, `the index annotation no longer says: ${phrase} (${why})`).toContain(phrase);
    }
    // The annotation must not replace the backticked name: the completeness check reads it.
    expect(meta).toContain('`dojo_report`');
    assertEveryNameAppearsLiterally(META_HOLDER, output);
  });

  it('annotates nothing outside INDEX_NOTES — the index is names-only and the tokens are the reason', () => {
    const output = generateToolIndex(ALL_ACCESS_PRIMARY, ['load_tool_docs']);
    // A parenthesis right after a backticked name is an annotation; none may appear here.
    const categoryLines = output.split('\n').filter(l => /^\*\*[^*]+:\*\* `/.test(l));
    expect(categoryLines.length, 'no category lines were rendered — this clause is blind')
      .toBeGreaterThan(5);
    for (const line of categoryLines) {
      const bare = Object.keys(INDEX_NOTES).reduce((l, n) => l.replace(`\`${n}\` (${INDEX_NOTES[n]})`, `\`${n}\``), line);
      expect(bare, `an unannounced annotation appeared on: ${line.slice(0, 60)}`)
        .not.toMatch(/` \(/);
    }
  });

  // A note keyed on a category label would cost every agent in it; on a tool name, one tool.
  it('every note is keyed on a TOOL NAME, never a category label — the next entry costs one tool', () => {
    const categoryLabels = new Set(TOOL_CATEGORIES.map(c => c.label));
    const everyToolName = new Set(TOOL_CATEGORIES.flatMap(c => c.tools));
    expect(Object.keys(INDEX_NOTES).length, 'INDEX_NOTES is empty, so this clause is blind')
      .toBeGreaterThan(0);

    for (const key of Object.keys(INDEX_NOTES)) {
      expect(categoryLabels.has(key), `\`${key}\` is a CATEGORY LABEL. A note keyed on a category `
        + 'annotates that line for every agent holding any tool in it, so the entry\'s cost stops '
        + 'being one tool and becomes one grant').toBe(false);
      expect(everyToolName.has(key), `\`${key}\` is not a tool in any category, so no index line `
        + 'can ever carry it — the note is dead weight in the cached prefix').toBe(true);
    }
  });

  it('the phrase rides the name: an index without the annotated tool does not carry it', () => {
    // Synthetic grant: shows end to end that a note rides its tool name through the renderer.
    const without = generateToolIndex(makeTools(['load_tool_docs', 'file_read']), ['load_tool_docs']);
    expect(without, 'the synthetic grant did not render a Meta line, so this is blind')
      .toContain('**Meta:** `load_tool_docs`\n');
    expect(without, 'the annotation appeared on an index that does not list the annotated tool')
      .not.toContain('the Dojo itself');
    // Positive control: the renderer annotates at all, so the check above is not vacuous.
    const with_ = generateToolIndex(makeTools(['load_tool_docs', 'dojo_report']), ['load_tool_docs']);
    expect(with_, 'the annotation is gone entirely').toContain('the Dojo itself');
  });
});

// Both directions cost real tokens if the predicate drifts, so each is pinned.

describe('PART 6 — the seven-reflex block follows the three names its predicate reads', () => {
  const THREE = ['work_open', 'file_append', 'scratchpad_set'];
  const ALL = ['load_tool_docs', ...THREE, 'file_read'];

  it('RENDERS for an agent holding all three — the structured block, not the paragraph', () => {
    const index = generateToolIndex(makeTools(ALL), ['load_tool_docs', ...THREE]);
    expect(index).toContain('**Seven reflexes worth building:**');
    // A sample of the block's own bullets, so "renders" means the reflexes and not just the heading.
    expect(index).toContain('**Document > memory.**');
    expect(index).toContain('**Default ON tracker');
    expect(index).toContain('**Never read a timestamp without a timezone label.**');
    // The short paragraph is the other arm of the same `else`, so it is not also emitted.
    expect(index).not.toContain('**Before defaulting to `exec`**, scan the index below for a purpose-built tool that fits the task');
  });

  it.each(THREE)('does NOT render when %s is missing from the always-loaded head', (dropped) => {
    const head = ['load_tool_docs', ...THREE.filter((n) => n !== dropped)];
    const index = generateToolIndex(makeTools(ALL), head);
    expect(index).not.toContain('**Seven reflexes worth building:**');
    expect(index).not.toContain('**Document > memory.**');
    // The other arm is what such an agent gets, and it is still a complete instruction.
    expect(index).toContain('Tools listed below by category.');
    expect(index).toContain('**Before defaulting to `exec`**');
  });

  it('reads the HEAD it is handed, not the tool universe — the T85 knock-on, asserted', () => {
    // The tools exist but none is in the always-loaded head, so the block must not render.
    const index = generateToolIndex(makeTools(ALL), ['load_tool_docs']);
    expect(index).not.toContain('**Seven reflexes worth building:**');
  });
});


describe('test-2 rank 7: every held user_ twin is named literally, in declared order', () => {
  it('the full-access mirrored map: R6 completeness now holds for the mirrored twins too', () => {
    const tools = makeTools(ALL_ACCESS_MIRRORED_NAMES);
    assertEveryNameAppearsLiterally(tools, generateToolIndex(tools, ALWAYS_LOADED_MIRRORED));
  });

  it('THE INCIDENT: both forms held, and user_gmail_list_labels is on the page', () => {
    const output = generateToolIndex(makeTools(['load_tool_docs', ...GMAIL_ALL, 'user_gmail_search', 'user_gmail_label', 'user_gmail_create_label', 'user_gmail_list_labels']), ['load_tool_docs']);
    expect(output).toContain('`user_gmail_list_labels`');
    expect(output).toMatch(/\*\*User-account variants \(4\):\*\*[^\n]*`user_gmail_search`, `user_gmail_label`, `user_gmail_list_labels`, `user_gmail_create_label`/);
  });

  it('the order is the categories\' declared order, whatever order the tools arrive in', () => {
    const names = ['load_tool_docs', 'gmail_search', 'calendar_create', 'gmail_label', 'user_calendar_create', 'user_gmail_label', 'user_gmail_search'];
    const a = generateToolIndex(makeTools(names), ['load_tool_docs']);
    const b = generateToolIndex(makeTools([...names].reverse()), ['load_tool_docs']);
    expect(a).toBe(b);
    expect(a).toMatch(/`user_gmail_search`, `user_gmail_label`, `user_calendar_create`/);
  });

  it('nothing volatile: the line is a function of the held names only (byte-identical across calls)', () => {
    const tools = makeTools(ALL_ACCESS_MIRRORED_NAMES);
    expect(generateToolIndex(tools, ALWAYS_LOADED_MIRRORED)).toBe(generateToolIndex(tools, ALWAYS_LOADED_MIRRORED));
  });
});
