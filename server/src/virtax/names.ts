import { randomBytes } from "node:crypto";
import { PRIMARY_MACHINE_NAME, RESOURCE_LABEL } from "../../../shared/src/constants.ts";

export const LABELS = { ...RESOURCE_LABEL };

export function primaryMachineName(): string {
  return PRIMARY_MACHINE_NAME;
}

export function newBranchId(taken: (id: string) => boolean): string {
  for (let i = 0; i < 100; i++) {
    const id = `b-${randomBytes(2).toString("hex")}`;
    if (!taken(id)) return id;
  }
  const id = `b-${randomBytes(3).toString("hex")}`;
  if (taken(id)) throw new Error("could not generate a unique branch id");
  return id;
}

export function branchMachineName(id: string): string {
  return `offshoot-${id}`;
}

export function branchBootDiskName(id: string, n = 1): string {
  return `offshoot-${id}-boot-${n}`;
}

export function branchDataDiskName(id: string, n = 1): string {
  return `offshoot-${id}-data-${n}`;
}

export function branchPointName(id: string, n = 1): string {
  return `offshoot-${id}-from-${n}`;
}

export function branchPortName(id: string, n = 1): string {
  return `offshoot-${id}-port-${n}`;
}
