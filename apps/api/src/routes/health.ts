import {
  HealthSchema,
  type Health,
  type UnavailableReason,
} from "../../../../packages/contracts/src/index";
import { InvalidRecordError, type RunRepo } from "../storage/runRepo";
import type { Logger, RouteResult } from "../app";

export async function getHealth(
  repo: RunRepo,
  requestId: string,
  logger: Logger,
  build: string,
): Promise<RouteResult> {
  const unavailable = (reason: UnavailableReason): RouteResult => ({
    statusCode: 503,
    body: HealthSchema.parse({
      service: "frostroute",
      status: "unavailable",
      reason,
      build,
      storage: repo.kind,
      requestId,
    } satisfies Health),
  });

  try {
    const record = await repo.getVersion();
    if (!record) return unavailable("version-record-missing");
    return {
      statusCode: 200,
      body: HealthSchema.parse({
        service: "frostroute",
        status: "ok",
        version: record.version,
        seededAt: record.seededAt,
        build,
        storage: repo.kind,
        requestId,
      } satisfies Health),
    };
  } catch (error) {
    if (error instanceof InvalidRecordError) {
      logger.error({ msg: "invalid version record", requestId });
      return unavailable("version-record-invalid");
    }
    logger.error({
      msg: "storage read failed",
      requestId,
      error: error instanceof Error ? error.name : String(error),
    });
    return unavailable("storage-unreachable");
  }
}
