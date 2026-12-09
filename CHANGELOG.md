# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). While the version is 0.x, breaking changes bump the minor version.

## [Unreleased]

## [0.1.0] - Unreleased

First release.

### Added

- Labels with integrity (`trusted` or `untrusted`) and confidentiality (a set of readers, or `public`): `label`, `joinLabels`, `flowsTo`, `isReadableBy`, `PUBLIC_TRUSTED` and `RESTRICTED_UNTRUSTED`.
- Labeled values inside tool output: `labeled` and `isLabeled`.
- Tool definitions with an effect (`read`, `internal` or `external`), any Standard Schema for input, output labels and sinks: `defineTool`.
- Sessions that track a context label, run a deterministic policy engine on every tool call, ask a confirmation handler when a policy requests it, and record a frozen audit log: `createSession`.
- Policies: `allow`, `deny`, `confirm` and `definePolicy`, and the built-in policies `trustedAction`, `noExfiltration` and `argumentIntegrity`.
- Variable hiding: untrusted output is replaced with opaque reference tokens in what the model sees, and tokens in arguments are resolved with their stored labels. Unknown, foreign and malformed references are denied.
- `session.reveal`, `session.resolve` and the built-in tool `ifc_reveal`.
- Quarantined extraction with a caller-supplied model and developer-defined schemas: `defineExtractor`, `session.extract` and the built-in tool `ifc_extract`.
- Typed errors: `IfcError` with stable error codes.
- `toolwarden/loop`: helpers for hand-written loops with OpenAI Chat Completions, OpenAI Responses and Anthropic Messages tool calls.
- `toolwarden/ai-sdk`: `fromAiSdkTools`, which routes Vercel AI SDK tools through a session.
- `toolwarden/mcp`: `fromMcpClient`, which exposes chosen MCP server tools through a session and can map the GitHub MCP server's IFC labels.
- Documentation: README, threat model, design document and evaluation report.

[Unreleased]: https://github.com/Nebiyu-6249/toolwarden/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/Nebiyu-6249/toolwarden/releases/tag/v0.1.0
