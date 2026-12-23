import { describe, expect, it } from "vitest";
import { branchCreate, machineIdParam, runIdParam, sqlRequest } from "../src/schemas.ts";
import { SQL_PRESETS } from "../src/constants.ts";

describe("shared schemas", () => {
  it("accepts valid machine ids and rejects others", () => {
    expect(machineIdParam.safeParse({ id: "primary" }).success).toBe(true);
    expect(machineIdParam.safeParse({ id: "b-9c1e" }).success).toBe(true);
    expect(machineIdParam.safeParse({ id: "b-xyz" }).success).toBe(false);
    expect(machineIdParam.safeParse({ id: "../etc" }).success).toBe(false);
  });

  it("validates run ids used for evidence files", () => {
    expect(runIdParam.safeParse({ runId: "2026-12-24t10-00-00z" }).success).toBe(true);
    expect(runIdParam.safeParse({ runId: "../../etc/passwd" }).success).toBe(false);
    expect(runIdParam.safeParse({ runId: "a/b" }).success).toBe(false);
    expect(runIdParam.safeParse({ runId: "" }).success).toBe(false);
  });

  it("validates branch creation input", () => {
    expect(branchCreate.safeParse({}).success).toBe(true);
    expect(branchCreate.safeParse({ parentId: "primary", label: "after billing fix" }).success).toBe(true);
    expect(branchCreate.safeParse({ parentId: "nope" }).success).toBe(false);
    expect(branchCreate.safeParse({ label: "x".repeat(41) }).success).toBe(false);
    expect(branchCreate.safeParse({ label: "<script>" }).success).toBe(false);
  });

  it("bounds SQL request size", () => {
    expect(sqlRequest.safeParse({ sql: "SELECT 1" }).success).toBe(true);
    expect(sqlRequest.safeParse({ sql: "" }).success).toBe(false);
    expect(sqlRequest.safeParse({ sql: "x".repeat(20_001) }).success).toBe(false);
  });

  it("presets are single non-empty SQL statements", () => {
    for (const p of SQL_PRESETS) {
      expect(p.sql.trim().length).toBeGreaterThan(10);
      expect(p.sql).not.toContain(";");
    }
  });
});
