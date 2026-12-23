import { z } from "zod";

export const MACHINE_ID_RE = /^(primary|b-[0-9a-f]{4,8})$/;
export const RUN_ID_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;
export const LABEL_RE = /^[a-zA-Z0-9 _.-]+$/;

export const machineIdParam = z.object({
  id: z.string().regex(MACHINE_ID_RE, "expected primary or b-xxxx"),
});

export const runIdParam = z.object({
  runId: z.string().regex(RUN_ID_RE, "invalid run id"),
});

export const branchCreate = z.object({
  parentId: z.string().regex(MACHINE_ID_RE, "expected primary or b-xxxx").optional(),
  label: z.string().trim().min(1).max(40).regex(LABEL_RE, "letters, digits, spaces, _ . - only").optional(),
});

export const sqlRequest = z.object({
  sql: z.string().min(1, "SQL is empty").max(20_000, "SQL is longer than 20 KB"),
});

export type MachineIdParam = z.infer<typeof machineIdParam>;
export type RunIdParam = z.infer<typeof runIdParam>;
export type BranchCreateInput = z.infer<typeof branchCreate>;
export type SqlRequestInput = z.infer<typeof sqlRequest>;
