# Publicar el isométrico de CARCOSA en itch.io

> Estado verificado el 2026-11-28 · commit `6eb14a0a` · todos los checks de este
> documento se ejecutaron en esta máquina (ver "Cómo se verificó").

---

## 1. La decisión de fondo: qué se publica

itch.io sirve los juegos HTML5 **desde su propio CDN**. No hay backend, no hay
proceso Python, no hay WebSocket. Eso choca de frente con la arquitectura
actual:

- Las reglas viven **solo** en `engine/` (Python). El JS nunca decide legalidad;
  consulta `GET /legal` y reenvía `POST /act`. Es una decisión de diseño
  excelente, pero implica que el navegador necesita un servidor.
- El frontend HALI es, por tanto, un **cliente delgado**: sin servidor no hay
  partida, solo hay visualización.

De ahí salen las dos opciones reales, y ambas están construidas y verificadas:

| | Build | Qué es | Estado |
|---|---|---|---|
| **A** | `dist/itch/hali-demo.html` | Partida grabada, se reproduce y se analiza. Un archivo HTML, sin backend. | ✅ Verificado en navegador |
| **B** | `dist/itch/carcosa-hali.zip` | Cliente completo que habla con un backend público HTTPS. | ✅ Verificado en navegador |

**Recomendación: publica A ahora** (es honesto, funciona y no depende de
infraestructura), y usa B en cuanto haya un backend desplegado.

### Lo que A **no** es

No es el juego completo: no se pueden crear partidas, ni jugar en vivo, ni
sentarse a la mesa con amigos. Es un **visor de partida grabada**. La página
de itch.io debe decirlo así, o incumples la regla de itch.io de no subir
contenido engañoso ("Do not upload misleading content").

---

## 2. Qué falta para publicar (checklist)

### Bloqueantes técnicos — ✅ hechos

- [x] **HTML5 autocontenido**: `dist/itch/hali-demo.html` (495 KB, un archivo).
      itch.io lo acepta sin ZIP si es un solo HTML, o dentro de un ZIP.
- [x] **Sin rutas absolutas**: todo es relativo. itch.io sirve desde un
      subdirectorio; una ruta que empieza con `/` sale del proyecto y falla.
- [x] **Mayúsculas/minúsculas exactas**: itch.io distingue mayúsculas donde tu
      Mac no; un desajuste da `net::ERR_ABORTED 403`.
- [x] **Sin CDN ni recursos externos**: 0 requests externos en la verificación.
- [x] **Sin errores de consola**: 0 errores JS, 0 respuestas ≥ 400.
- [x] **`index.html` en la raíz del ZIP** (para la build B).
- [x] **Límites de itch.io respetados**: 12 archivos (< 1.000), 509 KB
      extraído (< 500 MB), el más grande 165 KB (< 200 MB), rutas < 240 chars.
- [x] **Catálogo de reglas estático**: 64 reglas embebidas, así que
      "📖 Consultar reglas" funciona sin servidor (si no, pediría
      `GET /rulebook` → 404).
- [x] **Assets de página**: portada 630×500 (relación 315:250) + 4 capturas
      1280×800 en `dist/itch/assets/`.
- [x] **Atribución**: créditos de autoría y ambientación en la app (panel de
      reglas), en los 4 PDF y en los READMEs. Metadatos de PDF corregidos
      (ya no atribuyen el canon a un tercero). Detalle en §6.

### Pendientes — decisiones y cuentas (tú)

- [ ] **Cuenta de itch.io** (gratis) y **página de proyecto**.
      *Kind of project* → **HTML**, subir el archivo, marcar
      **"This file will be played in the browser"**.
- [ ] **Embed options**: *Click to launch in fullscreen* + *Click to play*.
      El fullscreen importa: el canvas se dimensiona al viewport, y con la
      vista embebida el tablero queda chico.
- [ ] **Metadata**: género (*Board Game* / *Strategy*), hasta 10 tags
      relevantes (*co-op*, *horror*, *isometric*, *card-game*, *solo*,
      *chess-like*…). itch.io penaliza tags y clasificaciones no relacionados.
