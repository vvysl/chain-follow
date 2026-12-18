import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// Сайт собирается в web/dist, его раздаёт сервер (npm run web).
// Для разработки: npm run web в одном окне и npm run web:dev в другом, адрес :5173.
export default defineConfig({
  base: "/app/", // сайт живёт по адресу /app/, лендинг — на главной
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:3000" } },
});
