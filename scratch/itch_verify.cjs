/* Verificación del build HALI para itch.io:
 *   - carga la página servida estáticamente (como itch.io hará)
 *   - comprueba que el replay embebido/cargado por fetch renderiza el tablero
 *   - comprueba que NO hay requests a un backend (el que itch.io bloquearía)
 *   - captura screenshots para la página del proyecto
 *
 * Uso: node scratch/itch_verify.cjs http://127.0.0.1:8801 [--shots dir]
 */
const path = require('path');
const fs = require('fs');

const PW = process.env.PLAYWRIGHT_PATH || '/home/gris96/repos/wow-forever/desktop/node_modules/playwright';
const { chromium } = require(PW);

const base = process.argv[2] || 'http://127.0.0.1:8801';
const shotIdx = process.argv.indexOf('--shots');
const shotDir = shotIdx > -1 ? process.argv[shotIdx + 1] : null;

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

  const errors = [];
  const failed = [];
  const external = [];

  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('requestfailed', (r) => failed.push(r.url() + ' :: ' + (r.failure() || {}).errorText));
  page.on('request', (r) => {
    const u = r.url();
    if (!u.startsWith(base) && !u.startsWith('data:') && !u.startsWith('blob:')) external.push(u);
  });

  const resp = await page.goto(base + '/index.html', { waitUntil: 'networkidle' });
  await page.waitForTimeout(3500);

  const state = await page.evaluate(() => {
    const c = document.getElementById('stage');
    let painted = 0;
    try {
      const ctx = c.getContext('2d');
      const d = ctx.getImageData(0, 0, Math.min(c.width, 600), Math.min(c.height, 400)).data;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) painted++;
    } catch (e) { painted = -1; }
    return {
      canvasW: c ? c.width : 0,
      canvasH: c ? c.height : 0,
      paintedPixels: painted,
      hasHALI: typeof HALI !== 'undefined',
      modules: typeof HALI !== 'undefined'
        ? Object.keys(HALI).filter((k) => typeof HALI[k] === 'object' || typeof HALI[k] === 'function')
        : [],
      liveSession: !!(window.HALI && HALI.app && HALI.app.state && HALI.app.state.session),
      status: (document.getElementById('status') || {}).textContent || '',
    };
  });

  console.log(JSON.stringify({
    httpStatus: resp ? resp.status() : null,
    canvas: { w: state.canvasW, h: state.canvasH, painted: state.paintedPixels },
    hasHALI: state.hasHALI,
    modules: state.modules,
    liveSession: state.liveSession,
    status: state.status.trim().slice(0, 120),
    consoleErrors: errors,
    failedRequests: failed,
    externalRequests: external,
  }, null, 2));

  if (shotDir) {
    fs.mkdirSync(shotDir, { recursive: true });
    await page.screenshot({ path: path.join(shotDir, 'full.png') });
    const c = await page.$('#stage');
    if (c) await c.screenshot({ path: path.join(shotDir, 'board.png') });
    console.log('screenshots ->', shotDir);
  }

  await browser.close();
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
