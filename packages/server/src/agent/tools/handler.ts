
import type { ToolCall, ToolErrorCode } from '@dojo/shared';

export interface ToolHandlerContext {
  agentId: string;
  /** `name` is post-alias, `args` repaired and validated; `toolCall` is the call as written (saved-login names unfilled), for the picture side channel and the `exec`/`shell` command label. */
  name: string;
  args: Record<string, unknown>;
  callId: string;
  toolCall: ToolCall;
  /** Extra environment values for the child process, set by the saved-login fill. */
  env?: Record<string, string>;
}

/** What a handler returns: a value, never a ToolResult or early return, so the result cap and audit run. */
export interface ToolHandlerOutcome {
  content: string;
  isError: boolean;
  errorCode?: ToolErrorCode;
  /** A send whose words went but a file did not: it has not fully answered the person. */
  missedFile?: true;
  /** The files of a send that went, or that the channel holds: none of them is to go again. */
  goneFiles?: string[];
}

export type ToolHandler = (ctx: ToolHandlerContext) => Promise<ToolHandlerOutcome>;

export type ToolHandlerMap = Readonly<Record<string, ToolHandler>>;
