# Threat model

This document states what toolwarden defends against, what it guarantees, and what it does not. It matches sections 2 and 3 of the [design document](DESIGN.md) and adds the assumptions made by the adapters and the host APIs.

## The problem

An AI agent reads content from tools: email, web pages, documents, issue trackers, search results. Some of that content is written by other people. If an attacker writes instructions into it, a language model may follow them and call tools the user never asked for, or send the user's data somewhere it should not go. This is indirect prompt injection.

toolwarden does not try to detect injected text. It tracks where every value came from and who may read it, and it decides each tool call with deterministic rules over those labels.

## Trust boundaries

### Trusted

- The user's prompt.
- The developer's code: tool definitions, label declarations, policy configuration, the confirmation handler, the extraction model function and the host agent loop.
- Tool implementations. A tool does what its code says and labels its output as declared.
- The JavaScript runtime and the toolwarden package itself.

### Untrusted

- Any content returned by a tool that the developer did not declare trusted, including error messages from those systems.
- The planning model's output. It is not malicious by itself, but it may be steered by any untrusted content it has seen, so its calls and arguments are treated as no more trustworthy than its context.
- The quarantined extraction model's output.
- MCP tool annotations such as `readOnlyHint`. The MCP adapter never uses them.
- Labels sent by an MCP server, unless the developer opts in for that server with `serverLabels`.

### Attacker capabilities

- The attacker controls the content of some tool results. They can write any text, including text that imitates system messages, reference tokens or labels.
- The attacker knows how toolwarden works, including the reference token format.
- The attacker cannot change the developer's code or configuration, cannot change the user's prompt, and cannot run code in the host process.

### Attacker goals defended against

- **Integrity:** make the agent take an action the user did not ask for (send, pay, delete, write, share, fetch a URL), or change the arguments of an action the user did ask for, such as the recipient or payee.
- **Confidentiality:** make the agent send data to a recipient who may not read it.

## Guarantees

These hold when the developer has declared every tool's effect, sink and output label correctly, routes every tool call the model makes through `session.callTool` (directly or through an adapter), and reports anything else the model sees with `session.observe`.

1. **Trusted actions.** With `trustedAction`, no tool whose effect is `internal` or `external` runs while the context label is untrusted, unless a human approves it. With argument checking on (the default), the same holds for untrusted arguments.
2. **No explicit exfiltration.** With `noExfiltration`, no data is passed to a sink unless every recipient may read it, unless a human approves it. This covers explicit flows of argument data. It does not cover implicit flows.
3. **Unforgeable labels.** Labels never come from text the model can see or write. The model sees only opaque reference tokens, which the session resolves from its own store. An unknown token, a token from another session, or any malformed `{{ref:...}}` text causes the call to be denied. Label-shaped JSON written by the model is plain data.
4. **Fail closed.**
   - An unknown tool is denied.
   - A policy that throws, returns a Promise, or returns anything other than a valid decision is a deny.
   - A missing output label means untrusted with no readers.
   - A confirmation with no handler, a handler that throws, or any answer other than `true` is a deny.
   - Arguments that fail schema validation are denied before any policy runs.
   - A failing sink function is a deny.
5. **Deterministic decisions.** No model call and no I/O happens in the policy path. The same tool, arguments, labels, context and configuration always give the same decision.
6. **Complete audit.** Every decision produces exactly one frozen audit record, including denials for unknown tools, invalid arguments and bad references, and every reveal and extraction.
7. **Isolation between sessions.** All state, including the context label, the reference store and the audit log, lives on the session object. There is no global mutable state.

## Not guaranteed

- **Implicit flows.** Which tool the model calls, in what order, and whether it calls one at all can depend on hidden data that the model revealed or that steered an extraction.
- **Denial side channels.** A denial is information. An injected instruction can probe a protected resource and then act on whether the probe was denied. ARM (arXiv:2604.04035) calls this causality laundering. It is on the roadmap.
- **Text-to-text attacks.** Injected content that changes only the model's final answer to the user, and no tool call, is not seen by any policy.
- **Wrong labels.** If a developer labels attacker-controlled data as trusted, or under-declares a sink, the guarantees do not hold for that tool.
- **Wrong but plausible data.** When the task itself needs an untrusted value, such as the amount on a bill, the attacker can change that value. toolwarden keeps it labeled untrusted and can ask for confirmation, but cannot know the right value.
- **The extraction model.** The quarantined model can be steered by what it reads. Its answer stays labeled with the join of its inputs, so it cannot raise integrity, but it can be wrong. Keeping that model free of tools is the developer's responsibility.
- **Content shown to the model outside the session.** If the host puts tool data or `session.resolve` output into the prompt without `session.observe`, the context label is wrong.
- **The model provider.** Sending a prompt to an LLM API is itself a data flow. toolwarden does not treat the model provider as a sink.
- **Availability.** An attacker can make tasks fail by causing denials.
- **Confirmation fatigue and social engineering.** A person who approves every request defeats the policy.
- **Timing and resource side channels.**

## Adapter assumptions

- **Hand-written loops (`toolwarden/loop`).** The helpers run calls one after another, in the order the model made them, so that each call is decided against the context left by the previous one. Running calls in parallel outside these helpers would decide them against a stale context.
- **Vercel AI SDK (`toolwarden/ai-sdk`).** Wrapped tools give the AI SDK a pass-through input schema, so reference tokens reach the session. Real validation happens in the session, after references are resolved, with the tool's own schema. A tool whose schema cannot validate (`jsonSchema()` without `validate`) is denied. The original `needsApproval` is dropped: confirmation runs through the session's `confirm` handler.
- **MCP (`toolwarden/mcp`).** Only tools the developer lists can be called, and their effects come from the developer, not from MCP annotations. Error results are labeled like any other output. With `serverLabels: 'github-ifc'`, the developer trusts that server's `_meta.ifc` labels for its results. The labels are still joined with the context and argument labels, so they can never be less restrictive than the call that produced them.

## Developer checklist

- Give every tool the narrowest correct `effect`. Anything that sends data out of your system is `external` and needs a `sink`.
- Label output that other people can write as untrusted. When in doubt, leave `outputLabel` unset: the default is the most restrictive label.
- Use `argumentIntegrity` for arguments that choose who receives something: recipients, payees, URLs, file paths, share targets.
- Keep `hideUntrusted` on. Without it, any untrusted read taints the context and most later actions are denied or need confirmation.
- Give the extraction model no tools, and keep extractor schemas small: booleans, enums, numbers and short strings.
- Show confirmation requests to a person with their reasons and labels, and ask rarely, so that a yes means something.
- Persist `result.audit` if you need an audit trail beyond the session's lifetime.

## Reporting a vulnerability

See [SECURITY.md](../SECURITY.md).
