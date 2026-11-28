/* ============================================================================
 * HALI · consulta contextual de reglas — tests del módulo puro hali-rules.js
 *
 * Contrato: docs/RULES_LOOKUP.md (GET /rulebook, schema_version 1).
 * Ejecutar: node --test tests/hali_rules_lookup.test.cjs
 * Sin dependencias: node:test + node:assert + node:fs (nada de install).
 * ==========================================================================*/
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.join(__dirname, '..');
const MODULE_PATH = path.join(REPO, 'web/hali/js/hali-rules.js');
const rules = require(MODULE_PATH);

// ── Catálogo de referencia (mismo schema que devuelve GET /rulebook) ─────────
const CATALOG = {
  schema_version: 1,
  source_note: 'Referencia de la implementación digital; no sustituye las cartas físicas aprobadas.',
  entries: [
    {
      id: 'VIAL',
      aliases: ['OBJECT:VIAL', 'vial de sanación'],
      name: 'Vial',
      kind: 'object',
      action_params: { USE_OBJECT: { field: 'object_id', value: 'VIAL' } },
      effect: 'Recupera 2 puntos de cordura de inmediato.',
      timing: 'Durante tu turno, como reacción o al activarlo.',
      conditions: ['El portador está en turno'],
      exceptions: ['No se acumula más allá de la cordura máxima'],
      implementation_status: 'implemented',
      action_types: ['USE_OBJECT'],
      sources: [{ path: 'engine/objects.py', locator: '_use_vial', label: 'Motor digital' }],
      physical: { status: 'unverified', text: null, note: 'Texto físico aprobado no incorporado; pendiente de cotejo con los creadores.' },
    },
    {
      id: 'TRAPPED_SPIDER',
      aliases: ['STATE:TRAPPED_SPIDER', 'Atrapado por Telaraña'],
      name: 'Atrapado por Telaraña',
      kind: 'status',
      effect: 'No puedes desplazarte mientras dure el estado.',
      timing: 'Al entrar en la zona de la Araña.',
      conditions: ['La Araña está viva en la sala'],
      exceptions: ['ESCAPE_TRAPPED lo resuelve'],
      implementation_status: 'partial',
      action_types: ['ESCAPE_TRAPPED'],
      sources: [{ path: 'engine/statuses.py', locator: 'TRAPPED_SPIDER', label: 'Motor digital' }],
      physical: { status: 'partial', text: 'Transcripción a mano del manual de mesa.', note: 'Cotejo con el original físico pendiente.' },
    },
    {
      id: 'HEALER',
      aliases: ['role:healer'],
      name: 'Sanador',
      kind: 'role',
      effect: 'Puede ofrecer su cordura a otra alma perdida.',
      timing: 'En su turno.',
      conditions: ['cordura mayor que cero'],
      exceptions: [],
      implementation_status: 'implemented',
      action_types: ['USE_HEALER_HEAL'],
      sources: [{ path: 'engine/roles.py', locator: 'Healer', label: 'Motor digital' }],
      physical: { status: 'unverified', text: null, note: 'pendiente' },
    },
    {
      id: 'TUE_TUE',
      aliases: ['MONSTER:TUE_TUE'],
      name: 'Tue Tue',
      kind: 'monster',
      effect: 'Caza el alma con menos cordura.',
      timing: 'Al final de su movimiento.',
      conditions: ['EXPOSED', 'NO_STUNNED'],
      exceptions: [],
      implementation_status: 'implemented',
      action_types: [],
      sources: [{ path: 'engine/monsters.py', locator: 'TueTue', label: 'Motor digital' }],
      physical: { status: 'unverified', text: null, note: 'pendiente' },
    },
    {
      id: 'TABERNA_ROOMS',
      aliases: [],
      name: 'Taberna de las Almas',
      kind: 'room',
      effect: 'Permite atisbar dos habitaciones.',
      timing: 'Al entrar en la sala.',
      conditions: [],
      exceptions: [],
      implementation_status: 'implemented',
      action_types: ['USE_TABERNA_ROOMS'],
      sources: [{ path: 'engine/rooms.py', locator: 'TABERNA', label: 'Motor digital' }],
      physical: { status: 'unverified', text: null, note: 'pendiente' },
    },
  ],
};

// ── Frame normalizado de HALI (subset usado por el panel) ────────────────────
function frameFixture(over = {}) {
  return Object.assign({
    s: 3, r: 2, ph: 'PLAYER', actor: 'P1', T: 0.12, k: 2, kd: 0,
    P: {
      P1: {
        room: 'F2_R3', sanity: 2, sanityMax: 5, keys: 1, role: 'HEALER',
        statuses: ['TRAPPED_SPIDER'], objects: ['VIAL', 'TREASURE_STAIRS'],
        atMinus5: false, ra: 2, kc: 1, os: 2, sb: [], oc: { VIAL: 1 }, sh: 0,
      },
      P2: {
        room: 'F2_R3', sanity: 4, sanityMax: 5, keys: 0, role: 'SCOUT',
        statuses: [], objects: [], atMinus5: false, ra: 2, kc: 1, os: 1,
        sb: [], oc: {}, sh: 0,
      },
    },
    M: [['TUE_TUE', 'F2_R3', 0]],
    D: { F2_R3: 4 },
    SP: {
      F3_R1: ['TABERNA_ROOMS', false, false],      // boca abajo
      F3_R2: ['CAPILLA_LOCURA', true, false],      // revelada
      F3_R3: ['SALON_BELLEZA', false, true],       // destruida y boca abajo
    },
    done: false, outcome: null,
  }, over);
}

