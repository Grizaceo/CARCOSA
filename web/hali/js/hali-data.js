/* ============================================================================
 * HALI · datos — adaptadores hacia el simulador CARCOSA
 *
 * Fuentes, todas normalizadas al mismo formato de frame:
 *  · Replay destilado: JSON de tools/distill_replay.py
 *  · Replay crudo:     .jsonl del runner/server (se destila aquí, en JS)
 *  · Live:             API del game_server (/start /claim /state /legal /act
 *                      /save /games + WS). El server es la ÚNICA fuente de
 *                      reglas: este cliente jamás decide legalidad.
 *
 * Frame normalizado:
 *  { s, r, ph, actor, a:{t,d}, T, k, fk, kd, P:{pid:{room,sanity,sanityMax,
 *    keys,role,statuses,objects}}, M:[[id,room,stun]], D:{rid:n},
 *    SP:{rid:[id,revealed,destroyed]}, done, outcome }
 * ==========================================================================*/
'use strict';

HALI.data = (() => {

  // ── Replay destilado ────────────────────────────────────────────────────
  function loadReplay(json) {
    if (!json || !Array.isArray(json.frames) || json.frames.length === 0) {
      throw new Error('Replay inválido: sin frames');
    }
    return {
      mode: 'replay',
      meta: json.meta || {},
      stairs: json.stairs || {},
      umbral: json.umbral || 'F2_P',
      keysToWin: json.keysToWin || 4,
      frames: json.frames,
    };
  }

  // ── Destilador JS: jsonl crudo (con full_state) → replay ───────────────
  // Réplica exacta de tools/distill_replay.py para cerrar el ciclo
  // jugar → guardar → reproducir sin salir del navegador.
  function _deckRemaining(room, fs, rid) {
    const boxId = fs.box_at_room ? fs.box_at_room[rid] : null;
    let deck = (boxId && fs.boxes && fs.boxes[boxId]) ? fs.boxes[boxId].deck : null;
    if (!deck) deck = room.deck;
    if (!deck) return 0;
    return Math.max(0, (deck.cards || []).length - (deck.top || 0));
  }

  // ── Tensión: SIEMPRE el valor del motor ─────────────────────────────────
  // engine/tension.py::tension_T. Orden de preferencia: T_pre del registro de
  // transición → tension_T del estado → null (NO DISPONIBLE). Antes se
  // rellenaba con 0 y el cliente aproximaba T: eso desalineaba HALI del motor.
  function _tensionValue(rec, fs) {
    const cands = [rec && rec.T_pre, rec && rec.T_post, fs && fs.tension_T, fs && fs.tension];
    for (const v of cands) {
      if (typeof v === 'number' && isFinite(v)) return +v.toFixed(4);
    }
    return null; // el panel de análisis debe decir "no disponible"
  }

  function _frameFromRecord(rec) {
    const fs = rec.full_state;
    const P = {};
    for (const [pid, p] of Object.entries(fs.players || {})) {
      const role = p.role_id || 'DEFAULT';
      const lim = HALI.cards.inventoryLimits(role, p.objects || [], p.object_slots_penalty || 0);
      P[pid] = {
        room: p.room,
        sanity: p.sanity,
        sanityMax: p.sanity_max,
        keys: p.keys || 0,
        role,
        statuses: (p.statuses || []).map((s) => s.status_id),
        objects: p.objects || [],
        atMinus5: !!p.at_minus5,
        ra: (fs.remaining_actions || {})[pid],
        kc: lim.keyCap,
        os: lim.objSlots,
        sb: p.soulbound_items || [],
        oc: p.object_charges || {},
        sh: p.shield || 0,
      };
    }
    const D = {}, SP = {};
    for (const [rid, room] of Object.entries(fs.rooms || {})) {
      D[rid] = _deckRemaining(room, fs, rid);
      if (room.special_card_id) {
        SP[rid] = [room.special_card_id, !!room.special_revealed, !!room.special_destroyed];
      }
    }
    return {
      s: rec.step, r: rec.round, ph: rec.phase, actor: rec.actor,
      a: { t: rec.action_type, d: rec.action_data || {} },
      T: _tensionValue(rec, fs),
      k: fs.king_floor || 1,
      fk: fs.false_king_floor != null ? fs.false_king_floor : null,
      kd: fs.keys_destroyed || 0,
      P,
      M: (fs.monsters || []).map((m) => [m.monster_id, m.room,
        typeof m.stunned_remaining_rounds === 'number' ? (m.stunned_remaining_rounds | 0) : null]),
      D, SP,
      ev: rec.sanity_loss_events || [],
      // Cajas reales del engine: {boxId: cartas restantes} + sala → caja.
      // Sin esto, un replay antiguo no puede informar de qué mazo sirve a
      // cada sala; el panel lo declara "no disponible" en vez de inventarlo.
      B: _boxesRemaining(fs),
      BR: fs.box_at_room ? Object.fromEntries(
        Object.entries(fs.box_at_room).map(([rid, bid]) => [String(rid), String(bid)])) : null,
      ktw: typeof fs.keys_to_win === 'number' ? fs.keys_to_win : null,
      done: !!rec.done,
      outcome: rec.outcome,
    };
  }

  /** {boxId: cartas restantes} a partir del estado del engine (o null). */
  function _boxesRemaining(fs) {
    if (!fs || !fs.boxes) return null;
    const out = {};
    for (const [bid, b] of Object.entries(fs.boxes)) {
      const deck = b && b.deck;
      if (!deck) continue;
      out[String(bid)] = Math.max(0, (deck.cards || []).length - (deck.top || 0));
    }
    return Object.keys(out).length ? out : null;
  }

  function distillJsonl(text) {
    const frames = [];
    let firstFs = null, last = null, prevRich = null;
    for (const line of text.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      let rec;
      try { rec = JSON.parse(t); } catch (e) { continue; }
      if (!rec.full_state) continue;
      if (!firstFs) firstFs = rec.full_state;
      const frame = _frameFromRecord(rec);
      // eventos causados por la acción anterior (diff de estados consecutivos)
      const rich = HALI.events.richFromFullState(rec.full_state);
      frame.E = prevRich ? HALI.events.infer(prevRich, rich) : [];
      // atribución de reveals sin dueño: el actor de la acción anterior
      const causer = frames.length ? frames[frames.length - 1].actor : null;
      if (causer && causer !== 'KING') {
        for (const ev of frame.E) if (ev.t === 'CARD' && ev.p == null) ev.p = causer;
      }
      prevRich = rich;
      frames.push(frame);
      last = rec;
    }
    if (!firstFs) throw new Error('jsonl sin registros con full_state');
    return {
      v: 1,
      meta: {
        source: 'jsonl', seed: firstFs.seed,
        policy: last ? last.policy : null,
        outcome: last ? last.outcome : null,
        rounds: last ? last.round : null,
        steps: frames.length,
        roles: firstFs.roles_assigned || {},
      },
      stairs: Object.fromEntries(Object.entries(firstFs.stairs || {}).map(([k, v]) => [String(k), v])),
      umbral: 'F2_P',
      keysToWin: 4,
      frames,
    };
  }

  // ── Live: /state → frame ────────────────────────────────────────────────
  function adaptLiveState(state, stepIdx) {
    const players = {};
    for (const [pid, p] of Object.entries(state.players || {})) {
      players[pid] = {
        room: p.room,
        sanity: p.sanity,
        sanityMax: p.sanity_max,
        keys: p.keys,
        role: p.role_id || 'DEFAULT',
        statuses: p.statuses || [],
        objects: p.objects || [],
        atMinus5: !!p.at_minus5,
        ra: p.remaining_actions,
        kc: p.keys_capacity,      // límites que calcula el server (autoritativos)
        os: p.object_slots,
        sb: p.soulbound_items || [],
        oc: p.object_charges || {},
        sh: p.shield || 0,
      };
    }
    const D = {}, SP = {};
    for (const [rid, room] of Object.entries(state.rooms || {})) {
      const deck = room.deck;
      D[rid] = deck ? Math.max(0, (deck.cards || []).length - (deck.top || 0)) : 0;
      if (room.special_card_id) {
        SP[rid] = [room.special_card_id, !!room.special_revealed, !!room.special_destroyed];
      }
    }
    // Tensión: la API live SÍ expone el valor real del engine (tension_T,
    // engine/tension.py::tension_T). Antes se aproximaba en el cliente con una
    // fórmula monótona inventada (0.08*ronda + 0.07*cordura mínima), que
    // desalineaba HALI del motor. Ahora se lee el valor real; si el servidor
    // no lo manda, es null = "no disponible" (nunca una estimación).
    const T = typeof state.tension_T === 'number' && isFinite(state.tension_T)
      ? +state.tension_T.toFixed(4) : null;

    return {
      s: stepIdx != null ? stepIdx : (state.step || 0),
      r: state.round,
      ph: state.phase,
      actor: state.active_actor,
      a: null,
      T,
      k: state.king_floor,
      fk: state.false_king_floor,
      kd: state.keys_destroyed || 0,
      P: players,
      // stun real del engine: MonsterState.stunned_remaining_rounds.
      // Antes iba fijo a 0 (HALI pintaba monstruos como si nunca estuvieran
      // aturdidos). El Rey de Amarillo es inmune y se queda en 0 por sí solo.
      M: (state.monsters || []).map((m) => [
        m.monster_id || m.id, m.room,
        typeof m.stunned_remaining_rounds === 'number' ? (m.stunned_remaining_rounds | 0) : null,
      ]),
      D, SP,
      done: !!state.game_over,
      outcome: state.outcome,
      // Cajas reales: {boxId: restantes} + sala → caja (engine truth).
      B: _boxesRemaining(state),
      BR: state.box_at_room ? Object.fromEntries(
        Object.entries(state.box_at_room).map(([rid, bid]) => [String(rid), String(bid)])) : null,
      ktw: typeof state.keys_to_win === 'number' ? state.keys_to_win : null,
      _seats: state.seats || null,
      _stairs: state.stairs || null,
      _savedTo: state.saved_to || null,
      _pendingMotemey: state.pending_motemey_choice || null,
      // [STEP] control de espectador: modo + estado de pausa del loop
      _spectatorMode: state.spectator_mode || 'auto',
      _paused: state.paused !== undefined ? !!state.paused : null,
      // Políticas del servidor (si vienen): la pedida al crear la partida y la
      // que el servidor cargó de verdad. El panel las muestra tal cual y las
      // declara "no disponible" si el payload no las trae.
      _policyRequested: state.requested_bot_policy != null ? String(state.requested_bot_policy) : null,
      _policyEffective: state.effective_bot_policy != null ? String(state.effective_bot_policy) : null,
    };
  }

  // ── Cliente live ────────────────────────────────────────────────────────
  class LiveClient {
    constructor(baseUrl, gameId, { clientId = null, onFrame = null, onError = null } = {}) {
      this.base = baseUrl.replace(/\/+$/, '');
      this.gameId = gameId;
      this.clientId = clientId;
      this.onFrame = onFrame;
      this.onError = onError || ((e) => console.warn('[HALI live]', e));
      this.ws = null;
      this._pollTimer = null;
      this.stairs = null;
      this.lastFrame = null;
      this._closed = false;
    }

    // ── estáticos: lobby ──
    static async startGame(base, payload) {
      const res = await fetch(base.replace(/\/+$/, '') + '/start', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || `POST /start → ${res.status}`);
      return data;
    }

    // Partidas guardadas y replays son de operador: exigen la credencial
    // (Authorization: Bearer). Se pasa desde el llamador; nunca va en el bundle.
    static _operatorHeaders(token) {
      return token ? { Authorization: `Bearer ${token}` } : {};
    }

    static async listGames(base, limit = 25, token = '') {
      const res = await fetch(base.replace(/\/+$/, '') + `/games?limit=${limit}`,
        { headers: LiveClient._operatorHeaders(token) });
      if (!res.ok) throw new Error(`GET /games → ${res.status}`);
      return (await res.json()).games || [];
    }

    static async downloadReplayJsonl(base, gameId, token = '') {
      const res = await fetch(base.replace(/\/+$/, '') + `/games/${gameId}/download`,
        { headers: LiveClient._operatorHeaders(token) });
      if (!res.ok) throw new Error(`GET /games/${gameId}/download → ${res.status}`);
      return await res.text();
    }

    // ── sesión ──
    async fetchState() {
      const res = await fetch(`${this.base}/state/${this.gameId}`);
      if (!res.ok) throw new Error(`GET /state → ${res.status}`);
      const data = await res.json();
      return this._emit(data.state);
    }

    _emit(state) {
      if (this._closed) return null;
      const frame = adaptLiveState(state);
      if (frame._stairs) this.stairs = frame._stairs;
      this.lastFrame = frame;
      if (this.onFrame) this.onFrame(frame, state);
      return frame;
    }

    // ── control espectador paso a paso ──
    /** POST /advance: 'step' | 'resume' | 'pause' (partidas 100% bots). */
    async advance(action = 'step') {
      const res = await fetch(`${this.base}/advance`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ game_id: this.gameId, action, client_id: this.clientId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || `POST /advance → ${res.status}`);
      return data;
    }

    /** Asientos de este cliente según los claims del server. */
    mySeats(frame) {
      const claims = (frame || this.lastFrame || {})._seats?.claims || {};
      return Object.keys(claims).filter((s) => claims[s] === this.clientId);
    }

    /** Si el actor activo es un asiento mío, lo devuelve; si no, null. */
    myTurnActor(frame) {
      const f = frame || this.lastFrame;
      if (!f || f.done) return null;
      const claims = f._seats?.claims || {};
      return claims[f.actor] === this.clientId ? f.actor : null;
    }

    async claim(seats, mode = 'add', takeover = false) {
      const res = await fetch(`${this.base}/claim`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ game_id: this.gameId, client_id: this.clientId, seats, mode, takeover }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || `POST /claim → ${res.status}`);
      return data;
    }

    async fetchLegal(actor) {
      const res = await fetch(`${this.base}/legal/${this.gameId}/${actor}`);
      if (!res.ok) throw new Error(`GET /legal → ${res.status}`);
      return (await res.json()).actions || [];
    }

    /**
     * Envía una acción EXACTAMENTE como vino de /legal — el frontend jamás
     * inventa ni filtra campos de action.data (la igualdad estricta de step()
     * declara ilegal cualquier alteración).
     */
    async act(actor, action) {
      const res = await fetch(`${this.base}/act`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          game_id: this.gameId,
          actor,
          action_type: action.type,
          action_data: action.data || {},
          client_id: this.clientId,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || `POST /act → ${res.status}`);
      this._emit(data.state);
      return data;
    }

    /** Guarda la partida en el server (idempotente; también parciales). */
    async save() {
      const res = await fetch(`${this.base}/save/${this.gameId}`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || `POST /save → ${res.status}`);
      return data;
    }

    connect() {
      const wsUrl = this.base.replace(/^http/, 'ws') + `/ws/${this.gameId}/observer`;
      try {
        this.ws = new WebSocket(wsUrl);
        this.ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            if (msg.type === 'state_update' && msg.state) this._emit(msg.state);
          } catch (e) { this.onError(e); }
        };
        this.ws.onclose = () => this._startPolling();
        this.ws.onerror = () => { try { this.ws.close(); } catch (e) {} };
      } catch (e) {
        this._startPolling();
      }
    }

    _startPolling() {
      if (this._closed || this._pollTimer) return;
      this._pollTimer = setInterval(() => this.fetchState().catch(this.onError), 3000);
    }

    close() {
      this._closed = true;
      if (this.ws) try { this.ws.close(); } catch (e) {}
      if (this._pollTimer) clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
  }

  // ── Narración de acciones (crónica) ─────────────────────────────────────
  // Todo lo interpolado termina en innerHTML: escapar SIEMPRE (los replays
  // pueden venir de archivos arrastrados por el usuario).
  const _esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const ROOM_LABEL = (rid) => _esc(String(rid || '').replace('_', '·'));
  function describeAction(frame) {
    if (!frame || !frame.a) return '';
    const actor = _esc(frame.actor);
    const t = frame.a.t;
    const rawD = frame.a.d || {};
    const d = Object.fromEntries(Object.entries(rawD).map(([k, v]) => [k, typeof v === 'string' ? _esc(v) : v]));
    switch (t) {
      case 'MOVE': return `${actor} avanza a ${ROOM_LABEL(d.to)}`;
      case 'SEARCH': return `${actor} registra la habitación`;
      case 'MEDITATE': return `${actor} medita entre susurros`;
      case 'END_TURN': return `${actor} cede su turno`;
      case 'KING_ENDROUND': return `El Rey cierra la ronda ${frame.r}${d.d6 ? ` (d6=${d.d6})` : ''}`;
      case 'SACRIFICE': return `${actor} SACRIFICA parte de sí (${d.mode === 'SANITY_MAX' ? 'cordura máxima' : 'espacio de objetos'})`;
      case 'ACCEPT_SACRIFICE': return `${actor} acepta las consecuencias del colapso`;
      case 'ESCAPE_TRAPPED': return `${actor} forcejea contra la telaraña`;
      case 'USE_OBJECT': return `${actor} usa ${d.object_id || 'un objeto'}`;
      case 'USE_BLUNT': return `${actor} golpea con el contundente`;
      case 'USE_MOTEMEY_BUY_START': return `${actor} negocia con Motemey`;
      case 'USE_MOTEMEY_BUY_CHOOSE': return `${actor} elige su compra`;
      case 'USE_MOTEMEY_SELL': return `${actor} vende ${d.item_name || 'algo'} a Motemey`;
      case 'USE_TABERNA_ROOMS': return `${actor} espía ${ROOM_LABEL(d.room_a)} y ${ROOM_LABEL(d.room_b)}`;
      case 'USE_YELLOW_DOORS': return `${actor} cruza las Puertas Amarillas hacia ${d.target_player}`;
      case 'USE_CAPILLA': return `${actor} reza en el Monasterio de la Locura`;
      case 'USE_SALON_BELLEZA': return `${actor} se contempla en el Salón de Belleza`;
      case 'USE_CAMARA_LETAL_RITUAL': return `${actor} oficia el ritual de la Cámara Letal`;
      case 'USE_ARMORY_TAKE': return `${actor} toma algo de la Armería`;
      case 'USE_ARMORY_DROP': return `${actor} deposita ${d.item_name || 'algo'} en la Armería`;
      case 'USE_HEALER_HEAL': return `${actor} ofrece su cordura a los demás`;
      case 'USE_ATTACH_TALE': return `${actor} une un cuento al Libro de Chambers`;
      case 'PEEK_ROOM_DECK': return `${actor} atisba ${ROOM_LABEL(d.room_id)}`;
      case 'SKIP_PEEK': return `${actor} aparta la mirada`;
      case 'DISCARD_SANIDAD': return `${actor} renuncia a la Sanidad`;
      default: return `${actor} · ${t}`;
    }
  }

  function describeOutcome(outcome) {
    if (!outcome) return '';
    if (outcome === 'WIN') return 'HAN ESCAPADO DE CARCOSA';
    if (String(outcome).startsWith('LOSE')) return 'CARCOSA LOS RECLAMA';
    return String(outcome);
  }

  return { loadReplay, distillJsonl, adaptLiveState, LiveClient, describeAction, describeOutcome, _esc, ROOM_LABEL };
})();
