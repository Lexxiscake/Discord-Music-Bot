import { defineConfig, loadEnv } from "vite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, "..");

export default defineConfig(({ mode }) => {
  // Lee el .env del bot (ACTIVITY_PORT, CLIENT_ID, VITE_*).
  const env = loadEnv(mode, projectRoot, "");
  const activityPort = env.ACTIVITY_PORT || "3000";
  const backend = `http://127.0.0.1:${activityPort}`;

  return {
    root: here,
    // Permite usar VITE_CLIENT_ID desde el .env del bot.
    envDir: projectRoot,
    build: {
      // El build cae directamente en /public, que sirve Express.
      outDir: path.resolve(projectRoot, "public"),
      emptyOutDir: true,
      target: "es2022",
    },
    server: {
      port: 5173,
      proxy: {
        "/ws": { target: `ws://127.0.0.1:${activityPort}`, ws: true },
        "/api": backend,
        "/media": backend,
        "/config.json": backend,
        "/ardilla.gif": backend,
      },
    },
  };
});
