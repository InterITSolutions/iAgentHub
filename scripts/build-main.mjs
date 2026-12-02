import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: true,
  external: ['electron', '@lydell/node-pty'],
  logLevel: 'info',
  loader: { '.ps1': 'text' },
};

await build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'out/main/main.js' });
await build({ ...common, entryPoints: ['src/main/stats.ts'], outfile: 'out/main/stats.js' });
await build({ ...common, entryPoints: ['src/preload/preload.ts'], outfile: 'out/preload/preload.js' });
