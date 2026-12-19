// Bundles the front-end (FullCalendar included) into dist/public — no third-party CDN.
import { build } from 'esbuild';
import { cpSync, mkdirSync } from 'node:fs';

mkdirSync('dist/public', { recursive: true });
await build({
  entryPoints: ['src/client/room.ts'],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2020'],
  outfile: 'dist/public/room.js',
  legalComments: 'none',
});
cpSync('public', 'dist/public', { recursive: true });
console.log('client built → dist/public');
