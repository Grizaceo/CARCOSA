/* ============================================================================
 * HALI · main — orquestación, HUD, lobby y reproducción
 *
 * Jugable de punta a punta contra el game_server local:
 *   crear partida (asientos local/bot/amigo) → jugar (click + botones de
 *   /legal, hotseat multi-asiento) → guardar → reproducir el jsonl guardado.
 * ==========================================================================*/
'use strict';

HALI.app = (() => {
  const { camera, loop, iso, slotFor, worldCenter, AnimPos, pickRoom } = HALI;
  const art = HALI.art;
  const data = HALI.data;

  // Build sin servidor (itch.io): el engine de Python corre en el navegador
  // (hali-local.js + engine-worker.js). Mismo contrato que el servidor.
  const STANDALONE = !!window.HALI_STANDALONE && !!HALI.local;
  const Client = () => (STANDALONE ? HALI.local.LocalClient : data.LiveClient);

  // ── Estado de la aplicación ─────────────────────────────────────────────
  const S = {
    canvas: null, ctx: null, w: 0, h: 0, dpr: 1,
    session: null,        // replay cargado {frames,...} o null
    live: null,           // LiveClient o null
    frameIdx: 0,
    playing: false,
    speed: 1,
    lastAdvance: 0,
    view: null,           // frame actual normalizado
    stairs: {},
    umbral: 'F2_P',
    anim: new Map(),      // entityKey → AnimPos
    floats: [],           // textos flotantes
    hoverRoom: null,
    legal: [],            // acciones legales (live)
    legalActor: null,     // asiento al que pertenecen S.legal
    outcomeShown: false,
    clientId: null,
    lastRich: null,       // snapshot para inferir eventos en live
    lastLogLen: 0,        // action_log ya procesado (live)
    spectator: false,     // true si la partida es 100% bots (controles paso a paso)
  };

  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function _cid() {
    if (S.clientId) return S.clientId;
    let cid = null;
    try { cid = localStorage.getItem('carcosa_client_id'); } catch (e) {}
    if (!cid) {
      cid = 'hali-' + Math.random().toString(36).slice(2, 10);
      try { localStorage.setItem('carcosa_client_id', cid); } catch (e) {}
    }
    S.clientId = cid;
    return cid;
  }

  function _serverBase() {
    const el = document.getElementById('live-url');
    let v = (el && el.value.trim()) || '';
    if (STANDALONE) return HALI.local.LOCAL_BASE;
    if (!v) v = (location.protocol.startsWith('http') ? location.origin : 'http://127.0.0.1:8765');
    try { localStorage.setItem('hali_server', v); } catch (e) {}
    return v;
  }

  // ── Partida viva recordada (F5 / pestaña cerrada no pierde la mesa) ──────
  // El server mantiene los claims por client_id y expira las sesiones a las
  // 6 h, así que sólo retomamos ids vistos dentro de esa ventana.
  const RESUME_KEY = 'hali_live_game';
  const RESUME_TTL_MS = 6 * 60 * 60 * 1000;

  function _rememberLive(base, gameId) {
    try {
      localStorage.setItem(RESUME_KEY, JSON.stringify({ game_id: gameId, base, ts: Date.now() }));
    } catch (e) {}
  }

  function _forgetLive() {
    try { localStorage.removeItem(RESUME_KEY); } catch (e) {}
  }

  function _savedLive() {
    try {
      const raw = localStorage.getItem(RESUME_KEY);
      if (!raw) return null;
      const v = JSON.parse(raw);
      if (!v || !v.game_id) return null;
      if (v.ts && Date.now() - v.ts > RESUME_TTL_MS) { _forgetLive(); return null; }
      return v;
    } catch (e) { return null; }
  }

  // ── Bootstrap ───────────────────────────────────────────────────────────
  async function init() {
    S.canvas = document.getElementById('stage');
    S.ctx = S.canvas.getContext('2d');
    _resize();
    window.addEventListener('resize', _resize);
    _bindInput();
    _bindUI();
    loop.add(render);
    loop.start();

    if (STANDALONE) { _initStandalone(); return; }

    const urlInput = document.getElementById('live-url');
    if (urlInput && !urlInput.value) {
      let saved = null;
      try { saved = localStorage.getItem('hali_server'); } catch (e) {}
      urlInput.value = saved || (location.protocol.startsWith('http') ? location.origin : 'http://127.0.0.1:8765');
    }

    // ¿replay embebido? (build standalone / demo)
    if (window.HALI_EMBEDDED_REPLAY) {
      loadReplayObject(window.HALI_EMBEDDED_REPLAY);
      return;
    }

    // Retomar la última partida viva antes de mostrar la demo.
    if (location.protocol.startsWith('http')) {
      const resume = _savedLive();
      if (resume) {
        if (urlInput && !urlInput.value) urlInput.value = resume.base;
        document.getElementById('live-game').value = resume.game_id;
        if (await connectLive(resume.base, resume.game_id)) {
          _setStatus(`Sesión retomada: ${resume.game_id} · tus asientos: ${S.live.mySeats().join(', ') || 'observador'}`);
          return;
        }
        _forgetLive();
      }
      fetch('replays/goal_s4_win.json')
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => { if (j && !S.session && !S.live) loadReplayObject(j); })
        .catch(() => {});
    }
  }

  function _resize() {
    S.dpr = Math.min(2, window.devicePixelRatio || 1);
    S.w = window.innerWidth; S.h = window.innerHeight;
    S.canvas.width = S.w * S.dpr;
    S.canvas.height = S.h * S.dpr;
    S.canvas.style.width = S.w + 'px';
    S.canvas.style.height = S.h + 'px';
    camera.fit(S.w, S.h);
  }

  // ── Carga de replays ────────────────────────────────────────────────────
  function loadReplayObject(json) {
    const session = data.loadReplay(json);
    S.demo = false;  // la partida de demostración lo vuelve a marcar al cargarse
    if (S.live) { S.live.close(); S.live = null; }
    S.session = session;
    S.stairs = session.stairs || {};
    S.umbral = session.umbral;
    S.frameIdx = 0;
    S.playing = false;
    S.outcomeShown = false;
    S.anim.clear();
    S.legal = []; S.legalActor = null;
    S.lastRich = null; S.lastLogLen = 0;
    _renderActionBar([]);
    S.spectator = false;
    _updateSpectatorControls(false);
    _clearLog();
    _log(`Crónica de la partida — seed ${session.meta.seed}, ${session.frames.length} pasos`, 'lg-special');
    _applyFrame(session.frames[0], true);
    _updateTimeline();
    // Sin el resultado: la línea de estado no debe adelantar el final.
    _setStatus(`Repetición · semilla ${session.meta.seed} · ${session.frames.length} pasos · espacio o ▶ para reproducir`);
    document.getElementById('timeline-bar').classList.remove('hidden');
    document.getElementById('live-tools').classList.add('hidden');
    document.getElementById('overlay-gameover').classList.add('hidden');
  }

  function loadReplayText(name, text) {
    try {
      if (name.endsWith('.jsonl') || text.trimStart()[0] !== '{' ||
          (text.includes('\n') && text.trimStart().split('\n', 2)[0].includes('"full_state"'))) {
        loadReplayObject(data.distillJsonl(text));
      } else {
        loadReplayObject(JSON.parse(text));
      }
    } catch (e) {
      _setStatus('No se pudo leer el replay: ' + e.message);
    }
  }

  function loadReplayFile(file) {
    const reader = new FileReader();
    reader.onload = () => loadReplayText(file.name, String(reader.result));
    reader.readAsText(file);
  }

  // ── Live ────────────────────────────────────────────────────────────────
  async function connectLive(baseUrl, gameId) {
    S.session = null;
    if (S.live) S.live.close();
    S.view = null; S.rawState = null;
    S.legal = []; S.legalActor = null;
    S.spectator = false;
    _updateSpectatorControls(false);
    _renderActionBar([]);
    document.getElementById('timeline-bar').classList.add('hidden');
    S.anim.clear();
    S.outcomeShown = false;

    S.lastRich = null; S.lastLogLen = 0;
    S.live = new (Client())(baseUrl, gameId, {
      clientId: _cid(),
      onAfter: STANDALONE ? _onLocalAfter : null,
      onError: (e) => _setStatus((STANDALONE ? 'Error del motor: ' : 'Error de conexión live: ') + e.message),
      onFrame: (frame, rawState) => {
        S.rawState = rawState;
        if (S.live && S.live.stairs) S.stairs = S.live.stairs;
        _processLiveChronicle(rawState);
        _applyFrame(frame, !S.view);
        _syncTurn(frame);
        _netVizCount(frame, rawState);
      },
    });
    try {
      _clearLog();
      await S.live.fetchState();
      S.live.connect();
      if (!STANDALONE) _rememberLive(baseUrl, gameId);
      document.getElementById('live-tools').classList.remove('hidden');
      document.getElementById('overlay-gameover').classList.add('hidden');
      const seats = S.live.mySeats();
      if (STANDALONE) {
        _setStatus(seats.length ? `Juegas con ${seats.join(', ')}` : 'Mirando a la IA');
        _log(seats.length ? `La Casa los espera — juegan ${seats.join(', ')}` : 'La Casa los espera — juega la IA', 'lg-special');
      } else {
        _setStatus(`Live: ${gameId} · tus asientos: ${seats.length ? seats.join(', ') : 'observador'}`);
        _log(`Conectado a la partida ${gameId}${seats.length ? ` como ${seats.join(', ')}` : ' (observador)'}`, 'lg-special');
      }
      const legalReady = await _syncTurn(S.live.lastFrame);
      // [STEP] Si el server dice que la partida es 100% bots, mostrar la
      // botonera de espectador (estado de pausa real viene en el frame).
      if (S.live.lastFrame && S.live.lastFrame._spectatorMode === 'step') {
        S.spectator = true;
        _updateSpectatorControls(true);
      }
      return legalReady !== false;
    } catch (e) {
      _setStatus((STANDALONE ? 'No se pudo abrir la partida: ' : 'No se pudo conectar: ') + e.message);
      if (S.live) S.live.close();
      S.live = null;
      if (!STANDALONE) _forgetLive();
      document.getElementById('live-tools').classList.add('hidden');
      return false;
    }
  }

  /** Si el turno es de un asiento mío, trae /legal y arma la botonera. */
  async function _syncTurn(frame) {
    if (!S.live) return;
    const mine = S.live.myTurnActor(frame);
    _rulesOnLegal(mine ? S.legal : null, mine);
    if (!mine) {
      S.legal = []; S.legalActor = null;
      _renderActionBar([]);
      return;
    }
    if (S.legalActor === mine && S.legal.length && S.view && !S.view.done) return;
    try {
      const legal = await S.live.fetchLegal(mine);
      // el estado pudo avanzar mientras pedíamos /legal
      if (S.live && S.live.myTurnActor() === mine) {
        S.legal = legal; S.legalActor = mine;
        _renderActionBar(legal);
        _rulesOnLegal(legal, mine);
      }
    } catch (e) {
      _setStatus('No se pudieron cargar las acciones legales: ' + e.message);
      return false;
    }
  }

  async function _doAct(action) {
    if (!S.live || !S.legalActor) return;
    const actor = S.legalActor;
    S.legal = []; S.legalActor = null;
    _renderActionBar([]);
    try {
      await S.live.act(actor, action);
    } catch (e) {
      _setStatus('Acción rechazada: ' + e.message);
      _syncTurn(S.live && S.live.lastFrame);
    }
  }

  async function createGame() {
    const base = _serverBase();
    const seedRaw = document.getElementById('new-seed').value.trim();
    const seed = seedRaw ? parseInt(seedRaw, 10) : Math.floor(Math.random() * 1e6);
    const players_config = [];
    for (const pid of ['P1', 'P2', 'P3', 'P4']) {
      players_config.push({ pid, control: document.getElementById('seat-' + pid).value });
    }
    if (!players_config.some((p) => p.control === 'local' || p.control === 'remote')) {
      _setStatus('Configura al menos un asiento humano (tú o amigo).');
      return;
    }
    try {
      _setStatus('Creando partida…');
      const res = await Client().startGame(base, {
        seed, players_config,
        bot_policy: STANDALONE ? 'GOAL' : document.getElementById('new-bot-policy').value,
        draw_mode: document.getElementById('new-drawmode').value,
        client_id: _cid(),
      });
      document.getElementById('live-game').value = res.game_id;
      if (!await connectLive(base, res.game_id)) return;
      _setStatus(`Partida ${res.game_id} · seed ${seed} · comparte el game_id para asientos remotos`);
    } catch (e) {
      _setStatus('No se pudo crear: ' + e.message + ' — ¿está corriendo el server? (uvicorn sim.game_server:app)');
    }
  }

  async function watchBotsGame() {
    const base = _serverBase();
    const seedRaw = document.getElementById('new-seed').value.trim();
    const seed = seedRaw ? parseInt(seedRaw, 10) : Math.floor(Math.random() * 1e6);
    const players_config = ['P1', 'P2', 'P3', 'P4'].map((pid) => ({ pid, control: 'bot' }));
    try {
      _setStatus('Creando partida 100% bots (espectador)…');
      const res = await Client().startGame(base, {
        seed, players_config,
        bot_policy: STANDALONE ? 'GOAL' : document.getElementById('new-bot-policy').value,
        draw_mode: document.getElementById('new-drawmode').value,
        client_id: _cid(),
        spectator_mode: 'step',   // [STEP] nace pausada: avanza tú paso a paso
      });
      document.getElementById('live-game').value = res.game_id;
      S.spectator = true;
      if (!await connectLive(base, res.game_id)) return;
      _updateSpectatorControls(true);
      if (STANDALONE) {
        await spectatorAdvance('resume');
        _setStatus('La IA juega sola · ⏸ Pausa para detenerla · ⏭ Paso para avanzar de a uno');
        return;
      }
      _setStatus(`Espectador ${res.game_id} · seed ${seed} · ⏭ Paso a paso (pulsa ⏭ Paso para avanzar un turno)`);
    } catch (e) {
      _setStatus('No se pudo crear: ' + e.message + ' — ¿está corriendo el server? (uvicorn sim.game_server:app)');
    }
  }

  // ── Control espectador paso a paso (partidas 100% bots) ────────────────
  /** Muestra/oculta la botonera de espectador y resalta el modo activo. */
  function _updateSpectatorControls(visible) {
    const el = document.getElementById('spectator-controls');
    if (el) el.classList.toggle('hidden', !visible);
    if (!visible) return;
    const paused = !!(S.live && S.live.lastFrame && S.live.lastFrame._paused);
    for (const id of ['btn-advance-back', 'btn-advance-step', 'btn-advance-resume', 'btn-advance-pause']) {
      const b = document.getElementById(id);
      if (!b) continue;
      if (id === 'btn-advance-back') {
        // Atrás solo tiene sentido estando pausado y con pasos que deshacer
        const canBack = paused && !!S.live && (S.live.lastFrame?.s || 0) > 0;
        b.classList.toggle('active', false);
        b.disabled = !canBack;
        b.title = canBack ? 'deshace el último paso' : 'pausa la partida y avanza al menos un paso para poder retroceder';
      } else {
        b.classList.toggle('active', id === (paused ? 'btn-advance-step' : 'btn-advance-resume'));
      }
    }
  }

  /** POST /advance y refresca el estado + botonera. */
  async function spectatorAdvance(action) {
    if (!S.live) return;
    try {
      const live = S.live;
      const res = await live.advance(action);
      if (S.live !== live) return;  // se cambió de partida mientras tanto
      await live.fetchState();
      _updateSpectatorControls(true);
      if (res.done) {
        _setStatus(`Partida terminada · ${res.outcome || ''}`);
        return;
      }
      if (action === 'step') {
        _setStatus(`Paso ejecutado (${res.step}) · pulsa ⏭ Paso para el siguiente`);
      } else if (action === 'back') {
        _setStatus(`Deshecho paso ${res.step + 1} → ${res.step} · ⏭ Paso para rehacer`);
      } else if (action === 'resume') {
        _setStatus('▶ Avance automático · ⏸ Pausa para congelar');
      } else {
        _setStatus('⏸ Pausado · ⏭ Paso o ▶ Auto');
      }
    } catch (e) {
      _setStatus('Avance falló: ' + e.message);
    }
  }

  function exportAnalysisNote() {
    if (!S.view) { _setStatus('Primero crea una partida o carga un replay.'); return; }
    const observation = HALI.analysis.observation(S.view, {
      session: S.session, state: S.live ? S.rawState : null,
    });
    const payload = {
      format: 'carcosa-analysis-note-v1',
      game_id: S.live ? S.live.gameId : null,
      note: document.getElementById('analysis-note').value,
      observation,
      limitation: 'Hechos observados; no razones del bot. Catálogo digital actual, original físico pendiente de cotejo.',
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], {type: 'application/json'}));
    const a = document.createElement('a'); a.href = url;
    a.download = `carcosa-nota-paso-${S.view.s ?? 'replay'}.json`;
    a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    _setStatus('Nota descargada en tu PC. Guarda también la partida para conservar el replay.');
  }

  async function saveCurrentGame() {
    if (!S.live) return;
    if (STANDALONE) { _downloadLocalReplay(); return; }
    try {
      const res = await S.live.save();
      _setStatus(`Guardada: ${res.saved_to} (${res.steps} pasos)`);
      refreshGamesList();
    } catch (e) {
      _setStatus('No se pudo guardar: ' + e.message);
    }
  }

  async function watchSavedGame(gameId) {
    try {
      _setStatus(`Descargando ${gameId}…`);
      const text = await data.LiveClient.downloadReplayJsonl(_serverBase(), gameId);
      loadReplayObject(data.distillJsonl(text));
    } catch (e) {
      _setStatus('No se pudo abrir: ' + e.message);
    }
  }

  async function refreshGamesList() {
    if (STANDALONE) return;
    const ul = document.getElementById('games-list');
    try {
      const games = await data.LiveClient.listGames(_serverBase());
      ul.innerHTML = '';
      if (!games.length) {
        ul.innerHTML = '<li class="muted">no hay partidas guardadas</li>';
        return;
      }
      for (const g of games.slice(0, 12)) {
        const li = document.createElement('li');
        const outcome = data.describeOutcome(g.outcome) || 'parcial';
        li.innerHTML = `<span class="mono">${esc(g.id)}</span> · r${esc(g.rounds ?? '—')} · ${esc(outcome)}`;
        li.title = 'ver replay';
        li.onclick = () => watchSavedGame(g.id);
        ul.appendChild(li);
      }
    } catch (e) {
      ul.innerHTML = `<li class="muted">sin conexión al server</li>`;
    }
  }

  // ── Aplicar frame → animaciones + HUD ───────────────────────────────────
  function _applyFrame(frame, snap) {
    const prev = S.view;
    S.view = frame;

    const byRoom = new Map();
    const put = (rid, key) => {
      if (!byRoom.has(rid)) byRoom.set(rid, []);
      byRoom.get(rid).push(key);
    };
    for (const pid of Object.keys(frame.P)) put(frame.P[pid].room, 'pl:' + pid);
    frame.M.forEach((m, i) => put(m[1], 'mn:' + i + ':' + m[0]));

    for (const [rid, keys] of byRoom) {
      const isCorr = rid.endsWith('_P');
      keys.sort();
      keys.forEach((key, i) => {
        const slot = slotFor(rid, i, isCorr);
        if (!slot) return;
        let ap = S.anim.get(key);
        if (!ap || snap) {
          S.anim.set(key, new AnimPos(slot.lx, slot.ly, slot.floor));
        } else {
          ap.goTo(slot.lx, slot.ly, slot.floor, 340);
        }
      });
    }

    if (prev && !snap) {
      for (const pid of Object.keys(frame.P)) {
        const a = prev.P[pid], b = frame.P[pid];
        if (!a || !b) continue;
        const ds = b.sanity - a.sanity;
        const dk = b.keys - a.keys;
        if (ds !== 0) _float(b.room, `${ds > 0 ? '+' : ''}${ds} cordura`, ds > 0 ? art.PAL.oro : art.PAL.vino);
        if (dk > 0) _float(b.room, `+${dk} 🗝`, art.PAL.oro);
        if (dk < 0) _float(b.room, `pierde ${-dk} 🗝`, art.PAL.vino);
      }
    }

    _renderHUD(frame);
    if (snap) S.analysisPrevious = null;
    else if (!prev || prev.s !== frame.s) S.analysisPrevious = prev;
    S.analysisReport = HALI.analysis.report(S.analysisPrevious, frame, {
      session: S.session, state: S.live ? S.rawState : null,
      describeAction: data.describeAction,
    });
    document.getElementById('analysis-body').innerHTML = HALI.analysis.renderHtml(S.analysisReport);
    if (S.session) {
      if (snap) {
        _rebuildLog();
      } else {
        // consecuencias de la acción anterior, luego la acción que viene
        if (frame.E && frame.E.length) { _logEvents(frame.E); _showCards(frame.E); }
        if (frame.a) _log(data.describeAction(frame), 'lg-act');
        _diceFromStep(prev && prev.a, frame.E);
      }
    }
    if (frame.done && !S.outcomeShown) _showOutcome(frame.outcome);
    _updateTimeline();
  }

  /** Live: crónica desde el diff del action_log del server + eventos inferidos. */
  function _describeEngineEvent(entry) {
    const esc = data._esc || ((s) => String(s == null ? '': s));
    const rl = data.ROOM_LABEL || ((rid) => esc(String(rid || '').replace('_', '·')));
    const actor = esc(entry.actor || 'Sistema');
    // Nombre legible de la carta ("MONSTER:DUENDE" → "Duende"), como en replay.
    const card = (id) => esc(HALI.cards && HALI.cards.pretty ? HALI.cards.pretty(id) : id);
    switch (entry.event) {
      case 'CARD_REVEALED':
        return `🎴 ${actor} revela ${card(entry.card)} en ${rl(entry.room)}`;
      case 'ROOM_PEEK':
        return `👁 ${actor} espía ${entry.rooms.map(rl).join(' y ')} → ${entry.cards.map(card).join(', ')}`;
      case 'PEEK_RESULT':
        return `👁 Atisbo: ${card(entry.card)} en ${rl(entry.room)}`;
      case 'ESCAPE_ATTEMPT':
        return `🕸 ${actor} forcejea (d6=${entry.d6}, cordura=${entry.sanity}) → ${entry.total >= 3 ? 'LIBRE' : 'ATRAPADO'}`;
      case 'HEALER_HEAL':
        return `💚 ${actor} ofrece su cordura → sana a ${entry.healed.join(', ')} (+2)`;
      case 'BLUNT_USE':
        return `🔨 ${actor} golpea con el contundente`;
      case 'PORTABLE_STAIRS':
        return `🪜 ${actor} usa escaleras portátiles → piso ${entry.floor}`;
      case 'CAPILLA_HEAL':
        return `⛪ ${actor} reza (d6=${entry.d6}) → +${entry.heal} cordura${entry.paranoia ? ' · PARANOIA' : ''}`;
      case 'SALON_BELLEZA':
        return `💅 ${actor} se contempla en el Salón de Belleza${entry.vanidad ? ' · VANIDAD' : ''}`;
      case 'YELLOW_DOORS':
        return `🚪 ${actor} cruza las Puertas Amarillas hacia ${esc(entry.target)}`;
      case 'MOTEMEY_BUY':
        return `🛒 ${actor} compra ${esc(entry.chosen)} a Motemey (descarta ${esc(entry.rejected)})`;
      case 'MOTEMEY_SELL':
        return `💰 ${actor} vende ${esc(entry.item)} a Motemey`;
      case 'CAMARA_LETAL_RITUAL':
        return `🩸 ${actor} oficia el ritual (d6=${entry.d6}) → ${esc(entry.key_recipient)} obtiene la llave`;
      case 'KING_VANISHED':
        return `👑 El Rey ha desaparecido por ${entry.turns} turnos`;
      default:
        return null;
    }
  }

  function _processLiveChronicle(rawState) {
    if (!rawState) return;
    const rich = HALI.events.richFromLiveState(rawState);
    const log = rawState.action_log || [];
    if (log.length < S.lastLogLen) {
      // Undo restores a snapshot: inverse deltas are NOT new game events.
      _clearLog();
      for (const entry of log) {
        if (entry && entry.type && entry.actor)
          _log(data.describeAction({ actor: entry.actor, r: entry.round, a: { t: entry.type, d: entry.data || {} } }), 'lg-act');
        if (entry && entry.event) {
          const desc = _describeEngineEvent(entry);
          if (desc) _log(desc, 'lg-ability');
        }
      }
      S.lastRich = rich;
      S.lastLogLen = log.length;
      S.revealedCard = null;
      document.getElementById('card-panel').classList.add('hidden');
      return;
    }
    if (S.lastRich) {
      // acciones nuevas del log del engine (incluye bots y fase del Rey)
      const newEntries = (rawState.action_log || []).slice(S.lastLogLen);
      for (const entry of newEntries) {
        if (entry && entry.type && entry.actor) {
          _log(data.describeAction({ actor: entry.actor, r: entry.round, a: { t: entry.type, d: entry.data || {} } }), 'lg-act');
          if (entry.type === 'KING_ENDROUND' && entry.d6 != null) {
            _rollDice({ value: entry.d6, label: 'El Rey cierra la ronda' });
          }
        }
        // CARD_REVEALED se narra una sola vez por events.infer.
        if (entry && entry.event && entry.event !== 'CARD_REVEALED') {
          const desc = _describeEngineEvent(entry);
          if (desc) _log(desc, 'lg-ability');
        }
      }
      // eventos inferidos (cartas, cordura, monstruos…)
      const evs = HALI.events.infer(S.lastRich, rich);
      // atribución de reveals sin dueño: el último actor humano/bot del tramo
      const lastActor = [...newEntries].reverse().find((e) => e && e.actor && e.actor !== 'KING');
      if (lastActor) {
        for (const ev of evs) if (ev.t === 'CARD' && ev.p == null) ev.p = lastActor.actor;
      }
      if (evs.length) { _logEvents(evs); _showCards(evs); _diceFromStep(null, evs); }
    }
    S.lastRich = rich;
    S.lastLogLen = (rawState.action_log || []).length;
  }

  // ── Visualizador de red (línea [092]) ──────────────────────────────────
  // Acumula % de uso de acciones por bot desde los frames del WebSocket.
  // Cuenta frame.a (action type) del actor activo; si el server emite
  // rawState.last_action lo prefiere. Renderiza barras por jugador.
  const ACTION_NAMES = ['MOVE','SEARCH','MEDITATE','END_TURN','SACRIFICE','ACCEPT_SACRIFICE',
    'DISCARD_SANIDAD','ESCAPE_TRAPPED','USE_OBJECT','USE_HEALER_HEAL','USE_MOTEMEY_BUY_START',
    'USE_MOTEMEY_BUY_CHOOSE','USE_MOTEMEY_SELL','USE_ARMORY_TAKE','USE_ARMORY_DROP','USE_YELLOW_DOORS',
    'USE_CAPILLA','USE_BLUNT','USE_PORTABLE_STAIRS','USE_ATTACH_TALE','USE_READ_YELLOW_SIGN',
    'USE_CAMARA_LETAL_RITUAL','USE_TABERNA_ROOMS','USE_SALON_BELLEZA','PEEK_ROOM_DECK','SKIP_PEEK','KING_ENDROUND'];

  function _netVizCount(frame, rawState) {
    if (!S.netCounts) S.netCounts = {};  // pid -> {action: count}
    let actor = frame && frame.actor;
    let atype = (frame && frame.a) ? frame.a : null;
    if (!atype && rawState && rawState.last_action) {
      actor = rawState.last_action.actor || actor;
      atype = rawState.last_action.type || null;
    }
    if (!actor || !atype) return;
    if (!S.netCounts[actor]) S.netCounts[actor] = {};
    S.netCounts[actor][atype] = (S.netCounts[actor][atype] || 0) + 1;
    _netVizRender();
  }

  function _netVizRender() {
    const el = document.getElementById('net-action-usage');
    if (!el || !S.netCounts) return;
    let html = '';
    for (const pid of Object.keys(S.netCounts)) {
      const counts = S.netCounts[pid];
      const total = Object.values(counts).reduce((a, b) => a + b, 0);
      if (!total) continue;
      html += `<div class="net-pid">${pid}</div>`;
      // top 6 acciones
      const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 6);
      for (const [at, c] of sorted) {
        const pct = (100 * c / total).toFixed(0);
        const label = (typeof at === 'string' && at.startsWith('ActionType.')) ? at.replace('ActionType.', '') : at;
        html += `<div class="net-row"><span class="net-at">${label}</span>` +
                `<span class="net-bar"><span style="width:${pct}%"></span></span>` +
                `<span class="net-pct">${pct}%</span></div>`;
      }
    }
    el.innerHTML = html || '<span class="net-muted">sin acciones aún</span>';
  }

  function _float(rid, text, color) {
    const c = HALI.roomCenter(rid);
    if (!c) return;
    S.floats.push({ lx: c.lx, ly: c.ly, floor: c.floor, text, color, t0: performance.now() });
    if (S.floats.length > 24) S.floats.shift();
  }

  // ── Reproducción ────────────────────────────────────────────────────────
  function _advance(now) {
    if (!S.session || !S.playing) return;
    const interval = 900 / S.speed;
    if (now - S.lastAdvance < interval) return;
    S.lastAdvance = now;
    if (S.frameIdx < S.session.frames.length - 1) {
      S.frameIdx++;
      _applyFrame(S.session.frames[S.frameIdx], false);
    } else {
      S.playing = false;
      _updPlayBtn();
    }
  }

  function seek(idx) {
    if (!S.session) return;
    idx = Math.max(0, Math.min(S.session.frames.length - 1, idx));
    const snap = Math.abs(idx - S.frameIdx) > 1;
    S.frameIdx = idx;
    S.outcomeShown = idx < S.session.frames.length - 1 ? false : S.outcomeShown;
    if (!S.session.frames[idx].done) document.getElementById('overlay-gameover').classList.add('hidden');
    _applyFrame(S.session.frames[idx], snap);
  }

  // ── Render ──────────────────────────────────────────────────────────────
  function render(now) {
    _advance(now);
    const { ctx, w, h } = S;
    ctx.save();
    ctx.scale(S.dpr, S.dpr);

    const view = S.view;
    const tension = view ? (view.T || 0) : 0.1;

    art.drawBackdrop(ctx, w, h, now, tension);

    if (view) {
      const sanities = Object.values(view.P).map((p) => p.sanity);
      const meanS = sanities.reduce((a, b) => a + b, 0) / Math.max(1, sanities.length);
      const warp = Math.max(0, Math.min(1, (1 - (meanS + 5) / 10))) * (0.4 + 0.6 * tension);

      ctx.save();
      camera.apply(ctx, w, h);

      for (const floor of [3, 2, 1]) {
        const focused = camera.focusFloor === 0 || camera.focusFloor === floor;
        const alpha = focused ? 1 : 0.18;
        art.drawFloor(ctx, floor, view, { now, alpha, warp: warp * 0.5 });

        ctx.save();
        ctx.globalAlpha = alpha;
        const wc = worldCenter();
        ctx.translate(-wc.x, -wc.y);

        const stairRoom = S.stairs[String(floor)];
        if (stairRoom) art.drawStairs(ctx, stairRoom);
        if (floor === 2) art.drawUmbral(ctx, now, tension);

        for (const [rid, sp] of Object.entries(view.SP || {})) {
          if (HALI.parseRoomId(rid)?.floor === floor) art.drawSpecial(ctx, rid, sp[0], sp[1], sp[2], now);
        }
        for (const [rid, n] of Object.entries(view.D || {})) {
          if (HALI.parseRoomId(rid)?.floor === floor) art.drawDeck(ctx, rid, n);
        }

        if (S.hoverRoom && HALI.parseRoomId(S.hoverRoom)?.floor === floor && _isLegalMove(S.hoverRoom)) {
          const c = HALI.roomCenter(S.hoverRoom);
          const p = iso(c.lx, c.ly, floor);
          ctx.strokeStyle = art.PAL.oro;
          ctx.globalAlpha = alpha * (0.5 + 0.3 * Math.sin(now * 0.006));
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.ellipse(p.x, p.y, HALI.TW2 * 1.15, HALI.TH2 * 1.15, 0, 0, Math.PI * 2);
          ctx.stroke();
          ctx.globalAlpha = alpha;
        }
        ctx.restore();

        if (Math.round(view.k) === floor) {
          ctx.save(); ctx.globalAlpha = alpha;
          art.drawKing(ctx, floor, now, false);
          ctx.restore();
        }
        if (view.fk != null && Math.round(view.fk) === floor) {
          ctx.save(); ctx.globalAlpha = alpha * 0.8;
          art.drawKing(ctx, floor, now, true);
          ctx.restore();
        }

        _drawEntities(ctx, floor, view, now, alpha);
      }

      _drawFloats(ctx, now);
      ctx.restore();
    }

    art.drawMist(ctx, w, h, now, tension);
    art.drawGrainAndVignette(ctx, w, h, now);
    ctx.restore();
  }

  function _drawEntities(ctx, floor, view, now, alpha) {
    const wc = worldCenter();
    const items = [];
    for (const [pid, pdata] of Object.entries(view.P)) {
      const ap = S.anim.get('pl:' + pid);
      if (!ap) continue;
      const cur = ap.current(now);
      if (Math.round(cur.floor) !== floor) continue;
      items.push({ depth: cur.lx + cur.ly, kind: 'pl', pid, pdata, cur });
    }
    view.M.forEach((m, i) => {
      const ap = S.anim.get('mn:' + i + ':' + m[0]);
      if (!ap) return;
      const cur = ap.current(now);
      if (Math.round(cur.floor) !== floor) return;
      items.push({ depth: cur.lx + cur.ly, kind: 'mn', id: m[0], stun: m[2], cur });
    });
    items.sort((a, b) => a.depth - b.depth);

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(-wc.x, -wc.y);
    for (const it of items) {
      const p = iso(it.cur.lx, it.cur.ly, floor);
      if (it.kind === 'pl') {
        art.drawPlayer(ctx, it.pid, p.x, p.y, it.pdata, view.actor === it.pid, now);
      } else {
        art.drawMonster(ctx, it.id, p.x, p.y, it.stun > 0, now);
      }
    }
    ctx.restore();
  }

  function _drawFloats(ctx, now) {
    const wc = worldCenter();
    ctx.save();
    ctx.translate(-wc.x, -wc.y);
    ctx.font = 'italic 12px Georgia, serif';
    ctx.textAlign = 'center';
    S.floats = S.floats.filter((f) => now - f.t0 < 1900);
    for (const f of S.floats) {
      const t = (now - f.t0) / 1900;
      const p = iso(f.lx, f.ly, f.floor);
      ctx.globalAlpha = 1 - t;
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, p.x, p.y - 40 - t * 26);
    }
    ctx.restore();
  }

  // ── HUD (DOM) ───────────────────────────────────────────────────────────
  function _renderHUD(frame) {
    document.getElementById('hud-round').textContent = `Ronda ${frame.r}`;
    const mine = S.live && S.live.myTurnActor(frame);
    const actorP = frame.actor && frame.P[frame.actor];
    const raStr = frame.ph === 'PLAYER' && actorP && actorP.ra != null
      ? ` · ${actorP.ra} ${actorP.ra === 1 ? 'acción' : 'acciones'}` : '';
    document.getElementById('hud-phase').textContent =
      frame.ph === 'KING' ? 'La fase del Rey'
        : mine ? `Tu turno — ${mine}${raStr}`
        : `Turno de ${frame.actor || '—'}${raStr}`;

    const signCanvas = document.getElementById('hud-sign');
    const sctx = signCanvas.getContext('2d');
    sctx.clearRect(0, 0, signCanvas.width, signCanvas.height);
    art.drawYellowSign(sctx, signCanvas.width / 2, signCanvas.height / 2,
      signCanvas.width * 0.4, frame.T || 0, 0.95);

    const cards = document.getElementById('hud-players');
    cards.innerHTML = '';
    const claims = frame._seats?.claims || {};
    for (const [pid, p] of Object.entries(frame.P)) {
      const sMax = p.sanityMax != null ? p.sanityMax : 5;
      const s01 = Math.max(0, Math.min(1, (p.sanity + 5) / (sMax + 5)));
      const isMine = S.live && claims[pid] === S.clientId;

      // límites: los del server si vienen (live); si no, espejo por rol (replay)
      const lim = HALI.cards.inventoryLimits(p.role, p.objects, 0);
      const kc = p.kc != null ? p.kc : lim.keyCap;
      const os = p.os != null ? p.os : lim.objSlots;

      // llaves: ocupadas + huecos
      const keysHtml = '🗝'.repeat(Math.min(p.keys, kc)) +
        `<span class="slot-empty">${'·'.repeat(Math.max(0, kc - p.keys))}</span>`;

      // objetos: chips con icono (soulbound ∞ aparte, no ocupan slot)
      const sb = new Set(p.sb || []);
      const normal = (p.objects || []).filter((o) => !sb.has(o));
      const soul = (p.objects || []).filter((o) => sb.has(o));
      const chip = (o, isSoul) => {
        const e = HALI.cards.lookup(o);
        const charge = p.oc && p.oc[o] != null ? `<sup>${esc(p.oc[o])}</sup>` : '';
        const ref = HALI.rules.refForObject(o);
        return `<button type="button" class="chip${isSoul ? ' soul' : ''}" data-rule-ref="${HALI.rules.esc(ref)}"`
          + ` title="${esc((e && e.name) || o)}${isSoul ? ' (alma vinculada)' : ''}"`
          + ` aria-label="${HALI.rules.esc('Consultar la regla de ' + ((e && e.name) || o))}">`
          + `${HALI.cards.icon(o)}${charge}</button>`;
      };
      const slotsHtml =
        normal.map((o) => chip(o, false)).join('') +
        '<span class="chip empty"></span>'.repeat(Math.max(0, os - normal.length)) +
        soul.map((o) => chip(o, true)).join('');

      const el = document.createElement('div');
      el.className = 'pcard' + (frame.actor === pid ? ' active' : '') + (p.atMinus5 ? ' broken' : '');
      el.dataset.rulePid = pid; // rol, objetos y estados conservan su dueño
      el.innerHTML = `
        <div class="pcard-head">
          <span class="pcard-dot" style="background:${art.PAL.players[pid] || '#888'}"></span>
          <span class="pcard-name">${pid}${isMine ? ' ✦' : ''}</span>
          <span class="pcard-role" title="${esc(p.role)}">${esc(HALI.cards.ROLE_ES[p.role] || p.role)}</span>
        </div>
        <div class="sanity-track"><div class="sanity-fill${p.sanity <= 0 ? ' low' : ''}" style="width:${(s01 * 100).toFixed(0)}%"></div></div>
        <div class="pcard-row">
          <span class="mono" title="cordura actual / máxima">🕯 ${p.sanity}/${sMax}</span>
          ${p.sh > 0 ? `<span class="shield" title="escudo del Tanque">🛡${p.sh}</span>` : ''}
          ${frame.ph === 'PLAYER' && p.ra != null ? `<span class="acts" title="acciones restantes">◈${p.ra}</span>` : ''}
          <span class="keys" title="llaves ${p.keys}/${kc}">${keysHtml}</span>
        </div>
        <div class="pcard-slots" title="objetos ${normal.length}/${os}${soul.length ? ` · ${soul.length} vinculados` : ''}">${slotsHtml}</div>
        ${p.statuses.length ? `<div class="pcard-status">${p.statuses.map((st) => _ruleChip(HALI.rules.refForStatus(st), HALI.cards.pretty('STATE:' + st), 'Regla del estado ' + HALI.cards.pretty('STATE:' + st))).join(' ')}</div>` : ''}`;
      // El rol también es una regla consultable.
      const roleBtn = el.querySelector('.pcard-role');
      if (roleBtn && p.role) {
        const ref = HALI.rules.refForRole(p.role);
        roleBtn.innerHTML = _ruleChip(ref, HALI.cards.ROLE_ES[p.role] || p.role, 'Regla del rol ' + p.role);
      }
      cards.appendChild(el);
    }

    const keysTotal = Object.values(frame.P).reduce((a, p) => a + p.keys, 0);
    document.getElementById('hud-keys').textContent =
      `Llaves ${keysTotal}/${(S.session && S.session.keysToWin) || 4}` +
      (frame.kd ? ` · ${frame.kd} destruidas` : '');
    _rulesOnFrame(frame);
  }

  // ── Crónica (log de partida) ────────────────────────────────────────────
  const LOG_MAX = 300;

  function _clearLog() {
    const body = document.getElementById('game-log-body');
    if (body) body.innerHTML = '';
  }

  function _log(html, cls) {
    const body = document.getElementById('game-log-body');
    if (!body || !html) return;
    const line = document.createElement('div');
    line.className = 'lg ' + (cls || 'lg-info');
    line.innerHTML = html;
    body.appendChild(line);
    while (body.children.length > LOG_MAX) body.removeChild(body.firstChild);
    body.scrollTop = body.scrollHeight;
  }

  function _logEvents(evs) {
    for (const ev of evs || []) {
      const f = HALI.events.format(ev);
      _log(f.html, f.cls);
    }
  }

  /** Reconstruye la crónica completa hasta el frame actual (seek con salto). */
  function _rebuildLog() {
    if (!S.session) return;
    _clearLog();
    const upto = S.frameIdx;
    const from = Math.max(0, upto - 80); // suficiente contexto sin costo
    if (from > 0) _log(`… (${from} pasos anteriores omitidos)`, 'lg-info');
    for (let i = from; i <= upto; i++) {
      const f = S.session.frames[i];
      if (i > from && f.E && f.E.length) _logEvents(f.E);
      if (f.a) _log(data.describeAction(f), 'lg-act');
    }
  }

  // ── Carta revelada (panel central) ──────────────────────────────────────
  const _cardQueue = [];
  let _cardTimer = null;

  function _showCards(evs) {
    for (const ev of evs || []) {
      if (ev.t === 'CARD' || ev.t === 'PEEK') {
        _cardQueue.push(ev);
        while (_cardQueue.length > 3) _cardQueue.shift();
      }
    }
    _pumpCards();
  }

  function _pumpCards() {
    if (_cardTimer || !_cardQueue.length) return;
    const ev = _cardQueue.shift();
    _renderCardPanel(ev);
    const holdMs = Math.max(1300, 3000 / (S.playing ? S.speed : 1));
    _cardTimer = setTimeout(() => {
      _cardTimer = null;
      if (_cardQueue.length) _pumpCards();
      else document.getElementById('card-panel').classList.add('hidden');
    }, holdMs);
  }

  // ── Tirada de dados ─────────────────────────────────────────────────────
  const DIE_FACES = ['⚀', '⚁', '⚂', '⚃', '⚄', '⚅'];
  let _diceSpin = null, _diceHide = null;

  /** Anima una tirada. {value, label, bonus?, total?, ok?} — bonus = cordura. */
  function _rollDice(roll) {
    const panel = document.getElementById('dice-panel');
    const cube = document.getElementById('dice-cube');
    const label = document.getElementById('dice-label');
    const result = document.getElementById('dice-result');
    if (!panel || roll.value == null) return;

    clearInterval(_diceSpin); clearTimeout(_diceHide);
    panel.classList.remove('hidden', 'settled');
    label.textContent = roll.label || 'Tirada';
    result.textContent = '';

    const settle = () => {
      clearInterval(_diceSpin); _diceSpin = null;
      cube.textContent = DIE_FACES[Math.max(0, Math.min(5, roll.value - 1))];
      panel.classList.add('settled');
      let txt = `d6 = ${roll.value}`;
      if (roll.bonus != null && roll.total != null) {
        txt += ` ${roll.bonus >= 0 ? '+' : '−'} cordura(${Math.abs(roll.bonus)}) = ${roll.total}`;
      }
      if (roll.ok != null) txt += roll.ok ? ' → éxito' : ' → fallo';
      result.textContent = txt;
      _diceHide = setTimeout(() => panel.classList.add('hidden'), 2400);
    };

    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { settle(); return; }
    let spins = 0;
    _diceSpin = setInterval(() => {
      cube.textContent = DIE_FACES[Math.floor(Math.random() * 6)];
      if (++spins >= 11) settle();
    }, 65);
  }

  /** Dispara dados a partir de una acción o lista de eventos. */
  function _diceFromStep(action, evs) {
    for (const ev of evs || []) {
      if (ev.t === 'ESCAPE') {
        _rollDice({ value: ev.d6, bonus: ev.sanity, total: ev.total, ok: ev.ok, label: 'Intento de escape' });
        return;
      }
    }
    if (action && action.t === 'KING_ENDROUND' && action.d && action.d.d6 != null) {
      _rollDice({ value: action.d.d6, label: 'El Rey cierra la ronda' });
    }
  }

  const KIND_ES = { event: 'evento', object: 'objeto', state: 'estado', monster: 'monstruo', omen: 'presagio' };

  function _renderCardPanel(ev) {
    const C = HALI.cards;
    const panel = document.getElementById('card-panel');
    const kind = C.kind(ev.card);
    panel.className = 'card-' + kind; // limpia .hidden y colorea por tipo
    document.getElementById('card-icon').textContent = C.icon(ev.card);
    document.getElementById('card-name').textContent = C.pretty(ev.card);
    document.getElementById('card-kind').textContent = KIND_ES[kind] || kind;
    // La descripción heredada de hali-cards.js está desactualizada: no se
    // muestra como si fuera la regla correcta. Se delega en el catálogo del
    // servidor y, mientras carga, se dice que se está cargando.
    // Sin entidad legacy NO se omite el render: si se hiciera, el panel
    // conservaría el texto de la carta anterior (obsoleto y sin cotejar).
    // Seguro: cardDescHtml() escapa con esc() todo valor interpolado.
    document.getElementById('card-desc').innerHTML = _rules.cardDescHtml(ev.card);
    const link = document.getElementById('btn-rules-card-2');
    if (link) {
      link.classList.remove('hidden');
      link.onclick = () => _rules.openRef(HALI.rules.refForCardId(ev.card));
    }
    S.revealedCard = ev.card || null;
    document.getElementById('card-where').textContent =
      ev.t === 'PEEK'
        ? `atisbada en ${String(ev.room).replace('_', '·')}`
        : `${ev.p || '—'} · ${String(ev.room).replace('_', '·')}`;
  }

  function _showOutcome(outcome) {
    S.outcomeShown = true;
    // Partida terminada: no la retomamos al recargar (queda en «partidas guardadas»).
    if (S.live && !STANDALONE) _forgetLive();
    if (S.live && STANDALONE) HALI.local.saved.clearIfOwned(S.live.gameId);
    const el = document.getElementById('overlay-gameover');
    document.getElementById('gameover-title').textContent = data.describeOutcome(outcome);
    document.getElementById('gameover-sub').textContent = outcome === 'WIN'
      ? '“No estamos locos todavía; solo hemos visto el lago.”'
      : '“Extraña es la noche donde surgen estrellas negras.”';
    // en live, ofrecer ver el replay de la partida recién guardada
    document.getElementById('btn-watch-replay').classList.toggle('hidden', !S.live);
    el.classList.remove('hidden');
    if (outcome === 'WIN' && S.view) {
      Object.keys(S.view.P).forEach((pid, i) => {
        const ap = S.anim.get('pl:' + pid);
        const slot = slotFor(S.umbral, i, true);
        if (ap && slot) ap.goTo(slot.lx, slot.ly, slot.floor, 1400);
      });
    }
  }

  function _setStatus(text) {
    document.getElementById('status-line').textContent = text;
  }

  // ── Reporte de errores in-app ───────────────────────────────────────────
  function _reportContext() {
    const v = S.view || {};
    const lastLog = Array.from(document.querySelectorAll('#game-log-body .lg'))
      .slice(-12).map((el) => el.textContent.slice(0, 200));
    return {
      mode: S.live ? 'live' : (S.session ? 'replay' : 'sin-fuente'),
      gameId: S.live ? S.live.gameId : null,
      replaySeed: S.session ? S.session.meta.seed : null,
      frameIdx: S.frameIdx,
      round: v.r, phase: v.ph, actor: v.actor,
      mySeats: S.live ? S.live.mySeats() : [],
      players: Object.fromEntries(Object.entries(v.P || {}).map(([pid, p]) =>
        [pid, { room: p.room, sanity: p.sanity, keys: p.keys, role: p.role }])),
      lastLog,
      url: location.href,
      ua: navigator.userAgent,
      ts: new Date().toISOString(),
    };
  }

  function _openReport() {
    document.getElementById('report-status').textContent = '';
    document.getElementById('report-desc').value = '';
    document.getElementById('btn-report-send').disabled = false;
    document.getElementById('report-modal').classList.remove('hidden');
    document.getElementById('report-desc').focus();
  }

  async function _sendReport() {
    const desc = document.getElementById('report-desc').value.trim();
    const statusEl = document.getElementById('report-status');
    if (!desc) { statusEl.textContent = 'Escribe al menos una frase sobre lo que pasó.'; return; }
    const payload = {
      description: desc,
      category: document.getElementById('report-category').value,
      game_id: S.live ? S.live.gameId : null,
      client_id: _cid(),
      context: _reportContext(),
    };
    const btn = document.getElementById('btn-report-send');
    if (STANDALONE) {
      // Sin servidor no hay a dónde enviarlo: se copia para pegarlo en los
      // comentarios de la página del juego.
      const text = `CARCOSA · reporte (${payload.category})\n${desc}\n\n` +
        `Contexto: ${JSON.stringify(payload.context)}`;
      const copied = await _copyText(text);
      if (copied) {
        statusEl.textContent = 'Copiado. Pégalo en los comentarios de la página del juego. ¡Gracias!';
      } else {
        const ta = document.getElementById('report-desc');
        ta.value = text;
        ta.focus(); ta.select();
        statusEl.textContent = 'Copia este texto (Ctrl+C) y pégalo en los comentarios de la página del juego. ¡Gracias!';
      }
      return;
    }
    btn.disabled = true;
    statusEl.textContent = 'Enviando…';
    try {
      const base = S.live ? S.live.base : _serverBase();
      const res = await fetch(base + '/report', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || res.status);
      statusEl.textContent = `¡Gracias! Reporte ${data.report_id} enviado.`;
      setTimeout(() => document.getElementById('report-modal').classList.add('hidden'), 1400);
    } catch (e) {
      // sin server (p. ej. demo autocontenida): descargar el reporte como archivo
      try {
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `carcosa_reporte_${Date.now()}.json`;
        a.click();
        URL.revokeObjectURL(a.href);
        statusEl.textContent = 'Sin conexión al server: se descargó el reporte como archivo — envíaselo al anfitrión.';
        btn.disabled = false;
      } catch (e2) {
        statusEl.textContent = 'No se pudo enviar ni descargar: ' + e.message;
        btn.disabled = false;
      }
    }
  }

  // ── Barra de acciones (live) ────────────────────────────────────────────
  function _isLegalMove(rid) {
    return S.legal.some((a) => a.type === 'MOVE' && a.data && a.data.to === rid);
  }

  function _renderActionBar(actions) {
    const bar = document.getElementById('action-bar');
    bar.innerHTML = '';
    if (!actions || !actions.length) { bar.classList.add('hidden'); return; }
    bar.classList.remove('hidden');

    const title = document.createElement('span');
    title.className = 'act-actor';
    title.textContent = S.legalActor || '';
    bar.appendChild(title);

    const nonMove = actions.filter((a) => a.type !== 'MOVE');
    const moves = actions.filter((a) => a.type === 'MOVE');
    if (moves.length) {
      const hint = document.createElement('span');
      hint.className = 'act-hint';
      hint.textContent = `mover: toca una sala iluminada (${moves.length})`;
      bar.appendChild(hint);
    }
    // Motemey: mostrar las cartas pendientes si el server las expone
    const pending = S.view && S.view._pendingMotemey;
    for (const a of nonMove) {
      const btn = document.createElement('button');
      btn.className = 'act-btn';
      let label = _actionLabel(a);
      if (a.type === 'USE_MOTEMEY_BUY_CHOOSE' && pending) {
        const cards = Object.values(pending)[0] || [];
        const card = cards[a.data.chosen_index];
        if (card) label = `elegir: ${card}`;
      }
      btn.textContent = label;
      btn.onclick = () => _doAct(a);
      bar.appendChild(btn);
    }
  }

  function _actionLabel(a) {
    const d = a.data || {};
    // Nombres legibles: objetos por catálogo, salas como "F1·R2".
    const obj = (id) => (HALI.cards && HALI.cards.pretty ? HALI.cards.pretty('OBJECT:' + id) : id);
    const room = (rid) => String(rid).replace('_', '·');
    const extra = (d.object_id && obj(d.object_id)) || (d.item_name && obj(d.item_name)) ||
      d.target_player || (d.room_id && room(d.room_id)) ||
      (d.room_a ? `${room(d.room_a)} + ${room(d.room_b)}` : '') ||
      (d.mode ? (d.mode === 'SANITY_MAX' ? 'cordura máx −1' : `slot de objetos −1${d.discard_object_id ? ' (soltar ' + obj(d.discard_object_id) + ')' : ''}`) : '');
    const NAMES = {
      SEARCH: 'registrar', MEDITATE: 'meditar', END_TURN: 'terminar turno',
      SACRIFICE: 'sacrificar', ACCEPT_SACRIFICE: 'aceptar el colapso',
      ESCAPE_TRAPPED: 'liberarse', DISCARD_SANIDAD: 'descartar sanidad',
      SKIP_PEEK: 'no mirar', PEEK_ROOM_DECK: 'espiar mazos',
      USE_OBJECT: 'usar', USE_BLUNT: 'golpear con el contundente',
      USE_PORTABLE_STAIRS: 'escalera portátil', USE_HEALER_HEAL: 'sanar a los demás',
      USE_ATTACH_TALE: 'unir el cuento al libro', USE_READ_YELLOW_SIGN: 'leer el Signo Amarillo',
      USE_MOTEMEY_SELL: 'vender en Motemey', USE_MOTEMEY_BUY: 'comprar en Motemey',
      USE_MOTEMEY_BUY_START: 'comprar en Motemey', USE_MOTEMEY_BUY_CHOOSE: 'elegir carta',
      USE_YELLOW_DOORS: 'Puertas de Amarillo', USE_TABERNA_ROOMS: 'Taberna: mirar salas',
      USE_ARMORY_DROP: 'Armería: guardar', USE_ARMORY_TAKE: 'Armería: sacar',
      USE_SALON_BELLEZA: 'Salón de Belleza', USE_CAPILLA: 'Capilla',
      USE_CAMARA_LETAL_RITUAL: 'Cámara Letal: ritual',
    };
    const base = NAMES[a.type] || a.type.replace(/^USE_/, '').replace(/_/g, ' ').toLowerCase();
    return base + (extra ? ` · ${extra}` : '');
  }


  // ── Input ───────────────────────────────────────────────────────────────
  function _bindInput() {
    const cv = S.canvas;
    let dragging = false, lx = 0, ly = 0, moved = 0;

    cv.addEventListener('mousedown', (e) => { dragging = true; moved = 0; lx = e.clientX; ly = e.clientY; });
    window.addEventListener('mouseup', () => { dragging = false; });
    cv.addEventListener('mousemove', (e) => {
      if (dragging) {
        camera.x += e.clientX - lx; camera.y += e.clientY - ly;
        moved += Math.abs(e.clientX - lx) + Math.abs(e.clientY - ly);
        lx = e.clientX; ly = e.clientY;
      } else {
        S.hoverRoom = pickRoom(e.clientX, e.clientY, S.w, S.h);
        cv.style.cursor = S.hoverRoom && _isLegalMove(S.hoverRoom) ? 'pointer' : 'grab';
      }
    });
    cv.addEventListener('click', (e) => {
      if (moved > 6) return;
      const rid = pickRoom(e.clientX, e.clientY, S.w, S.h);
      if (!rid) return;
      // Shift+clic consulta la regla de la sala y JAMÁS mueve: el clic normal
      // conserva su comportamiento intacto.
      if (e.shiftKey) {
        if (_rules) {
          _rules.openRoom(rid, (S.live && S.live.lastFrame) || S.session && S.session.frames[S.frameIdx]);
        }
        return;
      }
      if (!S.live) return;
      const mv = S.legal.find((a) => a.type === 'MOVE' && a.data && a.data.to === rid);
      if (mv) _doAct(mv);
    });
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      const k = e.deltaY > 0 ? 0.9 : 1.11;
      camera.zoom = Math.max(0.35, Math.min(2.4, camera.zoom * k));
    }, { passive: false });

    window.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
      if (e.key >= '0' && e.key <= '3') camera.focusFloor = +e.key;
      if (e.key === ' ') { e.preventDefault(); _togglePlay(); }
      if (e.key === 'ArrowRight') seek(S.frameIdx + 1);
      if (e.key === 'ArrowLeft') seek(S.frameIdx - 1);
    });
  }

  // ── Consulta de reglas ──────────────────────────────────────────────────
  // MínimoCable: este panel sólo LEE. No envía acciones, no muta la partida y
  // no decide disponibilidad: la única fuente es GET /legal del actor.
  // Seguridad: todo lo interpolado pasa por HALI.rules.esc(); el texto de
  // regla llega del catálogo y se escapa también dentro de hali-rules.js.
  const _rules = HALI.rulesUi({
    getBase: () => (S.live && S.live.base) || _serverBase(),
    onOpen: () => _rules.store.ensure(_serverBase()),
  });

  function _rulesOnLegal(actions, pid) {
    if (_rules) _rules.onLegal(Array.isArray(actions) ? actions : null, pid || null);
  }

  /** El HUD se redibuja en cada frame: el panel recibe el contexto nuevo,
   *  pero ni se cierra ni cambia la regla seleccionada. */
  function _rulesOnFrame(view) {
    if (!_rules) return;
    const mine = S.live && S.live.myTurnActor(view);
    // /legal pertenece a S.legalActor. En hotseat (P1→P2) el frame nuevo se
    // aplica antes de que /syncTurn limpie S.legal, así que sin este filtro el
    // panel pinta los hechos de P2 junto a las acciones legales de P1.
    if (S.legalActor && S.legalActor !== mine) _rules.onLegal(null, null);
    _rules.onFrame(view, {
      base: _serverBase(),
      mode: S.live ? 'live' : 'replay',
      contextPid: mine || view.actor || null,
      // /legal de otro asiento es peor que no tener: degrada a 'unknown'.
      legal: mine && S.legalActor === mine ? S.legal : null,
    });
  }

  /** Etiqueta de regla: un botón nativo, no una pista de UI. */
  function _ruleChip(ref, label, title, extraClass) {
    return `<button type="button" class="rule-chip ${extraClass || ''}" data-rule-ref="${HALI.rules.esc(ref)}"`
      + ` aria-label="${HALI.rules.esc('Consultar la regla de ' + label)}" title="${HALI.rules.esc(title || ('Regla: ' + label))}">`
      + `${HALI.rules.esc(label)}</button>`;
  }

  // ── UI DOM ──────────────────────────────────────────────────────────────
  function _togglePlay() {
    if (!S.session) return;
    if (S.frameIdx >= S.session.frames.length - 1) S.frameIdx = 0;
    S.playing = !S.playing;
    S.lastAdvance = 0;
    _updPlayBtn();
  }
  function _updPlayBtn() {
    document.getElementById('btn-play').textContent = S.playing ? '❚❚' : '▶';
  }
  function _updateTimeline() {
    if (!S.session) return;
    const range = document.getElementById('timeline');
    range.max = S.session.frames.length - 1;
    range.value = S.frameIdx;
    const f = S.session.frames[S.frameIdx];
    document.getElementById('timeline-label').textContent = `paso ${f.s} · ronda ${f.r}`;
  }

  // ── Build sin servidor: pantalla de inicio, guardado y repetición ───────
  const LOCAL_SEATS = ['P1', 'P2', 'P3', 'P4'];
  let _startHumans = 1;

  function _initStandalone() {
    document.body.classList.add('standalone');
    const eng = HALI.local.engine;
    eng.onChange(_renderEngineStatus);
    eng.start().catch(() => { /* el estado de error lo muestra _renderEngineStatus */ });

    const on = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
    on('btn-menu', _openStartScreen);
    on('btn-start-game', () => startLocalGame(_startHumans));
    on('btn-continue', continueLocalGame);
    on('btn-start-watch', () => { _closeStartScreen(); watchBotsGame(); });
    on('btn-start-back', _closeStartScreen);
    on('btn-start-howto', _openHowto);
    on('howto-close', _closeHowto);
    document.getElementById('howto-panel').addEventListener('click', (e) => {
      if (e.target.id === 'howto-panel') _closeHowto();
    });
    for (const b of document.querySelectorAll('#start-humans [data-humans]')) {
      b.onclick = () => _setStartHumans(+b.dataset.humans);
    }
    const file = document.getElementById('file-replay-start');
    file.onchange = (e) => {
      if (!e.target.files[0]) return;
      _closeStartScreen();
      loadReplayFile(e.target.files[0]);
      e.target.value = '';
    };
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!document.getElementById('howto-panel').classList.contains('hidden')) _closeHowto();
      else if (!document.getElementById('start-screen').classList.contains('hidden') && _hasTable()) _closeStartScreen();
    });

    // Reporte: sin servidor se copia para pegarlo en la página del juego.
    document.getElementById('btn-report-send').textContent = 'Copiar reporte';
    const hint = document.querySelector('#report-box .report-hint');
    if (hint) hint.textContent = 'Cuéntanos qué pasó. Se copiará junto con el estado de la partida para que lo pegues en los comentarios de la página del juego.';
    document.getElementById('btn-save').textContent = 'Descargar partida';
    document.getElementById('btn-save').title = 'descarga la repetición; se abre con «Abrir una repetición»';
    document.getElementById('status-line').textContent = '';

    // De fondo, la partida de demostración (la pantalla de inicio la cubre).
    if (window.HALI_EMBEDDED_REPLAY) {
      loadReplayObject(window.HALI_EMBEDDED_REPLAY);
      S.demo = true;
    } else {
      fetch('replays/goal_s4_win.json')
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => { if (j && !S.session && !S.live) { loadReplayObject(j); S.demo = true; } })
        .catch(() => {});
    }
    _openStartScreen();
  }

  function _hasTable() { return !!(S.live || (S.session && !S.demo)); }

  function _setStartHumans(n) {
    _startHumans = n;
    for (const b of document.querySelectorAll('#start-humans [data-humans]')) {
      const on = +b.dataset.humans === n;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    }
    const humans = LOCAL_SEATS.slice(0, n), bots = LOCAL_SEATS.slice(n);
    document.getElementById('start-humans-hint').textContent =
      n === 1 ? 'Juegas con P1. P2, P3 y P4 los mueve la IA.'
        : n === 4 ? 'P1, P2, P3 y P4 se pasan el turno en esta pantalla.'
        : `${humans.join(', ')} se pasan el turno en esta pantalla; ${bots.join(' y ')} ${bots.length > 1 ? 'los mueve' : 'lo mueve'} la IA.`;
  }

  function _renderEngineStatus(eng) {
    const el = document.getElementById('start-engine');
    const ready = eng.status === 'ready';
    for (const id of ['btn-start-game', 'btn-start-watch', 'btn-continue']) {
      const b = document.getElementById(id);
      if (b) b.disabled = !ready;
    }
    el.classList.toggle('error', eng.status === 'error');
    if (eng.status === 'error') {
      el.textContent = `No se pudo iniciar el motor del juego: ${eng.error}. ` +
        'Prueba con la versión actual de Chrome, Firefox, Edge o Safari.';
    } else if (ready) {
      el.textContent = '';
    } else {
      el.textContent = eng.stage === 'engine'
        ? 'Preparando la Casa…'
        : 'Despertando el motor… (la primera vez descarga unos 13 MB)';
    }
  }

  function _openStartScreen() {
    const sv = HALI.local.saved.read();
    const cont = document.getElementById('btn-continue');
    const resumable = !!(sv && sv.blob && sv.blob.game_id) &&
      !(S.live && S.live.gameId === sv.blob.game_id && S.view && !S.view.done);
    cont.classList.toggle('hidden', !resumable);
    if (resumable) {
      const m = sv.meta || {};
      cont.textContent = `Continuar la partida${m.round ? ` · ronda ${m.round}` : ''}`;
    }
    document.getElementById('btn-start-back').classList.toggle('hidden', !_hasTable());
    _setStartHumans(_startHumans);
    _renderEngineStatus(HALI.local.engine);
    document.getElementById('start-screen').classList.remove('hidden');
    const first = document.querySelector(resumable ? '#btn-continue' : '#start-humans .on');
    if (first) first.focus({ preventScroll: true });
  }

  function _closeStartScreen() {
    document.getElementById('start-screen').classList.add('hidden');
  }

  function _openHowto() { document.getElementById('howto-panel').classList.remove('hidden'); document.getElementById('howto-close').focus(); }
  function _closeHowto() { document.getElementById('howto-panel').classList.add('hidden'); }

  async function startLocalGame(nHumans) {
    const players_config = LOCAL_SEATS.map((pid, i) => ({ pid, control: i < nHumans ? 'local' : 'bot' }));
    try {
      _setStatus('Preparando la Casa…');
      const res = await Client().startGame(null, {
        seed: Math.floor(Math.random() * 1e6),
        players_config, bot_policy: 'GOAL', draw_mode: 'RANDOM_UNIQUE', client_id: _cid(),
      });
      HALI.local.saved.clear();
      S.demo = false;
      _closeStartScreen();
      await connectLive(HALI.local.LOCAL_BASE, res.game_id);
    } catch (e) {
      _setStatus('No se pudo crear la partida: ' + e.message);
      _openStartScreen();
    }
  }

  async function continueLocalGame() {
    const sv = HALI.local.saved.read();
    if (!sv || !sv.blob) return;
    try {
      // Si la partida sigue viva en esta pestaña (se fue a ver a la IA o una
      // repetición), se retoma tal cual, con todo su historial.
      let res = null;
      try { res = await HALI.local.engine.call('GET', `/state/${sv.blob.game_id}`); } catch (e) { res = null; }
      if (!res) res = await HALI.local.LocalClient.importSession(sv.blob);
      S.demo = false;
      _closeStartScreen();
      if (await connectLive(HALI.local.LOCAL_BASE, res.game_id)) _setStatus('Partida retomada.');
    } catch (e) {
      HALI.local.saved.clear();
      _setStatus('No se pudo retomar la partida guardada: ' + e.message);
      _openStartScreen();
    }
  }

  /** Tras cada respuesta del motor: guarda la partida (solo si hay humanos). */
  function _onLocalAfter(d, client) {
    _updateSpectatorControls(S.spectator);
    // Solo se borra el guardado de ESTA partida (terminar de ver a la IA no
    // debe borrar la partida humana pendiente).
    if (d.done) { HALI.local.saved.clearIfOwned(client.gameId); return; }
    const humans = (d.state && d.state.seats && d.state.seats.humans) || [];
    // Partidas con humanos: se guarda tras cada paso (también los de la IA),
    // así recargar no deshace la última jugada.
    if (!humans.length) return;
    client.exportSession()
      .then((blob) => HALI.local.saved.write(blob, { round: d.state.round, humans }))
      .catch(() => { /* guardar es un extra: si falla, se sigue jugando */ });
  }

  async function _localReplayObject() {
    const res = await S.live.save();
    return data.distillJsonl(res.jsonl);
  }

  async function _watchLocalReplay() {
    try {
      _setStatus('Preparando la repetición…');
      loadReplayObject(await _localReplayObject());
    } catch (e) {
      _setStatus('No se pudo preparar la repetición: ' + e.message);
    }
  }

  async function _downloadLocalReplay() {
    try {
      const replay = await _localReplayObject();
      const blob = new Blob([JSON.stringify(replay)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `carcosa-partida-${replay.meta && replay.meta.seed != null ? replay.meta.seed : 'local'}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      _setStatus('Partida descargada. Ábrela desde el menú con «Abrir una repetición».');
    } catch (e) {
      _setStatus('No se pudo descargar la partida: ' + e.message);
    }
  }

  async function _copyText(text) {
    // En el iframe de itch.io la API del portapapeles suele estar bloqueada
    // por la Permissions Policy: preguntar antes evita un error en consola.
    const policy = document.permissionsPolicy || document.featurePolicy;
    const allowed = !policy || !policy.allowsFeature || policy.allowsFeature('clipboard-write');
    if (allowed && navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (e) { /* sin permiso: plan B */ }
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  function _bindUI() {
    document.getElementById('btn-play').onclick = _togglePlay;
    document.getElementById('timeline').oninput = (e) => { S.playing = false; _updPlayBtn(); seek(+e.target.value); };
    document.getElementById('speed').onchange = (e) => { S.speed = +e.target.value; };

    for (const b of document.querySelectorAll('[data-floor]')) {
      b.onclick = () => {
        camera.focusFloor = +b.dataset.floor;
        document.querySelectorAll('[data-floor]').forEach((x) => x.classList.toggle('on', x === b));
      };
    }

    const fileInput = document.getElementById('file-replay');
    if (fileInput) fileInput.onchange = (e) => e.target.files[0] && loadReplayFile(e.target.files[0]);
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      if (e.dataTransfer.files[0]) loadReplayFile(e.dataTransfer.files[0]);
    });

    const on = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
    on('btn-create', createGame);
    on('btn-rules-room', () => {
      const frame = (S.live && S.live.lastFrame) || (S.session && S.session.frames[S.frameIdx]);
      if (_rules && frame) {
        const rid = frame.actor && frame.P[frame.actor] ? frame.P[frame.actor].room : null;
        _rules.openRoom(rid, frame);
      }
    });
    on('btn-rules-card', () => {
      if (_rules && S.revealedCard) _rules.openRef(HALI.rules.refForCardId(S.revealedCard));
    });
    on('btn-watch-bots', watchBotsGame);
    // [STEP] control espectador paso a paso
    on('btn-export-analysis', exportAnalysisNote);
    on('btn-advance-back', () => spectatorAdvance('back'));
    on('btn-advance-step', () => spectatorAdvance('step'));
    on('btn-advance-resume', () => spectatorAdvance('resume'));
    on('btn-advance-pause', () => spectatorAdvance('pause'));
    on('btn-connect', () => {
      const gid = document.getElementById('live-game').value.trim();
      if (!gid) { _setStatus('Falta el game_id'); return; }
      connectLive(_serverBase(), gid);
    });
    on('btn-claim', async () => {
      const seat = document.getElementById('claim-seat').value.trim().toUpperCase();
      if (!S.live || !seat) { _setStatus('Conéctate primero e indica el asiento (P1–P4).'); return; }
      try {
        let res;
        try {
          res = await S.live.claim([seat]);
        } catch (e) {
          // El host reclama todos los asientos humanos al crear la partida
          // (hotseat P1→P2). Si el asiento ya está tomado y el jugador
          // confirma, reintentamos con takeover — mismo patrón que el
          // frontend 2D (web/js/main.js).
          if (!/ocupado/i.test(e.message)) throw e;
          if (!confirm(`${seat} ya está reclamado por otro navegador.\n\nSuele ser normal: el host que creó la partida reclama todos los asientos humanos. Si ${seat} te toca a ti, acepta para tomarlo; el otro navegador dejará de controlarlo.\n\n¿Tomar ${seat}?`)) return;
          res = await S.live.claim([seat], 'add', true);
        }
        _setStatus(`Asientos tuyos: ${res.claimed.join(', ')}`);
        _syncTurn(S.live.lastFrame);
      } catch (e) { _setStatus(e.message); }
    });
    on('btn-save', saveCurrentGame);
    on('btn-games-refresh', refreshGamesList);
    on('btn-watch-replay', async () => {
      if (!S.live) return;
      const gid = S.live.gameId;
      document.getElementById('overlay-gameover').classList.add('hidden');
      if (STANDALONE) { _watchLocalReplay(); return; }
      // asegurar que quedó guardada (idempotente) y abrirla como replay
      try { await S.live.save(); } catch (e) { /* pudo autoguardarse ya */ }
      watchSavedGame(gid);
    });
    on('btn-close-gameover', () =>
      document.getElementById('overlay-gameover').classList.add('hidden'));
    on('btn-gameover-menu', () => {
      document.getElementById('overlay-gameover').classList.add('hidden');
      _openStartScreen();
    });
    on('card-panel', () => document.getElementById('card-panel').classList.add('hidden'));
    on('btn-log-toggle', () => document.getElementById('game-log').classList.toggle('collapsed'));
    on('btn-report', _openReport);
    on('btn-report-cancel', () => document.getElementById('report-modal').classList.add('hidden'));
    on('btn-report-send', _sendReport);
    document.getElementById('report-modal').addEventListener('click', (e) => {
      if (e.target.id === 'report-modal') e.target.classList.add('hidden');
    });
  }

  // `rules` se expone junto a `state` para poder inspeccionar/verificar el panel
  // desde la consola y desde las pruebas E2E. Sólo lectura de la UI.
  return { init, loadReplayObject, loadReplayText, connectLive, createGame, watchBotsGame, seek, refreshGamesList, state: S, rules: _rules };
})();

document.addEventListener('DOMContentLoaded', HALI.app.init);
