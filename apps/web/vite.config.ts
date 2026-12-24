import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const BUILT = new Date();

/** `version.json` : date de l'interface et empreinte de chaque fichier. Le site et l'application PC
 *  s'en servent pour se mettre à jour. L'aide et les guides, ouverts dans le navigateur, n'y sont pas. */
function versionFile(): Plugin {
  let out = 'dist';
  return {
    name: 'velox-version',
    apply: 'build',
    configResolved(c) {
      out = resolve(c.root, c.build.outDir);
    },
    closeBundle() {
      const names = readdirSync(out, { withFileTypes: true }).filter((e) => e.isFile() && !['version.json', 'sw.js'].includes(e.name)).map((e) => e.name);
      names.push(...readdirSync(join(out, 'assets')).map((n) => 'assets/' + n));
      const files = names.sort().map((path) => {
        const data = readFileSync(join(out, path));
        return { path, size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
      });
      writeFileSync(join(out, 'version.json'), JSON.stringify({ built: BUILT.getTime(), files }));
    },
  };
}

// En développement, l'API Rust tourne sur 127.0.0.1:8090 : Vite relaie /api, /media et la WebSocket.
export default defineConfig({
  plugins: [react(), versionFile()],
  // Date de compilation de l'interface, affichée dans Paramètres → Mises à jour.
  define: { __BUILD_TIME__: JSON.stringify(BUILT.toISOString()) },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8090', ws: true, changeOrigin: false },
      '/media': { target: 'http://127.0.0.1:8090' },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 1500,
  },
});
