import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    hmr: false,
    proxy: { '/api': process.env.LOOMTREE_API_ORIGIN ?? 'http://127.0.0.1:8000' },
  },
})
