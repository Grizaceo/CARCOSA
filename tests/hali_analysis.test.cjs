/* ============================================================================
 * HALI · análisis para novatos — tests del módulo puro hali-analysis.js
 *
 * Ejecutar: node --test tests/hali_analysis.test.cjs
 * Sin dependencias: node:test + node:assert (nada de install).
 *
 * Cubre, en este orden:
 *   1. informe normal (cambios observados, tensión del motor, objetivo)
 *   2. SIN información oculta (especiales boca abajo, cartas de mazo)
 *   3. valores en cero son valores reales, no "no disponible"
 *   4. replay sin campos → "no disponible" (nunca valores inventados)
 *   5. deshacer (undo) → cambios marcados como inversión
 *   6. escaping de HTML en el render
 * ==========================================================================*/
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const analysis = require(path.join(__dirname, '..', 'web/hali/js/hali-analysis.js'));

// ── Fixtures ───────────────────────────────────────────────────────────────
/**
 * Frame normalizado de HALI (subset que consume el panel), con los campos
 * fieles que añade hali-data.js: B (cajas), BR (sala→caja), ktw (objetivo).
 */
function frame(over = {}) {
  return Object.assign({
    s: 7, r: 3, ph: 'PLAYER', actor: 'P1', T: 0.42, k: 2, kd: 1, ktw: 4,
    a: { t: 'MOVE', d: { to: 'F2_R4' } },
    P: {
      P1: { room: 'F2_R3', sanity: 2, sanityMax: 5, keys: 1, role: 'HEALER', statuses: [], objects: [], atMinus5: false, ra: 1, kc: 1, os: 2 },
      P2: { room: 'F2_R3', sanity: 0, sanityMax: 5, keys: 0, role: 'SCOUT', statuses: ['TRAPPED_SPIDER'], objects: [], atMinus5: true, ra: 2, kc: 1, os: 1 },
    },
    M: [
      ['TUE_TUE', 'F2_R3', 0],
      ['SPIDER', 'F1_R2', 2],
    ],
    D: { F2_R3: 4, F2_R4: 0 },
    SP: {
      F3_R1: ['TABERNA_ROOMS', false, false],
      F3_R2: ['CAPILLA_LOCURA', true, false],
    },
    B: { BOX_A: 12, BOX_B: 3 },
    BR: { F2_R3: 'BOX_A', F2_R4: 'BOX_B' },
    done: false, outcome: null,
  }, over);
}

const SESSION = {
  mode: 'replay',
  meta: { seed: 12345, policy: 'GOAL', outcome: null },
  umbral: 'F2_P',
  keysToWin: 4,
};

const STATE = {
  seed: 12345,
  boxes: { BOX_A: { box_id: 'BOX_A', deck: { cards: ['C1', 'C2'], top: 0 } } },
  box_at_room: { F2_R3: 'BOX_A' },
  requested_bot_policy: 'PPO',
  effective_bot_policy: 'GOAL',
};

// ════════════════════════════════════════════════════════════════════════════
// 1. Informe normal: solo hechos observados
// ════════════════════════════════════════════════════════════════════════════

test('report: usa la tensión del motor cuando el frame la trae', () => {
  const r = analysis.report(null, frame({ T: 0.42 }), { session: SESSION, state: STATE });
  assert.ok(r.ok);
  assert.strictEqual(r.tension.value, 0.42);
  assert.strictEqual(r.tension.available, true);
  assert.strictEqual(r.tension.source, 'motor');
  assert.ok(!r.unavailable.includes('tensión'));
});

test('report: lee el stun real de los monstruos', () => {
  const r = analysis.report(null, frame(), { session: SESSION });
  const spider = r.monsters.find((m) => m.id === 'SPIDER');
  assert.strictEqual(spider.stunnedRounds, 2);
  assert.strictEqual(spider.stunned, true);
  const tue = r.monsters.find((m) => m.id === 'TUE_TUE');
  assert.strictEqual(tue.stunnedRounds, 0);
  assert.strictEqual(tue.stunned, false);
});

test('report: lee cajas y su asignación a salas', () => {
  const r = analysis.report(null, frame(), { session: SESSION });
  assert.strictEqual(r.boxes.length, 2);
  assert.strictEqual(r.boxes.find((b) => b.boxId === 'BOX_A').remaining, 12);
  assert.deepStrictEqual(r.boxAtRoom, { F2_R3: 'BOX_A', F2_R4: 'BOX_B' });
});