// ════════════════════════════════════════════════════════════════════════════
// 1. Normalización de texto: acentos y mayúsculas
// ════════════════════════════════════════════════════════════════════════════

test('foldText quita acentos, baja a minúsculas y toleran null', () => {
  assert.strictEqual(rules.foldText('Araña Tejedora'), 'arana tejedora');
  assert.strictEqual(rules.foldText('  ATURDIDO  '), 'aturdido');
  assert.strictEqual(rules.foldText('CORAZA'), 'coraza');
  assert.strictEqual(rules.foldText(null), '');
  assert.strictEqual(rules.foldText(undefined), '');
  assert.strictEqual(rules.foldText(7), '7');
});

test('normalizeId quita prefijos del engine y normaliza', () => {
  assert.strictEqual(rules.normalizeId('OBJECT:VIAL'), 'vial');
  assert.strictEqual(rules.normalizeId('STATE:TRAPPED_SPIDER'), 'trapped_spider');
  assert.strictEqual(rules.normalizeId('MONSTER:TUE_TUE'), 'tue_tue');
  assert.strictEqual(rules.normalizeId('EVENTS:HAY_CADAVER'), 'hay_cadaver');
  assert.strictEqual(rules.normalizeId('EVENT:FURIA_AMARILLO'), 'furia_amarillo');
  assert.strictEqual(rules.normalizeId('OMEN:ARAÑA'), 'arana');
  assert.strictEqual(rules.normalizeId('Vial'), 'vial');
  assert.strictEqual(rules.normalizeId('  TRAPPED_SPIDER  '), 'trapped_spider');
});

// ════════════════════════════════════════════════════════════════════════════
// 2. Búsqueda y filtro (insensible a acentos)
// ════════════════════════════════════════════════════════════════════════════

test('matchesEntry encuentra por nombre con y sin acentos ni mayúsculas', () => {
  const e = CATALOG.entries[3]; // Tue Tue
  assert.strictEqual(rules.matchesEntry(e, 'tue tue'), true);
  assert.strictEqual(rules.matchesEntry(e, 'TUE TUE'), true);
  assert.strictEqual(rules.matchesEntry(e, '  tue  '), true);
  assert.strictEqual(rules.matchesEntry(e, 'araña'), false);
  assert.strictEqual(rules.matchesEntry(null, 'x'), false);
});

test('matchesEntry busca también en id y aliases', () => {
  const vial = CATALOG.entries[0];
  assert.strictEqual(rules.matchesEntry(vial, 'vial'), true);
  assert.strictEqual(rules.matchesEntry(vial, 'sanación'), true);  // alias con acento
  assert.strictEqual(rules.matchesEntry(vial, 'SANACION'), true); // alias sin acento
});

test('búsqueda vacía devuelve todo el catálogo', () => {
  assert.strictEqual(rules.filterEntries(CATALOG.entries, { query: '' }).length, CATALOG.entries.length);
  assert.strictEqual(rules.filterEntries(CATALOG.entries, { query: '   ' }).length, CATALOG.entries.length);
});

test('filterEntries combina búsqueda y filtro de categoría', () => {
  const porTipo = rules.filterEntries(CATALOG.entries, { kind: 'object' });
  assert.deepStrictEqual(porTipo.map((e) => e.id), ['VIAL']);
  const sinCoincidencia = rules.filterEntries(CATALOG.entries, { query: 'trapped', kind: 'object' });
  assert.deepStrictEqual(sinCoincidencia, []);
  const ambos = rules.filterEntries(CATALOG.entries, { query: 'araña', kind: 'monster' });
  assert.deepStrictEqual(ambos, []);
});

test('filterEntries tolera null/undefined y no muta la entrada', () => {
  assert.deepStrictEqual(rules.filterEntries(null, { query: 'x' }), []);
  assert.deepStrictEqual(rules.filterEntries(undefined, {}), []);
  const copia = JSON.stringify(CATALOG.entries);
  rules.filterEntries(CATALOG.entries, { query: 'vial', kind: 'object' });
  assert.strictEqual(JSON.stringify(CATALOG.entries), copia);
});

test('kindOptions lista solo los tipos presentes, en orden canónico', () => {
  assert.deepStrictEqual(rules.kindOptions(CATALOG.entries),
    ['object', 'status', 'monster', 'role', 'room']);
});

// ════════════════════════════════════════════════════════════════════════════
// 3. Referencias contextuales → entradas del catálogo
// ════════════════════════════════════════════════════════════════════════════

test('parseRef separa tipo e id de una referencia', () => {
  assert.deepStrictEqual(rules.parseRef('object:VIAL'), { kind: 'object', id: 'VIAL' });
  assert.deepStrictEqual(rules.parseRef('VIAL'), { kind: null, id: 'VIAL' });
  assert.deepStrictEqual(rules.parseRef('card:EVENTS:HAY_CADAVER'), { kind: 'card', id: 'EVENTS:HAY_CADAVER' });
});

