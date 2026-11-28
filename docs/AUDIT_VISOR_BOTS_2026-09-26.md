# CARCOSA — Auditoría: ¿Puedo ver a los bots jugar y analizar la partida?

**Fecha:** 2026-09-26 · **Commit:** `8396a51c` · **Rama:** `main` (working tree limpio)
**Pregunta:** ¿Todo lo necesario para que el creador del juego observe bots jugando
de forma interactiva, lea cartas, vea salud/llaves, y decida qué cambiar en las reglas?

**Respuesta corta: SÍ, en un 80%.** El visor es sólido y usable hoy. Pero hay
**3 asimetrías live-vs-replay que mienten al espectador**, y **falta la capa que
realmente desbloquea la iteración de reglas**: comparar variantes de reglas lado a
lado. No hace falta seguir parcheando el visor; falta construir el andamiaje de
experimentos.

---

## 1. Veredicto por capacidad

| # | Capacidad | Veredicto | Evidencia |
|---|---|---|---|
| 1 | Ver una partida de bots en vivo | **FUNCIONA** | `sim/game_server.py:1020-1088` (loop auto-advance), `web/hali/js/hali-main.js:247` (`watchBotsGame`) |
| 2 | Leer las cartas reveladas (nombre + efecto) | **FUNCIONA** | Catálogo `web/hali/js/hali-cards.js` (44 entradas), panel `#card-panel` `index.html:88-98`, render `hali-main.js:884` |
| 3 | Ver cordura / sanity por jugador | **FUNCIONA** | `_state_summary` `game_server.py:477-478`, HUD `hali-main.js:747` (`🕯 ${p.sanity}/${sMax}`) |
| 4 | Ver número de llaves (+capacidad) | **FUNCIONA** | `game_server.py:479-480`, HUD `hali-main.js:720-722` (llaves ocupadas + huecos) |
| 5 | Paso a paso / auto / pausa / **undo** | **FUNCIONA** | `POST /advance` `game_server.py:1248-1334`; snapshots en `_single_step` `:657-661`; botones `index.html:104-109` |
| 6 | Cronaca legible de la partida | **FUNCIONA** | `hali-events.js:88-190` (diff de estados), `hali-main.js:453` |
| 7 | Reproducir una partida guardada | **FUNCIONA** | `distill_replay.py` (282 LOC) + destilador JS `hali-data.js:92`; timeline `index.html:161-171` |
| 8 | Guardar la partida para re-ver | **FUNCIONA** | `POST /save` `game_server.py:1337`, `_persist_game` `:868` |
| 9 | **Estadísticas agregadas post-partida** | **PARCIAL** | 5 scripts sueltos (`analyze_run.py` 59 LOC, `analyze_gameplay.py` 124 LOC), sin dashboard. Salen números, no respuestas |
| 10 | **Ver la tensión real (T) del engine** | **PARCIAL** ⚠️ | `adaptLiveState` `hali-data.js:162-165` **inventa** T con una fórmula monótona. `/state` no expone T. Ver §2.1 |
| 11 | **Saber qué cartas quedan en cada mazo** | **PARCIAL** ⚠️ | Solo el *conteo* (`D[rid]`, `hali-data.js:157`). La lista llega en el JSON pero el visor la ignora |
| 12 | **Ver si un monstruo está aturdido (live)** | **FALTA** ⚠️ | `hali-data.js:178` hardcodea `0` en vivo; el replay sí lo lee (`:84`). Ver §2.2 |
| 13 | **Saber por qué eligió el bot lo que eligió** | **FALTA** | Solo hay *conteo* de uso de acciones (`hali-main.js:495`). No hay logits ni Q-values por paso |
| 14 | **Comparar dos reglas variante lado a lado** | **FALTA** ⚠️ | No existe. Es el bloqueo real para iterar diseño. Ver §4 |
| 15 | Reportes de errores desde el visor | **FUNCIONA** | `POST /report` `game_server.py:1392`, `GET /reports` `:1472` |

---

## 2. Las 3 trampas del espectador (bugs reales, no features faltantes)

Estas son las que más importan, porque hacen que el espectador **vea cosas que no
son verdad** y tome decisiones de diseño sobre datos falsos.

### 2.1 La tensión que ves en vivo es inventada — CRÍTICO

El engine calcula `T` con `tension_T()` (`engine/tension.py:122`, 8 features con
pesos `BIAS/W_SANITY/W_ROUND/...` de `engine/config.py:68-76`). Es **la métrica
central de balance del juego** — el Rey optimiza `king_utility` contra la banda
`[0.75, 0.85]` (`config.py:8-9`).

Pero `_state_summary` **no incluye `T` en absoluto** (revisé los 40+ campos,
`game_server.py:498-569`). Así que el frontend lo fabrica:

```js
// web/hali/js/hali-data.js:162-165
// La API live no expone la tensión del engine: aproximación monótona
const T = Math.max(0, Math.min(1, 0.08 * (state.round || 1) + 0.07 * Math.max(0, -minS)));
```