test('report: resumen de ronda/actor/acción y explicación en texto', () => {
  const r = analysis.report(null, frame(), { session: SESSION });
  assert.strictEqual(r.round, 3);
  assert.strictEqual(r.actor, 'P1');
  assert.strictEqual(r.phase, 'PLAYER');
  assert.strictEqual(r.action.type, 'MOVE');
  assert.ok(r.explanation.some((e) => e.title === 'Quién está jugando'));
  assert.ok(r.explanation.some((e) => e.title === 'Acción registrada'));
});

test('report: objetivo de llaves desde el motor con fuente declarada', () => {
  const r = analysis.report(null, frame(), { session: SESSION });
  assert.strictEqual(r.keys.collected, 1);
  assert.strictEqual(r.keys.toWin, 4);
  assert.strictEqual(r.keys.toWinSource, 'motor');
  assert.strictEqual(r.keys.missing, 3);
});

test('report: políticas pedida y efectiva', () => {
  const r = analysis.report(null, frame(), { session: SESSION, state: STATE });
  assert.strictEqual(r.policy.requested, 'PPO');
  assert.strictEqual(r.policy.effective, 'GOAL');
  assert.ok(!r.unavailable.includes('política de bots'));
});

test('report: políticas que vienen en el frame (adaptador live)', () => {
  // hali-data.js cuelga _policyRequested/_policyEffective del frame cuando el
  // server las manda en el estado live. Sin leerlas, el panel diría "no
  // disponible" teniendo el dato delante.
  const f = frame({ _policyRequested: 'PPO', _policyEffective: 'GOAL' });
  const r = analysis.report(null, f, { session: SESSION });
  assert.strictEqual(r.policy.requested, 'PPO');
  assert.strictEqual(r.policy.effective, 'GOAL');
  assert.ok(!r.unavailable.includes('política de bots'));
});

test('report: primer frame no inventa cambios', () => {
  const r = analysis.report(null, frame(), { session: SESSION });
  for (const p of r.players) assert.strictEqual(p.changes.length, 0);
  assert.strictEqual(r.reversal, null);
});

test('report: deltas observados entre dos frames', () => {
  const a = frame();
  const b = frame({
    P: {
      P1: { room: 'F2_R4', sanity: 1, sanityMax: 5, keys: 2, role: 'HEALER', statuses: ['PARANOIA'], objects: [], atMinus5: false, ra: 0, kc: 1, os: 2 },
      P2: { room: 'F2_R3', sanity: 0, sanityMax: 5, keys: 0, role: 'SCOUT', statuses: [], objects: [], atMinus5: true, ra: 2, kc: 1, os: 1 },
    },
  });
  const r = analysis.report(a, b, { session: SESSION });
  const p1 = r.players.find((p) => p.pid === 'P1');
  const kinds = p1.changes.map((c) => c.kind);
  assert.ok(kinds.includes('move'));
  assert.ok(kinds.includes('sanity'));
  assert.ok(kinds.includes('keys'));
  assert.ok(kinds.includes('status_added'));
  assert.strictEqual(p1.changes.find((c) => c.kind === 'sanity').delta, -1);
  const p2 = r.players.find((p) => p.pid === 'P2');
  assert.ok(p2.changes.some((c) => c.kind === 'status_removed'));
});

// ════════════════════════════════════════════════════════════════════════════
// 2. Sin información oculta
// ════════════════════════════════════════════════════════════════════════════

test('sin info oculta: una especial boca abajo nunca se nombra', () => {
  const r = analysis.report(null, frame(), { session: SESSION });
  assert.strictEqual(r.faceDownSpecials, 1);
  assert.strictEqual(r.revealedSpecials.length, 1);
  assert.strictEqual(r.revealedSpecials[0].id, 'CAPILLA_LOCURA');
  const html = analysis.renderHtml(r);
  assert.ok(!html.includes('TABERNA_ROOMS'), 'la identidad boca abajo se filtró al render');
  const note = analysis.noteText(r);
  assert.ok(!note.includes('TABERNA_ROOMS'), 'la identidad boca abajo se filtró a la nota');
});