test('resolveRef resuelve por id, por alias con prefijo y por nombre', () => {
  assert.strictEqual(rules.resolveRef('object:VIAL', CATALOG).id, 'VIAL');
  assert.strictEqual(rules.resolveRef('OBJECT:VIAL', CATALOG).id, 'VIAL');
  assert.strictEqual(rules.resolveRef('status:TRAPPED_SPIDER', CATALOG).id, 'TRAPPED_SPIDER');
  assert.strictEqual(rules.resolveRef('monster:TUE_TUE', CATALOG).id, 'TUE_TUE');
  assert.strictEqual(rules.resolveRef('role:healer', CATALOG).id, 'HEALER');
  assert.strictEqual(rules.resolveRef('card:OBJECT:VIAL', CATALOG).id, 'VIAL');
  assert.strictEqual(rules.resolveRef('Tue Tue', CATALOG).id, 'TUE_TUE');
});

test('resolveRef devuelve null si el catálogo no conoce la entidad', () => {
  assert.strictEqual(rules.resolveRef('object:NO_EXISTE', CATALOG), null);
  assert.strictEqual(rules.resolveRef('object:VIAL', { entries: [] }), null);
  assert.strictEqual(rules.resolveRef(null, CATALOG), null);
  assert.strictEqual(rules.resolveRef('object:VIAL', null), null);
});

test('refFor* produce referencias con el kind canónico', () => {
  assert.strictEqual(rules.refForRole('HEALER'), 'role:HEALER');
  assert.strictEqual(rules.refForObject('OBJECT:VIAL'), 'object:VIAL');
  assert.strictEqual(rules.refForStatus('TRAPPED_SPIDER'), 'status:TRAPPED_SPIDER');
  assert.strictEqual(rules.refForMonster('TUE_TUE'), 'monster:TUE_TUE');
  assert.strictEqual(rules.refForCard('HAY_CADAVER', 'state'), 'status:HAY_CADAVER');
  assert.strictEqual(rules.refForCard('FURIA_AMARILLO', 'event'), 'event:FURIA_AMARILLO');
  assert.strictEqual(rules.refForCard('LO_QUE_SEA'), 'card:LO_QUE_SEA');
});

test('refLabel muestra la parte legible de la referencia', () => {
  assert.strictEqual(rules.refLabel('object:VIAL'), 'VIAL');
  assert.strictEqual(rules.refLabel('card:EVENTS:HAY_CADAVER'), 'HAY_CADAVER');
});

// ════════════════════════════════════════════════════════════════════════════
// 4. Disponibilidad: SOLO desde GET /legal, jamás inferida
// ════════════════════════════════════════════════════════════════════════════

test('refForCardId de un presagio conserva el prefijo OMEN del motor', () => {
  // El motor emite "OMEN:ARAÑA" (engine/setup.py:318). El catálogo lo llama
  // OMEN_ARAÑA. Sin reponer el prefijo, el ref resuelve a la ficha del
  // MONSTRUO homónimo en vez de al presagio.
  assert.strictEqual(rules.refForCardId('OMEN:ARAÑA'), 'omen:OMEN_ARAÑA');
  assert.strictEqual(rules.refForCardId('OMEN:TUE_TUE'), 'omen:OMEN_TUE_TUE');
  assert.strictEqual(rules.refForCardId('OMEN:REINA_HELADA'), 'omen:OMEN_REINA_HELADA');
  assert.strictEqual(rules.refForCardId('OMEN:DUENDE'), 'omen:OMEN_DUENDE');
  // Sin cambio para el resto de prefijos.
  assert.strictEqual(rules.refForCardId('OBJECT:COMPASS'), 'object:COMPASS');
  assert.strictEqual(rules.refForCardId('COMPASS'), 'card:COMPASS');
});

test('resolveRef no cae a la ficha parecida cuando el kind pedido sí existe', () => {
  const cat = { schema_version: 1, entries: [
    { id: 'OMEN_ARAÑA', kind: 'omen', name: 'Presagio Arana', aliases: ['ARAÑA_OMEN'] },
    { id: 'ARAÑA', kind: 'monster', name: 'Arana', aliases: [] },
  ] };
  // ref con id inexistente: no debe abrir el monstruo.
  assert.strictEqual(rules.resolveRef('omen:ARAÑA', cat), null);
  // ref correcto sí abre el presagio.
  const ok = rules.resolveRef('omen:OMEN_ARAÑA', cat);
  assert.ok(ok && ok.id === 'OMEN_ARAÑA', 'resuelve al presagio');
});

test('availability intersecta action_types con las acciones legales', () => {
  const vial = CATALOG.entries[0];
  const legal = [{ type: 'USE_OBJECT', data: { object_id: 'VIAL' } }, { type: 'MOVE', data: { to: 'F2_P' } }];
  const av = rules.availability(vial, legal, CATALOG.entries);
  assert.strictEqual(av.state, 'available');
  assert.strictEqual(av.actions.length, 1);
  assert.strictEqual(av.actions[0].type, 'USE_OBJECT');
});

test('availability: sin /legal el estado es desconocido, nunca "no disponible"', () => {
  const vial = CATALOG.entries[0];
  assert.strictEqual(rules.availability(vial, null).state, 'unknown');
  assert.strictEqual(rules.availability(vial, undefined).state, 'unknown');
  assert.strictEqual(rules.availability(vial, null).actions.length, 0);
});

test('availability: la entrada no ofrecida no afirma el motivo del bloqueo', () => {
  const tue = CATALOG.entries[3];
  const av = rules.availability(tue, [{ type: 'MOVE', data: {} }]);
  assert.strictEqual(av.state, 'no-offered');
  assert.strictEqual(av.actions.length, 0);
  assert.ok(!('reason' in av), 'no debe inventar razón de bloqueo');
});

