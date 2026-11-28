'use strict';
/**
 * scratch/hali_stability.cjs — estabilidad de HALI en sesiones largas y con dos
 * navegadores (host + amigo), más la vuelta completa guardar → /games → replay.
 *
 * Uso:  node scratch/hali_stability.cjs http://127.0.0.1:8791
 * Sale con código != 0 si algún check falla. Dura ~2 min (90 s de bots).
 */
const chromium = loadPlaywright().chromium;

const BASE = (process.argv[2] || 'http://127.0.0.1:8791').replace(/\/$/, '');
const EXEC = process.env.HALI_CHROME ||
  '/home/gris96/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome';
const ARGS = ['--no-sandbox', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'];

const out = [];
const rec = (check, pass, extra) => out.push({ check, pass: !!pass, ...(extra ? { extra } : {}) });

function loadPlaywright() {
  try { return require('playwright'); } catch (e) { /* sigue */ }
  const { execSync } = require('node:child_process');
  const found = execSync(
    "find ~/.npm/_npx -maxdepth 4 -type d -name playwright -print -quit", { encoding: 'utf8' }
  ).trim();
  if (!found) throw new Error('playwright no disponible: npm i playwright (o usa NODE_PATH)');
  return require(require('node:path').join(found, '..', '..') + '/node_modules/playwright');
}

function watch(page, tag, bucket) {
  page.on('pageerror', (e) => bucket.push(`[${tag}] pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('404')) bucket.push(`[${tag}] console: ${m.text()}`); });
  page.on('response', (r) => { if (r.status() >= 400 && !r.url().includes('favicon')) bucket.push(`[${tag}] http ${r.status()} ${r.url()}`); });
}

(async () => {
  const browser = await chromium.launch({ executablePath: EXEC, args: ARGS });

  // ── A. Larga duración: 90 s de bots en auto, con memoria ────────────────
  {
    const errors = [];
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const p = await ctx.newPage();
    watch(p, 'long', errors);
    await p.goto(BASE + '/static/hali/', { waitUntil: 'load' });
    await p.waitForTimeout(800);
    await p.fill('#live-url', BASE);
    await p.click('#btn-watch-bots');
    await p.waitForFunction('HALI.app.state.view && HALI.app.state.view._paused === true', null, { timeout: 20000 });
    await p.click('#btn-advance-resume');
    const t0 = Date.now();
    const s0 = await p.evaluate('HALI.app.state.view.s');
    const mem0 = await p.evaluate(() => performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null);
    const fpsSamples = [];
    while (Date.now() < t0 + 90000) {
      await p.waitForTimeout(10000);
      fpsSamples.push(await p.evaluate(() => new Promise((res) => {
        let n = 0; const t = performance.now();
        const tick = () => { n++; if (performance.now() - t < 1000) requestAnimationFrame(tick); else res(n); };
        requestAnimationFrame(tick);
      })));
    }
    const s1 = await p.evaluate('HALI.app.state.view.s');
    const mem1 = await p.evaluate(() => performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null);
    rec('90 s de bots: la partida avanza', s1 > s0 + 10, { s0, s1, seconds: 90 });
    rec('90 s: fps sostenido >= 25', Math.min(...fpsSamples) >= 25, { fpsSamples });
    rec('90 s: memoria estable (< +40 MB)', mem0 == null || mem1 - mem0 < 40, { mem0, mem1 });
    rec('90 s: sin errores JS', errors.length === 0, errors.slice(0, 5));
    await ctx.close();
  }

  // ── B. Dos navegadores: host + amigo reclama asiento ────────────────────
  {
    const errors = [];
    const hostCtx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    const friendCtx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    const host = await hostCtx.newPage();
    const friend = await friendCtx.newPage();
    watch(host, 'host', errors); watch(friend, 'friend', errors);
    // El primer /claim responde 409 y el confirm() reintenta con takeover:
    // ese 409 es parte del flujo esperado, no un error.
    friend.on('dialog', (d) => d.accept());

    await host.goto(BASE + '/static/hali/', { waitUntil: 'load' });
    await host.waitForTimeout(800);
    await host.fill('#live-url', BASE);
    await host.fill('#new-seed', '11');
    await host.selectOption('#new-drawmode', 'FIXED');
    await host.selectOption('#seat-P1', 'local');
    await host.selectOption('#seat-P2', 'remote');
    await host.click('#btn-create');
    await host.waitForFunction('HALI.app.state.legal.length > 0', null, { timeout: 25000 });
    const gid = await host.evaluate('HALI.app.state.live.gameId');
    rec('host crea partida con asiento remoto', !!gid, { gid });

    await friend.goto(BASE + '/static/hali/', { waitUntil: 'load' });
    await friend.waitForTimeout(800);
    await friend.fill('#live-url', BASE);
    await friend.fill('#live-game', gid);
    await friend.click('#btn-connect');
    await friend.waitForTimeout(1500);
    rec('amigo conecta por game_id', await friend.evaluate(() => !!(HALI.app.state.live && HALI.app.state.live.gameId)), { gid });

    await friend.fill('#claim-seat', 'P2');
    await friend.click('#btn-claim');
    await friend.waitForTimeout(2000);
    const status = await friend.innerText('#status-line');
    rec('amigo reclama P2 (takeover del claim del host)', /P2/.test(status), { status });

    let playedByFriend = false;
    for (let i = 0; i < 25 && !playedByFriend; i++) {
      const actor = await host.evaluate('HALI.app.state.view.actor');
      if (actor === 'P2') {
        const ready = await friend.waitForFunction('HALI.app.state.legal.length > 0 && HALI.app.state.legalActor === "P2"', null, { timeout: 30000 }).then(() => true).catch(() => false);
        if (ready) {
          playedByFriend = await friend.evaluate(() => {
            const b = [...document.querySelectorAll('#action-bar .act-btn')].filter((x) => /terminar turno/i.test(x.textContent))[0]
              || document.querySelector('#action-bar .act-btn');
            if (!b) return false; b.click(); return true;
          });
          await friend.waitForTimeout(1200);
        }
        break;
      }
      const ok = await host.evaluate(() => {
        const b = [...document.querySelectorAll('#action-bar .act-btn')].filter((x) => /terminar turno/i.test(x.textContent))[0]
          || document.querySelector('#action-bar .act-btn');
        if (!b) return false; b.click(); return true;
      });
      if (!ok) break;
      await host.waitForTimeout(1000);
    }
    rec('amigo llega a jugar su turno', playedByFriend, {});
    rec('host sigue viendo la partida', await host.evaluate('!!HALI.app.state.view'), {});
    const unexpected = errors.filter((e) => !/409 .*\/claim/.test(e) && !/status of 409/.test(e));
    rec('dos navegadores sin errores JS', unexpected.length === 0, unexpected.slice(0, 6));
    await hostCtx.close(); await friendCtx.close();
  }

  // ── C. Guardar → /games → replay en la UI ──────────────────────────────
  {
    const errors = [];
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const p = await ctx.newPage();
    watch(p, 'replay', errors);
    const games = await (await p.request.get(BASE + '/games?limit=5')).json();
    const list = games.games || games.items || [];
    rec('/games devuelve partidas guardadas', Array.isArray(list) && list.length > 0, { n: list.length });
    await p.goto(BASE + '/static/hali/', { waitUntil: 'load' });
    await p.waitForTimeout(800);
    await p.fill('#live-url', BASE);
    await p.click('#btn-games-refresh');
    await p.waitForTimeout(1500);
    const items = await p.locator('#games-list li').count();
    rec('lista de partidas se pinta en el panel', items > 0, { items });
    if (items > 0) {
      await p.locator('#games-list li').first().click();
      await p.waitForTimeout(2500);
      const v = await p.evaluate('HALI.app.state.view && HALI.app.state.view.s');
      rec('abrir partida guardada carga el replay', v !== null && v !== undefined, { step: v });
    }
    rec('replay guardado sin errores JS', errors.length === 0, errors.slice(0, 5));
    await ctx.close();
  }

  await browser.close();
  const failed = out.filter((r) => !r.pass);
  console.log(JSON.stringify({ results: out, failed: failed.length }, null, 2));
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