test('sin info oculta: los mazos solo se cuentan, nunca se listan cartas', () => {
  analysis.report(null, frame(), { session: SESSION });
  // f.B (frame) manda sobre state.boxes: el frame es el dato de ESTE paso.
  const f = frame({ B: { BOX_A: 2 } });
  const obs = analysis.observation(f, { session: SESSION, state: STATE });
  assert.deepStrictEqual(obs.decks, { F2_R3: 4, F2_R4: 0 });
  assert.deepStrictEqual(obs.boxes, { BOX_A: 2 });
  const serialized = JSON.stringify(obs);
  assert.ok(!serialized.includes('C1') && !serialized.includes('C2'), 'identidad de carta filtrada');
});

test('observation: no incluye claves del server ni campos internos', () => {
  const f = frame({ _seats: { claims: { P1: 'cid' } }, _spectatorMode: 'step', _stairs: { 1: 'F1_R1' } });
  const obs = analysis.observation(f, { state: STATE });
  const keys = Object.keys(obs);
  for (const k of ['_seats', '_stairs', '_spectatorMode', '_pendingMotemey', '_savedTo']) {
    assert.ok(!keys.includes(k), `la observación filtró ${k}`);
  }
});

test('observation: no atribuye motivos a un bot', () => {
  const f = frame({ actor: 'P3', a: { t: 'MEDITATE', d: {} } });
  const note = analysis.noteText(analysis.report(null, f, { state: STATE }));
  assert.ok(note.includes('meditate'));
  assert.ok(!/porque quiere|para huir|por miedo/i.test(note), 'se inventó un motivo');
});

// ════════════════════════════════════════════════════════════════════════════
// 3. Valores en cero son valores reales
// ════════════════════════════════════════════════════════════════════════════

test('ceros: tensión 0 es un valor real, no "no disponible"', () => {
  const r = analysis.report(null, frame({ T: 0 }), { session: SESSION });
  assert.strictEqual(r.tension.value, 0);
  assert.strictEqual(r.tension.available, true);
  assert.ok(!r.unavailable.includes('tensión'));
  assert.ok(analysis.renderHtml(r).includes('<strong>0</strong>'));
});

test('ceros: monstruo con 0 rondas de stun está informado, no ausente', () => {
  const r = analysis.report(null, frame({ M: [['TUE_TUE', 'F2_R3', 0]] }), { session: SESSION });
  assert.strictEqual(r.monsters.length, 1);
  assert.strictEqual(r.monsters[0].stunnedRounds, 0);
  assert.ok(!r.unavailable.includes('monstruos'));
  assert.ok(r.explanation.some((e) => /ninguno está aturdido/.test(e.text)));
});

test('ceros: mazo con 0 cartas restantes y caja con 0 son valores reales', () => {
  const r = analysis.report(null, frame({ B: { BOX_A: 0 }, BR: { F2_R3: 'BOX_A' } }), { session: SESSION });
  const boxA = r.boxes.find((b) => b.boxId === 'BOX_A');
  assert.strictEqual(boxA.remaining, 0);
  assert.strictEqual(r.decks.F2_R4, 0);
  assert.ok(!r.unavailable.includes('cajas'));
});

test('ceros: cordura en 0 y 0 llaves se informan como tales', () => {
  const r = analysis.report(null, frame(), { session: SESSION });
  const p2 = r.players.find((p) => p.pid === 'P2');
  assert.strictEqual(p2.sanity, 0);
  assert.strictEqual(p2.keys, 0);
  assert.strictEqual(p2.atMinus5, true);
  assert.ok(analysis.noteText(r).includes('cordura 0'));
});

// ════════════════════════════════════════════════════════════════════════════
// 4. Replay sin campos → "no disponible", nunca valores inventados
// ════════════════════════════════════════════════════════════════════════════

test('replay incompleto: tensión ausente se declara no disponible', () => {
  const f = frame();
  delete f.T;
  const r = analysis.report(null, f, { session: SESSION });
  assert.strictEqual(r.tension.value, null);
  assert.strictEqual(r.tension.available, false);
  assert.ok(r.unavailable.includes('tensión'));
  assert.ok(analysis.renderHtml(r).includes('no disponible'));
  assert.ok(analysis.noteText(r).includes('Tensión: no disponible'));
});

test('replay incompleto: sin cajas ni monstruos se declaran no disponibles', () => {
  const f = frame({ M: [] });
  delete f.B; delete f.BR;
  const r = analysis.report(null, f, { session: SESSION, state: {} });
  assert.ok(r.unavailable.includes('cajas'));
  assert.ok(r.unavailable.includes('monstruos'));
  assert.strictEqual(r.boxes.length, 0);
  assert.deepStrictEqual(r.boxAtRoom, {});
});

