export type ErrorCode =
  | "VALIDATION"
  | "DUPLICATE"
  | "NOT_FOUND"
  | "RATE_LIMITED"
  | "MULTI_ROW_WRITE_REFUSED"
  | "READ_ONLY"
  | "STORAGE";

/** An error whose message is safe and useful to show to the model / end user. */
export class CrmError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "CrmError";
  }
}
