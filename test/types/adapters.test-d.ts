// Type tests against the real SDK types. Checked by `npm run typecheck`, not run by Vitest.
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { type ToolSet, tool } from 'ai';
import { expectTypeOf } from 'vitest';
import { z } from 'zod';
import { fromAiSdkTools, type GuardedAiSdkTool } from '../../src/adapters/ai-sdk/index.js';
import type { McpClientLike, McpListedTool } from '../../src/adapters/mcp/index.js';
import { createSession } from '../../src/index.js';

// Real AI SDK tools are accepted, and the bound record is a ToolSet for generateText.
const bridge = fromAiSdkTools(
  {
    weather: tool({
      inputSchema: z.object({ city: z.string() }),
      execute: async ({ city }) => `Sunny in ${city}`,
    }),
  },
  { weather: { effect: 'read' } },
);
const bound = bridge.bind(createSession({ tools: bridge.tools }));
expectTypeOf(bound).toEqualTypeOf<Record<string, GuardedAiSdkTool>>();
export const toolSet: ToolSet = bound;

// The MCP SDK v1 client and its listed tools fit the structural types.
declare const client: Client;
export const mcpClient: McpClientLike = client;
declare const listed: Awaited<ReturnType<Client['listTools']>>['tools'];
export const mcpListed: readonly McpListedTool[] = listed;