- [ ] **Descripción honesta**:qué es, qué se puede hacer y qué no.
- [ ] **Política de pagos**: los juegos HTML5 en itch.io **solo reciben
      donaciones**. Para cobrar por acceso hay que subirlo como
      *Downloadable*. Con la licencia **CC BY-NC-SA 4.0**, el repo ya es no comercial, así que
      donación encaja; cobrar requeriría relicenciar.
- [ ] **Divulgación de IA**: itch.io pide declarar el uso de IA generativa.
      Aquí el arte es **pintado por código** (Canvas 2D, procedural) y los bots
      son IA clásica (pathfinding/heurística), que itch.io **excluye**
      explícitamente de la divulgación. La generación de código con LLM durante
      el desarrollo no es "contenido generado". En principio no aplica, pero
      decide tú y sé transparente si dudas.
- [ ] **Tax Interview** (solo si querés cobrar): sin ella no hay payouts.
      Necesita un TIN (RUT en Chile) y un método de retiro.

### ✅ Derechos de IP: revisado y corregido

**No hay problemas de licencia de terceros.** Se auditó el repo entero y el
build de itch.io; el detalle está en §6.

**CARCOSA es juego propio, de dos co-creadores** (Cristóbal Muñoz y Juan Páez).

- `docs/RULES_LOOKUP.md:39` habla de "los creadores" y `:80` de "los dos
  cocreadores" al marcar reglas como función principal de diseño.
- El PDF canon (`docs/Carcosa_Canon_Actualizado_PnP_v0_4.pdf`) salía de Word en
  el PC de la familia, así que traía **Author: `<nombre omitido>`** — la
  dueña del PC, no una autora del juego. **Corregido** (ver §6): ahora los
  metadatos dicen `Cristóbal Muñoz y Juan Páez`.

**La ambientación es de dominio público, con atribución:**

- Los cuatro "Cuentos de Amarillo" del repo (`TALE_REPAIRER`, `TALE_MASK`,
  `TALE_DRAGON`, `TALE_SIGN` = *El Reparador de Reputaciones*, *La Máscara*,
  *En la Corte del Dragón*, *El Signo de Amarillo*) son **los cuatro cuentos de
  Robert W. Chambers** en *The King in Yellow* (1895).
- El objeto `BOOK_CHAMBERS` ("El Libro de Cámaras") es el libro de Chambers;
  el mazo `MOTEMEY` referencia el lugar de la obra.
- Chambers (1895) y el cuento de Ambrose Bierce "An Inhabitant of Carcosa"
  (1886) están en **dominio público** (verificado en Project Gutenberg y
  cthulhufiles.com). El nombre "CARCOSA" viene de ahí y no es problema en sí.

**Lo que hay que evitar:**

- "The Yellow King" es marca registrada de **Pelgrane Press** (*The Yellow King
  RPG*, Robin D. Laws, 2018; también "GUMSHOE Quickshock"). No lo uses en el
  título ni en la metadata. (El README raíz ya no lo menciona.)
- Hay expansiones de *Arkham Horror* de Fantasy Flight Games ambientadas en el
  mundo de Chambers (*The King in Yellow*, *The Path to Carcosa*). Son obras
  con licencia de FFG: no copies reglas, nombres propios ni arte. El repo
  **no cita a Chambers, Pelgrane ni FFG** en ningún `.md`/`.py`, salvo el
  `BOOK_CHAMBERS` del engine, así que el juego no parece derivar de ellas.
- ⚠️ **Corrección**: una versión anterior de este documento afirmaba que
  existía un juego de mesa comercial llamado *The Yellow King* (2023, Kevin
  Wilson / Grey Fox Games) estructuralmente similar a CARCOSA. **No se pudo
  confirmar su existencia** — no aparece en el catálogo de Kevin Wilson en
  boardgamebliss ni en las fuentes consultadas. No lo tomes como antecedente.
  (La ficha exacta en BoardGameGeek no se pudo leer por el bloqueo anti-bot
  de Cloudflare.)
- itch.io es explícito: *"If you intend to re-use the work or ideas of others,
  always seek permission from the original creator and give proper credit,
  otherwise do not upload it."*

