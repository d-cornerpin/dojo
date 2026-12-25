// A stored message's content as a person would read it: plain text, or the provider-shaped JSON block array
// stored for tool work (a result's tool name comes from the call it answers, collected by `toolNamesIn`).

import { contentBlocksOf } from '@dojo/shared';

interface Block { type?: string; text?: unknown }

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b) => (b && typeof b === 'object' && typeof (b as Block).text === 'string' ? (b as Block).text as string : '')).filter(Boolean).join('\n');
  return '';
}

/** tool call id → tool name, over every block-array row given. */
export function toolNamesIn(contents: readonly string[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const c of contents) for (const b of contentBlocksOf(c) ?? []) {
    if (b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') names.set(b.id, b.name);
  }
  return names;
}

/** The readable text of one stored message. */
export function messageText(content: string, toolNames: Map<string, string> = new Map()): string {
  const blocks = contentBlocksOf(content);
  if (!blocks) return content;
  return blocks.map((b) => {
    if (b.type === 'text') return typeof b.text === 'string' ? b.text : '';
    if (b.type === 'tool_use') return `calls ${String(b.name)} ${JSON.stringify(b.input ?? {})}`;
    if (b.type === 'tool_result') {
      const name = typeof b.tool_use_id === 'string' ? toolNames.get(b.tool_use_id) ?? 'tool' : 'tool';
      return `${name} (${b.is_error ? 'error' : 'ok'}): ${resultText(b.content)}`;
    }
    return `[${b.type}]`;
  }).filter(Boolean).join('\n');
}

/** The tool name and text of every failed tool result in one stored message; empty for plain text and successes. */
export function failedResults(content: string, toolNames: Map<string, string> = new Map()): Array<{ tool: string; text: string }> {
  return (contentBlocksOf(content) ?? [])
    .filter((b) => b.type === 'tool_result' && b.is_error)
    .map((b) => ({ tool: typeof b.tool_use_id === 'string' ? toolNames.get(b.tool_use_id) ?? 'tool' : 'tool', text: resultText(b.content) }));
}