test('replay incompleto: sin objetivo ni umbral ni política se declaran', () => {
  const f = frame();
  delete f.ktw;
  const r = analysis.report(null, f, { session: { meta: {} }, state: {} });
  assert.strictEqual(r.keys.toWin, null);
  assert.strictEqual(r.keys.missing, null);
  assert.ok(r.unavailable.includes('objetivo (llaves para ganar)'));
  assert.ok(r.unavailable.includes('destino (nodo del umbral)'));
  assert.ok(r.unavailable.includes('política de bots'));
  assert.strictEqual(r.policy.requested, null);
  assert.strictEqual(r.policy.effective, null);
  assert.ok(analysis.renderHtml(r).includes('Objetivo <strong>no disponible</strong>'));
});

test('replay incompleto: sin semilla no se inventa', () => {
  const r = analysis.report(null, frame(), { session: { meta: {} }, state: {} });
  assert.strictEqual(r.seed, null);
  assert.ok(r.unavailable.includes('semilla'));
});

test('replay incompleto: sin fase ni actor no se rellena con "KING"', () => {
  const f = frame();
  delete f.ph; delete f.actor;
  const r = analysis.report(null, f, { session: SESSION });
  assert.strictEqual(r.phase, null);
  assert.strictEqual(r.actor, null);
  assert.ok(r.explanation.some((e) => /actúa —/.test(e.text) || /estado sin fase/.test(e.text)));
});

test('replay incompleto: tolera frames vacíos sin lanzar', () => {
  const r = analysis.report(null, {}, { session: {} });
  assert.ok(r.ok);
  assert.strictEqual(r.round, null);
  assert.deepStrictEqual(r.players, []);
  assert.ok(analysis.renderHtml(r).length > 0);
  assert.ok(analysis.noteText(r).length > 0);
});

test('observation: valores ausentes son null, no ceros', () => {
  const f = { s: 1, P: { P1: { room: 'F1_R1' } } };
  const obs = analysis.observation(f, {});
  assert.strictEqual(obs.tension.value, null);
  assert.strictEqual(obs.tension.available, false);
  assert.strictEqual(obs.keys.toWin, null);
  assert.strictEqual(obs.keys.missing, null);
  assert.strictEqual(obs.players.P1.sanity, null);
});

// ════════════════════════════════════════════════════════════════════════════
// 5. Deshacer (undo)
// ════════════════════════════════════════════════════════════════════════════

const AFTER = () => ({
  P1: { room: 'F2_R4', sanity: 1, sanityMax: 5, keys: 2, role: 'HEALER', statuses: [], objects: [], atMinus5: false, ra: 0, kc: 1, os: 2 },
  P2: { room: 'F2_R3', sanity: 0, sanityMax: 5, keys: 0, role: 'SCOUT', statuses: [], objects: [], atMinus5: true, ra: 2, kc: 1, os: 1 },
});

test('undo: se detecta la inversión y no se narra como hecho nuevo', () => {
  const later = frame({ s: 9, P: AFTER() });
  const back = frame({ s: 7 });
  const r = analysis.report(later, back, { session: SESSION });
  assert.ok(r.reversal);
  assert.strictEqual(r.reversal.fromStep, 9);
  assert.strictEqual(r.reversal.toStep, 7);
  for (const p of r.players) assert.strictEqual(p.changes.length, 0);
  assert.ok(r.explanation.some((e) => e.title === 'Deshacer'));
  assert.ok(/inversa de pasos ya contados/.test(analysis.noteText(r)));
  assert.ok(analysis.renderHtml(r).includes('an-reversal'));
});

test('undo: la explicación no lista movimientos invertidos como cambios', () => {
  const later = frame({ s: 9, P: AFTER() });
  const back = frame({ s: 7 });
  const r = analysis.report(later, back, { session: SESSION });
  const q = r.explanation.find((e) => e.title === 'Qué cambió');
  assert.ok(!q || !/se mueve/.test(q.text));
  assert.ok(!analysis.renderHtml(r).includes('an-changes'));
});

test('undo: mismo paso o avance normal no es inversión', () => {
  const a = frame({ s: 7 });
  assert.strictEqual(analysis.report(a, frame({ s: 8 }), { session: SESSION }).reversal, null);
  assert.strictEqual(analysis.report(a, frame({ s: 7 }), { session: SESSION }).reversal, null);
});

// ════════════════════════════════════════════════════════════════════════════
// 6. Render: escapado
// ════════════════════════════════════════════════════════════════════════════