**Lo único que queda es una confirmación tuya:** que el diseño (3 pisos, 12
habitaciones, 4 llaves, el Rey, el Libro de Cámaras) es de ustedes y no una
reimplementación de un juego comercial existente. Todo lo demás ya está
acreditado en el código, en los PDF y en la app.

---

## 3. Cómo se verificó

Todo con la build real, en navegador real (Chromium/Playwright), servido por
HTTP como hará itch.io:

| Prueba | Resultado |
|---|---|
| `pytest -q` | 536 pasan, 1 falla (`test_smoke_pipeline`: mismatch de shapes `8x24` vs `167x128` en el modelo PPO — **no** afecta al juego ni al frontend) |
| Smoke del frontend (`scratch/hali_smoke.cjs`) | **18/18 checks pasan**: carga, render ≥30fps, replay, bots, partida humana, resize, F5, sin errores JS |
| Build A en navegador | render OK, 0 errores de consola, 0 requests externos, replay cargando, panel de reglas con 64 reglas |
| Build B (ZIP extraído y servido) | idéntico: 0 errores, 0 externos, `index.html` en la raíz |
| Carga del servidor | 6 partidas concurrentes + 48 requests concurrentes → **0 errores 500, 0 tracebacks** |
| Atribución de los 4 PDF | texto original **íntegro token a token**; lo único agregado son los bloques de créditos (13→13, 10→11 por el colofón, 7→7) |
| Créditos en la app | el panel "Consultar reglas" muestra autoría, ambientación y licencia (ver `dist/itch/assets/shot-3-reglas.png`) |

Comandos:

```bash
# Build A (lo que se sube hoy)
.venv/bin/python tools/build_itch_package.py --mode replay -o dist/itch/hali-demo.html

# Build B (ZIP de cliente)
.venv/bin/python tools/build_itch_package.py --mode client -o dist/itch/carcosa-hali.zip

# Verificación en navegador (necesita un server local)
python3 -m http.server 8802 --directory dist/itch   # o servir el HTML suelto
node scratch/itch_verify.cjs http://127.0.0.1:8802 --shots /tmp/shots

# Assets de la página de itch.io
node scratch/itch_assets.cjs http://127.0.0.1:8802 dist/itch/assets
```

---

## 4. Sobre "migrar a Rust" (la pregunta que trajo a esto)

**No: Rust no resuelve el problema que bloquea la publicación.** Ver §5 para
los números.

El problema real es de **topología**, no de lenguaje: el motor de reglas está
en Python y el navegador necesita ejecutarlo. Hay tres salidas, y la primera
no requiere reescribir nada:

1. **Publicar la partida grabada** (build A). Cero trabajo, cero infraestructura.
2. **Desplegar el backend** y usar la build B. El repo ya tiene
   `fly.toml`, `railway.toml`, `render.yaml` y `Dockerfile.server`. CORS ya
   está en `allow_origins=["*"]`, así que el iframe de itch.io puede llamar
   a la API (itch.io lo permite **solo por HTTPS**).
3. **Correr el engine dentro del navegador con Pyodide** (CPython→WASM).
   **Verificado en esta máquina:** el engine importa limpio en Pyodide
   (incluido `hashlib.blake2b`, que usa el RNG) y una partida corre **idéntica
   a Python nativo** (mismo seed, mismos 14 pasos, mismas acciones legales).
   Coste: ~9,7 MB de WASM + 2,3 MB de stdlib, y el arranque del runtime.

Pyodide es el camino interesante: **mantiene el motor en Python** (una sola
fuente de verdad, que es la regla de oro del repo) y a la vez produce un build
estático que itch.io puede servir sin backend. Rust obligaría a reescribir
7.175 líneas de reglas y a mantener **dos** motores que pueden divergir.

---

## 5. Los números (por qué Rust no)

**Rendimiento del motor** — `legal + step` medido:

| Métrica | Python (nativo) |
|---|---|
| Coste por paso | **508 µs** |
| Partida completa (400 pasos) | **203 ms** de CPU |
| Rendimiento | ~2.000 pasos/s por núcleo |

