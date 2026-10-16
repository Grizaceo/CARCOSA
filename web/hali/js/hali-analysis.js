/* ============================================================================
 * HALI · análisis — explicación para novatos a partir de campos REALES
 * ---------------------------------------------------------------------------
 * Qué hace: lee un frame de HALI (el que ya produce hali-data.js) y explica,
 * en lenguaje de principiante, qué se OBSERVÓ entre dos frames: quién actúa,
 * qué cambió en cordura / llaves / sala / estados, y cómo va el objetivo.
 *
 * LÍMITES QUE ESTE MÓDULO RESPETA (no son detalles, son el punto):
 *  · NO inventa nada. Todo número sale de un campo del payload; si el campo
 *    no viene, se declara NO DISPONIBLE (null), nunca se aproxima ni se
 *    rellena con un valor "de manual".
 *  · NO adivina motivos de un bot: solo informa de la acción registrada.
 *  · NO filtra identidades ocultas: una especial boca abajo NO se nombra, las
 *    cartas de un mazo NO se listan (solo el conteo restante).
 *  · NO programa reglas: no explica efectos ni condiciones; para eso está
 *    HALI.rules (catálogo del servidor).
 *  · NO muta la partida.
 *
 * API pública (la que engancha el main):
 *   report(previous, current, opts) → objeto de informe (puro, serializable)
 *   renderHtml(report)              → HTML ya escapado para #analysis-body
 *   noteText(report)                → texto plano para el textarea de notas
 *   observation(frame, opts)        → observación SANITIZADA para exportar
 *   esc(s) / roomLabel(rid)         → helpers (escapado siempre)
 *
 * opts aceptados (todos opcionales):
 *   { session, state, legal, events, describeAction }
 *   session : lo que devuelve HALI.data.loadReplay (meta, keysToWin, umbral…)
 *   state   : el estado crudo del server (para keys_to_win, seed, políticas)
 *   legal   : array de acciones legales de GET /legal (solo se cuenta)
 *   events  : [{text}] ya formateados por el main (HALI.events.format)
 *   describeAction : fn(frame) → texto de la acción (HALI.data.describeAction)
 * ==========================================================================*/
