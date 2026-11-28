/* ============================================================================
 * HALI · engine-worker.js — el motor de CARCOSA (Python) dentro del navegador
 *
 * Solo se usa en el build sin servidor (itch.io). Carga Pyodide (CPython en
 * WebAssembly), desempaqueta engine/ + sim/ desde carcosa-engine.zip y atiende
 * las mismas rutas que sim/game_server.py vía sim/browser_api.handle().
 *
 * Corre en un Worker para que los pasos de los bots no congelen el render.
 * Protocolo:
 *   entrada  {id, method, path, body}
 *   salida   {id, raw}            raw = '{"status": 200, "data": {...}}'
 *            {type: 'progress', stage}
 *            {type: 'ready'} | {type: 'fatal', message}
 * ==========================================================================*/
import { loadPyodide } from './pyodide/pyodide.esm.js';

const ENGINE_ZIP = new URL('./carcosa-engine.zip', import.meta.url).href;
const INDEX_URL = new URL('./pyodide/', import.meta.url).href;

// Si un CDN sirve el .wasm como application/octet-stream, la compilación en
// streaming lo rechaza ("Incorrect response MIME type") y Pyodide se queda
// colgado sin rechazar la promesa. Con otro MIME se compila desde los bytes.
for (const name of ['instantiateStreaming', 'compileStreaming']) {
  const streaming = WebAssembly[name];
  if (typeof streaming !== 'function') continue;
  WebAssembly[name] = async (source, ...rest) => {
    const resp = await source;
    const type = (resp && resp.headers && resp.headers.get('Content-Type')) || '';
    if (/^application\/wasm\b/i.test(type)) return streaming.call(WebAssembly, resp, ...rest);
    const bytes = await resp.arrayBuffer();
    return name === 'compileStreaming'
      ? WebAssembly.compile(bytes)
      : WebAssembly.instantiate(bytes, ...rest);
  };
}

let api = null;

const booting = (async () => {
  self.postMessage({ type: 'progress', stage: 'runtime' });
  const [py, zip] = await Promise.all([
    loadPyodide({
      indexURL: INDEX_URL,
      stdout: (s) => console.log('[motor]', s),
      stderr: (s) => console.warn('[motor]', s),
    }),
    fetch(ENGINE_ZIP).then((r) => {
      if (!r.ok) throw new Error(`carcosa-engine.zip → ${r.status}`);
      return r.arrayBuffer();
    }),
  ]);
  self.postMessage({ type: 'progress', stage: 'engine' });
  py.unpackArchive(new Uint8Array(zip), 'zip', { extractDir: '/home/pyodide/carcosa' });
  py.runPython("import sys; sys.path.insert(0, '/home/pyodide/carcosa')");
  api = py.pyimport('sim.browser_api');
  api.handle('GET', '/health', null);
})();

booting.then(
  () => self.postMessage({ type: 'ready' }),
  (e) => self.postMessage({ type: 'fatal', message: String((e && e.message) || e) }),
);

self.onmessage = async (ev) => {
  const { id, method, path, body } = ev.data || {};
  try {
    await booting;
  } catch (e) {
    self.postMessage({ id, raw: JSON.stringify({ status: 503, data: { detail: 'El motor no arrancó.' } }) });
    return;
  }
  let raw;
  try {
    raw = api.handle(method, path, body == null ? null : JSON.stringify(body));
  } catch (e) {
    raw = JSON.stringify({ status: 500, data: { detail: String((e && e.message) || e) } });
  }
  self.postMessage({ id, raw });
};
