// The text-based tool-call fallback for models that print a tool call as text instead of
// using the structured mechanism. A call is taken ONLY when its name is a tool this very call
// offered; a JSON or tag example inside an ordinary answer (a package.json, a quoted
// `<tool_call>` tag) is the answer, and stays in the reply untouched.
import type { ToolCall } from '@dojo/shared';
import { createLogger } from '../logger.js';
import { singleToolName } from '../tools/aliases.js';
import type { ToolDefinition } from './tools/types.js';

const logger = createLogger('text-tool-fallback');

/** How each written form the reader takes begins, the `json` fence apart. */
const TRIGGERS = ['<invoke name="', '<tool_call>', '<|tool_call>', '<function_call', '<minimax:tool_call>'];
const FENCED = /```json\s*(\{[\s\S]*?\})\s*```/g;

/** True when the text holds the opening of a written call, closed or not. */
export function opensWrittenCall(text: string): boolean {
  return TRIGGERS.some(t => text.includes(t)) || /```json\s*\{\s*"name"\s*:/.test(text);
}
/** The id mark of a call quoted beside words of the answer: it may be an example, so it is held once. */
export const BESIDE_WORDS_ID = 'text_tool_beside_';

/** The one rule for both text-call paths: a call is taken only when its name was offered on this call. */
export function isOfferedTool(offered: ReadonlySet<string>, name: string): boolean {
  if (offered.has(singleToolName(name))) return true;
  logger.debug('Text tool call skipped: not a tool this call offered', { tool: name });
  return false;
}

/** What a call's arguments are, from the value its text parsed to: a plain object is kept, `null` means no arguments, any other value is unreadable arguments. */
export function toolCallArguments(parsed: unknown, raw: string): Record<string, unknown> {
  if (parsed === null) return {};
  if (typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  return { __malformed_args: raw.slice(0, 500) };
}

/** One whole call of each tag form; the openings are strict, so a sentence naming a tag starts none. */
const TAG_CALL = new RegExp([
  /<tool_call>\s*<(?:name>|function=)[\s\S]*?<\/tool_call>/,
  /<invoke name="[^"]*">\s*(?:<parameter [\s\S]*?)?<\/invoke>/,
  /<\|tool_call>call:[\w.]+\([^)]*\)<(?:tool_call\||\|tool_call)>/,
  /<function_call\s+name="[^"]+"\s+arguments='[^']*'\s*\/>/,
].map(r => r.source).join('|'), 'g');
const QUOTED = /^[ \t]*```[\s\S]*?^[ \t]*```|`[^`\n]*`/gm;
const MARK = /\0(\d+)\0/g;

/** A call quoted in a code fence or span, beside words of the answer, is an example: `said` holds a mark in its
 *  place. Whole calls are marked before the code is looked for, so a fence in a call's arguments is not one.
 *  `reply` is offered only when a reply is required, and a required reply is read quoted or not. */
function setExamplesAside(text: string, offered: ReadonlySet<string>) {
  const calls: string[] = [];
  const bare = text.replace(TAG_CALL, (call) => `\0${calls.push(call) - 1}\0`);
  const beside = !offered.has('reply') && bare.replace(QUOTED, '').trim() !== '';
  const quoted = new Set(beside ? [...bare.matchAll(QUOTED)].flatMap(span => [...span[0].matchAll(MARK)].map(m => m[1])) : []);
  return {
    said: bare.replace(MARK, (mark, i: string) => (quoted.has(i) ? mark : calls[Number(i)])),
    examples: [...quoted].map(i => calls[Number(i)]),
    restore: (read: string) => read.replace(MARK, (mark, i: string) => calls[Number(i)] ?? mark),
  };
}

/** Arguments written one tag each, kept as the text written: the tool door reads a number, list or object by its schema. */
function taggedArguments(body: string, parameter: RegExp, opening: RegExp): Record<string, unknown> {
  const written = [...body.matchAll(parameter)];
  // A value in which its own form opens another tag lost a closing tag.
  if (written.some(([, , value]) => opening.test(value))) return { __malformed_args: body.trim().slice(0, 500) };
  return Object.fromEntries(written.map(([, key, value]) => [key, value.replace(/^\r?\n|\r?\n$/g, '')]));
}

const BLOCK = /<tool_call>\s*(?:<name>([\s\S]*?)<\/name>\s*<arguments>([\s\S]*?)<\/arguments>|<function=([^>\s]+)>([\s\S]*?)<\/function>)\s*<\/tool_call>/g;
// A closing tag ends a value only where the next parameter or the call's end follows, so a value may show one.
const FUNCTION_PARAMETER = /<parameter=([^>\s]+)>([\s\S]*?)<\/parameter>(?=\s*(?:<parameter=|$))/g;
const FUNCTION_OPENING = /^\s*(?:<parameter=|<function=|<tool_call>\s*<function=)/m;
const BLOCK_START = /<tool_call>\s*<(?:name>|function=)/;
const INVOKE = /<invoke name="([^"]+)">([\s\S]*?)<\/invoke>/g;