;(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  // hali-core.js declara `const HALI` en el ámbito global de un script clásico:
  // eso crea un binding léxico que SOMBRA la propiedad globalThis.HALI. Por eso
  // este módulo se engancha al objeto que hali-core ya publicó (y se carga
  // después), en vez de crear una propiedad nueva en globalThis.
  if (root) {
    const ns = (typeof HALI !== 'undefined' && HALI) ? HALI : (root.HALI = root.HALI || {});
    ns.analysis = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // ── Utilidades ───────────────────────────────────────────────────────────
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);
  const roomLabel = (rid) => esc(String(rid || '').replace(/_/g, '·'));

  /** Número finito o null. `0` es un valor real; `undefined` no lo es. */
  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
  const int = (v) => { const n = num(v); return n == null ? null : Math.round(n); };

  const PHASE_ES = { PLAYER: 'turno de los jugadores', KING: 'fase del Rey' };

  /** Etiqueta legible de un tipo de acción, sin interpretar su efecto. */
  function actionLabel(type) {
    if (!type) return null;
    return String(type).replace(/_/g, ' ').toLowerCase();
  }

  /** Cartas restantes de un mazo {cards:[…], top:n} — solo el CONTEO. */
  function deckRemaining(deck) {
    if (!deck) return null;
    const cards = Array.isArray(deck.cards) ? deck.cards : [];
    const top = num(deck.top) || 0;
    return Math.max(0, cards.length - top);
  }

  /**
   * Normaliza un frame a la forma que el informe entiende. Tolerante con
   * replays antiguos (campos ausentes) y con valores en cero.
   */
  function readFrame(frame) {
    const f = frame || {};
    const P = {};
    for (const [pid, p] of Object.entries(f.P || {})) {
      P[pid] = {
        pid,
        room: p.room != null ? String(p.room) : null,
        sanity: num(p.sanity),
        sanityMax: num(p.sanityMax),
        keys: int(p.keys) || 0,
        role: p.role != null ? String(p.role) : null,
        statuses: Array.isArray(p.statuses) ? p.statuses.map(String) : [],
        atMinus5: !!p.atMinus5,
        actionsLeft: int(p.ra),
      };
    }
    const M = (Array.isArray(f.M) ? f.M : []).map((m) => ({
      id: m && m[0] != null ? String(m[0]) : null,
      room: m && m[1] != null ? String(m[1]) : null,
      stunnedRounds: int(m && m[2]),
    }));
    const D = {};
    for (const [rid, n] of Object.entries(f.D || {})) D[rid] = num(n) || 0;

    // Especiales: la identidad de una boca abajo es información oculta.
    const specials = { faceDown: 0, revealed: [], destroyed: [] };
    for (const [rid, sp] of Object.entries(f.SP || {})) {
      const arr = Array.isArray(sp) ? sp : [sp && sp[0], sp && sp[1], sp && sp[2]];
      const id = arr[0] != null ? String(arr[0]) : null;
      const revealed = !!arr[1];
      const destroyed = !!arr[2];
      if (destroyed) { specials.destroyed.push(rid); continue; }
      if (revealed) { if (id) specials.revealed.push({ room: rid, id }); continue; }
      specials.faceDown++; // sin identificar: no se nombra nunca
    }

    return {
      step: int(f.s),
      round: int(f.r),
      phase: f.ph != null ? String(f.ph) : null,
      actor: f.actor != null ? String(f.actor) : null,
      action: f.a && f.a.t ? { type: String(f.a.t), data: f.a.d || {} } : null,
      tension: num(f.T),                       // null = no disponible
      kingFloor: int(f.k),
      keysDestroyed: int(f.kd) || 0,
      keysToWin: int(f.ktw),                   // solo si el server lo manda
      players: P,
      monsters: M,
      decks: D,
      boxes: f.B && typeof f.B === 'object' ? f.B : null,   // {boxId: restantes}
      boxAtRoom: f.BR && typeof f.BR === 'object' ? f.BR : null,
      specials,
      done: !!f.done,
      outcome: f.outcome != null ? String(f.outcome) : null,
    };
  }

  // ── Informe ──────────────────────────────────────────────────────────────
  /**
   * @param {object|null} previous frame anterior (null = primer frame)
   * @param {object} current frame actual
   * @param {object} [opts]
   */
  function report(previous, current, opts) {
    const o = opts || {};
    const cur = readFrame(current);
    const prev = previous ? readFrame(previous) : null;
    const unavailable = [];

    // ── deshacer (undo): el servidor restaura un snapshot; los deltas que
    //    se ven son la inversa de pasos ya informados, NO hechos nuevos.
    let reversal = null;
    if (prev && cur.step != null && prev.step != null && cur.step < prev.step) {
      reversal = { fromStep: prev.step, toStep: cur.step };
    }

    // ── cambio por jugador (solo si no es un deshacer) ──
    const players = [];
    for (const pid of Object.keys(cur.players)) {
      const a = cur.players[pid];
      const b = prev && prev.players[pid] ? prev.players[pid] : null;
      const changes = [];
      if (b && !reversal) {
        if (a.room !== b.room) changes.push({ kind: 'move', from: b.room, to: a.room });
        if (a.sanity != null && b.sanity != null && a.sanity !== b.sanity) {
          changes.push({ kind: 'sanity', delta: a.sanity - b.sanity, from: b.sanity, to: a.sanity });
        }
        if (a.keys !== b.keys) changes.push({ kind: 'keys', delta: a.keys - b.keys, from: b.keys, to: a.keys });
        const added = a.statuses.filter((s) => !b.statuses.includes(s));
        const removed = b.statuses.filter((s) => !a.statuses.includes(s));
        if (added.length) changes.push({ kind: 'status_added', statuses: added });
        if (removed.length) changes.push({ kind: 'status_removed', statuses: removed });
        if (a.atMinus5 !== b.atMinus5) changes.push({ kind: 'minus5', atMinus5: a.atMinus5 });
      }
      players.push({
        pid, room: a.room, sanity: a.sanity, sanityMax: a.sanityMax, keys: a.keys,
        role: a.role, statuses: a.statuses, atMinus5: a.atMinus5,
        actionsLeft: a.actionsLeft, changes,
      });
    }

    // ── tensión: valor del motor o "no disponible" ──
    const tension = {
      value: cur.tension,
      available: cur.tension != null,
      source: cur.tension != null ? 'motor' : null,
    };
    if (!tension.available) unavailable.push('tensión');

    // ── llaves / objetivo ──
    const session = o.session || null;
    const state = o.state || null;
    const keysCollected = players.reduce((acc, p) => acc + (p.keys || 0), 0);
    let keysToWin = num(cur.keysToWin);
    let keysToWinSource = keysToWin != null ? 'motor' : null;
    if (keysToWin == null && session && session.keysToWin != null) {
      keysToWin = num(session.keysToWin);
      keysToWinSource = keysToWin != null ? 'partida' : null;
    }
    if (keysToWin == null) unavailable.push('objetivo (llaves para ganar)');
    const keysMissing = keysToWin != null ? Math.max(0, keysToWin - keysCollected) : null;

    // ── semilla ──
    const seed = int(state && state.seed != null ? state.seed : (session && session.meta ? session.meta.seed : null));
    if (seed == null) unavailable.push('semilla');

    // ── umbral (nodo de destino): solo si el payload lo trae ──
    let umbral = null;
    if (session && session.umbral) { umbral = String(session.umbral); }
    else if (state && state.umbral_node) { umbral = String(state.umbral_node); }
    if (!umbral) unavailable.push('destino (nodo del umbral)');

    // ── política de bots: la pedida y la que realmente se cargó ──
    const pair = pickPolicyPair(state, current);
    const policyRequested = pair.requested || (session && session.meta ? session.meta.policy : null) || null;
    const policy = { requested: policyRequested, effective: pair.effective };
    if (!policyRequested && !pair.effective) unavailable.push('política de bots');

    // ── cajas ──
    const boxes = [];
    if (cur.boxes) {
      for (const [boxId, remaining] of Object.entries(cur.boxes)) {
        boxes.push({ boxId: String(boxId), remaining: num(remaining) || 0 });
      }
    } else if (state && state.boxes) {
      for (const [boxId, b] of Object.entries(state.boxes)) {
        boxes.push({ boxId: String(boxId), remaining: deckRemaining(b && b.deck) });
      }
    } else {
      unavailable.push('cajas');
    }
    const boxAtRoom = {};
    const brSource = cur.boxAtRoom || (state && state.box_at_room) || null;
    if (brSource) {
      for (const [rid, bid] of Object.entries(brSource)) boxAtRoom[rid] = String(bid);
    }

    // ── monstruos observados ──
    const monsters = cur.monsters.map((m) => ({
      id: m.id, room: m.room, stunnedRounds: m.stunnedRounds,
      stunned: m.stunnedRounds == null ? null : m.stunnedRounds > 0,
    }));
    if (!cur.monsters.length) unavailable.push('monstruos');
    if (monsters.some((m) => m.stunnedRounds == null)) unavailable.push('aturdimiento de monstruos');

    // ── acciones legales: solo el conteo que dio el servidor ──
    const legalCount = Array.isArray(o.legal) ? o.legal.length : null;

    // ── eventos registrados (ya formateados por el main) ──
    const events = (Array.isArray(o.events) ? o.events : [])
      .map((e) => (e && typeof e === 'object' ? String(e.text || e.t || '') : String(e)))
      .filter(Boolean);

    // ── explicación para novatos (hechos observados, sin adivinar motivos) ──
    const explanation = [];

    if (cur.round != null) {
      let who = '—';
      if (cur.phase === 'KING') who = 'el Rey';
      else if (cur.actor) who = cur.actor;
      const actorP = cur.actor ? cur.players[cur.actor] : null;
      const actLeft = actorP && actorP.actionsLeft != null && cur.phase === 'PLAYER'
        ? ` · le quedan ${actorP.actionsLeft} ${actorP.actionsLeft === 1 ? 'acción' : 'acciones'}`
        : '';
      explanation.push({
        icon: '🎲',
        title: 'Quién está jugando',
        text: `Ronda ${cur.round} · ${PHASE_ES[cur.phase] || cur.phase || 'estado sin fase'} · actúa ${who}${actLeft}.`,
      });
    }

    if (cur.action) {
      const described = typeof o.describeAction === 'function'
        ? (() => { try { return o.describeAction(current) || null; } catch (e) { return null; } })()
        : null;
      const what = described || `${cur.actor || '—'} ejecuta ${actionLabel(cur.action.type) || cur.action.type}`;
      explanation.push({ icon: '▶', title: 'Acción registrada', text: esc(what) });
    }

    if (reversal) {
      explanation.push({
        icon: '↩',
        title: 'Deshacer',
        text: `Esto es un deshacer: la partida volvió del paso ${reversal.fromStep} al ${reversal.toStep}. ` +
          'Los cambios que se ven son la inversa de pasos ya contados, no hechos nuevos.',
      });
    } else {
      const changed = players.filter((p) => p.changes.length);
      if (!prev) {
        explanation.push({
          icon: '📍', title: 'Punto de partida',
          text: 'Primer paso registrado: todavía no hay nada que comparar.',
        });
      } else if (changed.length) {
        const parts = changed.slice(0, 4).map((p) => {
          const bits = p.changes.map((c) => {
            if (c.kind === 'move') return `se mueve de ${roomLabel(c.from)} a ${roomLabel(c.to)}`;
            if (c.kind === 'sanity') return `cordura ${c.delta > 0 ? '+' : ''}${c.delta} (de ${c.from} a ${c.to})`;
            if (c.kind === 'keys') return `${c.delta > 0 ? 'gana' : 'pierde'} ${Math.abs(c.delta)} ${Math.abs(c.delta) === 1 ? 'llave' : 'llaves'}`;
            if (c.kind === 'status_added') return `gana el estado ${c.statuses.join(', ')}`;
            if (c.kind === 'status_removed') return `pierde el estado ${c.statuses.join(', ')}`;
            if (c.kind === 'minus5') return c.atMinus5 ? 'cae a −5 de cordura' : 'sale de −5 de cordura';
            return '';
          }).filter(Boolean);
          return `${p.pid} ${bits.join(' · ')}`;
        });
        explanation.push({
          icon: '🔍', title: 'Qué cambió',
          text: parts.join(' · ') + (changed.length > 4 ? ` · y ${changed.length - 4} jugador(es) más` : '') + '.',
        });
      } else {
        explanation.push({
          icon: '🔍', title: 'Qué cambió',
          text: 'Ningún jugador cambió de cordura, llaves, sala ni estado en este paso.',
        });
      }
    }

    if (tension.available) {
      explanation.push({
        icon: '🌀', title: 'Tensión',
        text: `La tensión está en ${tension.value} (valor calculado por el motor, no estimado).`,
      });
    } else {
      explanation.push({
        icon: '🌀', title: 'Tensión',
        text: 'La tensión no está disponible: estos datos no incluyen el valor del motor.',
      });
    }

    if (keysToWin != null) {
      explanation.push({
        icon: '🗝', title: 'Progreso',
        text: `Lleváis ${keysCollected} de ${keysToWin} llaves` +
          (keysMissing > 0 ? ` · faltan ${keysMissing}.` : ' · objetivo de llaves cubierto.'),
      });
    } else {
      explanation.push({
        icon: '🗝', title: 'Progreso',
        text: 'No se puede decir cuántas llaves faltan: el objetivo no viene en estos datos.',
      });
    }

    const stunned = monsters.filter((m) => m.stunned);
    if (stunned.length) {
      explanation.push({
        icon: '💫', title: 'Monstruos',
        text: stunned.map((m) => `${m.id} en ${roomLabel(m.room)} está aturdido ${m.stunnedRounds} ${m.stunnedRounds === 1 ? 'ronda' : 'rondas'}`).join(' · ') + '.',
      });
    } else if (monsters.length) {
      explanation.push({
        icon: '💫', title: 'Monstruos',
        text: monsters.some((m) => m.stunnedRounds == null)
          ? `Hay ${monsters.length} monstruo(s); el aturdimiento no está disponible para todos.`
          : `Hay ${monsters.length} monstruo(s) en el tablero y ninguno está aturdido (0 rondas restantes).`,
      });
    }

    if (boxes.length && Object.keys(boxAtRoom).length) {
      const parts = Object.entries(boxAtRoom).slice(0, 4).map(([rid, bid]) => {
        const box = boxes.find((b) => b.boxId === bid);
        const rest = box && box.remaining != null ? ` · quedan ${box.remaining} cartas` : '';
        return `${roomLabel(rid)} se sirve de la caja ${esc(bid)}${rest}`;
      });
      explanation.push({
        icon: '📦', title: 'Cajas',
        text: parts.join(' · ') + (Object.keys(boxAtRoom).length > 4 ? ' · y más salas' : '') + '.',
      });
    }

    if (cur.specials.faceDown > 0) {
      explanation.push({
        icon: '❔', title: 'Información oculta',
        text: `Hay ${cur.specials.faceDown} habitación(es) con algo aún boca abajo. ` +
          'No se muestra su identidad: los novatos no deberían ver lo que la partida aún esconde.',
      });
    }

    if (legalCount != null) {
      explanation.push({
        icon: '✅', title: 'Acciones permitidas',
        text: `El servidor declara ${legalCount} acción(es) legal(es) para el actor actual.`,
      });
    }

    if (events.length) {
      explanation.push({
        icon: '📜', title: 'El motor anotó',
        text: events.slice(0, 4).map(esc).join(' · ') + (events.length > 4 ? ' · …' : ''),
      });
    }

    if (unavailable.length) {
      explanation.push({
        icon: '⚠', title: 'Datos que faltan',
        text: 'Estos datos no incluyen: ' + unavailable.map(esc).join(', ') +
          '. Se muestra "no disponible" en vez de inventar un valor.',
      });
    }

    if (cur.done) {
      explanation.push({
        icon: '🏁', title: 'Fin de la partida',
        text: `La partida terminó${cur.outcome ? ` (${esc(cur.outcome)})` : ''}.`,
      });
    }

    return {
      ok: true,
      reversal,
      step: cur.step,
      round: cur.round,
      phase: cur.phase,
      actor: cur.actor,
      action: cur.action,
      actionLabel: actionLabel(cur.action && cur.action.type),
      tension,
      players,
      monsters,
      decks: cur.decks,
      boxes,
      boxAtRoom,
      faceDownSpecials: cur.specials.faceDown,
      revealedSpecials: cur.specials.revealed,
      keys: { collected: keysCollected, toWin: keysToWin, toWinSource: keysToWinSource, missing: keysMissing },
      seed,
      umbral,
      policy,
      legalCount,
      events,
      unavailable,
      done: cur.done,
      outcome: cur.outcome,
      explanation,
    };
  }

  /** Lee una clave de política del payload si existe (sin inventarla). */
  function pickPolicy(state, key) {
    if (!state) return null;
    if (state[key] != null) return String(state[key]);
    if (state.session && state.session[key] != null) return String(state.session[key]);
    return null;
  }

  /**
   * Las políticas pueden llegar por dos vías: en el estado crudo del server
   * (`requested_bot_policy` / `effective_bot_policy`) o, si el adaptador las
   * colgó del frame, en `_policyRequested` / `_policyEffective`. Se leen ambas
   * sin inventar nada; si no está en ninguna, es null = no disponible.
   */
  function pickPolicyPair(state, frame) {
    const st = state || {};
    const fr = frame || {};
    const pick = (stateKeys, frameKeys) => {
      for (const k of stateKeys) { if (st[k] != null) return String(st[k]); if (st.session && st.session[k] != null) return String(st.session[k]); }
      for (const k of frameKeys) { if (fr[k] != null) return String(fr[k]); }
      return null;
    };
    return {
      requested: pick(['requested_bot_policy'], ['_policyRequested']),
      effective: pick(['effective_bot_policy'], ['_policyEffective']),
    };
  }

  // ── Render HTML (todo escapado) ──────────────────────────────────────────
  function renderHtml(r) {
    if (!r || !r.ok) return '<p class="an-empty">Sin datos que analizar todavía.</p>';
    let h = '';
    h += `<p class="an-lead">Ronda ${esc(r.round != null ? r.round : '—')} · ` +
      `${esc(PHASE_ES[r.phase] || r.phase || '—')} · actúa ${esc(r.actor || '—')}</p>`;

    if (r.reversal) {
      h += `<p class="an-reversal">↩ Deshacer: del paso ${esc(r.reversal.fromStep)} al ${esc(r.reversal.toStep)}. ` +
        'Los cambios son la inversa de pasos ya informados.</p>';
    }

    if (r.tension.available) {
      h += `<p class="an-tension">🌀 Tensión <strong>${esc(r.tension.value)}</strong> <span class="an-src">(motor)</span></p>`;
    } else {
      h += '<p class="an-tension an-na">🌀 Tensión <strong>no disponible</strong> <span class="an-src">(no viene en estos datos)</span></p>';
    }

    if (r.keys.toWin != null) {
      h += `<p class="an-keys">🗝 Llaves <strong>${esc(r.keys.collected)}/${esc(r.keys.toWin)}</strong>` +
        (r.keys.missing > 0 ? ` · faltan ${esc(r.keys.missing)}` : ' · objetivo cubierto') +
        ` <span class="an-src">(${esc(r.keys.toWinSource || 'partida')})</span></p>`;
    } else {
      h += '<p class="an-keys an-na">🗝 Objetivo <strong>no disponible</strong> <span class="an-src">(no viene en estos datos)</span></p>';
    }

    h += '<ul class="an-explain">';
    for (const e of r.explanation) {
      h += `<li><span class="an-icon">${esc(e.icon)}</span> ` +
        `<strong>${esc(e.title)}:</strong> ${esc(e.text)}</li>`;
    }
    h += '</ul>';

    const changed = r.players.filter((p) => p.changes.length);
    if (changed.length && !r.reversal) {
      h += '<table class="an-changes"><thead><tr><th>Jugador</th><th>Observado</th></tr></thead><tbody>';
      for (const p of changed) {
        const bits = p.changes.map((c) => {
          if (c.kind === 'move') return `${roomLabel(c.from)} → ${roomLabel(c.to)}`;
          if (c.kind === 'sanity') return `cordura ${c.delta > 0 ? '+' : ''}${c.delta}`;
          if (c.kind === 'keys') return `${c.delta > 0 ? '+' : ''}${c.delta} llave(s)`;
          if (c.kind === 'status_added') return `+${c.statuses.join(', ')}`;
          if (c.kind === 'status_removed') return `−${c.statuses.join(', ')}`;
          if (c.kind === 'minus5') return c.atMinus5 ? 'entra en −5' : 'sale de −5';
          return '';
        }).filter(Boolean).join(' · ');
        h += `<tr><td>${esc(p.pid)}</td><td>${bits}</td></tr>`;
      }
      h += '</tbody></table>';
    }

    if (r.players.length) {
      h += '<table class="an-players"><thead><tr><th>Jugador</th><th>Sala</th><th>Cordura</th><th>Llaves</th><th>Estados</th></tr></thead><tbody>';
      for (const p of r.players) {
        h += `<tr><td>${esc(p.pid)}</td><td>${p.room ? roomLabel(p.room) : 'no disponible'}</td>` +
          `<td>${p.sanity != null ? esc(p.sanity) : 'no disponible'}</td>` +
          `<td>${esc(p.keys)}</td>` +
          `<td>${p.statuses.length ? p.statuses.map(esc).join(', ') : '—'}${p.atMinus5 ? ' (en −5)' : ''}</td></tr>`;
      }
      h += '</tbody></table>';
    }

    if (r.monsters.length) {
      h += '<ul class="an-monsters">';
      for (const m of r.monsters) {
        h += `<li>💫 ${esc(m.id)} en ${m.room ? roomLabel(m.room) : 'no disponible'}` +
          (m.stunned == null ? ' · aturdimiento no disponible' : m.stunned ? ` · aturdido ${esc(m.stunnedRounds)} ronda(s)` : ' · sin aturdir') + '</li>';
      }
      h += '</ul>';
    }

    const metaBits = [];
    if (r.seed != null) metaBits.push(`semilla ${esc(r.seed)}`);
    if (r.umbral) metaBits.push(`umbral ${roomLabel(r.umbral)}`);
    if (r.policy.requested) metaBits.push(`política pedida ${esc(r.policy.requested)}`);
    if (r.policy.effective) metaBits.push(`política efectiva ${esc(r.policy.effective)}`);
    if (metaBits.length) h += `<p class="an-meta">${metaBits.join(' · ')}</p>`;

    if (r.unavailable.length) {
      h += `<p class="an-na-list">Sin dato: ${r.unavailable.map(esc).join(', ')}. ` +
        'Se marca "no disponible" en lugar de estimar.</p>';
    }
    return h;
  }

  // ── Texto plano para el textarea de notas ────────────────────────────────
  function noteText(r) {
    if (!r || !r.ok) return 'Sin datos que analizar todavía.';
    const L = [];
    L.push(`Ronda ${r.round != null ? r.round : '—'} · ${PHASE_ES[r.phase] || r.phase || '—'} · actúa ${r.actor || '—'}`);
    if (r.step != null) L.push(`Paso ${r.step}`);
    if (r.reversal) L.push(`DESHACER: paso ${r.reversal.fromStep} -> ${r.reversal.toStep} (cambios invertidos, no hechos nuevos)`);
    L.push(r.tension.available ? `Tensión: ${r.tension.value} (motor)` : 'Tensión: no disponible');
    if (r.keys.toWin != null) {
      L.push(`Llaves: ${r.keys.collected}/${r.keys.toWin}${r.keys.missing > 0 ? ` (faltan ${r.keys.missing})` : ' (objetivo cubierto)'}`);
    } else {
      L.push('Llaves: objetivo no disponible en estos datos');
    }
    for (const p of r.players) {
      const bits = [`${p.pid} ${p.room || '?'}`, `cordura ${p.sanity != null ? p.sanity : '?'}`];
      if (p.keys) bits.push(`${p.keys} llave(s)`);
      if (p.statuses.length) bits.push(`estados ${p.statuses.join(', ')}`);
      if (p.atMinus5) bits.push('en −5');
      L.push(`- ${bits.join(' · ')}`);
      for (const c of p.changes) {
        if (c.kind === 'move') L.push(`    se mueve ${c.from} -> ${c.to}`);
        else if (c.kind === 'sanity') L.push(`    cordura ${c.delta > 0 ? '+' : ''}${c.delta}`);
        else if (c.kind === 'keys') L.push(`    ${c.delta > 0 ? '+' : ''}${c.delta} llave(s)`);
        else if (c.kind === 'status_added') L.push(`    +estado ${c.statuses.join(', ')}`);
        else if (c.kind === 'status_removed') L.push(`    -estado ${c.statuses.join(', ')}`);
      }
    }
    for (const m of r.monsters) {
      L.push(`- monstruo ${m.id} en ${m.room}${m.stunned == null ? ' · aturdimiento no disponible' : m.stunned ? ` · aturdido ${m.stunnedRounds} ronda(s)` : ' · sin aturdir'}`);
    }
    for (const b of r.boxes) L.push(`- caja ${b.boxId}: ${b.remaining != null ? b.remaining : 'no disponible'} carta(s) restantes`);
    for (const [rid, bid] of Object.entries(r.boxAtRoom)) L.push(`- sala ${rid} -> caja ${bid}`);
    if (r.faceDownSpecials) L.push(`- ${r.faceDownSpecials} habitación(es) con algo boca abajo (identidad no mostrada)`);
    if (r.seed != null) L.push(`Semilla: ${r.seed}`);
    if (r.umbral) L.push(`Umbral: ${r.umbral}`);
    if (r.policy.requested || r.policy.effective) {
      L.push(`Política de bots: pedida ${r.policy.requested || 'no disponible'} · efectiva ${r.policy.effective || 'no disponible'}`);
    }
    for (const e of r.explanation || []) L.push(`* ${e.title}: ${e.text}`);
    if (r.unavailable.length) L.push(`Sin dato: ${r.unavailable.join(', ')}`);
    return L.join('\n');
  }

  // ── Observación sanitizada (para exportar / descargar) ───────────────────
  /**
   * Devuelve un objeto JSON-seguro SIN información oculta:
   *  · una especial boca abajo solo se cuenta (nunca se nombra);
   *  · los mazos solo se cuentan (nunca se listan las cartas);
   *  · los datos ausentes son null, no valores inventados.
   * El main debe usar ESTO para el textarea/export, nunca frame.SP.
   */
  function observation(frame, opts) {
    const o = opts || {};
    const f = frame || {};
    const D = {};
    for (const [rid, n] of Object.entries(f.D || {})) D[rid] = num(n) || 0;

    const boxes = {};
    if (f.B && typeof f.B === 'object') {
      for (const [bid, n] of Object.entries(f.B)) boxes[String(bid)] = num(n) || 0;
    } else if (o.state && o.state.boxes) {
      for (const [bid, b] of Object.entries(o.state.boxes)) boxes[String(bid)] = deckRemaining(b && b.deck);
    }

    const boxAtRoom = {};
    const br = f.BR || (o.state && o.state.box_at_room) || null;
    if (br) for (const [rid, bid] of Object.entries(br)) boxAtRoom[rid] = String(bid);

    let faceDown = 0;
    const revealedSpecials = [];
    for (const [rid, sp] of Object.entries(f.SP || {})) {
      const arr = Array.isArray(sp) ? sp : [sp && sp[0], sp && sp[1], sp && sp[2]];
      if (arr[2]) continue;
      if (arr[1]) { if (arr[0] != null) revealedSpecials.push({ room: rid, id: String(arr[0]) }); continue; }
      faceDown++;
    }

    const players = {};
    for (const [pid, p] of Object.entries(f.P || {})) {
      players[pid] = {
        room: p.room != null ? String(p.room) : null,
        sanity: num(p.sanity),
        sanityMax: num(p.sanityMax),
        keys: int(p.keys) || 0,
        role: p.role != null ? String(p.role) : null,
        statuses: Array.isArray(p.statuses) ? p.statuses.map(String) : [],
        atMinus5: !!p.atMinus5,
      };
    }

    const monsters = (Array.isArray(f.M) ? f.M : []).map((m) => ({
      id: m && m[0] != null ? String(m[0]) : null,
      room: m && m[1] != null ? String(m[1]) : null,
      stunnedRounds: int(m && m[2]),
    }));

    const state = o.state || null;
    const session = o.session || null;
    const keysCollected = Object.values(players).reduce((a, p) => a + (p.keys || 0), 0);
    const keysToWin = int(f.ktw != null ? f.ktw : (session ? session.keysToWin : null));

    return {
      schema: 'hali-observation/1',
      step: int(f.s),
      round: int(f.r),
      phase: f.ph != null ? String(f.ph) : null,
      actor: f.actor != null ? String(f.actor) : null,
      action: f.a && f.a.t ? { type: String(f.a.t), data: f.a.d || {} } : null,
      tension: { value: num(f.T), available: num(f.T) != null },
      kingFloor: int(f.k),
      keysDestroyed: int(f.kd) || 0,
      keys: { collected: keysCollected, toWin: keysToWin, missing: keysToWin != null ? Math.max(0, keysToWin - keysCollected) : null },
      seed: int(state && state.seed != null ? state.seed : (session && session.meta ? session.meta.seed : null)),
      umbral: (session && session.umbral) || (state && state.umbral_node) || null,
      policy: (() => {
        const p = pickPolicyPair(state, f);
        return {
          requested: p.requested || (session && session.meta ? session.meta.policy : null) || null,
          effective: p.effective,
        };
      })(),
      players,
      monsters,
      decks: D,
      boxes,
      boxAtRoom,
      faceDownSpecials: faceDown,
      revealedSpecials,
      done: !!f.done,
      outcome: f.outcome != null ? String(f.outcome) : null,
    };
  }

  return {
    report, renderHtml, noteText, observation,
    readFrame, deckRemaining, esc, roomLabel, actionLabel,
  };
});