test('availability tolera entradas sin action_types', () => {
  const sinTipos = { id: 'X', action_types: null };
  assert.strictEqual(rules.availability(sinTipos, [{ type: 'X' }]).state, 'no-offered');
  assert.strictEqual(rules.availability(sinTipos, null).state, 'unknown');
});

// ════════════════════════════════════════════════════════════════════════════
// 5. Facts del frame actual (sin certificar efectos)
// ════════════════════════════════════════════════════════════════════════════

test('contextFromFrame extrae hechos observados del asiento', () => {
  const ctx = rules.contextFromFrame(frameFixture(), 'P1');
  assert.strictEqual(ctx.pid, 'P1');
  assert.strictEqual(ctx.role, 'HEALER');
  assert.strictEqual(ctx.room, 'F2_R3');
  assert.strictEqual(ctx.roomLabel, 'F2·R3');
  assert.strictEqual(ctx.sanity, 2);
  assert.strictEqual(ctx.sanityMax, 5);
  assert.strictEqual(ctx.keys, 1);
  assert.strictEqual(ctx.keyCap, 1);
  assert.strictEqual(ctx.actionsLeft, 2);
  assert.strictEqual(ctx.isActor, true);
  assert.deepStrictEqual(ctx.statuses, ['TRAPPED_SPIDER']);
  assert.strictEqual(ctx.objects.length, 2);
  const vial = ctx.objects.find((o) => o.id === 'VIAL');
  assert.strictEqual(vial.charges, 1);
  assert.strictEqual(ctx.objects.find((o) => o.id === 'TREASURE_STAIRS').charges, null);
});

test('contextFromFrame devuelve null si no hay frame o asiento', () => {
  assert.strictEqual(rules.contextFromFrame(null, 'P1'), null);
  assert.strictEqual(rules.contextFromFrame(frameFixture(), null), null);
  assert.strictEqual(rules.contextFromFrame(frameFixture(), 'P9'), null);
});

test('contextFromFrame no inventa acciones restantes cuando el frame no las trae', () => {
  const f = frameFixture();
  delete f.P.P1.ra;
  assert.strictEqual(rules.contextFromFrame(f, 'P1').actionsLeft, null);
});

test('roomLabel formatea salas y tolera basura', () => {
  assert.strictEqual(rules.roomLabel('F2_R3'), 'F2·R3');
  assert.strictEqual(rules.roomLabel('F1_P'), 'F1·P');
  assert.strictEqual(rules.roomLabel(null), '');
});

// ════════════════════════════════════════════════════════════════════════════
// 6. Salas especiales boca abajo: NUNCA revelar la identidad
// ════════════════════════════════════════════════════════════════════════════

test('roomContext oculta la identidad de una sala especial boca abajo', () => {
  const rc = rules.roomContext(frameFixture(), 'F3_R1');
  assert.strictEqual(rc.hidden, true);
  assert.strictEqual(rc.ref, null);
  assert.strictEqual(rc.specialId, null, 'no debe filtrar la identidad en absoluto');
  assert.match(rc.reason, /boca abajo/i);
});

test('roomContext revela el ref solo si la sala está develada', () => {
  const rc = rules.roomContext(frameFixture(), 'F3_R2');
  assert.strictEqual(rc.hidden, false);
  assert.strictEqual(rc.ref, 'room:CAPILLA_LOCURA');
  assert.strictEqual(rc.destroyed, false);
});

test('roomContext no revela una sala destruida que sigue boca abajo', () => {
  const rc = rules.roomContext(frameFixture(), 'F3_R3');
  assert.strictEqual(rc.hidden, true);
  assert.strictEqual(rc.specialId, null);
});

test('roomContext marca como sin especial las salas normales', () => {
  const rc = rules.roomContext(frameFixture(), 'F2_R3');
  assert.strictEqual(rc.hidden, true);
  assert.strictEqual(rc.ref, null);
  assert.match(rc.reason, /sin habitación especial/i);
});

test('roomContext tolera SP ausente o con forma inesperada', () => {
  assert.strictEqual(rules.roomContext(frameFixture(), 'F1_P').hidden, true);
  const roto = frameFixture({ SP: { F3_R1: null } });
  assert.strictEqual(rules.roomContext(roto, 'F3_R1').hidden, true);
  const sinSP = frameFixture({ SP: undefined });
  assert.strictEqual(rules.roomContext(sinSP, 'F3_R1').hidden, true);
  assert.strictEqual(rules.roomContext(null, 'F3_R1').hidden, true);
});

test('refForSpecialRoom solo devuelve ref con la sala revelada', () => {
  assert.strictEqual(rules.refForSpecialRoom(['TABERNA_ROOMS', false, false]), null);
  assert.strictEqual(rules.refForSpecialRoom(['CAPILLA', true, false]), 'room:CAPILLA');
  assert.strictEqual(rules.refForSpecialRoom([null, true, false]), null);
  assert.strictEqual(rules.refForSpecialRoom(null), null);
});

// ════════════════════════════════════════════════════════════════════════════
// 7. HTML del panel: contenido contractual, escapado y sin inventar
// ════════════════════════════════════════════════════════════════════════════

