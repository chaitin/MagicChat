import path from "path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, loadEnv } from "vite"
import { configureOIDCProxy } from "./dev/oidc-proxy"

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, path.resolve(__dirname, "../.."), "")
  const port = env.ADMIN_HTTPS_PORT || "1443"
  const adminOrigin = new URL(
    `https://${env.PUBLIC_HOSTNAME || "localhost"}:${port}`
  ).origin
  return {
    plugins: [react(), tailwindcss()],
    server: {
      host: "0.0.0.0",
      port: 20060,
      strictPort: true,
      allowedHosts: [new URL(adminOrigin).hostname],
      proxy: {
        "/api": {
          changeOrigin: true,
          target: "http://localhost:20080",
          ws: true,
          configure: configureOIDCProxy(adminOrigin),
        },
      },
    },
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
  }
})