/** The one reader of the `<tool_call>` forms; unreadable arguments carry `__malformed_args`, which the tool door refuses. */
function readBlocks(said: string, offered: ReadonlySet<string>, idPrefix: string): { rest: string; toolCalls: ToolCall[] } {
  const toolCalls: ToolCall[] = [];
  const rest = said.replace(BLOCK, (whole, rawName?: string, rawArgs?: string, fnName?: string, body?: string) => {
    const name = (fnName ?? rawName!).trim();
    if (!isOfferedTool(offered, name)) return whole;
    const raw = (body ?? rawArgs!).trim();
    let args: Record<string, unknown>;
    if (body !== undefined) {
      // Words left between the parameters are a half-written one: refused, never run without it.
      args = body.replace(FUNCTION_PARAMETER, '').trim() ? { __malformed_args: raw.slice(0, 500) } : taggedArguments(body, FUNCTION_PARAMETER, FUNCTION_OPENING);
    } else {
      try { args = toolCallArguments(JSON.parse(raw), raw); } catch {
        logger.warn('Failed to parse tool call arguments', { name, rawLength: raw.length });
        args = { __malformed_args: raw.slice(0, 500) };
      }
    }
    toolCalls.push({ id: `${idPrefix}${toolCalls.length}`, name, arguments: args });
    return '';
  });
  return { rest, toolCalls };
}

export function parseToolCallsFromText(text: string, offered: ReadonlySet<string>, idPrefix: string): { cleanText: string; toolCalls: ToolCall[] } {
  const { said, restore } = setExamplesAside(text, offered);
  const { rest, toolCalls } = readBlocks(said, offered, idPrefix);
  return { cleanText: toolCalls.length > 0 ? restore(rest).trim() : text, toolCalls };
}

/** The calls written in a tag form: those of the first form that holds an offered one. */
function readTagCalls(text: string, offered: ReadonlySet<string>, idPrefix: string): ToolCall[] {
  const toolCalls: ToolCall[] = [];
  const pushIfOffered = (name: string, args: Record<string, unknown>): void => {
    if (!isOfferedTool(offered, name)) return;
    toolCalls.push({ id: `${idPrefix}${toolCalls.length}`, name, arguments: args });
  };

  // <invoke name="tool"><parameter name="key">value</parameter></invoke>
  const readInvokes = (said: string): void => {
    for (const [, name, body] of said.matchAll(INVOKE)) {
      pushIfOffered(name, taggedArguments(body, /<parameter name="([^"]+)">([\s\S]*?)<\/parameter>/g, /^\s*<(?:parameter|invoke) name="/m));
    }
  };
  // <tool_call><name>tool</name><arguments>{...}</arguments></tool_call>, or <function=tool><parameter=key> inside it
  const readTagged = (said: string): void => { toolCalls.push(...readBlocks(said, offered, idPrefix).toolCalls); };
  // The form that opens first is read; the other only outside its calls, so an example inside a value never runs.
  const block = text.search(BLOCK_START);
  const invoke = text.search(/<invoke name="/);
  const blocksFirst = block >= 0 && (invoke < 0 || block < invoke);
  (blocksFirst ? readTagged : readInvokes)(text);
  if (toolCalls.length === 0) (blocksFirst ? readInvokes : readTagged)(text.replace(blocksFirst ? BLOCK : INVOKE, ''));
  // <function_call name="tool" arguments='{"key": "value"}' />
  if (toolCalls.length === 0) {
    for (const [, name, raw] of text.matchAll(/<function_call\s+name="([^"]+)"\s+arguments='([^']*)'\s*\/>/g)) {
      let args: Record<string, unknown> = {};
      try { args = JSON.parse(raw); } catch { /* skip */ }
      pushIfOffered(name, args);
    }
  }
  // <|tool_call>call:tool_name(key="value", ...)<tool_call|>  (Qwen/DeepSeek-derived)
  if (toolCalls.length === 0) {
    for (const [, name, rawArgs] of text.matchAll(/<\|tool_call>call:([\w.]+)\(([^)]*)\)<(?:tool_call\||\|tool_call)>/g)) {
      const args: Record<string, unknown> = {};
      for (const pair of rawArgs.matchAll(/(\w+)="([^"]*)"/g)) args[pair[1]] = pair[2];
      for (const pair of rawArgs.matchAll(/(\w+)=([^,)"]+)/g)) {
        if (!(pair[1] in args)) args[pair[1]] = pair[2].trim();
      }
      pushIfOffered(name, args);
    }
  }
  return toolCalls;
}

