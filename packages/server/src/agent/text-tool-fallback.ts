// The text-based tool-call fallback for models that print a tool call as text instead of
// using the structured mechanism. A call is taken ONLY when its name is a tool this very call
// offered; a JSON or tag example inside an ordinary answer (a package.json, a quoted
// `<tool_call>` tag) is the answer, and stays in the reply untouched.
import type { ToolCall } from '@dojo/shared';
import { createLogger } from '../logger.js';
import type { ToolDefinition } from './tools/types.js';

const logger = createLogger('text-tool-fallback');

/** How each written form the reader takes begins, the `json` fence apart. */
const TRIGGERS = ['<invoke name="', '<tool_call>', '<|tool_call>', '<function_call', '<minimax:tool_call>'];
const FENCED = /```json\s*(\{[\s\S]*?\})\s*```/g;
/** The id mark of a fenced call written beside words of the answer: it may be an example, so it is held once. */
export const BESIDE_WORDS_ID = 'text_tool_beside_';

/** The one rule for both text-call paths: a call is taken only when its name was offered on this call. */
export function isOfferedTool(offered: ReadonlySet<string>, name: string): boolean {
  if (offered.has(name)) return true;
  logger.debug('Text tool call skipped: not a tool this call offered', { tool: name });
  return false;
}