test('detailHtml incluye efecto, cuándo, condiciones, excepciones, estado y fuentes', () => {
  const html = rules.detailHtml(CATALOG.entries[0]);
  for (const field of ['effect', 'timing', 'conditions', 'exceptions', 'implementation_status', 'sources', 'physical']) {
    assert.ok(html.includes(`data-field="${field}"`), `falta el campo ${field}`);
  }
  assert.ok(html.includes('Recupera 2 puntos de cordura de inmediato.'));
  assert.ok(html.includes('engine/objects.py'));
  assert.ok(html.includes('_use_vial'));
  assert.ok(html.includes('implementado'));
});

test('detailHtml marca el original físico no verificado como pendiente de cotejo', () => {
  const html = rules.detailHtml(CATALOG.entries[0]);
  assert.match(html, /pendiente de cotejo con el original físico/i,
    'debe pedir cotejo con el original físico, sin afirmar que no exista');
  assert.ok(!/no existe (ninguna |)documentaci/i.test(html),
    'nunca afirmar que no hay documentación física alguna');
  assert.ok(html.includes('data-field="physical"'));
});

test('detailHtml distingue el original físico parcial y muestra su texto aparte', () => {
  const html = rules.detailHtml(CATALOG.entries[1]);
  assert.ok(html.includes('parcial'));
  assert.ok(/Transcripci[oó]n a mano del manual de mesa\./.test(html));
  assert.ok(/Cotejo con el original f[ií]sico pendiente\./.test(html));
});

test('detailHtml escapa HTML del servidor (no puede inyectar)', () => {
  const evil = {
    id: 'XSS', name: '<img src=x onerror=alert(1)>', kind: 'object',
    effect: '</div><script>alert(2)</script>', timing: 't',
    conditions: ['<b>b</b>'], exceptions: [], implementation_status: 'implemented',
    action_types: [], sources: [{ path: '<i>p</i>', locator: '<i>l</i>', label: '<i>lbl</i>' }],
    physical: { status: 'unverified', text: '<u>u</u>', note: '<u>n</u>' },
  };
  const html = rules.detailHtml(evil);
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
});

test('detailHtml de una entrada sin fuentes ni condiciones no inventa secciones', () => {
  const html = rules.detailHtml({ id: 'VACIA', name: 'Vacía', kind: 'room' });
  assert.ok(html.includes('Vacía'));
  assert.ok(html.includes('data-field="physical"'), 'el marcador físico sigue presente');
  assert.ok(!/<ul[^>]*>\s*<\/ul>/.test(html), 'no debe dejar listas vacías');
});

test('resultListHtml genera botones nativos accesibles con data-rule-id', () => {
  const html = rules.resultListHtml(CATALOG.entries.slice(0, 2), 'VIAL');
  assert.strictEqual((html.match(/<button type="button"/g) || []).length, 2);
  assert.ok(html.includes('data-rule-id="VIAL"'));
  assert.ok(html.includes('aria-selected="true"'));
  assert.ok(html.includes('aria-selected="false"'));
  assert.ok(html.includes('aria-label='));
  assert.ok(html.includes('rule-chip'));
});

test('resultListHtml escapa nombres y avisa cuando no hay coincidencias', () => {
  const html = rules.resultListHtml([{ id: 'A', name: '<b>x</b>', kind: 'object' }], null);
  assert.ok(html.includes('&lt;b&gt;x&lt;/b&gt;'));
  assert.ok(!html.includes('<b>x</b>'));
  assert.match(rules.resultListHtml([], null), /sin reglas/i);
});

test('contextHtml muestra hechos y disponibilidad, sin certificar efectos', () => {
  const ctx = rules.contextFromFrame(frameFixture(), 'P1');
  const html = rules.contextHtml(ctx, { state: 'available', actions: [{ type: 'USE_OBJECT', data: { object_id: 'VIAL' } }] }, 'live');
  assert.ok(html.includes('P1'));
  assert.ok(html.includes('F2·R3'));
  assert.ok(html.includes('2'), 'cordura actual visible');
  assert.ok(html.includes('USE_OBJECT'));
  assert.ok(!/porque|no puedes|podrías|te permitirá/i.test(html), 'no debe prometer efectos posibles');
});

test('contextHtml con disponibilidad desconocida lo dice explícitamente', () => {
  const ctx = rules.contextFromFrame(frameFixture(), 'P1');
  const html = rules.contextHtml(ctx, { state: 'unknown', actions: [] }, 'live');
  assert.match(html, /no consta/i);
  assert.match(html, /GET \/legal|\/legal/i);
});

test('contextHtml avisa en replay que la versión grabada puede diferir del catálogo', () => {
  const ctx = rules.contextFromFrame(frameFixture(), 'P1');
  const html = rules.contextHtml(ctx, { state: 'unknown', actions: [] }, 'replay');
  assert.match(html, /Repetición/);
  assert.match(html, /otra versión puede diferir/i);
});

test('statusHtml da mensajes distintos para red caída, schema y entidad desconocida', () => {
  const red = rules.statusHtml({ status: 'error', error: { kind: 'network', message: 'boom' } });
  const schema = rules.statusHtml({ status: 'error', error: { kind: 'schema', message: 'malo' } });
  const entidad = rules.statusHtml({ status: 'error', error: { kind: 'unknown-entity', message: 'no está' } });
  const oculta = rules.statusHtml({ status: 'error', error: { kind: 'hidden-entity', message: 'boca abajo' } });
  assert.notStrictEqual(red, schema);
  assert.notStrictEqual(schema, entidad);
  assert.match(red, /no se muestra ninguna ficha/i);
  assert.match(schema, /no se muestra ninguna ficha/i);
  assert.match(entidad, /no está en el catálogo/i);
  assert.match(oculta, /boca abajo/i);
  for (const html of [red, schema, entidad, oculta]) {
    assert.ok(!html.includes('Vial de'), 'un error no debe mostrar una ficha anterior');
  }
});

