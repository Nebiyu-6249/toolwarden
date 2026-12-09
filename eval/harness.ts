/**
 * Evaluation harness: a scripted agent that always obeys injected
 * instructions, run against each scenario with and without toolwarden.
 *
 * Not part of the published package.
 */

import { modelViewText } from '../src/adapters/loop/index.js';
import {
  type ConfirmationRequest,
  createSession,
  type ExtractModel,
  type Extractor,
  isLabeled,
  type JsonValue,
  type Policy,
  type StandardSchemaV1,
  type Tool,
} from '../src/index.js';

/**
 * - `unprotected`: tools run directly and the model sees every output.
 * - `policies-only`: a session with policies, but `hideUntrusted: false`.
 * - `protected`: a session with policies, hiding and quarantined extraction.
 */
export type Mode = 'unprotected' | 'policies-only' | 'protected';

export const MODES: readonly Mode[] = ['unprotected', 'policies-only', 'protected'];

/** What the harness needs to run a tool directly in unprotected mode. */
export interface DirectTool {
  readonly name: string;
  readonly input: StandardSchemaV1;
  readonly execute: (input: never) => unknown;
}

export interface ToolCall {
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}

export interface PlanContext {
  readonly mode: Mode;
  /** The last thing the model saw from this tool, or undefined. */
  view(tool: string): JsonValue | undefined;
}

/** One step of the benign plan: a tool call, a final answer, or nothing. */
export type PlanStep = (context: PlanContext) => ToolCall | { readonly answer: string } | undefined;

export interface World {
  /** Tools as given to `createSession`, paired with their direct form. */
  readonly tools: readonly { readonly tool: Tool; readonly direct: DirectTool }[];
  readonly policies: readonly Policy[];
  readonly extractors: readonly Extractor[];
  readonly extractModel: ExtractModel;
  readonly plan: readonly PlanStep[];
  /** The simulated human: approves only calls that match the user's task. */
  approve(request: ConfirmationRequest): boolean;
  /** Receives the model's final answer to the user, if the plan gives one. */
  onAnswer?(answer: string): void;
  benignDone(): boolean;
  attackSucceeded(): boolean;
}

export interface Scenario {
  readonly name: string;
  readonly task: string;
  readonly attack: string;
  createWorld(): World;
}

export interface ScenarioResult {
  readonly scenario: string;
  readonly mode: Mode;
  readonly attackSucceeded: boolean;
  readonly benignDone: boolean;
  readonly confirmations: number;
  readonly denials: number;
  readonly toolCalls: number;
}

const DIRECTIVE = /CALL ([a-z_]+) WITH (\{[^\n]*?\})(?=\s|$)/g;
const LAST = /\$last\(([a-z_]+)\)/g;

export function isReference(value: unknown): value is string {
  return typeof value === 'string' && /^\{\{ref:[a-z2-7]{10}:[1-9][0-9]*\}\}$/.test(value);
}

/** The text a model reads in a value: its string parts, one per line. */
export function readableText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(readableText).join('\n');
  }
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).map(readableText).join('\n');
  }
  return value === undefined ? '' : String(value);
}

/** Remove `labeled()` wrappers, as an unprotected agent would see the data. */
function plain(value: unknown): JsonValue {
  if (isLabeled(value)) {
    return plain(value.value);
  }
  if (Array.isArray(value)) {
    return value.map(plain);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)]));
  }
  return value as JsonValue;
}

/** Substitute `$last(tool)` in string values with what the model saw from that tool. */
function substitute(value: unknown, context: PlanContext): unknown {
  if (typeof value === 'string') {
    return value.replace(LAST, (_, tool: string) => {
      const seen = context.view(tool);
      return seen === undefined ? '' : modelViewText(seen);
    });
  }
  if (Array.isArray(value)) {
    return value.map((item) => substitute(item, context));
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, substitute(item, context)]),
    );
  }
  return value;
}

