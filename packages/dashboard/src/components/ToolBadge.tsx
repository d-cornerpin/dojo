// One tool call as a small button; opening it shows the call's arguments and its result.
import { useState } from 'react';
import { classifyTool } from '@dojo/shared';
import { isBackgroundTurnRow, parseMessageContent } from '../lib/message-content';
import { toolResultText } from '../lib/tool-result-text';
import { Button } from './ui';
import { deriveChipLabel, toolFriendlyLabel } from '../lib/tool-display';
import { ToolCallCard, ToolResultBlock } from './ToolCallBlock';

export interface ToolChipData {
  key: string;
  name: string;
  // Pill text; defaults to `name`. Generic runner tools (exec,
  // applescript_run) carry a payload-derived label here via deriveChipLabel.
  label?: string;
  input: Record<string, unknown>;
  result?: string;
  isError?: boolean;
  /** The call has no result yet and its turn is still going. */
  running?: boolean;
}

// A label that is only the tool's raw name is said in plain words; a derived one (a command, an app) stays.
const chipLabel = (c: ToolChipData) => (c.label && c.label !== c.name ? c.label : toolFriendlyLabel(c.name, c.running));

const ToolChip = ({ chip }: { chip: ToolChipData }) => {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col items-start gap-1 min-w-0 max-w-full">
      <Button small className="trace" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className={`dot ${chip.isError ? 'dot--error' : ''}`} aria-hidden="true" />
        <span className="truncate min-w-0 first-letter:uppercase">{chipLabel(chip)}{chip.isError ? ' (failed)' : ''}</span>
      </Button>
      {open && (
        <div className="w-full max-w-[420px]">
          <ToolCallCard name={chip.name} input={chip.input} />
          {chip.result !== undefined && (
            <ToolResultBlock toolUseId="" content={chip.result} isError={!!chip.isError} />
          )}
        </div>
      )}
    </div>
  );
};

// A run of chips sharing one pill label collapses to one button with
// its count; clicking expands it inline into standalone ToolChips.
const GroupedToolChip = ({ name, members }: { name: string; members: ToolChipData[] }) => {
  const [expanded, setExpanded] = useState(false);
  if (expanded) {
    return <>{members.map((c) => <ToolChip key={c.key} chip={c} />)}</>;
  }
  const failed = members.filter((c) => c.isError).length;
  return (
    <Button
      small
      className="trace"
      aria-expanded={false}
      aria-label={`${name}, ${members.length} calls${failed > 0 ? `, ${failed} failed` : ''} (expand)`}
      onClick={() => setExpanded(true)}
    >
      <span className={`dot ${failed > 0 ? 'dot--error' : ''}`} aria-hidden="true" />
      <span className="truncate min-w-0 first-letter:uppercase">{name}{failed > 0 ? ` (${failed} failed)` : ''}</span>
      <span className="t-desc" aria-hidden="true">{members.length}</span>
    </Button>
  );
};

// Collapse same-LABEL chips within a row into groups, in first-appearance
// order. Keying on the displayed label (not the raw name) collapses repeated
// exec commands to one pill while different commands stay distinct.
// A label seen once stays a group of one (rendered as a plain ToolChip).
function groupChipsByLabel(chips: ToolChipData[]): Array<{ name: string; members: ToolChipData[] }> {
  const order: string[] = [];
  const byLabel = new Map<string, ToolChipData[]>();
  for (const c of chips) {
    const label = chipLabel(c);
    const existing = byLabel.get(label);
    if (existing) {
      existing.push(c);
    } else {
      byLabel.set(label, [c]);
      order.push(label);
    }
  }
  return order.map((name) => ({ name, members: byLabel.get(name)! }));
}

// A turn's calls as one left-aligned wrapping row; nothing when every call was bookkeeping.
export const ToolChipRow = ({ chips }: { chips: ToolChipData[] }) => chips.length === 0 ? null : (
  <div className="flex flex-wrap items-start gap-1.5 justify-start">
    {/* Groups repeat by label; the React key is the first member's stable key. */}
    {groupChipsByLabel(chips).map((g) =>
      g.members.length > 1 ? (
        <GroupedToolChip key={g.members[0].key} name={g.name} members={g.members} />
      ) : (
        <ToolChip key={g.members[0].key} chip={g.members[0]} />
      ),
    )}
  </div>
);

// dojo3: tool-only turns become one chip pill per visible tool (input + result); bookkeeping tools drop.
export interface ToolResultInfo { content: string; isError: boolean }

// A tool call whose result errored: the engine self-recovers, so a failed chip is noise outside Wordy mode.
const isErroredToolResult = (info?: ToolResultInfo): boolean => !!info?.isError;

export const toolChips = (
  msgs: Array<{ id: string; content: string; createdAt: string; conversationId?: string | null }>,
  resultById: Map<string, ToolResultInfo>,
  wordyMode: boolean,
  // Mid-run cutoff: the stamp lands at teardown; rows at/after the current trigger stay, then it governs.
  liveCutoff: string | null = null,
): ToolChipData[] =>
  msgs.flatMap((m) =>
    (!wordyMode && isBackgroundTurnRow(m) && !(liveCutoff && m.createdAt >= liveCutoff))
      ? []
    : (parseMessageContent(m.content).blocks ?? [])
      // Args are passed too; the @dojo/shared row-tier fold must pass them as well, or the row drops first.
      .filter((b) => b.type === 'tool_use' && b.name && classifyTool(b.name, b.input) !== 'bookkeeping')
      .filter((b) => wordyMode || !isErroredToolResult(b.id ? resultById.get(b.id) : undefined))
      .map((b, i): ToolChipData => {
        const res = b.id ? resultById.get(b.id) : undefined;
        const input = (b.input as Record<string, unknown>) ?? {};
        return {
          key: `${m.id}-${b.id ?? i}`,
          name: b.name ?? '',
          label: deriveChipLabel(b.name ?? '', input),
          input,
          result: res?.content,
          isError: res?.isError,
          running: !res && liveCutoff !== null && m.createdAt >= liveCutoff,
        };
      }),
  );

/** Each call's result, by the call's id, out of the tool rows. */
export const toolResultsOf = (messages: Array<{ role: string; content: string }>): Map<string, ToolResultInfo> => {
  const m = new Map<string, ToolResultInfo>();
  for (const msg of messages) {
    if (msg.role !== 'tool') continue;
    for (const block of parseMessageContent(msg.content).blocks ?? []) {
      if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
      m.set(block.tool_use_id, { content: toolResultText(block.content), isError: block.is_error === true });
    }
  }
  return m;
};
