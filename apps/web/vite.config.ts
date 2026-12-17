import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { defineConfig, type Connect } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { createApi, isApiPath } from "../api/src/app";
import { MemoryRunRepo } from "../api/src/storage/runRepo";

// Local development uses in-memory storage, so `npm run dev` needs no AWS access.
// Runs live until the dev server restarts.
const localApi = createApi({
  build: "local",
  repo: new MemoryRunRepo({
    version: "local-dev",
    seededAt: new Date().toISOString(),
  }),
});

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => (data += chunk));
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

// Serves the API in-process for `vite` (dev) and `vite preview` (production bundle).
const apiMiddleware: Connect.NextHandleFunction = async (req, res, next) => {
  const path = (req.url ?? "").split("?")[0] ?? "";
  if (!isApiPath(path)) return next();
  try {
    const headers: Record<string, string | undefined> = {};
    for (const [name, value] of Object.entries(req.headers)) {
      headers[name.toLowerCase()] = Array.isArray(value)
        ? value.join(",")
        : value;
    }
    const response = await localApi.handle({
      method: req.method ?? "GET",
      path,
      requestId: randomUUID(),
      headers,
      body: await readBody(req),
    });
    res.writeHead(response.statusCode, response.headers);
    res.end(response.body);
  } catch (error) {
    next(error);
  }
};

export default defineConfig({
  build: {
    // The map chunk is MapLibre itself (~1.1 MB, ~310 kB gzipped). It loads
    // lazily after the page, so it never delays the tables or controls.
    chunkSizeWarningLimit: 1200,
  },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "local-frostroute-api",
      configureServer(server) {
        server.middlewares.use(apiMiddleware);
      },
      configurePreviewServer(server) {
        server.middlewares.use(apiMiddleware);
      },
    },
  ],
});
