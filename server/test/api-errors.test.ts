import { afterEach, describe, expect, it } from "vitest";
import { api, ApiRequestError, checkErrorMessage } from "../../web/src/api.ts";

describe("web API error messages (P2.1)", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("uses request-neutral text when fetch cannot reach the controller", async () => {
    globalThis.fetch = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    await expect(api.checks("primary")).rejects.toMatchObject({
      code: "network",
      message: "Could not reach the controller — retry.",
    });
    await expect(api.sql("b-1", "SELECT 1")).rejects.toMatchObject({
      code: "network",
      message: "Could not reach the controller — retry.",
    });
  });

  it("builds request-specific check error text and never the controller-down message", () => {
    const network = new ApiRequestError("network", "Could not reach the controller — retry.", 0);
    expect(checkErrorMessage(network)).toBe("Could not load checks — controller unreachable. Retry.");
    expect(checkErrorMessage(new ApiRequestError("not-running", "b-1 is hibernated; wake it before running checks.", 409))).toBe(
      "Could not load checks — b-1 is hibernated; wake it before running checks.",
    );
    expect(checkErrorMessage(new Error("socket closed"))).toBe("Could not load checks — socket closed. Retry.");
    expect(checkErrorMessage(network)).not.toContain("pnpm start");
  });
});
