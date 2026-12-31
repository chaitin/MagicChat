import path from "node:path"
import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "../../src/renderer") },
    dedupe: ["react", "react-dom"],
  },
  server: {
    host: "127.0.0.1",
    fs: { allow: [path.resolve(import.meta.dirname, "../../../..")] },
  },
})