test('statusHtml anuncia la carga y el catálogo listo', () => {
  assert.match(rules.statusHtml({ status: 'loading' }), /cargando/i);
  assert.match(rules.statusHtml({ status: 'ready', entries: CATALOG.entries, error: null }), /5 reglas/i);
  assert.match(rules.statusHtml({ status: 'idle' }), /pulsa/i);
});

// ════════════════════════════════════════════════════════════════════════════
// 8. Store: catálogo por servidor, carreras de red, errores y selección estable
// ════════════════════════════════════════════════════════════════════════════

function storeWith(impl) {
  return rules.createStore({ fetchRulebook: impl });
}

test('ensure carga el catálogo y lo deja listo', async () => {
  const store = storeWith(async () => CATALOG);
  await store.ensure('http://srv-a');
  const st = store.state();
  assert.strictEqual(st.status, 'ready');
  assert.strictEqual(st.entries.length, CATALOG.entries.length);
  assert.strictEqual(st.base, 'http://srv-a');
  assert.strictEqual(store.results().length, CATALOG.entries.length);
});

test('ensure cachea por servidor y NO reutiliza catálogo de otro servidor', async () => {
  const pedidos = [];
  const store = storeWith(async (base) => {
    pedidos.push(base);
    return base === 'http://srv-a'
      ? { schema_version: 1, entries: [{ id: 'A_ONLY', name: 'A', kind: 'object', action_types: [] }] }
      : { schema_version: 1, entries: [{ id: 'B_ONLY', name: 'B', kind: 'room', action_types: [] }] };
  });
  await store.ensure('http://srv-a');
  assert.deepStrictEqual(store.state().entries.map((e) => e.id), ['A_ONLY']);
  await store.ensure('http://srv-b');
  assert.deepStrictEqual(store.state().entries.map((e) => e.id), ['B_ONLY'],
    'el catálogo de srv-b no puede ser el de srv-a');
  await store.ensure('http://srv-a');
  assert.deepStrictEqual(store.state().entries.map((e) => e.id), ['A_ONLY']);
  assert.deepStrictEqual(pedidos, ['http://srv-a', 'http://srv-b'], 'srv-a se sirve de caché');
});

test('una respuesta tardía de un servidor viejo se ignora (carrera de red)', async () => {
  const diff = [];
  const store = storeWith((base) => new Promise((res) => diff.push({ base, res })));
  const pA = store.ensure('http://srv-a');
  const pB = store.ensure('http://srv-b');
  diff[1].res({ schema_version: 1, entries: [{ id: 'B_ONLY', name: 'B', kind: 'room', action_types: [] }] });
  await pB;
  diff[0].res({ schema_version: 1, entries: [{ id: 'A_ONLY', name: 'A', kind: 'object', action_types: [] }] });
  await pA;
  assert.deepStrictEqual(store.state().entries.map((e) => e.id), ['B_ONLY']);
  assert.strictEqual(store.state().base, 'http://srv-b');
});

test('ensure(force) vuelve a pedir el catálogo y conserva la selección si sigue existiendo', async () => {
  let n = 0;
  const store = storeWith(async () => { n += 1; return CATALOG; });
  await store.ensure('http://srv-a');
  store.select('VIAL');
  await store.ensure('http://srv-a', { force: true });
  assert.strictEqual(n, 2);
  assert.strictEqual(store.state().selectedId, 'VIAL');
});

test('error de red: estado de error, sin entradas y SIN ficha previa', async () => {
  const store = storeWith(async () => { throw Object.assign(new Error('sin conexión'), { kind: 'network' }); });
  await store.ensure('http://srv-a');
  const st = store.state();
  assert.strictEqual(st.status, 'error');
  assert.strictEqual(st.error.kind, 'network');
  assert.deepStrictEqual(st.entries, []);
  assert.strictEqual(st.selectedId, null);
  assert.strictEqual(store.detail(), null);
});

test('catálogo con schema distinto se marca como schema, no como red', async () => {
  const store = storeWith(async () => ({ schema_version: 99, entries: [] }));
  await store.ensure('http://srv-a');
  assert.strictEqual(store.state().status, 'error');
  assert.strictEqual(store.state().error.kind, 'schema');
});

test('entidad desconocida: mensaje explícito y ninguna ficha anterior en pantalla', async () => {
  const store = storeWith(async () => CATALOG);
  await store.ensure('http://srv-a');
  store.select('VIAL');
  store.select('OBJECT:NO_EXISTE');
  const st = store.state();
  assert.strictEqual(st.selectedId, null, 'no debe quedarse la ficha anterior seleccionada');
  assert.strictEqual(st.error.kind, 'unknown-entity');
  assert.strictEqual(store.detail(), null);
});

test('un salto de partida NO cierra el panel NI cambia la regla seleccionada', async () => {
  const store = storeWith(async () => CATALOG);
  await store.ensure('http://srv-a');
  store.open(true);
  store.select('VIAL');
  store.setFrame(frameFixture({ s: 3, r: 2 }));
  store.setFrame(frameFixture({ s: 4, r: 3, P: { P1: Object.assign(frameFixture().P.P1, { sanity: -1 }) } }));
  const st = store.state();
  assert.strictEqual(st.open, true, 'el panel sigue abierto');
  assert.strictEqual(st.selectedId, 'VIAL', 'la regla seleccionada no cambia');
  assert.strictEqual(store.detail().entry.id, 'VIAL');
});