**Consecuencia:** el medidor "Señal Amarilla" en vivo **sube con la ronda, siempre**.
No baja cuando la cordura se estabiliza, no sube cuando hay 3 monstruos, no responde
a la presencia del Rey. Si el creador ajusta reglas mirando ese medidor, está
optimizando contra una recta.

En **replay** sí es real (`T_pre` viene en el `.jsonl`, `hali-data.js:79`).
⇒ **Estás ajustando reglas contra un número falso cada vez que observas en vivo.**

### 2.2 Los monstruos aturdidos no se ven en vivo

```js
// replay  hali-data.js:84   → lee el dato real
M: (fs.monsters || []).map((m) => [m.monster_id, m.room, m.stunned_remaining_rounds | 0]),
// live   hali-data.js:178  → SIEMPRE 0
M: (state.monsters || []).map((m) => [m.monster_id || m.id, m.room, 0]),
```

`stunned_remaining_rounds` no está en `_state_summary` (`game_server.py:505-516`).
El renderer sí lo usa para pintar el monstruo aturdido (`hali-main.js:667` →
`art.drawMonster(..., it.stun > 0, ...)`), pero en vivo siempre recibe `0`.

**Consecuencia:** en vivo, un monstruo que el equipo acaba de aturdir (mecánica
central: `ESCAPE_TRAPPED` → `monster.stunned_remaining_rounds = 1`,
`engine/systems/player.py:125-130`) **sigue pintándose activo**. El espectador ve
un monstruo que el motor tiene congelado. Al diseñar reglas de aturdimiento, el
espectador miente.

### 2.3 El mazo que se ve en vivo no es el mazo que reveló la carta

El engine usa **rotación de cajas "sushi"**: las cartas viven en `state.boxes[box_id].deck`,
mientras `state.rooms[rid].deck` es una referencia que se re-sincroniza
(`engine/boxes.py:29-39`, `sync_room_decks_from_boxes`). Durante la fase del Rey
las cajas rotan y la relación `box↔room` cambia.

- **Replay**: `hali-events.js:36-41` indexa por **box** (identidad estable) → las
  revelaciones se atribuyen bien. Hay un test que lo cubre:
  `tests/test_sushi_reveal_uses_box_deck.py`.
- **Live**: `/state` **no expone `boxes` ni `box_at_room`** (no aparecen en
  `_state_summary`). `hali-events.js:68-70` lo admite en un comentario y lo
  compensa con un parche: *"clave por habitación. La rotación del fin de ronda se
  neutraliza saltando la inferencia de cartas en fase KING"* (`hali-events.js:98`).

**Consecuencia:** en vivo, cualquier carta revelada durante la fase del Rey
**no se registra en la crónica**. Y el contador de mazo que se ve puede no
corresponder al mazo real tras rotar. Es el motivo por el que la detección de
cartas se desactiva justamente en el turno más complejo.

> Nota: `/state` **sí** manda la lista completa de cartas por habitación
> (`game_server.py:522-525`, incluido lo no revelado), pero el visor solo usa
> `length - top` (`hali-data.js:157`). Es información disponible que se está
> desperdiciando — ver §4.

---

## 3. Lo que YA está hecho (no lo toques, no lo rebuild)

No quiero que se lea como "todo está mal". Esto es genuinamente bueno:

- **El motor es la única autoridad de reglas.** El cliente HALI *nunca* decide
  legalidad: pide `/legal` y reenvía la acción **exactamente** como vino
  (`hali-data.js:287-291` lo documenta explícitamente). Esto evita la clase de
  bugs más dolorosa en un cliente de juego.
- **El undo con snapshots es real**: clona estado + RNG antes de cada paso
  (`game_server.py:657-661`), y `back` restaura y poda el futuro
  (`:1274-1301`). Sin re-ejecutar el PPO. Es un diseño correcto.
- **Los artefactos en disco son auto-suficientes para análisis offline.**
  Cada registro `.jsonl` lleva `full_state` completo + `T_pre/T_post` +
  `features_pre/post` + `king_reward` + `sanity_loss_events` (`sim/metrics.py:110-145`).
  9.659 archivos en `runs/`. Nada de esto hay que reconstruir.
- **El catálogo de cartas del visor está completo.** Crucé las 44 entradas de
  `hali-cards.js` contra la composición real del mazo en `engine/setup.py:274-321`
  (eventos, estados, objetos, monstruos, presagios, tesoros): **cero cartas del
  engine sin nombre en el catálogo.** Los 14 "huérfanos" que aparecen son estados
  y objetos que el motor sí usa pero no salen del mazo canónico.
- **La simulación masiva funciona**: 9.659 archivos, `reports/` con 161 corridas.

---

## 4. Lo que falta de verdad — priorizado por lo que bloquea iterar reglas

### 🔴 P0 — Comparador de variantes (esto es lo que te falta)

**El bloqueo real.** Tienes un visor excelente para ver *una* partida, y 9.659
partidas en disco. Pero para responder "¿el cambio de cordura inicial a 3 rompe el
juego?" necesitas **correr A vs B con la misma seed y comparar**. Hoy:

- `tools/run_versioned.py` corre un experimento → un directorio.
- `tools/analyze_version.py` lo analiza. Pero **no hay nada que ponga dos
  versiones lado a lado con significancia estadística.**
