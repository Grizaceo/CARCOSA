/* Genera los assets gráficos que itch.io exige para una página de proyecto:
 *   · portada   630x500 (relación 315:250, la que recommends itch.io)
 *   · capturas 1280x800 (cualquier tamaño; se recomiendan 3-5)
 *
 * Captura la build SERVIDA (no file://) para que las rutas relativas funcionen
 * tal como lo harían en el CDN de itch.io.
 *
 * Uso: node scratch/itch_assets.cjs http://127.0.0.1:8802 dist/itch/assets
 */
const path = require('path');
const fs = require('fs');

const PW = process.env.PLAYWRIGHT_PATH || '/home/gris96/repos/runesky-duel-3d/node_modules/playwright';
const { chromium } = require(PW);

const base = (process.argv[2] || 'http://127.0.0.1:8802').replace(/\/$/, '');
const outDir = process.argv[3] || 'dist/itch/assets';

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch({ args: ['--no-sandbox', '--enable-gpu', '--ignore-gpu-blocklist'] });

  // ── Portada: el tablero renderizado, recortado a 630x500 ───────────────
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(base + '/index.html', { waitUntil: 'networkidle' });
    await page.waitForTimeout(3000);
    const canvas = await page.$('#stage');
    const buf = await canvas.screenshot();
    // Recortar a 630x500 desde el centro del tablero.
    const p2 = await browser.newPage({ viewport: { width: 630, height: 500 } });
    await p2.setContent(
      `<style>html,body{margin:0;padding:0;background:#0b0a12;}
       img{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%) scale(1.32);transform-origin:center;}</style>
       <img src="data:image/png;base64,${buf.toString('base64')}">`
    );
    await p2.waitForTimeout(600);
    await p2.screenshot({ path: path.join(outDir, 'cover-630x500.png') });
    await p2.close();
    console.log('cover-630x500.png OK');
    await page.close();
  }

  // ── Capturas: distintos estados del juego ────────────────────────────────
  const shots = [
    { name: 'shot-1-tablero.png', action: null },
    { name: 'shot-2-cronica.png', action: async (p) => { await p.evaluate(() => { const t = document.getElementById('timeline'); if (t) { t.value = Math.floor(t.max * 0.45); t.dispatchEvent(new Event('input', { bubbles: true })); } }); await p.waitForTimeout(900); } },
    { name: 'shot-3-reglas.png', action: async (p) => { await p.click('#btn-rules'); await p.waitForTimeout(900); } },
    { name: 'shot-4-analisis.png', action: async (p) => { await p.evaluate(() => { const t = document.getElementById('timeline'); if (t) { t.value = Math.floor(t.max * 0.75); t.dispatchEvent(new Event('input', { bubbles: true })); } }); await p.waitForTimeout(800); await p.evaluate(() => { const a = document.getElementById('analysis-panel'); if (a) a.open = true; }); await p.waitForTimeout(400); } },
  ];

  for (const s of shots) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(base + '/index.html', { waitUntil: 'networkidle' });
    await page.waitForTimeout(2500);
    if (s.action) await s.action(page);
    await page.screenshot({ path: path.join(outDir, s.name) });
    console.log(s.name, 'OK');
    await page.close();
  }

  await browser.close();
  console.log('\nAssets en', path.resolve(outDir));
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
