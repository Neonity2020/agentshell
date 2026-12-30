import { tanstackRouter } from '@tanstack/router-plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The Vite dev server is only a front end for the SPA: every /api call (including SSE) is proxied to the Bun
// server that owns the agent. The two talk over loopback exactly as they do in production.
const apiPort = Number(process.env.AGENTSHELL_DEV_PORT ?? 7317)
const webPort = Number(process.env.AGENTSHELL_WEB_PORT ?? 5173)

export default defineConfig({
  plugins: [tanstackRouter({ target: 'react', autoCodeSplitting: true }), react()],
  server: {
    port: webPort,
    strictPort: true,
    proxy: {
      // changeOrigin makes the API server see Host: 127.0.0.1:<apiPort>, which its anti-DNS-rebinding check requires.
      '/api': { target: `http://127.0.0.1:${apiPort}`, changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
})
