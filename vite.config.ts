import { defineConfig } from 'vite';
import { globeJetWsPlugin } from './server/wsPlugin';

export default defineConfig({
  plugins: [globeJetWsPlugin()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    watch: {
      ignored: ['**/data/**'],
    },
  },
});