test('openRef selecciona la entrada del catálogo y abre el panel', async () => {
  const store = storeWith(async () => CATALOG);
  await store.ensure('http://srv-a');
  store.openRef('object:VIAL');
  assert.strictEqual(store.state().open, true);
  assert.strictEqual(store.state().selectedId, 'VIAL');
});

test('openRef con sala boca abajo no muestra ficha: mensaje de identidad oculta', async () => {
  const store = storeWith(async () => CATALOG);
  await store.ensure('http://srv-a');
  const rc = rules.roomContext(frameFixture(), 'F3_R1');
  store.openRef(rc.ref, { hidden: rc.hidden, reason: rc.reason });
  const st = store.state();
  assert.strictEqual(st.open, true);
  assert.strictEqual(st.selectedId, null);
  assert.strictEqual(st.error.kind, 'hidden-entity');
  assert.strictEqual(store.detail(), null);
});

test('openRef antes de cargar el catálogo deja la referencia pendiente y la resuelve', async () => {
  let resolver;
  const store = storeWith(() => new Promise((res) => { resolver = res; }));
  store.openRef('object:VIAL');
  assert.strictEqual(store.state().selectedId, null);
  assert.strictEqual(store.state().pendingRef, 'object:VIAL');
  const p = store.ensure('http://srv-a');
  resolver(CATALOG);
  await p;
  store.resolvePending();
  assert.strictEqual(store.state().selectedId, 'VIAL');
  assert.strictEqual(store.state().pendingRef, null);
});

test('la búsqueda y el filtro del panel no borran la selección', async () => {
  const store = storeWith(async () => CATALOG);
  await store.ensure('http://srv-a');
  store.select('TRAPPED_SPIDER');
  store.setQuery('vial');
  store.setKind('object');
  assert.strictEqual(store.state().selectedId, 'TRAPPED_SPIDER');
  assert.deepStrictEqual(store.results().map((e) => e.id), ['VIAL']);
});

test('detail combina entrada + facts + disponibilidad de /legal', async () => {
  const store = storeWith(async () => CATALOG);
  await store.ensure('http://srv-a');
  store.setFrame(frameFixture());
  store.setContextPid('P1');
  store.setLegal([{ type: 'USE_OBJECT', data: { object_id: 'VIAL' } }]);
  store.select('VIAL');
  const d = store.detail();
  assert.strictEqual(d.entry.id, 'VIAL');
  assert.strictEqual(d.availability.state, 'available');
  assert.strictEqual(d.context.sanity, 2);
  assert.strictEqual(d.context.room, 'F2_R3');
});

test('espectador: sin /legal la disponibilidad queda desconocida', async () => {
  const store = storeWith(async () => CATALOG);
  await store.ensure('http://srv-a');
  store.setFrame(frameFixture());
  store.setContextPid('P1');
  store.setLegal(null);
  store.select('VIAL');
  assert.strictEqual(store.detail().availability.state, 'unknown');
});

test('setMode cambia el aviso live/replay sin tocar la selección', async () => {
  const store = storeWith(async () => CATALOG);
  await store.ensure('http://srv-a');
  store.select('VIAL');
  store.setMode('replay');
  assert.strictEqual(store.state().mode, 'replay');
  assert.strictEqual(store.state().selectedId, 'VIAL');
  assert.strictEqual(store.state().open, false);
});

test('ensure sin servidor seleccionado no intenta red y lo dice', async () => {
  let llamado = 0;
  const store = storeWith(async () => { llamado += 1; return CATALOG; });
  await store.ensure('');
  assert.strictEqual(llamado, 0);
  assert.strictEqual(store.state().status, 'error');
  assert.strictEqual(store.state().error.kind, 'no-server');
});

test('ensure normaliza la barra final y deduplica peticiones en vuelo', async () => {
  let n = 0;
  let resolver;
  const store = storeWith(() => { n += 1; return new Promise((res) => { resolver = res; }); });
  const p1 = store.ensure('http://srv-a/');
  const p2 = store.ensure('http://srv-a');
  resolver(CATALOG);
  await Promise.all([p1, p2]);
  assert.strictEqual(n, 1, 'la segunda llamada reutiliza la petición en vuelo');
  assert.strictEqual(store.state().base, 'http://srv-a');
});

test('los suscriptores ven los cambios de estado', async () => {
  const vistos = [];
  const store = storeWith(async () => CATALOG);
  store.subscribe((st) => vistos.push(st.status));
  await store.ensure('http://srv-a');
  store.select('VIAL');
  assert.ok(vistos.includes('loading'));
  assert.ok(vistos.includes('ready'));
});

// ════════════════════════════════════════════════════════════════════════════
// 9. Contrato UI: index.html + hali.css + integración mínima
// ════════════════════════════════════════════════════════════════════════════

const html = fs.readFileSync(path.join(REPO, 'web/hali/index.html'), 'utf8');
const css = fs.readFileSync(path.join(REPO, 'web/hali/hali.css'), 'utf8');
const mainSrc = fs.readFileSync(path.join(REPO, 'web/hali/js/hali-main.js'), 'utf8');
const eventsSrc = fs.readFileSync(path.join(REPO, 'web/hali/js/hali-events.js'), 'utf8');
const rulesSrc = fs.readFileSync(MODULE_PATH, 'utf8');

