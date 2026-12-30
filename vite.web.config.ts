import path from 'node:path';
import { build, defineConfig, type Plugin, type UserConfig } from 'vite';
import react from '@vitejs/plugin-react';

const rootDir = __dirname;

/**
 * Rewrites Electron's custom hubmedia:// preview URL to the web server's /file?path= endpoint
 * during the web build, without modifying src/renderer/Media.tsx.
 */
function webMediaPlugin(): Plugin {
  return {
    name: 'iagenthub-web-media',
    transform(code, id) {
      const norm = id.replace(/\\/g, '/');
      if (!norm.endsWith('/src/renderer/Media.tsx')) return null;
      const target = 'hubmedia://file/?p=${encodeURIComponent(p)}';
      if (!code.includes(target)) return null;
      return {
        code: code.replace(target, '/file?path=${encodeURIComponent(p)}'),
        map: null,
      };
    },
  };
}

function signinConfig(): UserConfig {
  return {
    root: path.resolve(rootDir, 'src/web/signin'),
    base: '/s/',
    build: {
      outDir: path.resolve(rootDir, 'out/web/signin'),
      emptyOutDir: true,
      modulePreload: { polyfill: false },
      rollupOptions: {
        input: {
          index: path.resolve(rootDir, 'src/web/signin/index.html'),
          ip: path.resolve(rootDir, 'src/web/signin/ip.html'),
        },
        output: {
          entryFileNames: 'assets/[name]-[hash].js',
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash][extname]',
        },
      },
    },
  };
}

/** Builds out/web/signin automatically right after out/web/app when invoked with plain `vite build -c vite.web.config.ts`. */
function buildSigninTooPlugin(): Plugin {
  return {
    name: 'iagenthub-web-signin',
    async closeBundle() {
      await build({ ...signinConfig(), configFile: false });
    },
  };
}

export default defineConfig(({ mode }) => {
  if (mode === 'signin') return signinConfig();
  return {
    root: path.resolve(rootDir, 'src/web'),
    base: '/a/',
    plugins: [
      webMediaPlugin(),
      react(),
      ...(mode === 'app' ? [] : [buildSigninTooPlugin()]),
    ],
    build: {
      outDir: path.resolve(rootDir, 'out/web/app'),
      emptyOutDir: true,
      chunkSizeWarningLimit: 2000,
      modulePreload: { polyfill: false },
      rollupOptions: {
        input: path.resolve(rootDir, 'src/web/index.html'),
        output: {
          entryFileNames: 'assets/[name]-[hash].js',
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash][extname]',
        },
      },
    },
  };
});
