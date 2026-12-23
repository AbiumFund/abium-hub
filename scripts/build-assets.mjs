import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(ROOT, 'public/build');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const common = { minify: true, target: ['es2020', 'safari15'], legalComments: 'none', logLevel: 'warning', charset: 'utf8' };

await build({ ...common, entryPoints: ['public/js/scene.js', 'public/js/coin.js'].map((f) => path.join(ROOT, f)), bundle: true, format: 'esm', outdir: out,
  alias: { 'three/addons': path.join(ROOT, 'node_modules/three/examples/jsm') } });
const plain = fs.readdirSync(path.join(ROOT, 'public/js')).filter((f) => f.endsWith('.js') && !['scene.js', 'coin.js'].includes(f));
await build({ ...common, entryPoints: plain.map((f) => path.join(ROOT, 'public/js', f)), outdir: out, bundle: false });
await build({ ...common, entryPoints: [path.join(ROOT, 'public/css/app.css')], outdir: out, loader: { '.css': 'css' } });

for (const f of fs.readdirSync(out).sort()) console.log(`${f.padEnd(14)} ${(fs.statSync(path.join(out, f)).size / 1024).toFixed(1)} КБ`);