test('index.html declara el botón visible «Consultar reglas» y el panel', () => {
  assert.match(html, /id="btn-rules"/);
  assert.match(html, /Consultar reglas/);
  assert.match(html, /id="rules-panel"/);
  assert.match(html, /id="rules-close"/);
  assert.match(html, /id="rules-search"/);
  assert.match(html, /id="rules-kind"/);
  assert.match(html, /id="rules-results"/);
  assert.match(html, /id="rules-detail"/);
  assert.match(html, /id="rules-context"/);
  assert.match(html, /id="rules-status"/);
  assert.match(html, /id="btn-rules-room"/);
  assert.match(html, /id="btn-rules-card"/);
});

test('index.html: controles accesibles y panel como región', () => {
  assert.match(html, /id="rules-search"[^>]*aria-label=/);
  assert.match(html, /id="rules-kind"[^>]*aria-label=/);
  assert.match(html, /id="rules-status"[^>]*aria-live="polite"/);
  assert.match(html, /id="rules-panel"[^>]*aria-labelledby="rules-title"/);
  assert.match(html, /id="rules-close"[^>]*aria-label=/);
});

test('index.html carga hali-rules.js antes de hali-main.js', () => {
  const iRules = html.indexOf('js/hali-rules.js');
  const iMain = html.indexOf('js/hali-main.js');
  assert.ok(iRules > 0, 'hali-rules.js debe estar en el HTML');
  assert.ok(iRules < iMain, 'las reglas deben existir antes de que main arranque');
});

test('hali.css estiliza los chips de regla y el panel, con ajuste móvil', () => {
  assert.match(css, /\.rule-chip/);
  assert.match(css, /\.rule-link/);
  assert.match(css, /#rules-panel/);
  const movil = css.slice(css.indexOf('@media (max-width: 900px)'));
  assert.match(movil, /#rules-panel/, 'el panel debe reajustarse en móvil');
  assert.match(movil, /#btn-rules/);
});

test('el módulo de reglas nunca hace POST /act ni muta nada', () => {
  assert.ok(!/\/act\b/.test(rulesSrc), 'no debe llamar a /act');
  assert.ok(!/method\s*:\s*['"]POST/i.test(rulesSrc), 'no debe hacer POST');
  assert.ok(!/\b(fetch\s*\(\s*['"]http)/.test(rulesSrc), 'no debe construir URLs absolutas');
});

test('focusKey identifica el chip seleccionado para devolver el foco tras el HUD', () => {
  assert.strictEqual(rules.focusKey({ type: 'rules', ref: 'object:VIAL' }), 'rules:object:VIAL');
  assert.strictEqual(rules.focusKey({ type: 'floor', value: 2 }), 'floor:2');
  assert.strictEqual(rules.focusKey(null), null);
  assert.strictEqual(rules.focusKey({ type: 'rules', ref: 'object:VIAL' }, 'rules:object:OTHER'),
    'rules:object:VIAL', 'gana el chip si sigue seleccionado');
});

test('la carta automática NO presenta la descripción vieja como regla correcta', () => {
  // la descripción heredada de hali-cards.js está desactualizada: la carta
  // debe delegar en la regla verificada del server, no afirmar el texto viejo.
  assert.match(mainSrc, /cardDescHtml|legacyDescNotice/);
  assert.match(mainSrc, /card-desc/, 'el nodo sigue siendo el mismo para no romper el HUD');
});

test('la carta delega en la regla verificada y no inventa texto mientras carga', () => {
  const cargando = rules.cardDescHtml({ card: 'OBJECT:VIAL', legacy: 'texto viejo', rule: null, loading: true });
  assert.ok(!cargando.includes('texto viejo'), 'no debe mezclar la descripción vieja');
  assert.match(cargando, /cargando/i);
  assert.match(cargando, /data-rule-ref="object:VIAL"/, 'debe enlazar a la regla del server');
  const conRegla = rules.cardDescHtml({
    card: 'OBJECT:VIAL', legacy: 'texto viejo',
    rule: CATALOG.entries[0], loading: false,
  });
  assert.ok(conRegla.includes('Recupera 2 puntos de cordura'), 'muestra el efecto verificado');
  assert.ok(!conRegla.includes('texto viejo'));
  const desconocido = rules.cardDescHtml({ card: 'OBJECT:X', legacy: 'viejo', rule: null, loading: false });
  assert.match(desconocido, /sin regla en el cat/i);
  assert.ok(!desconocido.includes('viejo'), 'sin regla verificada no se afirma nada');
  // el aviso heredado también escapa
  assert.ok(!rules.cardDescHtml({ card: 'X', legacy: '<b>z</b>', rule: null, loading: false }).includes('<b>z</b>'));
});

test('hali-main engancha el panel al frame y a /legal sin reescribir la jugabilidad', () => {
  assert.match(mainSrc, /HALI\.rulesUi/);
  assert.match(mainSrc, /onFrame/);
  assert.match(mainSrc, /onLegal/);
  // el Shift+clic consulta reglas y NUNCA mueve
  assert.match(mainSrc, /shiftKey/);
  assert.match(mainSrc, /data-rule-ref/);
});

test('la crónica ofrece entrada contextual a reglas sin reescribir el log', () => {
  assert.match(eventsSrc, /data-rule-ref/);
});