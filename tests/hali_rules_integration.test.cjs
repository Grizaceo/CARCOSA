'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ROOT = path.join(__dirname, '..');

function modules() {
  const sandbox = vm.createContext({ console });
  for (const file of ['hali-core.js', 'hali-rules.js', 'hali-cards.js', 'hali-events.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'web/hali/js', file), 'utf8'), sandbox);
  }
  return sandbox;
}

for (const [type, payload] of [
  ['CARD', { card: 'COMPASS', p: 'P1', room: 'F1_R1' }],
  ['MONSTER', { m: 'ABOMINATION', room: 'F1_R1' }],
]) {
  test(`crónica ${type}: la consulta sustituye el efecto legacy no cotejado`, () => {
    const sandbox = modules();
    sandbox.event = { t: type, ...payload };
    // El texto viejo es deliberadamente identificable, no una regla simulada.
    vm.runInContext("HALI.cards.lookup = () => ({name:'Elemento',desc:'LEGACY_INCORRECT_EFFECT'})", sandbox);
    const html = vm.runInContext('HALI.events.format(event).html', sandbox);
    assert.match(html, /data-rule-ref/);
    assert.doesNotMatch(html, /LEGACY_INCORRECT_EFFECT/);
  });
}

const rules = require('../web/hali/js/hali-rules.js');
const mk = (id, types, params, kind) => ({ id, name: id, kind: kind || 'object', action_types: types, action_params: params || null, aliases: [] });
const ENTRY = mk('BLUNT', ['USE_BLUNT']);
// USE_RING solo lo declara RING: tipo atribuible sin necesidad de action_params.
const RING = mk('RING', ['USE_RING']);
const CATALOG = { schema_version: 1, entries: [
  ENTRY,
  mk('COMPASS', ['USE_OBJECT'], { USE_OBJECT: { field: 'object_id', value: 'COMPASS' } }),
  mk('VIAL', ['USE_OBJECT'], { USE_OBJECT: { field: 'object_id', value: 'VIAL' } }),
  mk('TREASURE_STAIRS', ['USE_OBJECT'], { USE_OBJECT: { field: 'object_id', value: 'TREASURE_STAIRS' } }),
  RING,
  // USE_BLUNT lo comparten el objeto BLUNT y el rol BRAWLER: no es atribuible.
  { id: 'BRAWLER', name: 'BRAWLER', kind: 'role', action_types: ['USE_BLUNT'], action_params: null, aliases: [] },
] };

async function storeReady() {
  const s = rules.createStore({ fetchRulebook: async () => CATALOG });
  await s.ensure('http://local.test');
  s.setFrame({ s: 7, actor: 'P1', P: { P1: { role: 'SCOUT', room: 'F1_P', objects: [] }, P4: { role: 'BRAWLER', room: 'F2_P', objects: ['RING'] } } });
  s.setContextPid('P1');
  s.setLegal([{ type: 'USE_RING', data: {} }]);
  return s;
}

test('contexto seleccionado: no atribuye /legal de P1 al inventario de P4', async () => {
  const s = await storeReady();
  s.openRef('object:RING', { contextPid: 'P4' });
  assert.equal(s.detail().context.pid, 'P4', 'el chip consultado manda el contexto');
  assert.equal(s.detail().context.role, 'BRAWLER');
  assert.equal(s.detail().availability.state, 'unknown', 'sin /legal de P4 no se afirma disponibilidad');
  assert.deepEqual(s.detail().context.objects.map((o) => o.id), ['RING']);
  s.openRef('object:RING');
  assert.equal(s.detail().context.pid, 'P1', 'una consulta sin dueño vuelve al asiento activo');
  assert.equal(s.detail().availability.state, 'available', 'y con ella vuelve el /legal del actor');
});

test('disponibilidad: USE_OBJECT de otro objeto no marca este como disponible', async () => {
  const s = await storeReady();
  // /legal ofrece usar el frasco, no la brújula: la disponibilidad no puede
  // afirmar que el jugador puede usar la brújula.
  s.setLegal([{ type: 'USE_OBJECT', data: { object_id: 'VIAL' } }], 'P1');
  s.openRef('object:COMPASS');
  assert.equal(s.detail().availability.state, 'no-offered', 'brújula no es el frasco');
  s.openRef('object:VIAL');
  assert.equal(s.detail().availability.state, 'available', 'el frasco sí es el que ofrece');
  s.openRef('object:TREASURE_STAIRS');
  assert.equal(s.detail().availability.state, 'no-offered', 'escaleras tampoco');
});

test('disponibilidad sin parámetro declarado degrada a unknown, no a available', async () => {
  const s = await storeReady();
  s.setLegal([{ type: 'USE_BLUNT', data: {} }]);
  s.openRef('object:BLUNT');
  // BLUNT no tiene action_params: no se puede atribuir la acción al objeto.
  assert.equal(s.detail().availability.state, 'unknown');
  s.setLegal([{ type: 'MOVE', data: { to: 'F1_R2' } }]);
  s.openRef('object:COMPASS');
  assert.equal(s.detail().availability.state, 'no-offered');
});

test('cambio de asiento: el /legal del asiento anterior no se atribuye al nuevo', async () => {
  const s = await storeReady();
  s.setFrame({ s: 7, actor: 'P1', P: { P1: { role: 'SCOUT', room: 'F1_P', objects: [] }, P2: { role: 'SCOUT', room: 'F1_R2', objects: [] } } });
  s.setContextPid('P1');
  s.setLegal([{ type: 'USE_RING', data: {} }], 'P1');   // /legal de P1
  s.openRef('object:RING');
  assert.equal(s.detail().availability.state, 'available');
  // Ahora cambia el turno a P2 pero /legal sigue siendo el de P1: si se
  // atenuara, el panel affirmaría P2 puede usar lo que P1 puede.
  s.setFrame({ s: 8, actor: 'P2', P: { P1: { role: 'SCOUT', room: 'F1_P', objects: [] }, P2: { role: 'SCOUT', room: 'F1_R2', objects: [] } } });
  s.setContextPid('P2');
  assert.equal(s.detail().availability.state, 'unknown', 'P2 no hereda el /legal de P1');
});

test('disponibilidad: solo el asiento con /legal afirma "el servidor ofrece ahora mismo"', async () => {
  const s = await storeReady();
  assert.equal(s.detail(), null);
  s.openRef('object:RING');
  assert.equal(s.detail().context.pid, 'P1');
  assert.equal(s.detail().availability.state, 'available');
});

test('referencia vacía elimina el detalle anterior', async () => {
  const s = await storeReady();
  s.openRef('object:BLUNT');
  s.openRef(null);
  assert.equal(s.detail(), null);
});

test('consultar sala oculta durante la carga cancela la selección pendiente', async () => {
  let finish;
  const s = rules.createStore({ fetchRulebook: () => new Promise(resolve => { finish = resolve; }) });
  const loading = s.ensure('http://local.test');
  s.openRef('object:BLUNT');
  s.openRef(null, { hidden: true });
  assert.equal(s.state().pendingRef, null);
  finish(CATALOG);
  await loading;
  assert.equal(s.detail(), null);
});
