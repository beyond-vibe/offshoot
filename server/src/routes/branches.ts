import type { FastifyInstance } from "fastify";
import { assertWriterNotBlocked, requireReady, type AppDeps } from "../app.ts";
import { OffshootError } from "../errors.ts";
import { parseWith } from "../http.ts";
import { branchCreate } from "../../../shared/src/schemas.ts";
import { assertForkable, forkBranch } from "../virtax/branches.ts";
import { newBranchId } from "../virtax/names.ts";

export function registerBranchRoutes(app: FastifyInstance, deps: AppDeps): void {
  app.post("/api/branches", async (request, reply) => {
    const ready = requireReady(deps);
    const body = parseWith(branchCreate, request.body ?? {});
    assertWriterNotBlocked(ready.state);
    if (deps.mutex.isBusy()) throw new OffshootError("busy", "a branch operation is already running", 409);
    const forkDeps = { ops: ready.ops, state: ready.state, config: ready.config, sql: ready.sql };
    assertForkable(forkDeps, body.parentId);
    const id = newBranchId((candidate) => !!ready.state.getMachine(candidate));
    void deps.mutex
      .run(() => forkBranch(forkDeps, { id, parentId: body.parentId, label: body.label }))
      .catch((e: unknown) => {
        app.log.warn({ code: (e as { code?: string }).code ?? "fork-failed" }, "background fork failed");
      });
    return reply.status(202).send({ id });
  });
}
