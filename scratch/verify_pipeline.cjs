'use strict';
// Verificación end-to-end: hali-data.js (live + replay) → hali-analysis.js,
// dentro de un sandbox con el namespace HALI, igual que el navegador.
const vm = require('node:vm');
const fs = require('node:fs');
const ROOT = '/home/gris96/.hermes/workspace/ACTIVE/CARCOSA';
const sb = vm.createContext({ console });
for (const f of ['hali-core.js', 'hali-rules.js', 'hali-cards.js', 'hali-events.js', 'hali-data.js', 'hali-analysis.js']) {
  vm.runInContext(fs.readFileSync(ROOT + '/web/hali/js/' + f, 'utf8'), sb);
}
console.log('HALI.analysis:', vm.runInContext('Object.keys(HALI.analysis).join(",")', sb));

const LIVE = {
  round: 2, phase: 'PLAYER', active_actor: 'P1',
  players: { P1: { room: 'F1_R1', sanity: 2, sanity_max: 5, keys: 1, role_id: 'HEALER', statuses: [], objects: [], remaining_actions: 1, keys_capacity: 1, object_slots: 2 } },
  monsters: [{ monster_id: 'TUE_TUE', room: 'F1_R2', stunned_remaining_rounds: 1 }],
  rooms: {},
  tension_T: 0.31,
  keys_to_win: 4,
  boxes: { BX: { box_id: 'BX', deck: { cards: ['a', 'b'], top: 0 } } },
  box_at_room: { F1_R1: 'BX' },
  seed: 99,
  requested_bot_policy: 'PPO',
  effective_bot_policy: 'GOAL',
};
vm.runInContext('globalThis.__LIVE = ' + JSON.stringify(LIVE), sb);
console.log('\n[LIVE] frame:', vm.runInContext(`
  const f = HALI.data.adaptLiveState(__LIVE, 5);
  JSON.stringify({ T: f.T, M: f.M, B: f.B, BR: f.BR, ktw: f.ktw, pol: [f._policyRequested, f._policyEffective] })`, sb));
console.log('[LIVE] report:', vm.runInContext(`
  const r = HALI.analysis.report(null, HALI.data.adaptLiveState(__LIVE, 5), {});
  JSON.stringify({ tension: r.tension.value, policy: r.policy, keys: r.keys, monsters: r.monsters, unavailable: r.unavailable })`, sb));
console.log('[LIVE] observation:', vm.runInContext(`
  const o = HALI.analysis.observation(HALI.data.adaptLiveState(__LIVE, 5), { state: __LIVE });
  JSON.stringify({ tension: o.tension, policy: o.policy, boxes: o.boxes, boxAtRoom: o.boxAtRoom })`, sb));

// Replay jsonl antiguo (sin cajas ni tensión): todo debe declararse no disponible.
const OLD = {
  full_state: {
    players: { P1: { room: 'F1_R1', sanity: 2, sanity_max: 5, keys: 0, role_id: 'HEALER', statuses: [], objects: [] } },
    rooms: {},
    monsters: [{ monster_id: 'TUE_TUE', room: 'F1_R2' }],
  },
  step: 1, round: 1, phase: 'PLAYER', actor: 'P1', action_type: 'MOVE', action_data: {},
};
vm.runInContext('globalThis.__OLD = ' + JSON.stringify(OLD), sb);
console.log('\n[REPLAY viejo]', vm.runInContext(`(() => {
  const rep = HALI.data.loadReplay(HALI.data.distillJsonl(JSON.stringify(__OLD)));
  const fr = rep.frames[0];
  const r = HALI.analysis.report(null, fr, { session: rep });
  return JSON.stringify({ T: fr.T, M: fr.M, B: fr.B, BR: fr.BR, ktw: fr.ktw, unavailable: r.unavailable, keys: r.keys });
})()`, sb));

// Replay con cajas y tensión: debe informar de verdad.
const NEW = {
  full_state: {
    players: { P1: { room: 'F1_R1', sanity: 2, sanity_max: 5, keys: 1, role_id: 'HEALER', statuses: [], objects: [] } },
    rooms: {},
    monsters: [{ monster_id: 'TUE_TUE', room: 'F1_R2', stunned_remaining_rounds: 3 }],
    tension_T: 0.17,
    boxes: { BX: { box_id: 'BX', deck: { cards: ['a', 'b', 'c'], top: 1 } } },
    box_at_room: { F1_R1: 'BX' },
    keys_to_win: 4,
  },
  step: 4, round: 2, phase: 'PLAYER', actor: 'P1', action_type: 'SEARCH', action_data: {},
  T_pre: 0.17,
};
vm.runInContext('globalThis.__NEW = ' + JSON.stringify(NEW), sb);
console.log('[REPLAY nuevo]', vm.runInContext(`(() => {
  const rep = HALI.data.loadReplay(HALI.data.distillJsonl(JSON.stringify(__NEW)));
  const fr = rep.frames[0];
  const r = HALI.analysis.report(null, fr, { session: rep });
  return JSON.stringify({ T: fr.T, M: fr.M, B: fr.B, BR: fr.BR, ktw: fr.ktw, unavailable: r.unavailable, tension: r.tension });
})()`, sb));