test('render: escapa texto del payload (XSS en identidades y salas)', () => {
  const f = frame({
    SP: { F3_R1: ['<img src=x onerror=alert(1)>', true, false] },
    P: {
      P1: { room: 'F2_R3', sanity: 2, sanityMax: 5, keys: 1, role: 'HEALER', statuses: [], objects: [], atMinus5: false, ra: 1, kc: 1, os: 2 },
      P2: { room: '<script>evil()</script>', sanity: 0, sanityMax: 5, keys: 0, role: 'SCOUT', statuses: [], objects: [], atMinus5: true, ra: 2, kc: 1, os: 1 },
    },
  });
  const html = analysis.renderHtml(analysis.report(null, f, { session: SESSION }));
  assert.ok(!html.includes('<img src=x'), 'no se escapó la identidad de la especial');
  assert.ok(!html.includes('<script>evil'), 'no se escapó el nombre de sala');
  assert.ok(html.includes('&lt;script&gt;'), 'la sala atacante debería aparecer escapada');
});
test('render: escapa políticas en la nota de metadatos', () => {
  const r = analysis.report(null, frame(), {
    session: { meta: { seed: 1 }, umbral: 'F2_P' },
    state: { seed: 1, requested_bot_policy: '<b>ppo</b>', effective_bot_policy: 'goal' },
  });
  const html = analysis.renderHtml(r);
  assert.ok(!html.includes('<b>ppo</b>'), 'política sin escapar');
  assert.ok(html.includes('&lt;b&gt;ppo&lt;/b&gt;'));
});

test('render: tolera informes nulos sin lanzar', () => {
  assert.ok(analysis.renderHtml(null).includes('Sin datos'));
  assert.ok(analysis.renderHtml({}).includes('Sin datos'));
});

test('esc/roomLabel: helpers públicos y seguros', () => {
  assert.strictEqual(analysis.esc('<a href="x">&</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;');
  assert.strictEqual(analysis.esc(null), '');
  assert.strictEqual(analysis.roomLabel('F2_R3'), 'F2·R3');
});

// ════════════════════════════════════════════════════════════════════════════
// 7. Guía objetiva: se cita la fuente o se declara indisponible
// ════════════════════════════════════════════════════════════════════════════

test('guía: la tensión declara su fuente "motor" o su ausencia', () => {
  const withT = analysis.report(null, frame({ T: 0.3 }), { session: SESSION });
  assert.strictEqual(withT.tension.source, 'motor');
  assert.ok(analysis.renderHtml(withT).includes('(motor)'));
  const f = frame();
  delete f.T;
  const noT = analysis.report(null, f, { session: SESSION });
  assert.strictEqual(noT.tension.source, null);
  assert.ok(analysis.renderHtml(noT).includes('no viene en estos datos'));
});

test('guía: sin describeAction se cita el tipo de acción literal', () => {
  const r = analysis.report(null, frame(), { session: SESSION });
  assert.strictEqual(r.actionLabel, 'move');
  const acc = r.explanation.find((e) => e.title === 'Acción registrada');
  assert.ok(/P1 ejecuta move/.test(acc.text));
});

test('guía: con describeAction se usa el texto del adaptador', () => {
  const r = analysis.report(null, frame(), {
    session: SESSION,
    describeAction: () => 'P1 avanza a F2·R4',
  });
  const acc = r.explanation.find((e) => e.title === 'Acción registrada');
  assert.strictEqual(acc.text, 'P1 avanza a F2·R4');
});

test('guía: la acción legal se cuenta, no se interpreta', () => {
  const legal = [{ type: 'SEARCH', data: {} }, { type: 'MOVE', data: { to: 'F2_R4' } }];
  const r = analysis.report(null, frame(), { session: SESSION, legal });
  assert.strictEqual(r.legalCount, 2);
  assert.ok(r.explanation.some((e) => /declara 2 acción\(es\) legal\(es\)/.test(e.text)));
});

// ════════════════════════════════════════════════════════════════════════════
// 8. Fin de partida
// ════════════════════════════════════════════════════════════════════════════

test('fin: partida terminada se anuncia con su outcome literal', () => {
  const r = analysis.report(null, frame({ done: true, outcome: 'WIN' }), { session: SESSION });
  assert.strictEqual(r.done, true);
  assert.strictEqual(r.outcome, 'WIN');
  assert.ok(r.explanation.some((e) => e.title === 'Fin de la partida' && /WIN/.test(e.text)));
});
