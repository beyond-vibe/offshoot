import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../app.ts";
import { parseWith } from "../http.ts";
import { runIdParam } from "../../../shared/src/schemas.ts";
import { readEvidence, readLatestEvidence } from "../services/evidence.ts";
import { OffshootError } from "../errors.ts";

export function registerEvidenceRoutes(app: FastifyInstance, deps: AppDeps): void {
  app.get("/api/evidence/latest", async () => {
    const ev = readLatestEvidence(deps.config);
    if (!ev) throw new OffshootError("no-evidence", "no deciding-test evidence yet; run pnpm deciding-test", 404);
    return ev;
  });

  app.get("/api/evidence/:runId", async (request) => {
    const { runId } = parseWith(runIdParam, request.params);
    return readEvidence(deps.config, runId);
  });

  app.get("/api/evidence/:runId/raw", async (request, reply) => {
    const { runId } = parseWith(runIdParam, request.params);
    const ev = readEvidence(deps.config, runId);
    return reply
      .header("content-disposition", `attachment; filename="offshoot-evidence-${ev.runId}.json"`)
      .type("application/json; charset=utf-8")
      .send(JSON.stringify(ev, null, 2) + "\n");
  });
}
