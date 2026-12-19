// Build step (Vercel runs this on every deploy): puts the in-browser transcriber's library files
// into public/vendor/. They come from the npm registry as package archives (nothing is installed),
// and every file must match the SHA-256 fingerprint below, or the build stops.
// These files aren't kept in git: they're large, and GitHub's secret scanner misreads one of them.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public', 'vendor');

const PACKAGES = [
  { spec: '@huggingface/transformers@4.3.2', files: {
    'dist/transformers.min.js': ['transformers-4.3.2.min.js', '8b5a3171f8876bab2b1820a7d65eb87628e3d30bb5ea85b9dd398e76eb34decb'],
  } },
  { spec: 'onnxruntime-web@1.31.0-dev.20260914-8d85527a0', files: {
    'dist/ort-wasm-simd-threaded.asyncify.mjs': ['ort/ort-wasm-simd-threaded.asyncify.mjs', '0966b6105cd936744498aa60df7a22cbd47af3374dbc64a9ab561c08a71e3611'],
    'dist/ort-wasm-simd-threaded.asyncify.wasm': ['ort/ort-wasm-simd-threaded.asyncify.wasm', '49871f5a4409519797e127440868a6d1923339d9185907f301a5b2a1d90af082'],
    'dist/ort-wasm-simd-threaded.mjs': ['ort/ort-wasm-simd-threaded.mjs', 'c57ca56328877353a575e51bbca6f18450027d6c9bf2307a2cb2c41363b4de9f'],
    'dist/ort-wasm-simd-threaded.wasm': ['ort/ort-wasm-simd-threaded.wasm', '06ba057753da3847e4c24f02d91ab133455b0817c69a44993a9a53a2146df9e3'],
  } },
];

const sha256 = f => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const ok = (f, want) => fs.existsSync(f) && sha256(f) === want;

let fetched = 0;
for (const { spec, files } of PACKAGES) {
  const wanted = Object.values(files).map(([to, want]) => [path.join(OUT, to), want]);
  if (wanted.every(([f, want]) => ok(f, want))) { console.log(`vendor: ${spec} already in place`); continue; }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-vendor-'));
  try {
    const out = execFileSync('npm', ['pack', spec, '--silent', '--pack-destination', tmp], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
    const tgz = path.join(tmp, out.trim().split('\n').pop().trim());
    execFileSync('tar', ['-xzf', tgz, '-C', tmp, ...Object.keys(files).map(f => 'package/' + f)], { stdio: 'inherit' });
    for (const [from, [to, want]] of Object.entries(files)) {
      const src = path.join(tmp, 'package', from), dst = path.join(OUT, to);
      const got = sha256(src);
      if (got !== want) throw new Error(`${spec} ${from}: fingerprint ${got} doesn't match ${want}. Refusing to use it.`);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      fetched++;
    }
    console.log(`vendor: ${spec} ok`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
console.log(`vendor: done (${fetched} file${fetched === 1 ? '' : 's'} fetched)`);
