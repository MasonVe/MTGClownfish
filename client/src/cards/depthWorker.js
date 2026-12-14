// (The game's copy of the shader lab's depth worker.) Depth Anything V2 (transformers.js) in a worker, so the page keeps running while it thinks. WebGPU where the browser
// has it (half precision), WebAssembly otherwise (8-bit quantised). The model downloads once and the browser keeps it.
//
// in:  { id, model: 'small' | 'base', width, height, pixels (RGBA, transferred) }
// out: { id, progress: { file, loaded, total } } while downloading; then { id, width, height, depth (Uint8, 255 near) }
//      or { id, error }

import { RawImage, env, pipeline } from '@huggingface/transformers';
// the ONNX runtime's own code, bundled with the game rather than fetched from a CDN when the model first runs
import ortMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';

env.allowLocalModels = false;
env.backends.onnx.wasm.wasmPaths = { mjs: ortMjs, wasm: ortWasm };

const MODELS = { small: 'onnx-community/depth-anything-v2-small', base: 'onnx-community/depth-anything-v2-base' };
const loaded = new Map();

// set when WebGPU fails to run the model (some browsers' WebGPU can't): WebAssembly from then on
let noGpu = false;

async function estimator(which, id) {
  if (!loaded.has(which)) {
    const gpu = !noGpu && typeof navigator !== 'undefined' && 'gpu' in navigator && (await navigator.gpu.requestAdapter().catch(() => null));
    const opts = gpu ? { device: 'webgpu', dtype: 'fp16' } : { device: 'wasm', dtype: 'q8' };
    loaded.set(which, pipeline('depth-estimation', MODELS[which], {
      ...opts,
      progress_callback: (p) => {
        if (p.status === 'progress') self.postMessage({ id, progress: { file: p.file, loaded: p.loaded, total: p.total, device: opts.device } });
      },
    }).then((pipe) => ({ pipe, device: opts.device })));
  }
  return loaded.get(which);
}

// one picture at a time: the model's session can't run two at once (on WebGPU the second fails), and the warm-up and
// the cards on the table may both ask
let queue = Promise.resolve();
self.onmessage = (e) => {
  queue = queue.then(() => estimate(e.data));
};

async function estimate({ id, model, width, height, pixels }) {
  try {
    let { pipe, device } = await estimator(model, id);
    const t0 = performance.now();
    const image = new RawImage(new Uint8ClampedArray(pixels), width, height, 4);
    let out;
    try {
      out = await pipe(image);
    } catch (err) {
      if (device !== 'webgpu') throw err;
      // WebGPU couldn't run it: the same model on WebAssembly instead, for this and every art after
      console.warn('depth: WebGPU failed, using WebAssembly', err);
      noGpu = true;
      loaded.delete(model);
      ({ pipe, device } = await estimator(model, id));
      out = await pipe(image);
    }
    const d = out.depth;
    self.postMessage({ id, width: d.width, height: d.height, depth: d.data, device, ms: Math.round(performance.now() - t0) }, [d.data.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err?.message ?? err) });
  }
}