/** Formats tool definitions into the prompt as text; the model answers with <tool_call> XML blocks. */
export function formatToolsForPrompt(tools: ToolDefinition[]): string {
  if (tools.length === 0) return '';

  const toolDescriptions = tools
    .map(t => `### ${t.name}\n${t.description}\nParameters (JSON Schema): ${JSON.stringify(t.input_schema)}`)
    .join('\n\n');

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
  if (offered.size === 0 || !opensWrittenCall(fullText)) {
    return { toolCalls: [], cleanText: fullText };
  }
  const { said, examples, restore } = setExamplesAside(fullText, offered);
  const toolCalls = readTagCalls(said, offered, 'text_tool_');
  // ```json\n{"name": "tool", "arguments": {...}}\n```
  let fencedAccepted = false;
  if (toolCalls.length === 0) {
    const beside = !offered.has('reply') && fullText.replace(FENCED, '').trim() !== '';
    for (const [, body] of fullText.matchAll(FENCED)) {
      try {
        const obj = JSON.parse(body);
        if (typeof obj.name !== 'string' || !isOfferedTool(offered, obj.name)) continue;
        toolCalls.push({ id: `${beside ? BESIDE_WORDS_ID : 'text_tool_'}${toolCalls.length}`, name: obj.name, arguments: (obj.arguments ?? obj.parameters ?? {}) as Record<string, unknown> });
        fencedAccepted = !beside;
      } catch { /* not valid JSON tool call */ }
    }
  }
  // A quoted call in another form than the taught one may be meant: held once, like the fenced JSON one.
  if (toolCalls.length === 0) {
    const others = examples.filter(e => !e.startsWith('<tool_call>')).join('\n');
    return { toolCalls: readTagCalls(others, offered, BESIDE_WORDS_ID), cleanText: fullText };
  }

  let cleanText = said.replace(/<minimax:tool_call>[\s\S]*?<\/minimax:tool_call>/g, '')
    .replace(/<invoke name="[^"]*">[\s\S]*?<\/invoke>/g, '')
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '')
    .replace(/<\|tool_call>[\s\S]*?<(?:tool_call\||\|tool_call)>/g, '')
    .replace(/<function_call[^>]*\/>/g, '');
  // A fenced block goes only when it was itself the whole-answer call; any other ```json block is the answer.
  if (fencedAccepted) {
    cleanText = cleanText.replace(new RegExp(FENCED.source, 'g'), (block, body: string) => {
      try {
        const obj = JSON.parse(body);
        return obj && typeof obj.name === 'string' && offered.has(singleToolName(obj.name)) ? '' : block;
      } catch { return block; }
    });
  }
  return { toolCalls, cleanText: restore(cleanText).trim() };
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
