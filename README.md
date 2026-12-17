# FrostRoute

Winter freight recovery, built as a TypeScript monorepo. This checkpoint verifies local connectivity. The network simulator and AWS deployment come later.

## Run locally

Use Node.js 24 and npm. From the repository root run:

```sh
npm ci
npm run check
npm run dev
```

Open the local address printed by Vite. **Connected** means GET /health returned the expected service and status. Check again repeats the request. No AWS credentials are needed.

## Commands

- `npm run check` runs type checking, lint, unit tests and both builds.
- `npm run format` formats source and tests.
- `npm run build` outputs the site to apps/web/dist and the Lambda bundle to apps/api/dist/handler.cjs.

## Configuration

Vite development serves the Lambda health handler locally. For a deployed API set VITE_API_URL in apps/web/.env.local or in the frontend build environment and restart Vite or rebuild. The production web output needs a configured backend or a same-origin /health route. Never put credentials in frontend environment variables.

See [architecture](docs/ARCHITECTURE.md).
