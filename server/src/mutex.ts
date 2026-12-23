export class BusyError extends Error {
  readonly code = "busy";
  constructor(message = "another operation is in progress") {
    super(message);
    this.name = "BusyError";
  }
}

/** One mutation at a time. Rejects immediately instead of queueing. */
export class Mutex {
  private held = false;

  isBusy(): boolean {
    return this.held;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.held) throw new BusyError();
    this.held = true;
    try {
      return await fn();
    } finally {
      this.held = false;
    }
  }
}
