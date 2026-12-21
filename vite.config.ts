import { cpSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import pkg from './package.json';

// CEP loads the panel from file:// where <script type="module"> fails CORS and
// module preload polyfills are blocked. Strip type="module"/crossorigin from the
// built HTML so the IIFE bundle runs as a classic script.
function cepClassicScript(): Plugin {
  return {
    name: 'cep-classic-script',
    enforce: 'post',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        return html
          .replace(/<script type="module" crossorigin/g, '<script defer')
          .replace(/\s+crossorigin/g, '');
      },
    },
  };
}

// Copies the static CEP payload (manifest, ExtendScript bridge, icons, packaged compiler sidecar) into dist/.
function copyCepAssets(): Plugin {
  return {
    name: 'copy-cep-assets',
    apply: 'build',
    closeBundle() {
      const root = resolve(__dirname);
      const dist = resolve(root, 'dist');
      for (const dir of ['CSXS', 'host', 'icons', 'bin']) {
        const from = resolve(root, dir);
        if (!existsSync(from)) continue;
        cpSync(from, resolve(dist, dir), { recursive: true });
      }
      // Bundle the generated Vietnamese handwritten demo font project for the "Nạp Font Demo" button.
      const demoFont = resolve(root, 'fixtures', 'SCCTLM_Demo.scctlm');
      if (existsSync(demoFont)) {
        cpSync(demoFont, resolve(dist, 'fixtures', 'SCCTLM_Demo.scctlm'), { recursive: true });
      }
    },
  };
}

export default defineConfig({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __UPDATE_REPO__: JSON.stringify(pkg.updateRepo),
  },
  plugins: [react(), tailwindcss(), cepClassicScript(), copyCepAssets()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome99',
    modulePreload: false,
    cssCodeSplit: false,
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        format: 'iife',
        inlineDynamicImports: true,
        entryFileNames: 'assets/app.js',
        assetFileNames: 'assets/[name][extname]',
      },
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Windows filesystem + antivirus can slow many atomic writes; keep headroom.
    testTimeout: 20000,
  },
});
