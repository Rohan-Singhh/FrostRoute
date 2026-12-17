import { randomUUID } from "node:crypto";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { API_PATHS, createApi } from "../api/src/app";
import { MemoryRunRepo } from "../api/src/storage/runRepo";

// Local development uses in-memory storage, so `npm run dev` needs no AWS access.
const localApi = createApi({
  repo: new MemoryRunRepo({
    version: "local-dev",
    seededAt: new Date().toISOString(),
  }),
});

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "local-frostroute-api",
      configureServer(server) {
        server.middlewares.use(async (req, res, next) => {
          const path = (req.url ?? "").split("?")[0] ?? "";
          if (!(API_PATHS as readonly string[]).includes(path)) return next();
          try {
            const response = await localApi.handle({
              method: req.method ?? "GET",
              path,
              requestId: randomUUID(),
            });
            res.writeHead(response.statusCode, response.headers);
            res.end(response.body);
          } catch (error) {
            next(error);
          }
        });
      },
    },
  ],
});
