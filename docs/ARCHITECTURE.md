# Architecture

```
Browser (Amplify Hosting)
   │  GET /health            CORS: hosted origin + localhost:5173
   ▼
API Gateway HTTP API        throttled: 10 req/s, burst 20
   │
   ▼
Lambda (Node.js 24, arm64)  apps/api/src/handler.ts → app.ts → routes/*
   │  RunRepo interface
   ▼
DynamoDB (on demand)        PK/SK keys, TTL on expiresAt, read-only IAM for now
```

## Layout

- `packages/contracts` — Zod schemas shared by the browser, the API, tests and scripts. Every response is validated against them.
- `apps/api/src/app.ts` — transport-neutral router. Takes `{ method, path, requestId }`, returns status, headers and JSON. Logs one line per request with status and duration.
- `apps/api/src/handler.ts` — Lambda adapter. Builds the DynamoDB client once per container and uses the Lambda request ID, so the ID shown in the browser matches the log lines.
- `apps/api/src/storage/runRepo.ts` — the storage boundary. `DynamoRunRepo` for AWS, `MemoryRunRepo` for local development and tests. Routes never import the AWS SDK.
- `apps/web/vite.config.ts` — runs the same `app.ts` with `MemoryRunRepo` inside the dev server, so local development needs no AWS access.
- `packages/engine` — reserved for the deterministic simulation and recovery logic. It will receive a snapshot and explicit time, never call AWS or read the clock.
- `infra/template.yaml` — SAM stack: HTTP API, Lambda, table, log group (7-day retention) and an optional monthly cost budget.
- `scripts/` — `deploy`, `seed` and `smoke`. They call the AWS CLI, so they use the same `aws login` session and store nothing.

## Health contract

| Status    | Body                                                  | Meaning                                                                     |
| --------- | ----------------------------------------------------- | --------------------------------------------------------------------------- |
| 200       | `status: "ok"`, version, seededAt, storage, requestId | The version record was read                                                 |
| 503       | `status: "unavailable"`, reason                       | `version-record-missing`, `version-record-invalid` or `storage-unreachable` |
| 404 / 405 | `error.code`, requestId                               | Unknown path or wrong method                                                |

## Decisions

- **The Lambda is bundled by our own esbuild step**, not SAM's builder. SAM's esbuild builder expects a `package.json` per function, and this repository deliberately has one root `package.json`. `npm run deploy` builds first, then `sam deploy` packages `apps/api/dist/lambda`.
- **The AWS SDK is bundled** into the Lambda instead of using the runtime's copy, so the deployed code runs the exact version the tests ran.
- **CORS is enforced by API Gateway**, not the Lambda, so preflight requests never reach application code.
- **The cost budget excludes credits**, so it reports real usage even while free-plan credits cover the bill.

## Next checkpoints

1. Isolated demo runs with orders, warehouse stock and vehicles (`PK=RUN#id`), with per-run tokens.
2. A replayable map with a controllable simulation clock.
3. Fog disruptions, costed recovery options, warehouse substitution and passing-truck pickup in the engine.
4. Transactional approval with conflict handling, and a seeded benchmark against baseline policies.
