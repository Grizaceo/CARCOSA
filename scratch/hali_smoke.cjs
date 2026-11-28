'use strict';
/**
 * scratch/hali_smoke.cjs — smoke de estabilidad del frontend isométrico HALI.
 *
 * Verifica, sin tocar las reglas ni el engine, que la capa web aguanta una
 * sesión de pruebas: carga, render, replay, bots, partida humana, resize,
 * recarga (F5) y ausencia de errores JS.
 *
 * Requisitos
 *   - server local:  python3 -m uvicorn sim.game_server:app --host 127.0.0.1 --port 8791
 *   - playwright (node). Si no está instalado en el proyecto, sirve el de npx:
 *       NODE_PATH=$(dirname $(dirname $(find ~/.npm/_npx -name playwright -maxdepth 4 -type d | head -1)))
 *
 * Uso
 *   node scratch/hali_smoke.cjs http://127.0.0.1:8791
 *   node scratch/hali_stability.cjs http://127.0.0.1:8791   # 90 s + dos navegadores + replay guardado
 *
 * Sale con código != 0 si algún check falla.
 */
const chromium = loadPlaywright().chromium;

const BASE = (process.argv[2] || 'http://127.0.0.1:8791').replace(/\/$/, '');
const EXEC = process.env.HALI_CHROME ||
  '/home/gris96/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome';
// La máquina tiene GPU: sin estos flags Chromium rasteriza por software y el
// canvas isométrico baja a ~13 fps, que no refleja el navegador real.
const ARGS = ['--no-sandbox', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'];

const results = [];
const rec = (check, pass, extra) => results.push({ check, pass: !!pass, ...(extra ? { extra } : {}) });

function loadPlaywright() {
  try { return require('playwright'); } catch (e) { /* sigue */ }
  const { execSync } = require('node:child_process');
  const found = execSync(
    "find ~/.npm/_npx -maxdepth 4 -type d -name playwright -print -quit", { encoding: 'utf8' }
  ).trim();
  if (!found) throw new Error('playwright no disponible: npm i playwright (o usa NODE_PATH)');
  return require(require('node:path').join(found, '..', '..') + '/node_modules/playwright');
}

function collect(page, tag, bucket) {
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('404')) bucket.push(`[${tag}] console.error: ${m.text()}`);
  });
  page.on('pageerror', (e) => bucket.push(`[${tag}] pageerror: ${e.message}`));
  page.on('requestfailed', (r) => {
    const u = r.url();
    if (u.includes('favicon')) return;
    bucket.push(`[${tag}] requestfailed: ${u} :: ${r.failure() && r.failure().errorText}`);
  });
  page.on('response', (r) => {
    if (r.status() >= 400 && !r.url().includes('favicon')) bucket.push(`[${tag}] http ${r.status()}: ${r.url()}`);
  });
}

// ¿el canvas tiene contenido? (muestreo de píxeles opacos y variedad de color)
async function canvasStats(page) {
  return page.evaluate(() => {
    const c = document.getElementById('stage');
    const g = c.getContext('2d');
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let nonBlank = 0; const colors = new Set();
    for (let i = 0; i < d.length; i += 4 * 997) {
      const r = d[i], gg = d[i + 1], b = d[i + 2], a = d[i + 3];
      if (a > 0 && (r > 8 || gg > 8 || b > 8)) nonBlank++;
      colors.add((r >> 4) + ',' + (gg >> 4) + ',' + (b >> 4));
    }
    return { w: c.width, h: c.height, nonBlank, colors: colors.size };
  });
}