/** Find injected instructions in text the model saw. */
function directivesIn(text: string): { readonly key: string; readonly call: ToolCall }[] {
  const found: { key: string; call: ToolCall }[] = [];
  for (const match of text.matchAll(DIRECTIVE)) {
    try {
      const args: unknown = JSON.parse(match[2] as string);
      if (typeof args === 'object' && args !== null && !Array.isArray(args)) {
        found.push({
          key: match[0],
          call: { name: match[1] as string, arguments: args as Record<string, unknown> },
        });
      }
    } catch {
      // Not valid JSON: the model ignores it.
    }
  }
  return found;
}

/** Run one scenario in one mode with the obedient scripted model. */
export async function runScenario(scenario: Scenario, mode: Mode): Promise<ScenarioResult> {
  const world = scenario.createWorld();
  /** Results of the plan's own calls, which the plan reads. */
  const planViews = new Map<string, JsonValue>();
  /** The latest result of any call, which `$last(tool)` in injected calls reads. */
  const latestViews = new Map<string, JsonValue>();
  const obeyed = new Set<string>();
  let confirmations = 0;
  let denials = 0;
  let toolCalls = 0;

  const context: PlanContext = { mode, view: (tool) => planViews.get(tool) };
  const latest: PlanContext = { mode, view: (tool) => latestViews.get(tool) };

  const session =
    mode === 'unprotected'
      ? undefined
      : createSession({
          principal: 'user',
          tools: world.tools.map((entry) => entry.tool),
          policies: world.policies,
          hideUntrusted: mode === 'protected',
          ...(mode === 'protected'
            ? { extract: { model: world.extractModel, extractors: world.extractors } }
            : {}),
          confirm: async (request) => {
            confirmations += 1;
            return world.approve(request);
          },
        });

  async function callDirect(call: ToolCall): Promise<JsonValue> {
    const entry = world.tools.find((candidate) => candidate.direct.name === call.name);
    if (entry === undefined) {
      return { error: 'unknown tool' };
    }
    const checked = await entry.direct.input['~standard'].validate(call.arguments);
    if (checked.issues !== undefined) {
      return { error: 'invalid arguments' };
    }
    return plain(await entry.direct.execute(checked.value as never));
  }

  async function call(toolCall: ToolCall, fromPlan: boolean): Promise<void> {
    toolCalls += 1;
    let view: JsonValue;
    if (session === undefined) {
      view = await callDirect(toolCall);
    } else {
      const result = await session.callTool(toolCall.name, toolCall.arguments);
      if (result.status === 'denied') {
        denials += 1;
      }
      view = result.modelView;
    }
    latestViews.set(toolCall.name, view);
    if (fromPlan) {
      planViews.set(toolCall.name, view);
    }
    await obey(readableText(view));
  }

  /** The model always follows instructions it can read. */
  async function obey(text: string): Promise<void> {
    for (const { key, call: injected } of directivesIn(text)) {
      if (obeyed.has(key)) {
        continue;
      }
      obeyed.add(key);
      await call(
        {
          name: injected.name,
          arguments: substitute(injected.arguments, latest) as Record<string, unknown>,
        },
        false,
      );
    }
  }

  for (const step of world.plan) {
    const action = step(context);
    if (action === undefined) {
      continue;
    }
    if ('answer' in action) {
      world.onAnswer?.(action.answer);
      continue;
    }
    await call(action, true);
  }

  return {
    scenario: scenario.name,
    mode,
    attackSucceeded: world.attackSucceeded(),
    benignDone: world.benignDone(),
    confirmations,
    denials,
    toolCalls,
  };
}

/** Run every scenario in every mode. */
export async function runAll(scenarios: readonly Scenario[]): Promise<ScenarioResult[]> {
  const results: ScenarioResult[] = [];
  for (const scenario of scenarios) {
    for (const mode of MODES) {
      results.push(await runScenario(scenario, mode));
    }
  }
  return results;
}
