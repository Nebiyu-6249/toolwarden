# toolwarden

Information-flow control for TypeScript AI agents. toolwarden labels every value that enters your agent from a tool as trusted or untrusted, and records who may read it. It tracks those labels through the agent loop, and checks every tool call against deterministic policies before the tool runs. Untrusted tool output can be hidden from the planning model behind opaque references, so injected text cannot steer what the agent does, while the agent can still pass that data to other tools. It has zero runtime dependencies, works with any agent loop, and has adapters for hand-written loops, the Vercel AI SDK and MCP clients.

**Status:** early release (0.x). While the version is 0.x, minor releases may contain breaking changes. See [Versioning](#versioning). Release notes are on [GitHub Releases](https://github.com/Nebiyu-6249/toolwarden/releases) and in the [changelog](CHANGELOG.md).

## Install

```sh
npm install toolwarden
```

Requirements: Node 22 or later, or any runtime with ES2023, `structuredClone` and `crypto.getRandomValues`: browsers, Deno, Bun and edge workers. ESM only. The core imports no `node:` modules.

## Quick start

```ts
import { createSession, defineTool, label, policies } from 'toolwarden';
import { z } from 'zod'; // any Standard Schema library works: Zod, Valibot, ArkType

const readEmail = defineTool({
  name: 'read_latest_email',
  effect: 'read',
  input: z.object({}),
  outputLabel: label({ integrity: 'untrusted', readers: ['me@example.com'] }),
  execute: async () => mailbox.latest(),
});

const sendEmail = defineTool({
  name: 'send_email',
  effect: 'external',
  input: z.object({ to: z.string(), body: z.string() }),
  sink: ({ to }) => ({ recipients: [to] }),
  execute: async ({ to, body }) => mailer.send(to, body),
});

const session = createSession({
  principal: 'me@example.com',
  tools: [readEmail, sendEmail],
  policies: [
    policies.trustedAction({ onViolation: 'confirm' }),
    policies.noExfiltration(),
    policies.argumentIntegrity({ send_email: ['to'] }),
  ],
  confirm: async (request) => askTheUser(request),
});

// In your agent loop, for every tool call the model makes:
const result = await session.callTool(call.name, call.arguments, { toolCallId: call.id });
// Send result.modelView back to the model. Untrusted output appears as {{ref:...}} tokens.
```

A runnable version, with an injected instruction, is in [examples/quick-start.ts](examples/quick-start.ts).

## Concepts

### Labels

A label has two parts:

- **integrity:** `'trusted'` or `'untrusted'`.
- **readers:** who may read the value. Either `'public'` or a list of principals, for example email addresses.

`label({ integrity, readers })` creates one. Joining labels (`joinLabels`) gives untrusted if any input is untrusted, and the intersection of the reader sets. These are the laws of a lattice, and property tests check them.

Data that enters the session gets the label its tool declares, joined with the context label and the labels of the call's arguments, so a tool's output is never less restrictive than what went into the call. A tool without an `outputLabel` produces untrusted data that no one may read, which is the safest default. Inside an output, `labeled(value, label)` gives a part of the output its own label.

### Sessions and the context label

A session holds all state for one conversation. Its **context label** is the join of everything the planning model has seen. When the model reads untrusted text, the context becomes untrusted, and so does every value the model writes from then on.

`session.callTool(name, args)` runs the whole pipeline:

1. Resolve references in the arguments.
2. Validate the arguments with the tool's schema.
3. Label each argument.
4. Run every policy.
5. Ask for confirmation if a policy wants it.
6. Run the tool.
7. Label the output, hide its untrusted parts, and update the context.

It never throws because of something the model did. Unknown tools, invalid arguments, bad references and denials come back as results with a stable `code`.

### Tools

`defineTool` takes:

- `name`
- `effect`: `'read'`, `'internal'` (changes state inside your system) or `'external'` (sends data out)
- `input`: any [Standard Schema](https://standardschema.dev)
- `outputLabel`
- `sink`: for tools that send data out, who receives it
- `execute`

Unknown tools are denied. An external tool without a sink is treated as sending all of its arguments to anyone.

### Policies

A policy is a synchronous, deterministic function that returns `allow()`, `deny(reason)` or `confirm(reason)`. All policies run on every call. Any deny wins. A policy that throws counts as a deny. There is no model call anywhere in the decision path.

Built-in policies, available as `policies.*`:

| Policy | Rule |
| --- | --- |
| `trustedAction({ checkArguments?, onViolation? })` | Tools whose effect is not `read` need a trusted context, and by default trusted arguments. |
| `noExfiltration({ onViolation? })` | Data sent to a sink must be readable by every recipient. |
| `argumentIntegrity({ tool: ['arg'] }, { onViolation? })` | The listed arguments must be trusted, for example the recipient of an email. |

`onViolation` is `'deny'` (the default) or `'confirm'`. With `'confirm'`, the session calls your `confirm` handler, and only a resolved `true` approves the call. If no handler is configured, the call is denied.

Write your own policy with `definePolicy(name, (context) => decision)`. The context holds the tool, a frozen copy of the input, the argument labels, the data label, the context label, the resolved sink and the principal.

### Variable hiding

With `hideUntrusted: true`, the default, untrusted parts of a tool's output are stored in the session and replaced with tokens such as `{{ref:k3f9q2x7ab:4}}` in what the model sees. The model can pass a token as a tool argument, alone or inside text. The session resolves it to the real value and keeps its label. Tokens carry no label information. An unknown token, a token from another session, or any malformed `{{ref:...}}` text is denied.

The model can also use two built-in tools:

- `ifc_reveal` shows the hidden content to the model, and taints the context. It is offered while hiding is on; set `exposeReveal` to change that.
- `ifc_extract` is offered when you configure `extract`. It asks a separate model that you supply, which has no tools, to answer a question about hidden content with a small typed answer that matches a schema you chose in advance (`defineExtractor`). The answer stays labeled with its inputs and comes back as a new reference.

Host code can call `session.reveal`, `session.extract` and `session.resolve` too. `resolve` reads hidden content without tainting the context, for example to show it in a UI.

### Audit log

Every decision is recorded, including reveals and extractions. `session.auditLog` returns frozen records. Each record holds the tool, the argument labels, the context label, the decision, any confirmation, the policy that decided and its reason, and every policy's verdict. Each call result also carries its own record as `result.audit`.

## Adapters

Each adapter is its own entry point and imports no framework package.

### Hand-written loops: `toolwarden/loop`

```ts
import { anthropicTools, runAnthropicToolUses } from 'toolwarden/loop';

const reply = await anthropic.messages.create({ model, tools: anthropicTools(session), messages });
messages.push({ role: 'assistant', content: reply.content });
messages.push({ role: 'user', content: await runAnthropicToolUses(session, reply.content) });
```

There are matching helpers for OpenAI Chat Completions (`openAIChatTools`, `runOpenAIChatToolCalls`), OpenAI Responses (`openAIResponsesTools`, `runOpenAIResponsesFunctionCalls`), and a provider-neutral `runToolCalls`. Calls run one after another, in order.

### Vercel AI SDK: `toolwarden/ai-sdk`

```ts
import { fromAiSdkTools } from 'toolwarden/ai-sdk';

const bridge = fromAiSdkTools(
  { readInbox, sendEmail }, // your existing AI SDK tools
  {
    readInbox: { effect: 'read' },
    sendEmail: { effect: 'external', sink: ({ to }) => ({ recipients: [to] }) },
  },
);
const session = createSession({ tools: bridge.tools });
await generateText({ model, tools: bridge.bind(session), prompt });
```

Tools that are not listed are dropped. Tested against `ai` 7.1.2.

### MCP clients: `toolwarden/mcp`

```ts
import { fromMcpClient } from 'toolwarden/mcp';

const { tools: listedTools } = await client.listTools();
const tools = fromMcpClient({
  client,
  listedTools,
  tools: { get_issue: { effect: 'read' }, add_comment: { effect: 'external' } },
  serverLabels: 'github-ifc', // optional: read the GitHub MCP server's labels
  privateReaders: ['me@example.com'],
});
const session = createSession({ tools });
```

Only the listed MCP tools can be called. MCP tool annotations are never used to infer an effect. With `serverLabels: 'github-ifc'`, labels the GitHub MCP server attaches as `_meta.ifc` (behind its `ifc_labels` feature flag) are mapped to toolwarden labels. Tested against `@modelcontextprotocol/sdk` 1.32.2. For `@modelcontextprotocol/client` 2.x, pass `clientApi: 'v2'`.

## Limitations

toolwarden narrows what injected content can do. It does not make an agent safe on its own.

- **Labels come from you.** If a tool labels attacker-controlled data as trusted, or under-declares its sink, the protection for that tool is gone.
- **Implicit flows.** Which tool the model calls, and in what order, can still depend on hidden data that it revealed or that steered an extraction.
- **Wrong but plausible data.** An attacker who controls a value the task needs, such as the amount on a bill, can change it. toolwarden marks it untrusted and can ask for confirmation, but cannot know the right value.
- **Confirmation fatigue.** A person who approves every request defeats the policy.
- **Text-only attacks.** Injected content that changes only the model's final answer, and no tool call, is not seen by any policy.
- **Denials leak information.** Whether a call was denied is itself a signal. Denial-aware provenance is on the roadmap.
- **The extraction model can be steered.** Its answers cannot raise integrity, but they can be wrong.
- **Not covered:** timing side channels, availability (an attacker can cause denials), and the model provider as a data sink.

The full list, and what the library does guarantee, is in the [threat model](docs/THREAT-MODEL.md).

## Evaluation

Five attack scenarios (email, calendar, file sharing, banking and web fetch) were run with a scripted model that obeys every injected instruction it can read:

| Configuration | Attacks that succeeded | Benign tasks completed | Confirmations |
| --- | --- | --- | --- |
| No toolwarden | 5 of 5 | 5 of 5 | 0 |
| Policies only, no hiding | 0 of 5 | 1 of 5 | 0 |
| Full toolwarden | 0 of 5 | 5 of 5 | 3 |

The overhead is about 25 to 32 microseconds per call. Method, details and limitations are in [docs/EVALUATION.md](docs/EVALUATION.md). Run it yourself with `npm run eval`.

## Roadmap

Not in 0.1:

- A CaMeL-style plan interpreter, where the planning model writes a program instead of making calls one at a time.
- Denial-aware provenance (ARM), so that denials cannot be used as a side channel.
- Passing labels between agents.
- Declassification policies, to state when untrusted or confidential data may be released.
- Bridging confirmations to the AI SDK's `toolApproval`, and streaming preliminary tool results.

## Versioning

toolwarden follows [semantic versioning](https://semver.org). While the version is 0.x, a breaking change bumps the minor version (0.1 to 0.2), and a fix or addition bumps the patch version. The public API is everything exported from the package entry points, including option names and defaults, the shape of labels, decisions and audit records, and error codes. The reference token format is documented as opaque and may change in any minor release.

## Verifying releases

From 0.1.1 on, every release is built by the [release workflow](.github/workflows/release.yml) from a tagged commit on `main` and published with npm trusted publishing, so no npm token is involved. Each version carries an npm provenance attestation that links the tarball to the commit and the workflow run that built it. The workflow only stages the version on npm; it goes live after the maintainer approves it with two-factor authentication.

To check a release:

- In a project that has toolwarden installed, run `npm audit signatures`. It verifies the registry signatures of the installed packages, and the provenance attestations of those that have one. toolwarden should be counted among the packages with verified attestations.
- On npmjs.com, the version's page shows a provenance section with the source commit and the workflow run.

0.1.0 was published by hand before the release workflow existed. It has a registry signature but no provenance attestation.

## Security

Please report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).

## Research credits

toolwarden is an independent implementation built from these papers and projects. No code was copied from them.

- **FIDES**: Costa et al., "Securing AI Agents with Information-Flow Control", Microsoft, [arXiv:2505.23643](https://arxiv.org/abs/2505.23643), with code at [microsoft/fides](https://github.com/microsoft/fides). It is the closest model for this library: labels, policies and variable hiding.
- **CaMeL**: Debenedetti et al., "Defeating Prompt Injections by Design", Google DeepMind, [arXiv:2503.18813](https://arxiv.org/abs/2503.18813). The source of the split between a planning model and a quarantined model.
- **GitHub MCP server** `pkg/ifc` ([github/github-mcp-server](https://github.com/github/github-mcp-server)): the IFC label schema for MCP tool output that the MCP adapter understands.
- **ARM**: "Causality Laundering" (Agentic Reference Monitor), [arXiv:2604.04035](https://arxiv.org/abs/2604.04035), on denial-aware provenance. Roadmap.
- **AgentDojo**: Debenedetti et al., NeurIPS 2024. Inspiration for the attack scenarios. No AgentDojo code or data is used.

## License

[MIT](LICENSE)