/** What a call's arguments are, from the value its text parsed to: a plain object is kept, `null` means no arguments, any other value is unreadable arguments. */
export function toolCallArguments(parsed: unknown, raw: string): Record<string, unknown> {
  if (parsed === null) return {};
  if (typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  return { __malformed_args: raw.slice(0, 500) };
}

/** `block`, stepping over a code fence that stands beside words of the answer: that is an example, matched first as
 *  group 1. `reply` is offered only when a reply is required, and a required reply is read fenced or not. */
function outsideExamples(text: string, offered: ReadonlySet<string>, block: RegExp): RegExp {
  const fence = /^[ \t]*```[\s\S]*?^[ \t]*```/gm;
  const beside = !offered.has('reply') && text.replace(fence, '').trim();
  return new RegExp(`(${beside ? fence.source : ''})${beside ? '|' : ''}${block.source}`, 'gm');
}

/** The one reader of the `<tool_call>` form; unreadable arguments carry `__malformed_args`, which the tool door refuses. */
export function parseToolCallsFromText(text: string, offered: ReadonlySet<string>, idPrefix: string): { cleanText: string; toolCalls: ToolCall[] } {
  const toolCalls: ToolCall[] = [];
  const block = /<tool_call>\s*<name>([\s\S]*?)<\/name>\s*<arguments>([\s\S]*?)<\/arguments>\s*<\/tool_call>/;
  const cleanText = text.replace(outsideExamples(text, offered, block), (whole, example: string, rawName: string, rawArgs: string) => {
    const name = rawName?.trim();
    if (example || !isOfferedTool(offered, name)) return whole;
    const raw = rawArgs.trim();
    let args: Record<string, unknown>;
    try { args = toolCallArguments(JSON.parse(raw), raw); } catch {
      logger.warn('Failed to parse tool call arguments', { name, rawLength: raw.length });
      args = { __malformed_args: raw.slice(0, 500) };
    }
    toolCalls.push({ id: `${idPrefix}${toolCalls.length}`, name, arguments: args });
    return '';
  });
  return { cleanText: toolCalls.length > 0 ? cleanText.trim() : cleanText, toolCalls };
}

/** Formats tool definitions into the prompt as text; the model answers with <tool_call> XML blocks. */
export function formatToolsForPrompt(tools: ToolDefinition[]): string {
  if (tools.length === 0) return '';

  const toolDescriptions = tools.map(t => {
    const params = t.input_schema.properties
      ? Object.entries(t.input_schema.properties as Record<string, { type: string; description?: string }>)
          .map(([name, prop]) => `  - ${name} (${prop.type}): ${prop.description ?? ''}`)
          .join('\n')
      : '  (no parameters)';
    const required = (t.input_schema.required as string[])?.join(', ') || 'none';
    return `### ${t.name}\n${t.description}\nParameters:\n${params}\nRequired: ${required}`;
  }).join('\n\n');

  return `\n\n## Available Tools

You have access to the following tools. To call a tool, respond with an XML block like this:

<tool_call>
<name>tool_name</name>
<arguments>
{"param1": "value1", "param2": "value2"}
</arguments>
</tool_call>

You may call multiple tools in one response. After tool results are returned, continue with your response.

${toolDescriptions}`;
}

export function extractTextToolCalls(
  fullText: string,
  offeredNames: Iterable<string>,
): { toolCalls: ToolCall[]; cleanText: string } {
  const offered = new Set(offeredNames);
  const toolCalls: ToolCall[] = [];
  if (offered.size === 0
    || !(TRIGGERS.some(t => fullText.includes(t)) || /```json\s*\{\s*"name"\s*:/.test(fullText))) {
    return { toolCalls, cleanText: fullText };
  }
  const pushIfOffered = (name: string, args: Record<string, unknown>, idPrefix = 'text_tool_'): void => {
    if (!isOfferedTool(offered, name)) return;
    toolCalls.push({ id: `${idPrefix}${toolCalls.length}`, name, arguments: args });
  };

  // Pattern 1: <invoke name="tool"><parameter name="key">value</parameter></invoke>
  const invokeRegex = /<invoke name="([^"]+)">([\s\S]*?)<\/invoke>/g;
  let match;
  while ((match = invokeRegex.exec(fullText)) !== null) {
    const args: Record<string, unknown> = {};
    const paramRegex = /<parameter name="([^"]+)">([\s\S]*?)<\/parameter>/g;
    let paramMatch;
    while ((paramMatch = paramRegex.exec(match[2])) !== null) {
      const val = paramMatch[2].trim();
      try { args[paramMatch[1]] = JSON.parse(val); } catch { args[paramMatch[1]] = val; }
    }
    pushIfOffered(match[1], args);
  }
  // Pattern 2: <tool_call><name>tool</name><arguments>{...}</arguments></tool_call>
  if (toolCalls.length === 0) toolCalls.push(...parseToolCallsFromText(fullText, offered, 'text_tool_').toolCalls);
  // Pattern 3: ```json\n{"name": "tool", "arguments": {...}}\n```
  let fencedAccepted = false;
  if (toolCalls.length === 0) {
    const beside = !offered.has('reply') && fullText.replace(FENCED, '').trim() !== '';
    const jsonBlockRegex = new RegExp(FENCED.source, 'g');
    let jbMatch;
    while ((jbMatch = jsonBlockRegex.exec(fullText)) !== null) {
      try {
        const obj = JSON.parse(jbMatch[1]);
        if (obj.name && typeof obj.name === 'string') {
          const before = toolCalls.length;
          pushIfOffered(obj.name, (obj.arguments ?? obj.parameters ?? {}) as Record<string, unknown>, beside ? BESIDE_WORDS_ID : undefined);
          if (toolCalls.length > before && !beside) fencedAccepted = true;
        }
      } catch { /* not valid JSON tool call */ }
    }
  }
  // Pattern 4: <function_call name="tool" arguments='{"key": "value"}' />
  if (toolCalls.length === 0) {
    const fcRegex = /<function_call\s+name="([^"]+)"\s+arguments='([^']*)'\s*\/>/g;
    let fcMatch;
    while ((fcMatch = fcRegex.exec(fullText)) !== null) {
      let fcArgs: Record<string, unknown> = {};
      try { fcArgs = JSON.parse(fcMatch[2]); } catch { /* skip */ }
      pushIfOffered(fcMatch[1], fcArgs);
    }
  }
  // Pattern 5: <|tool_call>call:tool_name(key="value", ...)<tool_call|>  (Qwen/DeepSeek-derived)
  if (toolCalls.length === 0) {
    const pipeRegex = /<\|tool_call>call:(\w+)\(([^)]*)\)<(?:tool_call\||\|tool_call)>/g;
    let pipeMatch;
    while ((pipeMatch = pipeRegex.exec(fullText)) !== null) {
      const rawArgs = pipeMatch[2];
      const args: Record<string, unknown> = {};
      for (const pair of rawArgs.matchAll(/(\w+)="([^"]*)"/g)) args[pair[1]] = pair[2];
      for (const pair of rawArgs.matchAll(/(\w+)=([^,)"]+)/g)) {
        if (!(pair[1] in args)) args[pair[1]] = pair[2].trim();
      }
      pushIfOffered(pipeMatch[1], args);
    }
  }

  if (toolCalls.length === 0) return { toolCalls, cleanText: fullText };
  let cleanText = fullText.replace(/<minimax:tool_call>[\s\S]*?<\/minimax:tool_call>/g, '')
    .replace(/<invoke name="[^"]*">[\s\S]*?<\/invoke>/g, '')
    .replace(outsideExamples(fullText, offered, /<tool_call>[\s\S]*?<\/tool_call>/), (_, example?: string) => example ?? '')
    .replace(/<\|tool_call>[\s\S]*?<(?:tool_call\||\|tool_call)>/g, '')
    .replace(/<function_call[^>]*\/>/g, '');
  // A fenced block goes only when it was itself the whole-answer call; any other ```json block is the answer.
  if (fencedAccepted) {
    cleanText = cleanText.replace(new RegExp(FENCED.source, 'g'), (block, body: string) => {
      try {
        const obj = JSON.parse(body);
        return obj && typeof obj.name === 'string' && offered.has(obj.name) ? '' : block;
      } catch { return block; }
    });
  }
  return { toolCalls, cleanText: cleanText.trim() };
}

/** Holds the stream back from anything that may open a written call, until the answer has been read for calls.
 *  A call tag holds to the end; a `json` block goes out once it closes with no tag in it and no call read from it. */
export function writtenCallHold(show?: (text: string) => void, offered: string[] = []) {
  const openings = [...TRIGGERS, '```json'];
  const fence = /^[ \t]*```[ \t]*\n/gm;   // a closing line, never the opening of a next block
  let seen = '';
  let shown = 0;
  let from = 0;   // openings before this were cleared with their `json` block
  const upTo = (end: number): void => {
    if (end > shown) { show?.(seen.slice(shown, end)); shown = end; }
  };
  return {
    push(chunk: string): void {
      seen += chunk;
      for (let found; (found = openings.map(o => seen.indexOf(o, from)).filter(i => i >= 0)).length > 0;) {
        const open = Math.min(...found);
        upTo(open);
        if (!seen.startsWith('```', open)) return;
        fence.lastIndex = open + 3;
        if (!fence.test(seen)) return;
        const end = fence.lastIndex;
        if (TRIGGERS.some(t => seen.slice(open, end).includes(t)) || extractTextToolCalls(seen.slice(0, end), offered).toolCalls.length > 0) return;
        upTo(end);
        from = end;
      }
      let tail = Math.max(0, seen.length - 20);   // a piece may end inside an opening
      while (tail < seen.length && !openings.some(o => o.startsWith(seen.slice(tail)))) tail++;
      upTo(tail);
    },
    /** `words` is the answer without the calls read from it; none means no call was read and the rest goes out whole. */
    end(words?: string): void {
      if (words === undefined) return upTo(seen.length);
      const said = seen.slice(0, shown).trim();
      if (words.startsWith(said) && words.length > said.length) show?.(words.slice(said.length));
    },
  };
}
