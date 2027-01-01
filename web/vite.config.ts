import { defineConfig } from 'vite'

// changeOrigin: false сохраняет Host страницы, и проверка Origin на сервере
// работает по тому же правилу, что и без Vite.
const target = `http://localhost:${process.env.PORT ?? '8080'}`

export default defineConfig({
  server: {
    host: true,
    proxy: {
      '/api': { target, changeOrigin: false },
      '/ws': { target, changeOrigin: false, ws: true },
    },
  },
  build: {
    // CSP запрещает data: в стилях и скриптах, поэтому всё лежит файлами.
    assetsInlineLimit: 0,
  },
})
