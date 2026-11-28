/* ============================================================================
 * HALI · hali-local.js — jugar sin servidor (build de itch.io)
 *
 * Mismo contrato que LiveClient (hali-data.js), pero en vez de hablar por HTTP
 * con sim/game_server.py le habla a engine-worker.js, donde el engine de
 * Python corre con Pyodide. El frontend sigue sin implementar reglas: pide
 * /legal y envía /act igual que con el servidor.
 *
 * Diferencia de transporte: el servidor mueve a los bots dentro de /act y los
 * transmite por WebSocket; aquí el cliente pide los pasos de bot de a uno
 * (/bot_step) con una pausa entre ellos, para que se vean a ritmo humano.
 * ==========================================================================*/
(() => {
  // HALI es un `const` global de hali-core.js: no existe como window.HALI.
  const H = HALI;
  const LOCAL_BASE = 'local:';
  const SAVE_KEY = 'carcosa_local_game_v1';
  const START_TIMEOUT_MS = 120000;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  class LocalEngine {
    constructor() {
      this.worker = null;
      this.seq = 0;
      this.pending = new Map();
      this.status = 'idle';       // idle | loading | ready | error
      this.stage = null;
      this.error = null;
      this.ready = null;
      this.listeners = new Set();
    }

    start() {
      if (this.ready) return this.ready;
      this.status = 'loading';
      this._notify();
      this.ready = new Promise((resolve, reject) => {
        // Tope de arranque: si el runtime se cuelga (CDN raro, navegador viejo)
        // se muestra un error en vez de "cargando…" para siempre. Holgado para
        // conexiones lentas: la primera carga baja ~6 MB.
        const watchdog = setTimeout(() => fail('El motor tardó demasiado en arrancar. ' +
          'Revisa tu conexión y recarga la página.'), START_TIMEOUT_MS);
        const fail = (msg) => {
          if (this.status === 'error') return;
          clearTimeout(watchdog);
          if (this.worker) { try { this.worker.terminate(); } catch (e) { /* noop */ } }
          this.status = 'error';
          this.error = msg;
          this._notify();
          for (const p of this.pending.values()) p.reject(new Error(msg));
          this.pending.clear();
          reject(new Error(msg));
        };
        let w;
        try {
          w = new Worker(new URL('engine-worker.js', document.baseURI), { type: 'module' });
        } catch (e) {
          fail('Este navegador no puede ejecutar el motor del juego (' + e.message + ').');
          return;
        }
        this.worker = w;
        w.onmessage = (ev) => {
          const m = ev.data || {};
          if (m.type === 'ready') { clearTimeout(watchdog); this.status = 'ready'; this._notify(); resolve(); return; }
          if (m.type === 'progress') { this.stage = m.stage; this._notify(); return; }
          if (m.type === 'fatal') { fail(m.message || 'El motor no arrancó.'); return; }
          const p = this.pending.get(m.id);
          if (!p) return;
          this.pending.delete(m.id);
          let out;
          try { out = JSON.parse(m.raw); } catch (e) { p.reject(e); return; }
          if (out.status >= 400) {
            const err = new Error((out.data && out.data.detail) || `error ${out.status}`);
            err.status = out.status;
            p.reject(err);
          } else {
            p.resolve(out.data);
          }
        };
        w.onerror = (e) => {
          e.preventDefault && e.preventDefault();
          fail('No se pudo iniciar el motor del juego' + (e.message ? ': ' + e.message : '.'));
        };
      });
      return this.ready;
    }

    async call(method, path, body) {
      await this.start();
      const id = ++this.seq;
      return new Promise((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        this.worker.postMessage({ id, method, path, body: body == null ? null : body });
      });
    }

    onChange(fn) {
      this.listeners.add(fn);
      fn(this);
      return () => this.listeners.delete(fn);
    }

    _notify() {
      for (const fn of this.listeners) {
        try { fn(this); } catch (e) { console.warn('[HALI local]', e); }
      }
    }
  }

  const engine = new LocalEngine();

  // ── Partida en curso guardada en el navegador (sobrevive a recargar) ──
  const saved = {
    read() {
      try {
        const raw = localStorage.getItem(SAVE_KEY);
        return raw ? JSON.parse(raw) : null;
      } catch (e) { return null; }
    },
    write(blob, meta) {
      try { localStorage.setItem(SAVE_KEY, JSON.stringify({ blob, meta, ts: Date.now() })); } catch (e) { /* sin espacio: se ignora */ }
    },
    clear() {
      try { localStorage.removeItem(SAVE_KEY); } catch (e) { /* noop */ }
    },
    /** ¿La partida guardada es esta? */
    owns(gameId) {
      const sv = this.read();
      return !!(sv && sv.blob && sv.blob.game_id === gameId);
    },
    /** Borra el guardado solo si es de esta partida. */
    clearIfOwned(gameId) {
      if (this.owns(gameId)) this.clear();
    },
  };


  class LocalClient extends H.data.LiveClient {
    constructor(_baseUrl, gameId, opts = {}) {
      super(LOCAL_BASE, gameId, opts);
      this.base = LOCAL_BASE;
      // Pausa entre pasos de bot (ritmo visible). Las pruebas la acortan.
      this.botDelay = opts.botDelay != null ? opts.botDelay : (window.HALI_BOT_DELAY != null ? window.HALI_BOT_DELAY : 420);
      this.onAfter = opts.onAfter || null;
      this.pendingBots = false;
      this.paused = false;
      this._pumping = false;
    }

    // ── estáticos: lobby ──
    static async startGame(_base, payload) { return engine.call('POST', '/start', payload); }
    static async listGames() { return []; }
    static async downloadReplayJsonl() { throw new Error('Sin servidor: abre un archivo de partida guardada.'); }
    static async importSession(blob) { return engine.call('POST', '/import', blob); }

    // ── sesión ──
    async fetchState() {
      const d = await engine.call('GET', `/state/${this.gameId}`);
      const frame = this._emit(d.state);
      this._after(d);
      return frame;
    }

    async advance(action = 'step') {
      const d = await engine.call('POST', '/advance', { game_id: this.gameId, action, client_id: this.clientId });
      this._emit(d.state);
      this._after(d);
      if (action === 'resume') this._pump();
      return d;
    }

    async claim(seats, mode = 'add', takeover = false) {
      return engine.call('POST', '/claim', { game_id: this.gameId, client_id: this.clientId, seats, mode, takeover });
    }

    async fetchLegal(actor) {
      return (await engine.call('GET', `/legal/${this.gameId}/${actor}`)).actions || [];
    }

    async act(actor, action) {
      const d = await engine.call('POST', '/act', {
        game_id: this.gameId, actor,
        action_type: action.type, action_data: action.data || {},
        client_id: this.clientId,
      });
      this._emit(d.state);
      this._after(d);
      this._pump();
      return d;
    }

    /** Historial completo como JSONL (para ver la repetición o descargarla). */
    async save() { return engine.call('POST', `/save/${this.gameId}`); }

    async exportSession() { return engine.call('GET', `/export/${this.gameId}`); }

    connect() { this._pump(); }

    _after(d) {
      // Una respuesta que llega después de cerrar (p. ej. se empezó otra
      // partida) no debe tocar la UI ni el guardado.
      if (this._closed) return;
      this.pendingBots = !!d.pending_bots;
      this.paused = !!(d.state && d.state.paused);
      if (this.onAfter) this.onAfter(d, this);
    }

    /** Mueve a los bots (y al Rey) de a un paso, a ritmo visible. */
    async _pump() {
      if (this._pumping || this._closed) return;
      this._pumping = true;
      try {
        while (!this._closed && this.pendingBots && !this.paused) {
          await sleep(this.botDelay);
          if (this._closed || this.paused) break;
          const d = await engine.call('POST', '/bot_step', { game_id: this.gameId });
          if (this._closed) break;
          this._emit(d.state);
          this._after(d);
        }
      } catch (e) {
        this.onError(e);
      } finally {
        this._pumping = false;
      }
    }

    close() {
      if (this._closed) return;
      this._closed = true;
      // Liberar la memoria de la partida en el motor, salvo que sea la que
      // está guardada para «Continuar»: así se retoma con su historial.
      if (!saved.owns(this.gameId)) {
        engine.call('POST', `/close/${this.gameId}`).catch(() => { /* ya no existe */ });
      }
    }
  }

  H.local = { engine, LocalClient, LOCAL_BASE, saved };
})();
