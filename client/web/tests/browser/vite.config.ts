import path from "node:path"
import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"

// Explicit test configuration; no test login endpoint is added to production.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "../../src") },
    dedupe: ["react", "react-dom", "livekit-client"],
  },
  server: {
    host: "127.0.0.1",
    // Keep unrelated file edits from reloading the measured media owner.
    hmr: process.env.RTC_LOAD_STATIC === "1" ? false : undefined,
    fs: { allow: [path.resolve(import.meta.dirname, "../../../..")] },
    proxy: {
      "/__rtc-test": {
        target: process.env.RTC_TEST_TARGET ?? "http://127.0.0.1:17490",
      },
      "/api/client": {
        target: process.env.RTC_TEST_TARGET ?? "http://127.0.0.1:17490",
        ws: true,
      },
    },
  },
})
