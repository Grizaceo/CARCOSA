/* ============================================================================
 * HALI · consulta contextual de reglas
 * ---------------------------------------------------------------------------
 * Contrato de datos: docs/RULES_LOOKUP.md → GET /rulebook (schema_version 1).
 *
 * LÍMITES QUE ESTE MÓDULO RESPETA (no son detalles, son el punto):
 *  · NO programa reglas. Todo texto de efecto viene del catálogo del servidor.
 *  · NO infiere disponibilidad: el único origen es GET /legal (action_types).
 *  · NO inventa efectos posibles, ni razones de bloqueo, ni hechos de partida.
 *  · NO filtra la identidad de una habitación especial que sigue boca abajo.
 *  · NO muta la partida: aquí no se envía ninguna acción.
 *
 * Arquitectura: helpers puros (testeables con node:test sin dependencias) +
 * un binding DOM mínimo (rulesUi) que el main engancha a frame y /legal.
 * Exporta CommonJS para node:test y global HALI para el navegador.
 * ==========================================================================*/
;(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  // hali-core.js declara `const HALI` en el ámbito global de un script clásico:
  // eso crea un binding léxico que SOMBRA la propiedad globalThis.HALI. Por eso
  // este módulo debe engancharse al objeto que hali-core ya publicó (y cargarse
  // después), en vez de crear una propiedad nueva en globalThis.
  if (root) {
    const ns = (typeof HALI !== 'undefined' && HALI) ? HALI : (root.HALI = root.HALI || {});
    ns.rules = api;
    ns.rulesUi = api.rulesUi;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // ── Utilidades de texto ──────────────────────────────────────────────────
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);

  /** Minusculas, sin acentos, sin espacios sobrantes: base de toda búsqueda. */
  function foldText(value) {
    return String(value == null ? '' : value)
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .trim()
      .toLowerCase();
  }

  /** Prefijos que el engine antepone a los ids de carta. */
  const ID_PREFIX = /^(EVENTS|EVENT|STATE|STATUS|OBJECT|MONSTER|OMEN):/;

  /** Id comparable: sin prefijo, sin acentos, sin guiones bajos ni mayúsculas. */
  function normalizeId(value) {
    return foldText(String(value == null ? '' : value).replace(ID_PREFIX, ''))
      .replace(/\s+/g, ' ').trim();
  }

  const KINDS = ['object', 'event', 'status', 'monster', 'omen', 'role', 'room'];
  const KIND_ES = {
    object: 'objeto', event: 'evento', status: 'estado', monster: 'monstruo',
    omen: 'presagio', role: 'rol', room: 'sala',
  };

  const asArray = (v) => (Array.isArray(v) ? v.slice() : []);

  // ── Búsqueda ─────────────────────────────────────────────────────────────
  /** ¿La entrada coincide con la búsqueda? Nombre, id o alias; sin acentos. */
  function matchesEntry(entry, query) {
    if (!entry) return false;
    const q = foldText(query);
    if (!q) return true;
    const haystack = [entry.name, entry.id]
      .concat(asArray(entry.aliases))
      .map((v) => (typeof v === 'string' && !/[: ]/.test(v) ? normalizeId(v) : foldText(v)))
      .concat(asArray(entry.aliases).map(normalizeId));
    return haystack.some((v) => v.includes(q));
  }

  /** Búsqueda + filtro de tipo. No muta la lista recibida. */
  function filterEntries(entries, opts) {
    const list = Array.isArray(entries) ? entries : [];
    const o = opts || {};
    const kind = o.kind ? String(o.kind) : '';
    return list.filter((e) => e && (!kind || e.kind === kind) && matchesEntry(e, o.query));
  }

  /** Tipos presentes en el catálogo, en el orden canónico del contrato. */
  function kindOptions(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const seen = new Set(list.map((e) => e && e.kind));
    return KINDS.filter((k) => seen.has(k));
  }

  // ── Referencias contextuales ─────────────────────────────────────────────
  const CARD_PREFIX = [
    ['OMEN:', 'omen'], ['OBJECT:', 'object'], ['STATE:', 'status'], ['STATUS:', 'status'],
    ['MONSTER:', 'monster'], ['EVENTS:', 'event'], ['EVENT:', 'event'],
  ];

  /** kind:id → {kind, id}. Sin prefijo, kind=null. */
  function parseRef(ref) {
    const raw = String(ref == null ? '' : ref);
    const i = raw.indexOf(':');
    if (i <= 0) return { kind: null, id: raw };
    return { kind: raw.slice(0, i), id: raw.slice(i + 1) };
  }

  /** Referencia de una carta del engine (con o sin prefijo del motor). */
  function refForCardId(cardId) {
    const raw = String(cardId == null ? '' : cardId);
    if (!raw) return null;
    for (const [prefix, kind] of CARD_PREFIX) {
      if (!raw.startsWith(prefix)) continue;
      const rest = raw.slice(prefix.length);
      // El motor emite los presagios como "OMEN:ARAÑA" (engine/setup.py:318)
      // pero el catálogo los llama OMEN_ARAÑA. Sin reponer el prefijo el ref
      // no existe y resolveRef cae al homónimo MONSTRUO.
      if (kind === 'omen') return 'omen:OMEN_' + rest;
      return kind + ':' + rest;
    }
    return 'card:' + raw;
  }

  function refForEntry(entry) {
    if (!entry || !entry.id) return null;
    return (KINDS.indexOf(entry.kind) >= 0 ? entry.kind : 'card') + ':' + entry.id;
  }

  const refForRole = (id) => (id ? 'role:' + id : null);
  const refForObject = (id) => (id ? 'object:' + String(id).replace(ID_PREFIX, '') : null);
  const refForStatus = (id) => (id ? 'status:' + String(id).replace(ID_PREFIX, '') : null);
  const refForMonster = (id) => (id ? 'monster:' + String(id).replace(ID_PREFIX, '') : null);
  const refForRoom = (id) => (id ? 'room:' + id : null);

  function refForCard(cardId, kind) {
    const k = String(kind || '').toLowerCase();
    if (k === 'state' || k === 'status') return refForStatus(cardId);
    if (k === 'event') return (cardId ? 'event:' + String(cardId).replace(ID_PREFIX, '') : null);
    if (k === 'monster') return refForMonster(cardId);
    if (k === 'omen') return (cardId ? 'omen:' + String(cardId).replace(ID_PREFIX, '') : null);
    if (k === 'object') return refForObject(cardId);
    if (k === 'role') return refForRole(cardId);
    if (k === 'room') return refForRoom(cardId);
    return refForCardId(cardId);
  }

  /** Referencia de sala especial: SOLO si la sala ya está develada. */
  function refForSpecialRoom(sp) {
    if (!Array.isArray(sp)) return null;
    if (sp[1] !== true) return null;
    return sp[0] ? 'room:' + sp[0] : null;
  }

  /** Parte legible de una referencia (para botones y aria-labels). */
  function refLabel(ref) {
    const raw = String(ref == null ? '' : ref);
    const i = raw.indexOf(':');
    return i > 0 ? String(raw.slice(i + 1)).replace(ID_PREFIX, '') : raw;
  }

  /**
   * Resuelve una referencia contra el catálogo. null = el catálogo no la
   * conoce (nunca se adivina ni se cae a una ficha parecida).
   */
  function resolveRef(ref, catalog) {
    const entries = (catalog && Array.isArray(catalog.entries)) ? catalog.entries : [];
    if (!ref || !entries.length) return null;
    const { kind, id } = parseRef(ref);
    if (kind && KINDS.indexOf(kind) >= 0) {
      const target = normalizeId(id);
      const exact = entries.find((e) => e.kind === kind && (
        normalizeId(e.id) === target ||
        asArray(e.aliases).some((a) => normalizeId(a) === target)
      ));
      if (exact) return exact;
      // Fallback laxo SOLO si el catálogo no tiene ninguna entrada de ese kind:
      // cubre el caso de que llame 'object' a algo que el engine llama 'event'.
      // Si el catálogo SÍ tiene entradas de ese kind y ninguna coincide, la
      // referencia es inválida: caer a un homónimo de otro kind (p. ej. el
      // monstruo ARAÑA para el presagio OMEN_ARAÑA) mostraría la ficha
      // equivocada como si fuera la regla pedida.
      if (!entries.some((e) => e.kind === kind)) {
        const loose = entries.find((e) => normalizeId(e.id) === target);
        if (loose) return loose;
      }
      return null;
    }
    const q = foldText(refLabel(ref));
    return entries.find((e) => matchesEntry(e, q)) || null;
  }

  // ── Disponibilidad: únicamente desde GET /legal ──────────────────────────
  /**
   * Intersecta entry.action_types con las acciones legales del actor.
   *  · available   → el servidor ofrece esa acción ahora mismo
   *  · no-offered  → hay /legal y no la ofrece (no se explica por qué)
   *  · unknown     → no hay /legal (espectador, turno ajeno, sin conexión)
   */
  function availability(entry, legalActions, entries) {
    const types = entry ? asArray(entry.action_types) : [];
    if (!Array.isArray(legalActions)) return { state: 'unknown', actions: [] };
    // Un tipo de acción no siempre identifica al objeto: USE_OBJECT lo emite
    // /legal una vez POR OBJETO (data.object_id) y USE_ATTACH_TALE una vez por
    // cuento (data.tale_id). Comparar solo el tipo haría creer al jugador que
    // puede usar la Brújula cuando lo que el servidor ofrece es un frasco.
    //
    // action_params declara el campo que discrimina y el valor esperado
    // ({"USE_OBJECT": {"field": "object_id", "value": "COMPASS"}}). Si un
    // tipo no lo declara, solo es atribuible si el catálogo entero confirma
    // que ningún otro objeto lo comparte con otra identidad.
    const all = Array.isArray(entries) ? entries : [];
    const spec = (type) => {
      const p = entry && entry.action_params && entry.action_params[type];
      return p && p.field ? p : null;
    };
    const sharedUndiscriminated = (type) =>
      all.some((o) => o && o !== entry && asArray(o.action_types).indexOf(type) >= 0 &&
        !(o.action_params && o.action_params[type]));
    const actions = legalActions.filter((a) => {
      if (!a || types.indexOf(a.type) < 0) return false;
      const s = spec(a.type);
      if (s) return !!a.data && a.data[s.field] === s.value;
      if (sharedUndiscriminated(a.type)) return false;
      // Tipo único en el catálogo: la acción es de esta regla.
      return !a.data || Object.keys(a.data).length === 0 || a.data.target != null;
    });
    const ambiguous = types.some((t) => !spec(t) && sharedUndiscriminated(t));
    if (actions.length) return { state: 'available', actions };
    if (ambiguous) return { state: 'unknown', actions: [] };
    return { state: 'no-offered', actions: [] };
  }

  function availabilityText(av) {
    const a = av || { state: 'unknown', actions: [] };
    if (a.state === 'available') {
      const names = a.actions.map((x) => x.type).join(', ');
      return 'Disponibilidad: el servidor ofrece ahora mismo ' + names + ' (GET /legal).';
    }
    if (a.state === 'no-offered') {
      return 'Disponibilidad: GET /legal no ofrece esta acción ahora mismo.';
    }
    return 'Disponibilidad no consta: sin GET /legal para este asiento.';
  }

  // ── Hechos observados del frame (nada más) ───────────────────────────────
  function roomLabel(rid) {
    return String(rid == null ? '' : rid).replace('_', '·');
  }

  /**
   * Extrae del frame normalizado lo OBSERVADO del asiento: cordura, llaves,
   * acciones, sala, inventario y estados. No implica nada sobre efectos.
   */
  function contextFromFrame(frame, pid, opts) {
    const p = frame && pid && frame.P ? frame.P[pid] : null;
    if (!p) return null;
    const o = opts || {};
    const charges = p.oc || {};
    const objects = asArray(p.objects).map((id) => ({
      id: String(id),
      charges: charges[id] == null ? null : charges[id],
      soulbound: asArray(p.sb).indexOf(id) >= 0,
    }));
    return {
      pid,
      role: p.role == null ? null : String(p.role),
      roleName: typeof o.roleNameOf === 'function' ? o.roleNameOf(p.role) : null,
      room: p.room || null,
      roomLabel: roomLabel(p.room),
      sanity: p.sanity == null ? null : p.sanity,
      sanityMax: p.sanityMax == null ? null : p.sanityMax,
      atMinus5: !!p.atMinus5,
      keys: p.keys == null ? null : p.keys,
      keyCap: p.kc == null ? null : p.kc,
      actionsLeft: p.ra == null ? null : p.ra,
      isActor: !!frame.actor && frame.actor === pid,
      round: frame.r == null ? null : frame.r,
      step: frame.s == null ? null : frame.s,
      shield: p.sh == null ? 0 : p.sh,
      statuses: asArray(p.statuses).map(String),
      objects,
    };
  }

  /**
   * Sala especial boca abajo: NO se entrega su identidad en ninguna forma,
   * ni como ref, ni como texto, ni como "pista". El llamador recibe `hidden`.
   */
  function roomContext(frame, rid) {
    const sp = frame && frame.SP && rid ? frame.SP[rid] : null;
    if (!Array.isArray(sp)) {
      return {
        rid: rid || null,
        label: roomLabel(rid),
        ref: null,
        specialId: null,
        hidden: true,
        destroyed: false,
        reason: 'Identidad oculta: sin habitación especial develada en esa sala (puede seguir boca abajo).',
      };
    }
    const revealed = sp[1] === true;
    const destroyed = sp[2] === true;
    if (!revealed) {
      return {
        rid,
        label: roomLabel(rid),
        ref: null,
        specialId: null,
        hidden: true,
        destroyed,
        reason: 'Identidad oculta: esa habitación especial sigue boca abajo. Nadie puede consultarla todavía.',
      };
    }
    return {
      rid,
      label: roomLabel(rid),
      ref: refForSpecialRoom(sp),
      specialId: null,          // develada: el ref ya lleva el id, no hace falta duplicarlo
      hidden: false,
      destroyed,
      reason: destroyed ? ' develada y destruida.' : ' develada.',
    };
  }

  // ── HTML: detalle contractual ────────────────────────────────────────────
  const STATUS_ES = {
    implemented: 'implementado en el motor',
    partial: 'parcial en el motor',
    reference_only: 'solo referencia (no implementado en el motor)',
  };
  const PH_ESTADO = {
    unverified: 'Pendiente de cotejo con el original físico.',
    partial: 'Parcial: transcripción a mano, cotejo con el original físico pendiente.',
    verified: 'Cotejado con el original físico.',
  };

  function section(field, title, body) {
    return `<section class="rule-sec" data-field="${field}"><h4 class="rule-sec-t">${esc(title)}</h4>${body}</section>`;
  }

  function list(items, cls) {
    const arr = asArray(items).filter((x) => x != null && String(x).trim() !== '');
    if (!arr.length) return '<p class="rule-muted">— sin elementos listados —</p>';
    return `<ul class="${cls}">` + arr.map((x) => `<li>${esc(x)}</li>`).join('') + '</ul>';
  }

  function physicalHtml(physical) {
    const ph = physical && typeof physical === 'object' ? physical : {};
    let html = `<p class="rule-ph-estado">${esc(PH_ESTADO[ph.status] || 'Estado del original físico no informado por el catálogo: pendiente de cotejo con el original físico.')}</p>`;
    if (ph.text != null && String(ph.text).trim() !== '') {
      html += `<blockquote class="rule-ph-text">${esc(ph.text)}</blockquote>`;
    }
    if (ph.note != null && String(ph.note).trim() !== '') {
      html += `<p class="rule-ph-note">${esc(ph.note)}</p>`;
    }
    return html;
  }

  function sourcesHtml(sources) {
    const arr = asArray(sources).filter((s) => s && (s.path || s.locator || s.label));
    if (!arr.length) return '<p class="rule-muted">— el catálogo no cita fuentes del motor —</p>';
    return '<ul class="rule-src-list">' + arr.map((s) => {
      const where = [s.path, s.locator ? '· ' + s.locator : ''].filter(Boolean).join(' ');
      const label = s.label ? ` <span class="rule-src-label">${esc(s.label)}</span>` : '';
      return `<li><code class="rule-src">${esc(where)}</code>${label}</li>`;
    }).join('') + '</ul>';
  }

  /** Ficha completa de una entrada del catálogo. Todo escapado. */
  function detailHtml(entry) {
    if (!entry) return '<p class="rule-muted">Ninguna regla seleccionada.</p>';
    const e = entry;
    const name = e.name || e.id;
    let html = `<header class="rule-head" data-field="header">
      <h3 class="rule-name">${esc(name)}</h3>
      <p class="rule-meta">
        <span class="rule-kind">${esc(KIND_ES[e.kind] || e.kind || 'sin tipo')}</span>
        <code class="rule-id">${esc(e.id)}</code>
      </p>
    </header>`;
    if (e.variant_note) {
      html += `<p class="rule-variant" data-field="variant_note">Variante comprobada: ${esc(e.variant_note)}</p>`;
    }
    html += section('effect', 'Efecto (motor digital)',
      `<p class="rule-text">${e.effect ? esc(e.effect) : '<span class="rule-muted">El catálogo no documenta el efecto.</span>'}</p>`);
    html += section('timing', 'Cuándo se aplica',
      `<p class="rule-text">${e.timing ? esc(e.timing) : '<span class="rule-muted">El catálogo no documenta el momento.</span>'}</p>`);
    html += section('conditions', 'Condiciones', list(e.conditions, 'rule-list'));
    html += section('exceptions', 'Excepciones y límites', list(e.exceptions, 'rule-list'));
    html += section('implementation_status', 'Estado en la implementación',
      `<p class="rule-status"><span class="rule-status-tag">${esc(STATUS_ES[e.implementation_status] || 'estado no informado')}</span></p>`);
    html += section('sources', 'Fuentes en el motor', sourcesHtml(e.sources));
    html += section('physical', 'Original físico (a cotejar)', physicalHtml(e.physical));
    return html;
  }

  // ── HTML: lista de resultados ────────────────────────────────────────────
  function resultListHtml(entries, selectedId) {
    const list = Array.isArray(entries) ? entries : [];
    if (!list.length) {
      return '<p class="rule-muted">Sin reglas que coincidan con la búsqueda o el filtro.</p>';
    }
    return list.map((e) => {
      const sel = !!selectedId && e.id === selectedId;
      return `<button type="button" class="rule-chip" data-rule-id="${esc(e.id)}" data-rule-ref="${esc(refForEntry(e))}" aria-selected="${sel ? 'true' : 'false'}" aria-label="Consultar la regla ${esc(e.name || e.id)}">` +
        `<span class="rule-chip-kind">${esc(KIND_ES[e.kind] || e.kind || '—')}</span>` +
        `<span class="rule-chip-name">${esc(e.name || e.id)}</span>` +
        `<span class="rule-chip-id">${esc(e.id)}</span></button>`;
    }).join('');
  }

  // ── HTML: contexto de partida ────────────────────────────────────────────
  const fact = (k, v) => `<div class="rule-fact"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`;

  /** Hechos observados + disponibilidad. Nunca promete efectos. */
  function contextHtml(ctx, avail, mode) {
    const replay = mode === 'replay';
    let html = '';
    if (replay) {
      html += '<p class="rule-note" data-field="replay-note">Repetición: el catálogo describe la versión ' +
        'actual del juego; una partida grabada con otra versión puede diferir.</p>';
    }
    if (!ctx) {
      html += '<p class="rule-muted" data-field="facts">Sin asiento observado en este paso: no hay hechos que mostrar.</p>';
      return html;
    }
    html += '<dl class="rule-facts" data-field="facts">';
    html += fact('Asiento', ctx.pid);
    if (ctx.roleName || ctx.role) html += fact('Rol', ctx.roleName || ctx.role);
    html += fact('Sala', ctx.roomLabel || '—');
    html += fact('Cordura', `${ctx.sanity == null ? '—' : ctx.sanity} / ${ctx.sanityMax == null ? '—' : ctx.sanityMax}`);
    html += fact('Llaves', `${ctx.keys == null ? '—' : ctx.keys} / ${ctx.keyCap == null ? '—' : ctx.keyCap}`);
    html += fact('Acciones restantes',
      ctx.actionsLeft == null ? 'no consta en este frame' : String(ctx.actionsLeft));
    html += fact('Objetos', ctx.objects.length
      ? ctx.objects.map((o) => o.id + (o.charges == null ? '' : ` ×${o.charges}`)).join(', ')
      : 'ninguno');
    html += fact('Estados', ctx.statuses.length ? ctx.statuses.join(', ') : 'ninguno');
    html += '</dl>';
    html += `<p class="rule-avail" data-field="availability">${esc(availabilityText(avail))}</p>`;
    if (avail && avail.state === 'available' && avail.actions.length) {
      html += '<ul class="rule-avail-list">' + avail.actions.map((a) =>
        `<li><code>${esc(a.type)}</code></li>`).join('') + '</ul>';
    }
    return html;
  }

  // ── HTML: línea de estado ────────────────────────────────────────────────
  const NO_FICHA = 'No se muestra ninguna ficha anterior como si correspondiera.';

  function statusHtml(state) {
    const st = state || {};
    const err = st.error;
    if (err) {
      switch (err.kind) {
        case 'unknown-entity':
          return `<span class="rule-err" data-state="unknown-entity">«${esc(err.label || refLabel(err.ref))}» no está en el catálogo de reglas de este servidor. ${NO_FICHA}</span>`;
        case 'hidden-entity':
          return `<span class="rule-err" data-state="hidden-entity">${esc(err.reason || err.message || 'Identidad oculta.')} ${NO_FICHA}</span>`;
        case 'no-server':
          return `<span class="rule-err" data-state="no-server">No hay servidor seleccionado, así que no se pide el catálogo. ${NO_FICHA}</span>`;
        case 'schema':
          return `<span class="rule-err" data-state="schema">El catálogo del servidor no cumple el contrato de reglas (schema distinto al esperado). ${NO_FICHA}</span>`;
        default:
          return `<span class="rule-err" data-state="network">No se pudo leer el catálogo de reglas (${esc(err.message || 'fallo de red')}). ${NO_FICHA}</span>`;
      }
    }
    if (st.status === 'loading') {
      return '<span class="rule-muted" data-state="loading">Cargando el catálogo de reglas…</span>';
    }
    if (st.status === 'idle') {
      return '<span class="rule-muted" data-state="idle">Pulsa «Consultar reglas» o una etiqueta de la partida para buscar una regla sin salir de la mesa.</span>';
    }
    const n = asArray(st.entries).length;
    if (!n) {
      return '<span class="rule-muted" data-state="empty">El catálogo de este servidor no trae reglas todavía.</span>';
    }
    // Solo se nombra el servidor cuando hay uno de verdad (http/https).
    const server = st.base && /^https?:/i.test(st.base) && !window.HALI_STANDALONE && !window.HALI_EMBEDDED_RULEBOOK;
    return `<span class="rule-ok" data-state="ready">${n} reglas en el catálogo${server ? ' del servidor (' + esc(st.base) + ')' : ''}.</span>`;
  }

  // ── HTML: descripción de la carta revelada ───────────────────────────────
  /**
   * La descripción heredada de hali-cards.js está desactualizada: NO se
   * muestra como si fuera la regla correcta. Se delega en el catálogo y, si no
   * hay regla, se dice que no la hay (sin inventar ni reciclar el texto viejo).
   */
  function cardDescHtml(opts) {
    const o = opts || {};
    const ref = refForCardId(o.card);
    const link = `<button type="button" class="rule-link" data-rule-ref="${esc(ref)}">Consultar la regla verificada</button>`;
    if (o.rule) {
      const parts = [`<p class="rule-text">${esc(o.rule.effect || '')}</p>`];
      if (o.rule.timing) parts.push(`<p class="rule-timing">${esc(o.rule.timing)}</p>`);
      parts.push('<p class="rule-src-note">Texto del catálogo de reglas.</p>');
      return parts.join('') + link;
    }
    if (o.loading) {
      return '<p class="rule-muted">Cargando la regla verificada del catálogo… no se muestra texto sin comprobar.</p>' + link;
    }
    return '<p class="rule-muted">Sin regla en el catálogo del servidor para este elemento: no se afirma ningún efecto.</p>' + link;
  }

  // ── Foco ─────────────────────────────────────────────────────────────────
  /**
   * Clave estable para devolver el foco tras un redibujado del HUD. Si el chip
   * que tenía el foco ya no es el seleccionado, se cae al seleccionado.
   */
  function focusKey(target, selectedRef) {
    if (!target || !target.type) return null;
    if (target.type === 'rules') {
      return target.ref ? 'rules:' + target.ref : (selectedRef || null);
    }
    if (target.type === 'floor') return 'floor:' + target.value;
    return String(target.type);
  }

  // ── Normalización de entradas del servidor ───────────────────────────────
  /**
   * action_params: {TIPO: {field, value}}. Se descartan las formas que no
   * siguen ese esquema en vez de aceptarlas a medias: una declaración rota
   * haría que availability() afirmara disponibilidad sin poder comprobarla.
   */
  function sanitizeActionParams(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out = {};
    for (const type of Object.keys(raw)) {
      const spec = raw[type];
      if (!spec || typeof spec !== 'object') continue;
      const field = spec.field == null ? '' : String(spec.field);
      const value = spec.value == null ? null : String(spec.value);
      if (!field || value == null) continue;
      out[type] = { field, value };
    }
    return Object.keys(out).length ? out : null;
  }

  function sanitizeEntry(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    return {
      id: String(r.id == null ? '' : r.id),
      name: r.name == null ? '' : String(r.name),
      kind: r.kind == null ? '' : String(r.kind),
      aliases: asArray(r.aliases),
      effect: r.effect == null ? '' : String(r.effect),
      timing: r.timing == null ? '' : String(r.timing),
      conditions: asArray(r.conditions),
      exceptions: asArray(r.exceptions),
      implementation_status: r.implementation_status == null ? '' : String(r.implementation_status),
      action_types: asArray(r.action_types),
      // action_params discrimina USE_OBJECT/USE_ATTACH_TALE por objeto. Si se
      // pierde aquí, availability() degrada todo a 'unknown' y el panel jamás
      // puede afirmar que el servidor ofrece la acción.
      action_params: sanitizeActionParams(r.action_params),
      sources: asArray(r.sources).filter((s) => s && typeof s === 'object'),
      physical: (r.physical && typeof r.physical === 'object') ? r.physical : {},
      variant_note: r.variant_note == null ? null : String(r.variant_note),
    };
  }

  function isValidCatalog(catalog) {
    return !!catalog && typeof catalog === 'object'
      && Array.isArray(catalog.entries)
      && catalog.schema_version === 1;
  }

  // ── Store: catálogo por servidor, carreras y estado de panel ─────────────
  const normalizeBase = (base) => String(base == null ? '' : base).trim().replace(/\/+$/, '');

  function createStore(opts) {
    const fetchRulebook = (opts && opts.fetchRulebook) || null;
    let seq = 0;
    const cache = Object.create(null);      // base → catálogo (nunca entre servidores)
    const inflight = Object.create(null);  // base → promesa en vuelo
    const subs = [];

    const S = {
      status: 'idle',      // idle | loading | ready | error
      base: '',
      entries: [],
      sourceNote: '',
      error: null,
      open: false,
      selectedId: null,
      pendingRef: null,
      query: '',
      kind: '',
      mode: 'live',        // live | replay
      frame: null,
      contextPid: null,
      selectionPid: null, // dueño del chip consultado; null sigue al actor
      legal: null,
    };

    const notify = () => { const snap = state(); for (const fn of subs) { try { fn(snap); } catch (e) { /* un suscriptor no rompe el panel */ } } };
    const patch = (p) => { Object.assign(S, p); notify(); };
    const state = () => Object.assign({}, S, { entries: S.entries.slice() });

    function applyCatalog(base, catalog) {
      const entries = catalog.entries.map(sanitizeEntry);
      const keep = S.selectedId && entries.some((e) => e.id === S.selectedId) ? S.selectedId : null;
      Object.assign(S, {
        status: 'ready', base, entries, error: null,
        sourceNote: catalog.source_note || '',
        selectedId: keep,
      });
      if (S.pendingRef) select(S.pendingRef);
      notify();
    }

    function fail(base, error) {
      delete cache[base];   // tras un fallo no se recicla un catálogo viejo
      Object.assign(S, {
        status: 'error', base, entries: [], selectedId: null,
        error: { kind: (error && error.kind) || 'network', message: String((error && error.message) || error || 'fallo de red') },
      });
      notify();
    }

    async function ensure(baseRaw, options) {
      const base = normalizeBase(baseRaw);
      const force = !!(options && options.force);
      if (!base) {
        fail('', { kind: 'no-server', message: 'sin servidor seleccionado' });
        return state();
      }
      if (!force && cache[base]) { applyCatalog(base, cache[base]); return state(); }
      if (!force && inflight[base]) return inflight[base];

      const token = ++seq;
      patch({ status: 'loading', base, error: null });
      // Se invoca el cliente SINCRÓNICAMENTE: la petición queda registrada en
      // el mismo tick en que se pide (dedup y pruebas de carrera lo necesitan).
      let pending;
      try {
        if (!fetchRulebook) throw Object.assign(new Error('sin cliente de catálogo'), { kind: 'network' });
        pending = Promise.resolve(fetchRulebook(base));
      } catch (e) {
        pending = Promise.reject(e);
      }
      const promise = (async () => {
        try {
          const catalog = await pending;
          if (token !== seq) return state();            // respuesta tardía de otro server: fuera
          if (!isValidCatalog(catalog)) {
            throw Object.assign(
              new Error('schema_version ' + (catalog && catalog.schema_version) + ' (se esperaba 1)'),
              { kind: 'schema' });
          }
          cache[base] = catalog;
          applyCatalog(base, catalog);
        } catch (e) {
          if (token !== seq) return state();            // error tardío: también fuera
          fail(base, e);
        } finally {
          delete inflight[base];
        }
        return state();
      })();
      inflight[base] = promise;
      return promise;
    }

    function select(ref) {
      const entry = resolveRef(ref, S);
      if (entry) {
        Object.assign(S, { selectedId: entry.id, pendingRef: null, error: null });
        notify();
        return entry;
      }
      Object.assign(S, {
        selectedId: null,
        error: { kind: 'unknown-entity', ref: ref == null ? null : String(ref), label: refLabel(ref) },
      });
      notify();
      return null;
    }

    function openRef(ref, opts) {
      const o = opts || {};
      Object.assign(S, { open: true, selectionPid: o.contextPid || null, pendingRef: null });
      if (o.hidden) {
        Object.assign(S, {
          selectedId: null,
          error: { kind: 'hidden-entity', reason: o.reason || 'Identidad oculta.' },
        });
        notify();
        return null;
      }
      if (ref == null || ref === '') {
        Object.assign(S, { selectedId: null, error: { kind: 'unknown-entity', ref: null, label: '(sin referencia)' } });
        notify();
        return null;
      }
      if (S.status !== 'ready' || !S.entries.length) {
        Object.assign(S, { selectedId: null, pendingRef: String(ref), error: null });
        notify();
        return null;
      }
      return select(ref);
    }

    function resolvePending() {
      if (!S.pendingRef) return null;
      const ref = S.pendingRef;
      Object.assign(S, { pendingRef: null });
      return select(ref);
    }

    return {
      state,
      ensure,
      select,
      resolvePending,
      openRef,
      subscribe(fn) { subs.push(fn); return () => { const i = subs.indexOf(fn); if (i >= 0) subs.splice(i, 1); }; },
      open(v) { patch({ open: v === undefined ? true : !!v }); },
      close() { patch({ open: false }); },
      setQuery(q) { patch({ query: String(q == null ? '' : q) }); },
      setKind(k) { patch({ kind: String(k == null ? '' : k) }); },
      // El frame NUNCA cierra el panel ni cambia la regla seleccionada.
      setFrame(frame) { S.frame = frame || null; notify(); },
      setContextPid(pid) { S.contextPid = pid || null; notify(); },
      setLegal(actions, pid) {
        S.legal = Array.isArray(actions) ? actions.slice() : null;
        S.legalPid = Array.isArray(actions) ? (pid || null) : null;
        notify();
      },
      legalPid() { return S.legalPid || null; },
      setMode(mode) { patch({ mode: mode === 'replay' ? 'replay' : 'live' }); },
      results() { return filterEntries(S.entries, { query: S.query, kind: S.kind }); },
      context() {
        const pid = S.selectionPid || S.contextPid;
        return pid ? contextFromFrame(S.frame, pid) : null;
      },
      detail() {
        if (S.status !== 'ready' || !S.selectedId) return null;
        const entry = S.entries.find((e) => e.id === S.selectedId);
        if (!entry) return null;
        return {
          entry,
          context: this.context(),
          // /legal pertenece exclusivamente al asiento del contexto activo.
          // El /legal solo vale para el asiento dueño Y para el asiento que se
          // está inspeccionando. Si no, availability() no afirma nada.
          availability: availability(entry,
            (!S.selectionPid || S.selectionPid === S.contextPid) &&
            (!S.legalPid || S.legalPid === (S.selectionPid || S.contextPid))
              ? S.legal : null,
            S.entries),
        };
      },
      detailHtml() { const d = this.detail(); return detailHtml(d && d.entry); },
    };
  }

  // ── Binding DOM (opcional): sólo presentación y cables ───────────────────
  function rulesUi(config) {
    const cfg = config || {};
    const doc = cfg.doc || (typeof document !== 'undefined' ? document : null);
    const win = cfg.win || (typeof window !== 'undefined' ? window : null);
    if (!doc) return null;

    const el = {
      panel: doc.getElementById('rules-panel'),
      title: doc.getElementById('rules-title'),
      open: doc.getElementById('btn-rules'),
      close: doc.getElementById('rules-close'),
      search: doc.getElementById('rules-search'),
      kind: doc.getElementById('rules-kind'),
      status: doc.getElementById('rules-status'),
      results: doc.getElementById('rules-results'),
      detail: doc.getElementById('rules-detail'),
      context: doc.getElementById('rules-context'),
      room: doc.getElementById('btn-rules-room'),
      card: doc.getElementById('btn-rules-card'),
    };
    const has = (node) => !!(node && node.classList);

    const store = createStore({
      fetchRulebook: cfg.fetchRulebook || (async (base) => {
        // Build de un archivo: catálogo embebido.
        if (window.HALI_EMBEDDED_RULEBOOK) return window.HALI_EMBEDDED_RULEBOOK;
        // Build sin servidor (itch.io): catálogo estático generado por
        // tools/build_itch_package.py desde sim/rulebook.py (misma fuente).
        if (window.HALI_STANDALONE) {
          const st = await fetch('rulebook.json', { headers: { Accept: 'application/json' } });
          if (!st.ok) throw Object.assign(new Error(`rulebook.json → ${st.status}`), { kind: 'network' });
          return st.json();
        }
        const res = await fetch(base + '/rulebook', { headers: { Accept: 'application/json' } });
        if (!res.ok) throw Object.assign(new Error(`GET /rulebook → ${res.status}`), { kind: 'network' });
        return res.json();
      }),
    });

    // ── Render ──
    // Nota de seguridad (innerHTML): todo lo que interpolamos pasa por esc() y
    // por sanitizeEntry() al entrar del servidor; no se acepta HTML del catálogo.
    let lastResultsKey = null;
    let lastStatusKey = null;

    function renderKindOptions() {
      if (!has(el.kind)) return;
      const opts = ['<option value="">Todos los tipos</option>'].concat(
        kindOptions(store.state().entries).map((k) => `<option value="${esc(k)}">${esc(KIND_ES[k] || k)}</option>`));
      const html = opts.join('');
      if (el.kind.innerHTML !== html) el.kind.innerHTML = html;
      el.kind.value = store.state().kind;
    }

    function render() {
      const st = store.state();
      if (has(el.panel)) el.panel.classList.toggle('hidden', !st.open);
      if (has(el.open)) el.open.setAttribute('aria-expanded', st.open ? 'true' : 'false');
      renderKindOptions();

      const resultsKey = st.status + '|' + st.query + '|' + st.kind + '|' + st.selectedId + '|' + st.entries.length;
      if (has(el.results) && resultsKey !== lastResultsKey) {
        lastResultsKey = resultsKey;
        const scroll = el.results.scrollTop;
        el.results.innerHTML = resultListHtml(store.results(), st.selectedId);
        el.results.scrollTop = scroll;
      }

      const statusKey = st.status + '|' + (st.error ? st.error.kind + '|' + (st.error.message || st.error.reason || '') : '') + '|' + st.entries.length + '|' + st.base;
      if (has(el.status) && statusKey !== lastStatusKey) {
        lastStatusKey = statusKey;
        el.status.innerHTML = statusHtml(st);
      }

      const d = store.detail();
      if (has(el.detail)) el.detail.innerHTML = detailHtml(d && d.entry);
      if (has(el.context)) el.context.innerHTML = contextHtml(d && d.context, d && d.availability, st.mode);
      restoreFocus(st);
    }

    // El HUD se reconstruye en cada frame y la lista de resultados también:
    // al perder el nodo, el foco se cae a <body>. Guardamos la última etiqueta
    // enfocada ANTES de que se destruya y la devolvemos después.
    function restoreFocus(st) {
      if (!lastFocusRef) return;
      // No se roba el foco si el usuario está escribiendo o tiene el foco vivo.
      const active = doc.activeElement;
      if (active && active !== doc.body && !isInside(active, el.results)) return;
      if (active && isInside(active, el.results) && active.dataset && active.dataset.ruleRef) return;
      const scope = has(el.results) ? el.results : null;
      const scopeHud = doc.getElementById('hud-players');
      const selected = store.detail() ? store.detail().entry : null;
      // La clave estable decide a qué chip se devuelve el foco: el que tenía
      // (si sigue existiendo) o, si no, el seleccionado.
      const key = focusKey({ type: 'rules', ref: lastFocusRef }, selected ? refForEntry(selected) : null);
      const wanted = key ? key.slice('rules:'.length) : null;
      const targets = [scope, scopeHud].filter(Boolean);
      for (const root of targets) {
        for (const chip of root.querySelectorAll('[data-rule-ref]')) {
          if (chip.dataset.ruleRef === wanted) {
            chip.focus({ preventScroll: true });
            return;
          }
        }
      }
      // Si el chip seguido ya no existe, cae al seleccionado si lo hay.
      const sel = st.selectedId;
      if (sel && scope) {
        for (const chip of scope.querySelectorAll('[data-rule-ref]')) {
          if (chip.dataset.ruleId === sel) { chip.focus({ preventScroll: true }); return; }
        }
      }
    }

    const isInside = (node, root) => !!(node && root && root.contains && root.contains(node));

    // Última etiqueta de regla enfocada (no la última clicada): se registra al
    // enfocar, para poder devolver el foco aunque el HUD se rehaga.
    let lastFocusRef = null;
    doc.addEventListener('focusin', (e) => {
      const node = e.target;
      if (node && node.dataset && node.dataset.ruleRef) lastFocusRef = node.dataset.ruleRef;
    });

    store.subscribe(render);

    // ── Botones del panel ──
    if (has(el.open)) el.open.onclick = () => {
      const st = store.state();
      if (st.open) { store.close(); return; }
      store.open(true);
      cfg.onOpen && cfg.onOpen();
    };
    if (has(el.close)) el.close.onclick = () => store.close();
    if (has(el.search)) el.search.oninput = (e) => store.setQuery(e.target.value);
    if (has(el.kind)) el.kind.onchange = (e) => store.setKind(e.target.value);
    if (has(el.results)) {
      el.results.onclick = (e) => {
        const chip = e.target.closest && e.target.closest('.rule-chip');
        if (!chip) return;
        store.openRef(chip.dataset.ruleRef);
      };
      el.results.onkeydown = (e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        const chips = Array.from(el.results.querySelectorAll('.rule-chip'));
        if (!chips.length) return;
        e.preventDefault();
        const i = chips.indexOf(doc.activeElement);
        const next = e.key === 'ArrowDown'
          ? chips[Math.min(chips.length - 1, i + 1)]
          : chips[Math.max(0, i - 1)];
        next.focus();
      };
    }

    // Cierre con Escape (también con el foco dentro del buscador).
    if (win) {
      win.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || !store.state().open) return;
        store.close();
        if (has(el.open)) el.open.focus();
      });
    }

    // ── Enlaces contextuales del resto de la interfaz ──
    function refFromEvent(e) {
      const node = e.target.closest && e.target.closest('[data-rule-ref]');
      return node ? { ref: node.dataset.ruleRef, node } : null;
    }
    if (doc.body) {
      doc.body.addEventListener('click', (e) => {
        const hit = refFromEvent(e);
        if (!hit) return;
        if (el.results && el.results.contains(hit.node)) return;  // ya lo gestiona la lista
        if (has(el.panel) && el.panel.contains(hit.node)) return;
        e.preventDefault();
        e.stopPropagation();
        const owner = hit.node.closest('[data-rule-pid]');
        store.openRef(hit.ref, { contextPid: owner ? owner.dataset.rulePid : null });
      });
    }

    return {
      store,
      render,
      /** Un salto de partida: contexto al día, panel y selección intactos. */
      onFrame(frame, info) {
        const i = info || {};
        store.setFrame(frame);
        if (i.mode) store.setMode(i.mode);
        if ('contextPid' in i) store.setContextPid(i.contextPid);
        if ('legal' in i) store.setLegal(i.legal, i.legalPid || i.contextPid || null);
        const base = i.base || (store.state().base || '');
        if (base && base !== store.state().base) store.ensure(base);
        render();
      },
      /** Acciones legales del actor: única fuente de disponibilidad. */
      onLegal(actions, pid) { store.setLegal(actions, pid || store.state().contextPid); render(); },
      openRef(ref, opts) { store.openRef(ref, opts); render(); return store.state(); },
      /** Sala del tablero: si sigue boca abajo, mensaje de identidad oculta. */
      openRoom(rid, frame) {
        const rc = roomContext(frame || store.state().frame, rid);
        return this.openRef(rc.ref, { hidden: rc.hidden, reason: rc.reason });
      },
      close() { store.close(); render(); },
      /** Carta revelada: descripción tomada del catálogo, nunca del texto viejo. */
      cardDescHtml(card, legacy) {
        const ref = refForCardId(card);
        const st = store.state();
        const rule = st.status === 'ready' ? resolveRef(ref, st) : null;
        const base = st.base || (cfg.getBase && cfg.getBase()) || '';
        if (rule || st.status === 'error') {
          return cardDescHtml({ card, legacy, rule, loading: false });
        }
        if (base) store.ensure(base);          // carga perezosa; no inventa mientras tanto
        return cardDescHtml({ card, legacy, rule: null, loading: true });
      },
      selectedRef() {
        const d = store.detail();
        return d && d.entry ? refForEntry(d.entry) : null;
      },
    };
  }

  return {
    // puros (testeables)
    foldText, normalizeId, matchesEntry, filterEntries, kindOptions,
    parseRef, refForCardId, refForEntry, refForCard, refForRole, refForObject,
    refForStatus, refForMonster, refForRoom, refForSpecialRoom, refLabel, resolveRef,
    availability, availabilityText, contextFromFrame, roomLabel, roomContext,
    detailHtml, resultListHtml, contextHtml, statusHtml, cardDescHtml, focusKey,
    sanitizeEntry, isValidCatalog, createStore, esc,
    KINDS, KIND_ES,
    // DOM
    rulesUi,
  };
});