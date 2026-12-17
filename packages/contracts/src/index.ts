import { z } from "zod";

/** Where the API read its data from. */
export const StorageKindSchema = z.enum(["memory", "dynamodb"]);
export type StorageKind = z.infer<typeof StorageKindSchema>;

/** The single harmless record seeded into the table to prove the read path. */
export const VersionRecordSchema = z
  .object({
    version: z.string().min(1).max(64),
    seededAt: z.iso.datetime(),
  })
  .strict();
export type VersionRecord = z.infer<typeof VersionRecordSchema>;

export const UnavailableReasonSchema = z.enum([
  "version-record-missing",
  "version-record-invalid",
  "storage-unreachable",
]);
export type UnavailableReason = z.infer<typeof UnavailableReasonSchema>;

const requestId = z.string().min(1);
/** The code actually running: a git commit stamped at deploy, or "local". */
const build = z.string().min(1).max(64);

export const HealthOkSchema = z
  .object({
    service: z.literal("frostroute"),
    status: z.literal("ok"),
    version: VersionRecordSchema.shape.version,
    seededAt: VersionRecordSchema.shape.seededAt,
    build,
    storage: StorageKindSchema,
    requestId,
  })
  .strict();

export const HealthUnavailableSchema = z
  .object({
    service: z.literal("frostroute"),
    status: z.literal("unavailable"),
    reason: UnavailableReasonSchema,
    build,
    storage: StorageKindSchema,
    requestId,
  })
  .strict();

/** GET /health returns 200 with the ok shape or 503 with the unavailable shape. */
export const HealthSchema = z.discriminatedUnion("status", [
  HealthOkSchema,
  HealthUnavailableSchema,
]);
export type Health = z.infer<typeof HealthSchema>;

export const ApiErrorSchema = z
  .object({
    error: z
      .object({
        code: z.enum([
          "bad-request",
          "unauthorized",
          "forbidden",
          "not-found",
          "conflict",
          "method-not-allowed",
          "run-limit",
          "internal",
        ]),
        message: z.string(),
      })
      .strict(),
    requestId,
  })
  .strict();
export type ApiError = z.infer<typeof ApiErrorSchema>;

// .ts extension so the Node-run scripts can import this file directly.
export * from "./schema.ts";
export * from "./recovery.ts";
