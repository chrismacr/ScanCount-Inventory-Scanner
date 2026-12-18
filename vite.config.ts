import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig, type Plugin } from 'vite';

function disableViteClientWsPlugin(): Plugin {
  return {
    name: 'disable-vite-client-ws',
    enforce: 'pre',
    transform(code, id) {
      if (id.includes('vite/dist/client/client.mjs') || id.includes('@vite/client')) {
        return {
          code: code
            .replace(
              /transport\.connect\(createHMRHandler\(handleMessage\)\);/g,
              '/* HMR WebSocket connection disabled */'
            )
            .replace(
              /setupForwardConsoleHandler\(transport,\s*forwardConsole\);/g,
              '/* HMR console forward disabled */'
            ),
          map: null,
        };
      }
      return null;
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [disableViteClientWsPlugin(), react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname || '.', '.'),
    },
  },
  server: {
    port: 3000,
    host: '0.0.0.0',
    hmr: false,
    ws: false,
  },
});