Para la carga real de un servidor de juegos, eso es **irrelevante**: una
partida consume 0,2 s de CPU. Rust quizá dé 3-5×, o sea 0,05 s. La diferencia
no cambia nada que un jugador pueda percibir.

**Estabilidad del servidor** — medido, no supuesto:

| Prueba | Resultado |
|---|---|
| 6 partidas concurrentes | todas 200 OK |
| 48 requests concurrentes (`/state`, `/legal`) | todos 200, **0 tracebacks** |
| Smoke del frontend | 18/18 |
| Suite de tests | 536/537 (el que falla es del modelo PPO) |

La "inestabilidad" que se percibía no venía de Python. Venía de dos cosas
concretas, y **las dos ya están arregladas**:

1. **Las 3 trampas del espectador** (auditoría 2026-09-26): la tensión `T` que
   el frontend inventaba, el `stun` que siempre salía 0, y el mazo que no
   coincidía con la carta revelada. Hoy `_state_summary` expone
   `tension_T`, `stunned_remaining_rounds`, `boxes` y `box_at_room`, y
   `hali-data.js` los lee. **Verificado en el código.**
2. **Las políticas de bots que crasheaban** (`RandomPolicy`,
   `HabitanteDeCarcosa`): la auditoría las marcaba como caídas al instante.
   Hoy ambas corren una partida completa de 500 pasos **sin fallar**
   (verificado con `--policy RANDOM` y `--policy HABITANTEDECARCOSA`).

Lo que sí queda pendiente del auditor es P0 (`tools/compare_variants.py`,
para comparar reglas lado a lado) y el test de contrato frontend↔server. Nada
de eso es un problema de concurrencia ni de lenguaje.

**El riesgo real de una reescritura:** el engine es la fuente única de verdad
del juego, con 536 tests que lo cubren y un determinismo verificado byte a byte.
Portarlo a Rust son 7.175 líneas por reescribir, más el `train/` (PyTorch) que
también habría que mover o dejar en Python. El resultado sería **dos motores**
que pueden divergir — el problema exacto que la regla de oro del repo existe
para evitar.

---

## 6. Auditoría de terceros y atribución

Se revisó el repo entero y el build de itch.io buscando contenido de terceros.

### Lo que se publica: 100 % propio

El ZIP `carcosa-hali.zip` tiene 12 archivos, todos del proyecto. Verificado:

| Chequeo | Resultado |
|---|---|
| Requests externos en el build | **0** (las únicas URLs son `http://127.0.0.1:8765`, el default del modo live) |
| Fuentes embebidas | **0** — el CSS usa stack de sistema (`Didot`, `Bodoni MT`, `Georgia`, `IBM Plex Mono`…) sin `@font-face` ni `@import` |
| Imágenes / audio / librerías JS de terceros | **0** — todo el arte es Canvas 2D procedural (`hali-art.js`) |
| Catálogo de reglas | `sim/rulebook.py` (código propio), no un catálogo externo |
| Textos de cartas / estados / roles | **originales en español** — sin citas textuales de otros libros |

### Lo que sí es de terceros en el repo (fuera del build)

| Ítem | Qué es | Licencia | ¿Va a itch.io? |
|---|---|---|---|
| `godot_client/addons/godot_mcp/` | Addon MCP de Godot, © yurineko73 | **MIT** (trae su `LICENSE`) | No |
| `get-pip.py` (raíz) | Bootstrap oficial de pip 25.3 (PSF) | MIT (header intacto) | No |

Ambos son permisivos y ninguno se distribuye en itch.io.

### Qué se corrigió (2026-11-28)

