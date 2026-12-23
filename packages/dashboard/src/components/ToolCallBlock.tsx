import { useState } from 'react';
import { Icon, type IconName } from './ui';
import { classifyTool } from '@dojo/shared';
import { deriveChipLabel } from '../lib/tool-display';
import { withoutFence } from '../lib/channel-display';

// ── Tool Call Card (assistant used a tool) ──

interface ToolCallCardProps {
  name: string;
  input: Record<string, unknown>;
}

// An icon for the tools worth their own; the rest get the one of their class.
const toolIcons: Record<string, IconName> = {
  exec: 'code',
  file_read: 'file',
  file_write: 'file',
  file_list: 'file',
  use_technique: 'book',
  save_technique: 'book',
  list_techniques: 'book',
  publish_technique: 'book',
  update_technique: 'book',
  web_fetch: 'globe',
  spawn_agent: 'person',
  kill_agent: 'x',
  send_to_agent: 'mail',
  broadcast_to_group: 'mail',
  work_open: 'list',
  work_update: 'list',
  work_note: 'list',
};

const CLASS_ICONS: Record<ReturnType<typeof classifyTool>, IconName> = {
  'effectful-action': 'tune',
  retrieval: 'search',
  delivery: 'send',
  bookkeeping: 'more',
};

// The bucket fallback reads the call's arguments, like every other client site,
// so a reminder gets the effectful gear rather than the bookkeeping dot.
function iconFor(name: string, input: Record<string, unknown>): IconName {
  return toolIcons[name] ?? CLASS_ICONS[classifyTool(name, input)];
}

function toolSummary(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case 'exec':
      return String(input.command ?? '');
    case 'file_read':
    case 'file_write':
    case 'file_list':
      return String(input.path ?? '');
    case 'use_technique':
      return String(input.name ?? '');
    case 'save_technique':
      return String(input.display_name ?? input.name ?? '');
    case 'publish_technique':
    case 'update_technique':
      return String(input.name ?? '');
    case 'list_techniques':
      return input.tag ? `tag: ${input.tag}` : 'all';
    case 'web_search':
      return String(input.query ?? '');
    case 'web_fetch':
      return String(input.url ?? '');
    case 'spawn_agent':
      return String(input.name ?? '');
    case 'send_to_agent':
      return String(input.agent ?? input.agent_id ?? '').slice(0, 20);
    case 'broadcast_to_group':
      return `group: ${String(input.group_id ?? '').slice(0, 12)}`;
    // One verb, several operations, so the summary reads the discriminator.
    case 'work_open':
      return String(input.title ?? input.what ?? input.description ?? '');
    case 'work_update':
      return input.status
        ? `${String(input.task_id ?? input.project_id ?? '').slice(0, 8)} → ${input.status}`
        : `${String(input.action ?? 'list')} ${String(input.task_id ?? input.project_id ?? '').slice(0, 8)}`.trim();
    case 'work_note':
      return String(input.task_id ?? '').slice(0, 8);
    default:
      return Object.keys(input).slice(0, 3).join(', ');
  }
}

export const ToolCallCard = ({ name, input }: ToolCallCardProps) => {
  const [showRaw, setShowRaw] = useState(false);
  const icon = iconFor(name, input);
  const summary = toolSummary(name, input);
  // Same payload-derived headline the pill chips use (exec -> the base
  // command), so both display modes agree; the true name is one click away.
  const headline = deriveChipLabel(name, input);

  return (
    <div className="my-1.5 round-s border border-hair overflow-hidden">
      <button
        type="button"
        className="w-full text-left flex items-center gap-2 px-3 py-1.5 cursor-pointer transition-colors"
        aria-expanded={showRaw}
        onClick={() => setShowRaw(!showRaw)}
      >
        <Icon name={icon} small className="text-ink-3" />
        <span className="t-field text-ink-2">{headline}</span>
        <span className="t-value text-ink-3 truncate min-w-0 flex-1" data-tip={summary}>
          {summary}
        </span>
        <span className="t-desc text-ink-3 shrink-0">{showRaw ? '-' : '+'}</span>
      </button>
      {showRaw && (
        <pre className="px-3 py-2 t-value text-ink-2 border-t border-hair overflow-x-auto max-h-48 overflow-y-auto whitespace-pre-wrap break-all">
          {JSON.stringify(input, null, 2)}
        </pre>
      )}
    </div>
  );
};

// ── Tool Result Block (result from a tool execution) ──

interface ToolResultBlockProps {
  toolUseId: string;
  content: string;
  isError: boolean;
}

const TRUNCATE_LENGTH = 600;

export const ToolResultBlock = ({ content: raw, isError }: ToolResultBlockProps) => {
  const [expanded, setExpanded] = useState(false);
  // The owner sees the tool's text as it arrived, without the agent's fence lines.
  const content = withoutFence(raw);
  const isTruncated = content.length > TRUNCATE_LENGTH && !expanded;
  const displayContent = isTruncated ? content.slice(0, TRUNCATE_LENGTH) : content;

  return (
    <div
      className={`my-1.5 round-s border overflow-hidden ${
        isError
          ? 'border-error-line bg-error-soft'
          : 'border-good-line bg-good-soft'
      }`}
    >
      <div className="px-3 py-1 flex items-center gap-1.5">
        <span className={`t-field ${isError ? 'text-error-ink' : 'text-good-ink'}`}>
          {isError ? 'error' : 'result'}
        </span>
      </div>
      <pre
        className={`px-3 pb-2 t-value whitespace-pre-wrap break-words max-h-64 overflow-y-auto ${
          isError ? 'text-error-ink' : 'text-ink-2'
        }`}
      >
        {displayContent}
      </pre>
      {content.length > TRUNCATE_LENGTH && (
        <button
          onClick={() => setExpanded(!expanded)}
          className="w-full px-3 py-1 t-desc text-ink-3 hover:text-ink-2 border-t border-hair transition-colors"
        >
          {expanded ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  );
};