- No hay A/B. No hay置信 intervalos. No hay "con 200 seeds, la variante X sube
  winrate 8%±3%".

**Construir:** `tools/compare_variants.py` — dado un override de `Config` y N seeds,
corre las dos versiones y emite una tabla: winrate, rondas medias, T media, muertes
por rol, uso de cada acción, con bootstrap CI. Es ~200 líneas y desbloquea todo lo
demás. **Es la pieza que convierte "mucho listo" en "puedo evaluar cambios".**

### 🟠 P1 — Que el visor sea verdad (arreglar las 3 trampas de §2)

Son cambios pequeños y surgically: 3 campos en `_state_summary`
(`tension_T`, `stunned_remaining_rounds`, `boxes`/`box_at_room`) y 3 líneas en
`hali-data.js`. Con eso, **observar en vivo pasa a ser igual de fiable que el
replay**, que hoy es la fuente de verdad. Y el undo ya existe para verificar.

> Recomiendo explícitamente esto **antes** de P0: si vas a construir un
> comparador sobre datos observados en vivo, primero el visor debe dejar de mentir.

### 🟠 P1 — Explicar la decisión del bot

Hoy el visor solo cuenta *cuántas veces* se usó cada acción
(`hali-main.js:495-528`). El server ya calcula activaciones
(`last_activations`, `game_server.py:794`) pero el visor **no las renderiza** — solo
hay un `if la_act is not None` que las manda al JSON. Cuando un bot hace algo tonto,
no hay forma de ver si fue探索 o un logits ausente.

Además, el panel de red (`index.html:113-129`) dice `obs 167 → ... → logits 27` pero
los 27 logits no se muestran: no hay тепло ni Q-values por paso.

### 🟡 P2 — Consolidar el análisis en un solo lugar

5 scripts que imprimen texto, `reports/*.csv` que **en realidad son JSON** con
extensión mentirosa (verificado: `reports/20260202_164433_c8d35bda_smoke/bc_smoke.csv`
empieza con `{\n  "step": [`), y `tools/experiment.py` + `index_experiments.py`.
Funciona, pero requiere saber qué script quieres. Un `make analyze RUN=...` que
emita un reporte único cerraría esto.

### 🟡 P2 — Tests del visor

`tests/` tiene **84 archivos** y cubre el engine a fondo. **`grep -rln "hali\|spectator\|observer\|_state_summary" tests/` → 0 resultados.** No hay *un solo* test del frontend, del espectador, ni del contrato de `_state_summary`. Por eso las trampas de §2 llevan tiempo sin que nadie las notara: **nada verifica que el frontend y el engine sigan hablando el mismo idioma.** Un test de contrato (que cada campo que HALI lee exista en `_state_summary`) habría atrapado las tres.

### 🔵 P3 — Detalle

- `engine/ai_utils.py` está **vacío (0 bytes)**. Huérfano.
- `reports/*.csv` con contenido JSON.
- Sin watcher de "esta partida es interesante" (ej: T fuera de banda 3+ rondas).

---

## 5. Nota de información: el bot ve cosas que tú no ves (y viceversa)

Verificado, porque puede afectar cómo interpretas las partidas:

- **El agente NO ve la identidad de las cartas ocultas.** Su observación de 167
  features (`train/carcosa_env.py:238`) solo lleva *conteos*
  (`remaining_norm` por nodo, `carcosa_env.py:453-466`), no qué carta hay.
  Correcto: el bot no hace trampa.
- **PERO el agente tiene memoria de equipo sobre cartas que el humano no ve.**
  `shared_info_memory` (`carcosa_env.py:961-1000`) registra qué carta vio cada
  jugador al buscar/atisbar, y eso se convierte en `dist_key_norm` y `key_here` en
  su observación (`carcosa_env.py:419-420`). Es información **legítima** (la、速速 vio
  atisbando), pero **no está en `/state`**: tú no ves el `shared_info_memory` del
  bot, así que no puedes ver *por qué* fue a esa habitación.
- **Tú sí ves cosas que el bot no ve**: la lista completa de cartas de cada mazo
  viene en `/state` (`game_server.py:522-525`). El visor la ignora (§2.3), pero
  si alguien la añadiera, el espectador tendría más información que el agente.

⇒ Conclusión: para evaluar reglas, el replay es tu fuente de verdad (tiene
`full_state` + `T` real). El vivo sirve para el gesto y la iteración rápida,
siempre que arregles §2 primero.

---

## 6. Recomendación

1. **Arreglar las 3 trampas de §2** (~1 día, surgical). Hasta entonces, **observa
   en replay, no en vivo**, para decisiones de diseño.
2. **Construir `tools/compare_variants.py`** (~2 días). Es lo que desbloquea
   "sacar/evaluar qué cambiar en el juego" — el objetivo real.
3. **Renderizar las activaciones** que el server ya envía (~medio día).
4. **Añadir el test de contrato frontend↔server** para que §2 no vuelva a pasar
   inadvertido.

El visor **no necesita más features**. Necesita dejar de mentir en tres sitios y
ganarse un comparador al lado. No sigas parcheándolo.
