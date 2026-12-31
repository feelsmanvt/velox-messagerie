import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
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

/** Arrière-plan de la caméra : les fichiers de MediaPipe viennent du paquet npm et sont servis par Zouplin. */
function mediapipe(): Plugin {
  let out = 'dist', root = '.';
  return {
    name: 'velox-mediapipe',
    apply: 'build',
    configResolved(c) {
      root = c.root;
      out = resolve(c.root, c.build.outDir, 'mediapipe');
    },
    closeBundle() {
      const from = join(root, 'node_modules/@mediapipe/selfie_segmentation');
      mkdirSync(out, { recursive: true });
      for (const f of readdirSync(from)) if (/^selfie_segmentation/.test(f)) copyFileSync(join(from, f), join(out, f));
    },
  };
}

// En développement, l'API Rust tourne sur 127.0.0.1:8090 : Vite relaie /api, /media et la WebSocket.
export default defineConfig({
  plugins: [react(), versionFile(), mediapipe()],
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
