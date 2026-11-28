/* Imágenes para la página de itch.io, sacadas del build REAL.
 *
 *   cover.png         portada 630×500 (exportada al doble: 1260×1000)
 *   shot-1-inicio.png … shot-4-*.png      capturas 1280×720
 *
 * Uso:
 *   PLAYWRIGHT_PATH=/ruta/a/node_modules/playwright \
 *     node tools/itch/page_assets.cjs dist/itch/carcosa-itch.zip dist/itch/assets
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { serveDir } = require('./serve.cjs');

const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const PORT = 8904;

function extract(zipPath) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'carcosa-itch-'));
  execFileSync('python3', ['-m', 'zipfile', '-e', zipPath, dir]);
  return dir;
}

(async () => {
  const target = process.argv[2] || 'dist/itch/carcosa-itch.zip';
  const out = process.argv[3] || 'dist/itch/assets';
  fs.mkdirSync(out, { recursive: true });
  const dir = fs.statSync(target).isDirectory() ? target : extract(target);
  const server = await serveDir(dir, PORT, '127.0.0.1');
  const url = `http://127.0.0.1:${PORT}/index.html`;
  const browser = await chromium.launch();

  // ── Portada: el tablero de la partida de demostración + el título ──
  {
    const page = await browser.newPage({ viewport: { width: 630, height: 500 }, deviceScaleFactor: 2 });
    await page.goto(url);
    await page.waitForFunction(() => HALI.app.state.session && HALI.app.state.session.frames.length > 0, null, { timeout: 30000 });
    await page.evaluate(() => HALI.app.seek(Math.floor(HALI.app.state.session.frames.length * 0.55)));
    await page.addStyleTag({ content: `
      body > *:not(#stage):not(#cover-title) { display: none !important; }
      #cover-title { position: fixed; left: 0; right: 0; bottom: 22px; text-align: center; pointer-events: none;
        font-family: 'Didot','Bodoni MT','Cochin','Playfair Display',Georgia,serif; color: #f2e8c4; }
      #cover-title h1 { font-weight: 400; font-size: 58px; letter-spacing: 0.34em; margin-right: -0.34em;
        text-shadow: 0 0 26px rgba(212,160,23,0.55), 0 2px 18px rgba(0,0,0,0.9); }
      #cover-title p { margin-top: 6px; font-family: Georgia,serif; font-style: italic; font-size: 14px;
        letter-spacing: 0.08em; color: #d4a017; text-shadow: 0 1px 10px rgba(0,0,0,0.95); }` });
    await page.evaluate(() => {
      const d = document.createElement('div');
      d.id = 'cover-title';
      d.innerHTML = '<h1>CARCOSA</h1><p>un cooperativo de horror · 1 a 4 jugadores</p>';
      document.body.appendChild(d);
      // La torre completa arriba y el título en la franja inferior.
      HALI.camera.zoom = 0.5; HALI.camera.x = 0; HALI.camera.y = -62;
    });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(out, 'cover.png') });
    await page.close();
  }

  // ── Capturas 1280×720 de una partida real ──
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.addInitScript(() => { window.HALI_BOT_DELAY = 25; });
  await page.goto(url);
  await page.waitForFunction(() => !document.getElementById('btn-start-game').disabled, null, { timeout: 60000 });
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(out, 'shot-1-inicio.png') });

  await page.click('#btn-start-game');
  let gotTurn = false, gotCard = false;
  const deadline = Date.now() + 240000;
  while (Date.now() < deadline) {
    const st = await page.evaluate(() => {
      const S = HALI.app.state;
      return { done: !!(S.view && S.view.done), actor: S.legalActor, round: S.view && S.view.r,
        legal: S.legal.map((a) => a.type), card: !document.getElementById('card-panel').classList.contains('hidden') };
    });
    if (st.done) break;
    if (!st.actor) { await page.waitForTimeout(50); continue; }
    if (!gotTurn && st.round >= 3) {
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(out, 'shot-2-tu-turno.png') });
      gotTurn = true;
    }
    if (gotTurn && !gotCard && st.card) {
      await page.screenshot({ path: path.join(out, 'shot-3-carta.png') });
      gotCard = true;
    }
    // Preferir registrar (revela cartas), si no, cualquier botón.
    const btns = await page.$$('#action-bar .act-btn');
    if (!btns.length) { await page.waitForTimeout(50); continue; }
    let pick = btns[Math.floor(Math.random() * btns.length)];
    for (const b of btns) if (/registrar/.test(await b.textContent()) && Math.random() < 0.7) pick = b;
    await pick.click();
    await page.waitForTimeout(gotTurn && !gotCard ? 500 : 60);
  }
  await page.waitForTimeout(2200);
  const ended = await page.evaluate(() => !!(HALI.app.state.view && HALI.app.state.view.done));
  await page.screenshot({ path: path.join(out, ended ? 'shot-4-final.png' : 'shot-4-ronda-avanzada.png') });

  await browser.close();
  server.close();
  console.log('imágenes en', out, fs.readdirSync(out).join(', '));
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
