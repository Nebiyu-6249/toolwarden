// Minimal ambient declarations for the core build, which compiles with
// `lib: ["es2023"]` and no Node or DOM types so that core cannot use
// runtime-specific APIs by accident. Only what core actually uses is declared.
// This file is not emitted. Public declarations refer to the global
// `AbortSignal`, which consumers get from the DOM library or @types/node.

interface AbortSignal {
  readonly aborted: boolean;
  // biome-ignore lint/suspicious/noExplicitAny: matches the DOM and Node declarations.
  readonly reason: any;
}

declare function structuredClone<T>(value: T): T;