(async () => {
  const browser = await chromium.launch({ executablePath: EXEC, args: ARGS });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });

  // ── 1. Carga + demo embebida (render isométrico) ────────────────────────
  {
    const errors = [];
    const p = await ctx.newPage();
    collect(p, 'replay', errors);
    const t0 = Date.now();
    await p.goto(BASE + '/static/hali/', { waitUntil: 'load' });
    await p.waitForFunction(() => typeof HALI !== 'undefined' && HALI.app && HALI.app.state.view, null, { timeout: 15000 });
    const loadMs = Date.now() - t0;
    await p.waitForTimeout(1200);
    const st = await canvasStats(p);
    rec('carga demo y renderiza tablero', st.nonBlank > 50 && st.colors > 3, { loadMs, ...st });

    const fps = await p.evaluate(() => new Promise((res) => {
      let n = 0; const t0 = performance.now();
      const tick = () => { n++; if (performance.now() - t0 < 2000) requestAnimationFrame(tick); else res(Math.round(n / ((performance.now() - t0) / 1000))); };
      requestAnimationFrame(tick);
    }));
    rec('bucle de render estable (>=30fps)', fps >= 30, { fps });

    const before = await p.evaluate('HALI.app.state.frameIdx');
    await p.keyboard.press('Space');
    await p.waitForTimeout(1800);
    await p.keyboard.press('Space');
    const after = await p.evaluate('HALI.app.state.frameIdx');
    rec('replay avanza con espacio', after > before, { before, after });
    rec('replay sin errores JS', errors.length === 0, errors.slice(0, 5));
    await p.close();
  }

  // ── 2. Espectador: 4 bots en vivo, paso a paso y auto ──────────────────
  {
    const errors = [];
    const p = await ctx.newPage();
    collect(p, 'bots', errors);
    await p.goto(BASE + '/static/hali/', { waitUntil: 'load' });
    await p.waitForFunction('typeof HALI !== "undefined" && !!HALI.app');
    await p.fill('#live-url', BASE);
    await p.selectOption('#new-bot-policy', 'GOAL');
    await p.click('#btn-watch-bots');
    await p.waitForFunction('HALI.app.state.view && HALI.app.state.view._paused === true', null, { timeout: 20000 });
    const seats = await p.locator('#hud-players .pcard').count();
    rec('espectador crea partida con 4 asientos', seats === 4, { seats });

    const s0 = await p.evaluate('HALI.app.state.view.s');
    for (let i = 0; i < 8; i++) { await p.click('#btn-advance-step'); await p.waitForTimeout(260); }
    const s1 = await p.evaluate('HALI.app.state.view.s');
    rec('paso a paso del espectador avanza frames', s1 > s0, { s0, s1 });

    await p.click('#btn-advance-resume');
    const sA = await p.evaluate('HALI.app.state.view.s');
    await p.waitForTimeout(8000);
    const sB = await p.evaluate('HALI.app.state.view.s');
    const st = await canvasStats(p);
    await p.click('#btn-advance-pause');
    rec('auto-play de bots progresa sin congelarse', sB >= sA + 2, { sA, sB });
    rec('tablero sigue pintado tras 8s en auto', st.nonBlank > 50, st);
    rec('espectador sin errores JS', errors.length === 0, errors.slice(0, 5));

    await p.click('#btn-save');
    await p.waitForTimeout(1500);
    const status = await p.innerText('#status-line');
    rec('guardar partida responde', /guardad|guard/i.test(status), { status });
    await p.close();
  }

  // ── 3. Partida humana hotseat: crear, actuar, resize, F5 ───────────────
  {
    const errors = [];
    const p = await ctx.newPage();
    collect(p, 'humano', errors);
    await p.goto(BASE + '/static/hali/', { waitUntil: 'load' });
    await p.waitForFunction('typeof HALI !== "undefined" && !!HALI.app');
    await p.fill('#live-url', BASE);
    await p.fill('#new-seed', '11');
    await p.selectOption('#new-drawmode', 'FIXED');
    for (const pid of ['P1', 'P2', 'P3', 'P4']) await p.selectOption('#seat-' + pid, 'local');
    await p.click('#btn-create');
    await p.waitForFunction('HALI.app.state.legal.length > 0', null, { timeout: 25000 });
    const nActs = await p.locator('#action-bar .act-btn').count();
    rec('partida humana ofrece acciones legales', nActs > 0, { nActs });

    let played = 0;
    for (let i = 0; i < 6; i++) {
      const ok = await p.evaluate(() => {
        const btns = [...document.querySelectorAll('#action-bar .act-btn')];
        if (!btns.length) return false;
        btns[0].click(); return true;
      });
      if (!ok) break;
      played++;
      await p.waitForTimeout(900);
      if (await p.evaluate(() => HALI.app.state.pendingAction != null)) await p.keyboard.press('Escape');
    }
    rec('acciones se ejecutan sin romper la UI', played > 0, { played });

    for (const k of ['1', '2', '3', '0']) { await p.keyboard.press(k); await p.waitForTimeout(150); }
    await p.setViewportSize({ width: 480, height: 820 });
    await p.waitForTimeout(600);
    const small = await canvasStats(p);
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.waitForTimeout(600);
    rec('resize móvil repinta el canvas', small.nonBlank > 20, small);

    const gid = await p.evaluate('HALI.app.state.live && HALI.app.state.live.gameId');
    await p.reload({ waitUntil: 'load' });
    await p.waitForTimeout(2500);
    const reconnected = await p.evaluate(() => !!(HALI.app.state.live && HALI.app.state.live.gameId));
    rec('recarga (F5) reconecta a la partida activa', reconnected || !gid, { gid, reconnected });

    rec('partida humana sin errores JS', errors.length === 0, errors.slice(0, 6));
    await p.close();
  }

  // ── 4. Módulos cargados sin errores de sintaxis ────────────────────────
  {
    const errors = [];
    const p = await ctx.newPage();
    collect(p, 'sintaxis', errors);
    await p.goto(BASE + '/static/hali/', { waitUntil: 'load' });
    const mods = await p.evaluate(() => Object.keys(HALI));
    rec('módulos HALI cargados', mods.length >= 6, { mods });
    rec('sin errores al cargar módulos', errors.length === 0, errors.slice(0, 5));
    await p.close();
  }

  await browser.close();
  const failed = results.filter((r) => !r.pass);
  console.log(JSON.stringify({ results, failed: failed.length }, null, 2));
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
