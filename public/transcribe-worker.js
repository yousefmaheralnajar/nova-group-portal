// Nova Group — in-browser call transcription (Whisper, runs on the user's own computer).
// Runs in a Web Worker so the page stays responsive.
//
// in:  { type: 'run', id, audio: Float32Array (16 kHz mono) }
// out: { type: 'status', id, stage: 'download' | 'load' | 'transcribe', pct }
//      { type: 'done', id, text, chunks: [{ start, end, text }] }
//      { type: 'error', id, message }
import { pipeline, env } from '/vendor/transformers-4.3.2.min.js';

const MODEL = 'onnx-community/whisper-base.en';   // English, ~77 MB download, cached by the browser after the first time
const RATE = 16000, WINDOW_S = 30, STRIDE_S = 5;

// Serve the WebAssembly runtime from this site, not a third-party CDN.
const ua = self.navigator?.userAgent || '';
const oldSafari = /Safari\//.test(ua) && !/Chrome|Chromium|Edg\//.test(ua) && Number((ua.match(/Version\/(\d+)/) || [])[1] || 99) < 26;
const flavor = oldSafari && !self.navigator?.gpu ? '' : '.asyncify';
env.backends.onnx.wasm.wasmPaths = {
  mjs: `/vendor/ort/ort-wasm-simd-threaded${flavor}.mjs`,
  wasm: `/vendor/ort/ort-wasm-simd-threaded${flavor}.wasm`,
};
env.allowLocalModels = false;
env.useBrowserCache = true;

let asr = null;
async function load(id) {
  if (asr) return asr;
  const files = {}; let best = 0;
  asr = await pipeline('automatic-speech-recognition', MODEL, {
    dtype: 'q8',
    device: 'wasm',
    progress_callback: p => {
      if (p.status === 'progress' && p.total) {
        files[p.file] = [p.loaded, p.total];
        const all = Object.values(files), got = all.reduce((a, [l]) => a + l, 0), tot = all.reduce((a, [, t]) => a + t, 0);
        best = Math.max(best, Math.min(99, Math.round(got / tot * 100)));   // never goes backwards as more files start
        postMessage({ type: 'status', id, stage: 'download', pct: best });
      } else if (p.status === 'ready') postMessage({ type: 'status', id, stage: 'load', pct: 100 });
    },
  }).catch(e => { asr = null; throw e; });
  return asr;
}

self.onmessage = async ({ data }) => {
  if (data?.type !== 'run') return;
  const { id, audio } = data;
  try {
    const run = await load(id);
    // how many 30 s windows the pipeline will process (same arithmetic as its own chunking)
    const win = RATE * WINDOW_S, jump = win - 2 * RATE * STRIDE_S;
    const total = audio.length <= win ? 1 : Math.ceil((audio.length - win) / jump) + 1;
    let done = 0;
    postMessage({ type: 'status', id, stage: 'transcribe', pct: 0 });
    const streamer = { put() {}, end() { done++; postMessage({ type: 'status', id, stage: 'transcribe', pct: Math.min(99, Math.round(done / total * 100)) }); } };
    const out = await run(audio, { chunk_length_s: WINDOW_S, stride_length_s: STRIDE_S, return_timestamps: true, streamer });
    const chunks = (out.chunks || []).map(c => ({ start: c.timestamp?.[0] ?? null, end: c.timestamp?.[1] ?? null, text: String(c.text || '').trim() })).filter(c => c.text);
    postMessage({ type: 'done', id, text: String(out.text || '').trim(), chunks });
  } catch (e) {
    postMessage({ type: 'error', id, message: String(e?.message || e) });
  }
};
