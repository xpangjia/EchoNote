import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig(({ mode }) => ({
  publicDir: mode === "preview" ? "preview-public" : false,
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
  },
  server: {
    host: "127.0.0.1",
    port: 22601,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:22600",
        changeOrigin: false,
      },
    },
  },
}));
