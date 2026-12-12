/** The codes this project raises. A transport may carry others, so `code` stays a string. */
export type ErrorCode =
  | "INVALID_COMMAND"
  | "INVALID_INPUT"
  | "APPROVAL_NOT_FOUND"
  | "INVALID_TOOL"
  | "FORBIDDEN"
  | "NOT_RESUMABLE"
  | "ATTACHMENT_NOT_FOUND"
  | "ATTACHMENT_TOO_LARGE"
  | "MODEL_INPUT_UNSUPPORTED"
  | "DECISION_REQUIRED"
  | "UNSUPPORTED_VERSION"
  | "SESSION_NOT_FOUND"
  | "SESSION_BUSY"
  | "REQUEST_CONFLICT"
  | "RUN_NOT_FOUND"
  | "NOT_OWNER"
  | "LOCK_BUSY"
  | "HOST_CLOSED"
  | "STORAGE_QUOTA"
  | "TASK_NOT_FOUND"
  | "INVALID_TASK"
  | "INVALID_TASK_INPUT"
  | "INVALID_TASK_OUTPUT"
  | "TASK_TURN_LIMIT"
  | "TASK_FAILED"
  | "TASK_CANCELLED"
  | "INVALID_OPTIONS"
  | "MODEL_REQUIRED"
  | "MODEL_NOT_FOUND"
  | "PROVIDER_NOT_FOUND"
  | "INVALID_PROVIDER"
  | "PROVIDERS_UNAVAILABLE"
  | "MODEL_LIST_FAILED"
  | "VAULT_LOCKED"
  | "VAULT_UNREADABLE"
  | "BAD_RESPONSE"
  | "WEB_LOCKS_REQUIRED"
  | "OWNER_UNAVAILABLE"
  | "DISPOSED"
  | "DISCONNECTED"
  | "HOST_ERROR";

/** An error that crosses the client/host boundary with a stable `code`. */
export class HarnessError extends Error {
  constructor(
    // The second member keeps unknown codes assignable without losing completion for the known ones.
    readonly code: ErrorCode | (string & {}),
    message: string,
  ) {
    super(message);
    this.name = "HarnessError";
  }
}