| Dónde | Antes | Ahora |
|---|---|---|
| Metadatos de los 4 PDF (`docs/` y `docs/releases/`) | `Author: <nombre omitido>` (la dueña del PC, no autora del juego) / `Author: (anonymous)` / sin Author | `Author` y `Creator` = `Cristóbal Muñoz y Juan Páez`, `Title` correcto, `Copyright`/`Rights` = CC BY-NC-SA 4.0. Se preservan `CreateDate`, `ModifyDate`, `CreatorTool` y `Producer` |
| `docs/Carcosa_Canon_Actualizado_PnP_v0_4.pdf` (y su copia en `docs/releases/`) | Sin créditos visibles | Bloque de créditos al pie de la portada (autoría, ambientación, licencia) |
| `docs/releases/Carcosa_Reglas_PnP_v2026-08-02.pdf` | Sin créditos visibles | Página de créditos agregada al final (la portada estaba llena) |
| `docs/releases/Carcosa_Libro_Tecnico_v0_2.pdf` | Sin créditos visibles | Solo metadatos (no hay hueco en la portada) |
| `README.md` | Sin sección de autoría; mencionaba el universo "The Yellow King" (marca de Pelgrane Press) | Sección **Autoría y créditos**; nombre de universo corregido |
| `web/hali/README.md` | Solo mencionaba a Chambers | Sección **Autoría y créditos** completa |
| `docs/releases/Carcosa_Reglas_PnP_html_artefacto.md` | Sin créditos | Sección **13. Créditos y licencia** |
| `web/hali/index.html` + `hali.css` | La app no acreditaba a nadie | Bloque de créditos en el panel "Consultar reglas" (autoría + Chambers/Bierce + licencia) |

La corrección de los PDF es reproducible con `tools/pdf_credits.py` (usa
`qpdf` + `exiftool` + `gs`; no depende de nada del proyecto):

```bash
.venv/bin/python tools/pdf_credits.py <pdf> --mode footer|colophon|meta
```

**Integridad verificada** token a token: el texto original de los 4 PDF sigue
íntegro; lo único agregado son los bloques de créditos (13 páginas → 13, 10 → 11
por el colofón, 7 → 7).

---

## 7. Texto listo para la página de itch.io

Copiá esto en la descripción del proyecto.

> **CARCOSA** — un cooperativo de gestión de riesgo para 4 jugadores. La Casa
> rota los mazos de habitaciones; ustedes buscan llaves, resisten el desgaste
> de cordura y escapan por el Umbral.
>
> **Esto que estás viendo es una partida grabada con su visor**, no el juego en
> vivo: podés reproducirla paso a paso, mirarla desde los cuatro asientos,
> auto-jugar con los bots y abrir el catálogo completo de reglas (64 reglas).
> El juego multijugador en vivo es una versión aparte.
>
> Todo el render es procedural (Canvas 2D), sin assets ni servicios de terceros.
>
> **Autoría:** CARCOSA es un juego de mesa original de **Cristóbal Muñoz y
> Juan Páez**. El motor de reglas, el render y el código son de los dos
> co-creadores.
>
> **Ambientación:** el mito de Carcosa viene del relato «An Inhabitant of
> Carcosa» (1886) de Ambrose Bierce y de los cuentos de Robert W. Chambers en
> *The King in Yellow* (1895). Los cuatro «Cuentos de Amarillo» del juego
> corresponden a los cuatro cuentos de Chambers. Ambas obras están en dominio
> público; esta atribución es voluntaria.
>
> **Licencia:** CC BY-NC-SA 4.0.

Metadata sugerida:

- **Título:** `CARCOSA`
- **Genre:** Board Game · Strategy
- **Tags:** `board-game`, `co-op`, `horror`, `isometric`, `card-game`, `solo`,
  `strategy`, `dark-fantasy`, `web`
- **Platforms:** solo **Web** (no marques Desktop/Mobile: no lo probaste).

---

## 8. Resumen

1. **Publicá la build A hoy** (`dist/itch/hali-demo.html`), con la descripción
   de §7: partida grabada + visor, no juego completo.
2. **Atribución: resuelta.** No hay contenido de terceros con licencia en lo que
   se publica; los créditos están puestos en los PDF, en la app y en los
   READMEs. Solo falta tu confirmación de que el diseño es propio y el nombre
   exacto de Juan en los metadatos.
3. Si querés partida en vivo en itch.io: **despliegá el backend** (build B) o
   **portá el engine a Pyodide** (verificado viable). No a Rust.
