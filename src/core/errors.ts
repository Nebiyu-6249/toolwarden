/**
 * Codes for calls that toolwarden refused to run. They appear in
 * {@link CallDenied.code} and in audit records.
 */
export type DenialCode =
  | 'UNKNOWN_TOOL'
  | 'INVALID_ARGUMENTS'
  | 'UNKNOWN_REFERENCE'
  | 'FOREIGN_REFERENCE'
  | 'MALFORMED_REFERENCE'
  | 'POLICY_DENIED'
  | 'POLICY_ERROR'
  | 'CONFIRMATION_REJECTED'
  | 'CONFIRMATION_UNAVAILABLE'
  | 'UNKNOWN_EXTRACTOR'
  | 'EXTRACT_FAILED'
  | 'EXTRACT_INVALID_OUTPUT'
  | 'EXTRACT_OUTPUT_TOO_LARGE';

/** Codes for configuration mistakes, thrown when a label, tool, policy or session is created. */
export type ConfigErrorCode =
  | 'INVALID_LABEL'
  | 'INVALID_TOOL_DEFINITION'
  | 'INVALID_POLICY'
  | 'INVALID_OPTIONS'
  | 'DUPLICATE_TOOL';

/** Every code an {@link IfcError} can carry. */
export type ErrorCode = DenialCode | ConfigErrorCode | 'TOOL_FAILED' | 'OUTPUT_NOT_JSON';

/**
 * The only error class toolwarden throws.
 *
 * Configuration mistakes throw at setup time. Problems caused by the model,
 * such as unknown tools or denied calls, are returned as results instead.
 */
export class IfcError extends Error {
  /** Machine-readable reason. */
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'IfcError';
    this.code = code;
  }
}
