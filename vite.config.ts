import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { globeJetWsPlugin } from './server/wsPlugin';

/** Serves `public/<dir>/index.html` cleanly for trailing-slash static subpages in Vite dev mode. */
function staticSubpageIndexPlugin(): Plugin {
  return {
    name: 'jetzone-static-subpage-index',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const rawUrl = req.url ?? '';
        const [pathname, query] = rawUrl.split('?');
        if (pathname && pathname !== '/' && !pathname.includes('.') && !pathname.startsWith('/api/') && !pathname.startsWith('/ws')) {
          const clean = pathname.replace(/\/+$/, '');
          const candidate = resolve(process.cwd(), 'public', clean.replace(/^\/+/, ''), 'index.html');
          if (existsSync(candidate)) {
            req.url = `${clean}/index.html${query ? `?${query}` : ''}`;
          }
        }
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [staticSubpageIndexPlugin(), globeJetWsPlugin()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    watch: {
      ignored: ['**/data/**'],
    },
  },
});
