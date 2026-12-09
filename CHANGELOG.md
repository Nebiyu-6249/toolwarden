# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Project scaffold: build, typecheck, lint, test and package checks, and CI.
- Label lattice: `label`, `joinLabels`, `flowsTo`, `isReadableBy`, `PUBLIC_TRUSTED` and `RESTRICTED_UNTRUSTED`.
- Labeled values: `labeled` and `isLabeled`.
- Tool definitions with effects, Standard Schema input, output labels and sinks: `defineTool`.
- Deterministic policy engine with `allow`, `deny`, `confirm`, `definePolicy` and the built-in policies `trustedAction`, `noExfiltration` and `argumentIntegrity`.
- Sessions with a context label, a confirmation hook, a frozen audit log and tool descriptions: `createSession`.
- Typed errors: `IfcError` with stable error codes.
- Variable hiding: untrusted output is replaced with opaque references in the model view, and references in arguments are resolved with their stored labels.
- `session.reveal`, `session.resolve` and the built-in tool `ifc_reveal`.
- Quarantined extraction with `defineExtractor`, `session.extract` and the built-in tool `ifc_extract`.
- `toolwarden/loop`: helpers for hand-written loops with OpenAI Chat Completions, OpenAI Responses and Anthropic Messages tool calls.
- `toolwarden/ai-sdk`: `fromAiSdkTools`, which routes Vercel AI SDK tools through a session.
- `toolwarden/mcp`: `fromMcpClient`, which exposes chosen MCP server tools through a session and can map GitHub MCP server IFC labels.
- Evaluation: five attack scenarios run with a scripted model that obeys every injected instruction, a microbenchmark, and `docs/EVALUATION.md`.
