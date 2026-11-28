/* Verificación E2E del build jugable de itch.io, en Chromium real.
 *
 * Simula itch.io: el juego se sirve en un origen y se embebe en un <iframe>
 * de otro. Juega una partida COMPLETA haciendo clic (tablero y botones),
 * recarga a mitad y retoma, ve la repetición, prueba el reporte, las reglas
 * y el modo espectador. Falla (exit 1) ante cualquier error de consola,
 * request fallido o request a otro dominio.
 *
 * Uso:
 *   .venv/bin/python tools/build_itch_package.py -o dist/itch/carcosa-itch.zip
 *   PLAYWRIGHT_PATH=/ruta/a/node_modules/playwright \
 *     node tools/itch/verify_build.cjs dist/itch/carcosa-itch.zip
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { serveDir, serveParent } = require('./serve.cjs');

const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');

const W = 1280, H = 720, GAME_PORT = 8902, PARENT_PORT = 8901;
const failures = [];
const check = (ok, msg) => { console.log(`${ok ? '✔' : '✘'} ${msg}`); if (!ok) failures.push(msg); };

function extract(zipPath) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'carcosa-itch-'));
  execFileSync('python3', ['-m', 'zipfile', '-e', zipPath, dir]);
  return dir;
}

(async () => {
  const target = process.argv[2] || 'dist/itch/carcosa-itch.zip';
  const shots = process.argv[3] || null;
  const dir = fs.statSync(target).isDirectory() ? target : extract(target);
  const game = await serveDir(dir, GAME_PORT, '127.0.0.1');
  const parent = await serveParent(PARENT_PORT, `http://127.0.0.1:${GAME_PORT}/index.html`, W, H);

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: W, height: H } });
  await ctx.addInitScript(() => { window.HALI_BOT_DELAY = 25; });
  const page = await ctx.newPage();
  const errors = [], external = [], failed = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('response', (r) => { if (r.status() >= 400) failed.push(`${r.status()} ${r.url()}`); });
  page.on('request', (r) => {
    const u = r.url();
    if (!u.startsWith(`http://localhost:${PARENT_PORT}`) && !u.startsWith(`http://127.0.0.1:${GAME_PORT}`) &&
        !u.startsWith('data:') && !u.startsWith('blob:')) external.push(u);
  });
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, name) }); };
  if (shots) fs.mkdirSync(shots, { recursive: true });

  try {
    const t0 = Date.now();
    await page.goto(`http://localhost:${PARENT_PORT}/`);
    const f = () => page.frame({ url: new RegExp(`:${GAME_PORT}/`) });
    await page.waitForFunction(() => true);
    await page.waitForTimeout(300);
    await f().waitForFunction(() => !document.getElementById('btn-start-game').disabled, null, { timeout: 60000 });
    check(true, `el motor arranca en ${Date.now() - t0} ms`);
    await shot('01-inicio.png');

    // Partida: 1 persona + 3 IA
    await f().click('#start-humans [data-humans="1"]');
    await f().click('#btn-start-game');
    await f().waitForFunction(() => !document.getElementById('action-bar').classList.contains('hidden'), null, { timeout: 20000 });
    check(true, 'la partida empieza y aparece la barra de acciones');

    let acts = 0, moves = 0, reloaded = false;
    const deadline = Date.now() + 300000;
    while (Date.now() < deadline) {
      const st = await f().evaluate(() => {
        const S = HALI.app.state;
        return { done: !!(S.view && S.view.done), actor: S.legalActor, legal: S.legal.map((a) => a.type), round: S.view && S.view.r };
      });
      if (st.done) break;
      if (!st.actor || !st.legal.length) { await page.waitForTimeout(50); continue; }
      if (!reloaded && st.round >= 3) {
        const before = await f().evaluate(() => JSON.stringify({ r: HALI.app.state.view.r, P: HALI.app.state.view.P }));
        await page.reload();
        await page.waitForTimeout(300);
        await f().waitForFunction(() => {
          const b = document.getElementById('btn-continue');
          return !b.classList.contains('hidden') && !b.disabled;
        }, null, { timeout: 60000 });
        await f().click('#btn-continue');
        await f().waitForFunction(() => HALI.app.state.live && HALI.app.state.legalActor, null, { timeout: 20000 });
        const after = await f().evaluate(() => JSON.stringify({ r: HALI.app.state.view.r, P: HALI.app.state.view.P }));
        check(before === after, 'recargar a mitad de partida y «Continuar» retoma el mismo estado');
        reloaded = true;
        continue;
      }
      let did = false;
      if (st.legal.includes('MOVE') && Math.random() < 0.6) {
        const pt = await f().evaluate(() => {
          const S = HALI.app.state;
          const targets = new Set(S.legal.filter((a) => a.type === 'MOVE').map((a) => a.data.to));
          for (let y = 60; y < S.h - 60; y += 6) for (let x = 280; x < S.w - 240; x += 6) {
            const rid = HALI.pickRoom(x, y, S.w, S.h);
            if (rid && targets.has(rid)) return { x, y };
          }
          return null;
        });
        if (pt) {
          const box = await (await page.$('iframe')).boundingBox();
          await page.mouse.click(box.x + pt.x, box.y + pt.y);
          did = true; moves++;
        }
      }
      if (!did) {
        const btns = await f().$$('#action-bar .act-btn');
        if (!btns.length) { await page.waitForTimeout(50); continue; }
        await btns[Math.floor(Math.random() * btns.length)].click();
      }
      acts++;
      await page.waitForTimeout(60);
    }
    const end = await f().evaluate(() => ({ done: !!HALI.app.state.view.done, outcome: HALI.app.state.view.outcome, r: HALI.app.state.view.r }));
    check(end.done, `la partida termina (${end.outcome}, ronda ${end.r}; ${acts} acciones humanas, ${moves} con clic en el tablero)`);
    check(reloaded, 'se probó recargar a mitad de partida');
    await page.waitForTimeout(1800);
    await shot('02-final.png');

    await f().click('#btn-watch-replay');
    await f().waitForFunction(() => HALI.app.state.session && !HALI.app.state.live, null, { timeout: 30000 });
    const frames = await f().evaluate(() => HALI.app.state.session.frames.length);
    check(frames > 10, `«ver la repetición» carga la partida jugada (${frames} pasos)`);

    await f().click('#btn-report');
    await f().fill('#report-desc', 'verificación automática');
    await f().click('#btn-report-send');
    await page.waitForTimeout(300);
    const rep = await f().textContent('#report-status');
    check(/comentarios de la página del juego/.test(rep), `el reporte se copia para itch.io: «${rep.trim()}»`);
    await f().click('#btn-report-cancel');

    await f().click('#btn-rules');
    await f().waitForFunction(() => /reglas en el catálogo/.test(document.getElementById('rules-status').textContent), null, { timeout: 10000 });
    const rs = await f().textContent('#rules-status');
    check(!/servidor|127\.0\.0\.1|itch\.zone/.test(rs), `el panel de reglas carga sin servidor: «${rs.trim()}»`);
    await f().click('#rules-close');

    await f().click('#btn-menu');
    await f().click('#btn-start-watch');
    await page.waitForTimeout(2000);
    const s0 = await f().evaluate(() => HALI.app.state.view.s);
    check(s0 > 3, `«Ver jugar a la IA» avanza solo (${s0} pasos en 2 s)`);
    await f().click('#btn-advance-pause'); await page.waitForTimeout(300);
    const s1 = await f().evaluate(() => HALI.app.state.view.s);
    await f().click('#btn-advance-back'); await page.waitForTimeout(300);
    const s2 = await f().evaluate(() => HALI.app.state.view.s);
    check(s2 === s1 - 1, `pausa + atrás deshace un paso (${s1} → ${s2})`);

    // Dejar una partida humana a medias, ver a la IA y volver: el guardado
    // sigue ahí y se retoma con todo su historial.
    await f().click('#btn-menu');
    await f().click('#btn-start-game');
    await f().waitForFunction(() => HALI.app.state.legalActor, null, { timeout: 20000 });
    for (let i = 0; i < 3; i++) {
      await f().waitForFunction(() => HALI.app.state.legalActor && document.querySelector('#action-bar .act-btn'), null, { timeout: 20000 });
      await f().click('#action-bar .act-btn >> nth=-1');
      await page.waitForTimeout(150);
    }
    await f().waitForFunction(() => HALI.app.state.legalActor, null, { timeout: 20000 });
    const mid = await f().evaluate(() => JSON.stringify({ s: HALI.app.state.view.s, P: HALI.app.state.view.P }));
    await f().click('#btn-menu');
    await f().click('#btn-start-watch');
    await page.waitForTimeout(1500);
    await f().click('#btn-menu');
    const canContinue = await f().evaluate(() => !document.getElementById('btn-continue').classList.contains('hidden'));
    check(canContinue, 'tras ver a la IA sigue disponible «Continuar la partida»');
    await f().click('#btn-continue');
    await f().waitForFunction(() => HALI.app.state.live && HALI.app.state.legalActor, null, { timeout: 20000 });
    const back = await f().evaluate(async () => {
      const S = HALI.app.state;
      const saved = await S.live.save();
      return { state: JSON.stringify({ s: S.view.s, P: S.view.P }), steps: saved.steps, s: S.view.s };
    });
    check(back.state === mid && back.steps === back.s,
      `«Continuar» retoma la misma partida con su historial completo (${back.steps} de ${back.s} pasos)`);
  } catch (e) {
    check(false, 'excepción: ' + e.message);
  }

  // Un CDN que sirva el .wasm sin application/wasm no debe colgar el arranque.
  try {
    const generic = await serveDir(dir, 0, '127.0.0.1', { genericMime: true });  // puerto libre
    const p2 = await browser.newPage();
    const t1 = Date.now();
    await p2.goto(`http://127.0.0.1:${generic.address().port}/index.html`);
    await p2.waitForFunction(() => ['ready', 'error'].includes(HALI.local.engine.status), null, { timeout: 60000 });
    const st = await p2.evaluate(() => HALI.local.engine.status);
    check(st === 'ready', `con .wasm servido como application/octet-stream el motor arranca igual (${Date.now() - t1} ms)`);
    await p2.close();
    generic.close();
  } catch (e) {
    check(false, 'arranque con MIME genérico: ' + e.message);
  }

  check(errors.length === 0, `sin errores de consola ${errors.length ? JSON.stringify(errors) : ''}`);
  check(failed.length === 0, `sin respuestas >= 400 ${failed.length ? JSON.stringify(failed) : ''}`);
  check(external.length === 0, `sin requests a otros dominios ${external.length ? JSON.stringify(external) : ''}`);
  await browser.close();
  game.close(); parent.close();
  console.log(failures.length ? `\n${failures.length} verificación(es) fallaron.` : '\nBuild verificado.');
  process.exit(failures.length ? 1 : 0);
})();
