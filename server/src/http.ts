import type { z } from "zod";
import { OffshootError } from "./errors.ts";

export function parseWith<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new OffshootError("bad-request", first ? `${first.path.join(".") || "body"}: ${first.message}` : "invalid request", 400, parsed.error.issues);
  }
  return parsed.data;
}
