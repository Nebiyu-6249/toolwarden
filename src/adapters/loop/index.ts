/**
 * Helpers for hand-written agent loops that use OpenAI-style or
 * Anthropic-style tool calls. They import no provider SDK: every type here is
 * structural.
 *
 * Calls in one batch run one after another, in the order the model made them,
 * because each call can change the session's context label.
 *
 * @packageDocumentation
 */

import type { CallResult, JsonValue, Session, ToolDescription } from '../../core/index.js';

/** A provider-neutral tool call. */
export interface ToolCallInput {
  /** The provider's id for this call, echoed back in the result message. */
  readonly id: string;
  readonly name: string;
  /** A JSON string, an object, or undefined. */
  readonly arguments: unknown;
}

/** The outcome of one provider-neutral tool call. */
export interface ToolCallOutcome {
  readonly id: string;
  readonly result: CallResult;
  /** `result.modelView` as text: strings as they are, anything else as JSON. */
  readonly content: string;
  /** True when the call was denied or the tool failed. */
  readonly isError: boolean;
}

/** Options for the `run*` helpers. */
export interface RunOptions {
  /** Passed to every `callTool`. An abort rejects the batch with `signal.reason`. */
  readonly signal?: AbortSignal;
}

/** Turn a model view into the text of a tool result message. */
export function modelViewText(view: JsonValue): string {
  return typeof view === 'string' ? view : JSON.stringify(view);
}

/**
 * Run tool calls through the session one after another.
 *
 * @returns One outcome per call, in the same order.
 */
export async function runToolCalls(
  session: Session,
  calls: readonly ToolCallInput[],
  options: RunOptions = {},
): Promise<ToolCallOutcome[]> {
  const outcomes: ToolCallOutcome[] = [];
  for (const call of calls) {
    const result = await session.callTool(call.name, call.arguments, {
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      toolCallId: call.id,
    });
    outcomes.push(
      Object.freeze({
        id: call.id,
        result,
        content: modelViewText(result.modelView),
        isError: result.status !== 'ok',
      }),
    );
  }
  return outcomes;
}

const ANY_OBJECT: Readonly<Record<string, unknown>> = Object.freeze({ type: 'object' });

function parametersOf(tool: ToolDescription): Readonly<Record<string, unknown>> {
  return tool.inputJsonSchema ?? ANY_OBJECT;
}

