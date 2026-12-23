export class OffshootError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly httpStatus = 500,
    readonly detail?: unknown,
  ) {
    super(message);
    this.name = "OffshootError";
  }
}

/** A failure returned by the virtax control API, with its own failure code. */
export class VirtaxCallError extends OffshootError {
  constructor(
    readonly virtaxCode: string,
    message: string,
    readonly failureClass: string,
  ) {
    const status =
      failureClass === "invalid"
        ? 400
        : failureClass === "missing"
          ? 404
          : failureClass === "conflict" || failureClass === "exhausted"
            ? 409
            : failureClass === "forbidden"
              ? 403
              : 503;
    super(`virtax-${virtaxCode}`, message, status, { virtaxCode, failureClass });
    this.name = "VirtaxCallError";
  }
}

export function isVirtaxCode(err: unknown, ...codes: string[]): boolean {
  return err instanceof VirtaxCallError && codes.includes(err.virtaxCode);
}
