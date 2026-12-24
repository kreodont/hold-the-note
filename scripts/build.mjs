import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/public', { recursive: true });
const common = { bundle: true, minify: true, legalComments: 'none', logLevel: 'warning' };
await build({ ...common, entryPoints: { app: 'src/client/main.ts' }, outdir: 'dist/public', format: 'esm', target: ['safari16', 'chrome110', 'firefox115'], supported: { 'top-level-await': true } });
await build({ ...common, minify: false, entryPoints: ['src/server/main.ts'], outfile: 'dist/server.mjs', format: 'esm', platform: 'node', target: 'node24' });
for (const f of ['index.html', 'app.css', 'icon.svg', 'icon.png']) if (existsSync(`web/${f}`)) cpSync(`web/${f}`, `dist/public/${f}`);
cpSync('web/sounds', 'dist/public/sounds', { recursive: true });