function withDescription<T extends object>(base: T, description: string | undefined): T {
  return description === undefined ? base : { ...base, description };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringOr(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

// OpenAI Chat Completions

/** A function tool definition for the OpenAI Chat Completions `tools` parameter. */
export interface OpenAIChatTool {
  readonly type: 'function';
  readonly function: {
    readonly name: string;
    readonly description?: string;
    readonly parameters: Readonly<Record<string, unknown>>;
  };
}

/** An entry of `message.tool_calls` in an OpenAI Chat Completions response. */
export interface OpenAIChatToolCallLike {
  readonly id: string;
  readonly type?: string;
  readonly function?: { readonly name: string; readonly arguments: string };
}

/** A `role: 'tool'` message answering one tool call. */
export interface OpenAIChatToolMessage {
  readonly role: 'tool';
  readonly tool_call_id: string;
  readonly content: string;
}

/** Describe the session's tools, including enabled built-ins, for Chat Completions. */
export function openAIChatTools(session: Session): OpenAIChatTool[] {
  return session.describeTools().map((tool) => ({
    type: 'function',
    function: withDescription(
      { name: tool.name, parameters: parametersOf(tool) },
      tool.description,
    ),
  }));
}

/**
 * Run the tool calls of one assistant message and build the `role: 'tool'`
 * messages to append. Calls without a `function` part (for example custom
 * tools) are answered with a denial for an unknown tool.
 */
export async function runOpenAIChatToolCalls(
  session: Session,
  toolCalls: readonly OpenAIChatToolCallLike[] | null | undefined,
  options: RunOptions = {},
): Promise<OpenAIChatToolMessage[]> {
  const calls = (toolCalls ?? []).map((call) => ({
    id: call.id,
    name: stringOr(call.function?.name, ''),
    arguments: call.function?.arguments,
  }));
  const outcomes = await runToolCalls(session, calls, options);
  return outcomes.map((outcome) => ({
    role: 'tool',
    tool_call_id: outcome.id,
    content: outcome.content,
  }));
}

// OpenAI Responses

/** A function tool definition for the OpenAI Responses `tools` parameter. */
export interface OpenAIResponsesTool {
  readonly type: 'function';
  readonly name: string;
  readonly description?: string;
  readonly parameters: Readonly<Record<string, unknown>>;
  /** Always false: strict mode would reject most schemas that allow optional fields. */
  readonly strict: false;
}

/** A `function_call` output item of an OpenAI Responses response. */
export interface OpenAIResponsesFunctionCallLike {
  readonly type: 'function_call';
  readonly call_id: string;
  readonly name: string;
  readonly arguments: string;
}

/** A `function_call_output` input item answering one function call. */
export interface OpenAIResponsesFunctionCallOutput {
  readonly type: 'function_call_output';
  readonly call_id: string;
  readonly output: string;
}

/** Describe the session's tools, including enabled built-ins, for Responses. */
export function openAIResponsesTools(session: Session): OpenAIResponsesTool[] {
  return session
    .describeTools()
    .map((tool) =>
      withDescription(
        { type: 'function', name: tool.name, parameters: parametersOf(tool), strict: false },
        tool.description,
      ),
    );
}

/**
 * Run every `function_call` item in a response's `output` array and build
 * the `function_call_output` items to send back. Other items are ignored.
 */
export async function runOpenAIResponsesFunctionCalls(
  session: Session,
  output: readonly unknown[],
  options: RunOptions = {},
): Promise<OpenAIResponsesFunctionCallOutput[]> {
  const calls: ToolCallInput[] = [];
  for (const item of output) {
    const record = asRecord(item);
    if (record?.type === 'function_call') {
      calls.push({
        id: stringOr(record.call_id, ''),
        name: stringOr(record.name, ''),
        arguments: record.arguments,
      });
    }
  }
  const outcomes = await runToolCalls(session, calls, options);
  return outcomes.map((outcome) => ({
    type: 'function_call_output',
    call_id: outcome.id,
    output: outcome.content,
  }));
}

// Anthropic Messages

/** A tool definition for the Anthropic Messages `tools` parameter. */
export interface AnthropicTool {
  readonly name: string;
  readonly description?: string;
  readonly input_schema: Readonly<Record<string, unknown>>;
}

/** A `tool_use` content block of an Anthropic Messages response. */
export interface AnthropicToolUseLike {
  readonly type: 'tool_use';
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
}

/** A `tool_result` content block answering one tool use. */
export interface AnthropicToolResultBlock {
  readonly type: 'tool_result';
  readonly tool_use_id: string;
  readonly content: string;
  readonly is_error?: true;
}

/** Describe the session's tools, including enabled built-ins, for Anthropic Messages. */
export function anthropicTools(session: Session): AnthropicTool[] {
  return session
    .describeTools()
    .map((tool) =>
      withDescription({ name: tool.name, input_schema: parametersOf(tool) }, tool.description),
    );
}

/**
 * Run every `tool_use` block in a response's `content` array and build the
 * `tool_result` blocks for the next user message. Other blocks are ignored.
 */
export async function runAnthropicToolUses(
  session: Session,
  content: readonly unknown[],
  options: RunOptions = {},
): Promise<AnthropicToolResultBlock[]> {
  const calls: ToolCallInput[] = [];
  for (const block of content) {
    const record = asRecord(block);
    if (record?.type === 'tool_use') {
      calls.push({
        id: stringOr(record.id, ''),
        name: stringOr(record.name, ''),
        arguments: record.input,
      });
    }
  }
  const outcomes = await runToolCalls(session, calls, options);
  return outcomes.map((outcome) =>
    outcome.isError
      ? {
          type: 'tool_result',
          tool_use_id: outcome.id,
          content: outcome.content,
          is_error: true,
        }
      : { type: 'tool_result', tool_use_id: outcome.id, content: outcome.content },
  );
}
