import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { handler } from "../api/src/handler";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "local-frostroute-health",
      configureServer(server) {
        server.middlewares.use(async (req, res, next) => {
          if (req.url !== "/health" || req.method !== "GET") return next();
          try {
            const response = await handler();
            res.writeHead(response.statusCode ?? 500, {
              "content-type": "application/json",
              "cache-control": "no-store",
            });
            res.end(response.body);
          } catch (error) {
            next(error);
          }
        });
      },
    },
  ],
});
