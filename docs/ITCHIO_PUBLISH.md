# Publicar CARCOSA en itch.io (versión jugable)

> Estado verificado el 2026-11-28 en esta máquina. Todo lo que dice "verificado"
> tiene el comando para repetirlo en §5.

> **⚠ Todavía no es el release.** El build de este documento es jugable y está
> verificado, pero **el siguiente paso antes del release público es:**
>
> 1. **Multijugador en línea** (cada persona en su casa).
> 2. **Soporte para móvil y pantalla táctil.**
>
> Hasta entonces, súbelo a itch.io solo como **Draft** o **Restricted** para
> pruebas con gente de confianza. El plan para ambos está en §8.

---

## 1. Qué se publica

**El juego completo, jugable en el navegador, sin servidor.**

itch.io sirve los juegos HTML5 desde su CDN: no ejecuta Python. Las reglas de
CARCOSA viven solo en `engine/` (Python), así que el build mete el engine en el
navegador:

| Pieza | Qué hace |
|---|---|
| Pyodide 314.0.8 (CPython 3.14.2 en WebAssembly) | ejecuta Python dentro de un Web Worker |
| `carcosa-engine.zip` | `engine/` + los módulos de `sim/` necesarios, tal cual están en el repo |
| `sim/browser_api.py` | atiende las mismas rutas que `sim/game_server.py` (`/start`, `/legal`, `/act`…) |
| `sim/session_core.py` | la lógica de partida, **compartida** por el servidor y el navegador |
| `web/hali/js/hali-local.js` | el cliente: mismo contrato que `LiveClient`, sin red |

La regla de oro se mantiene: el JS no implementa reglas; pide `/legal` y envía
`/act`. Hay **una sola fuente de verdad** y un test que compara paso a paso el
servidor con el navegador (`tests/test_browser_api.py`).

**Qué puede hacer quien entra a la página:**

- Jugar de 1 a 4 personas en la misma pantalla (hotseat). Los asientos libres
  los mueve la IA (heurística GOAL).
- Ver jugar a la IA, con pausa, paso a paso y paso atrás.
- Cerrar la pestaña y retomar: la partida se guarda sola en el navegador
  tras cada paso. Si se recargó la página, la repetición final cubre desde
  que se retomó (el historial completo no cabe en el almacenamiento local).
- Ver la repetición de su partida al terminar y descargarla.
- Consultar las 64 reglas sin salir de la mesa, y leer "Cómo jugar".

**Lo que todavía no hace (bloquea el release público, ver §8):**

- **Multijugador en línea** (cada uno en su casa). Solo hay hotseat: varias
  personas en la misma pantalla.
- **Móvil / táctil**: no está adaptado. No marques "Mobile friendly".

---

## 2. Construir y verificar

```bash
# 1) El paquete (descarga Pyodide una vez a ~/.cache/carcosa y verifica su sha256)
.venv/bin/python tools/build_itch_package.py -o dist/itch/carcosa-itch.zip

# 2) Prueba E2E en Chromium real, con el juego en un iframe de otro origen como en itch.io
PLAYWRIGHT_PATH=/ruta/a/node_modules/playwright \
  node tools/itch/verify_build.cjs dist/itch/carcosa-itch.zip

# 3) Portada y capturas para la página (salen del build real)
PLAYWRIGHT_PATH=/ruta/a/node_modules/playwright \
  node tools/itch/page_assets.cjs dist/itch/carcosa-itch.zip dist/itch/assets
```

El build en sí ya verifica:

- que el engine empaquetado importa **aislado del repo**, juega una partida
  completa y que una partida 100 % IA sale **idéntica** a la del repo (si
  falta un módulo o un dato, como `sim/policy_params.json` con los parámetros
  afinados de los bots, el build falla);
- `index.html` en la raíz, rutas relativas, y los límites de itch.io
  (< 1.000 archivos, < 500 MB, < 200 MB por archivo, rutas < 240 caracteres);
- el checksum de Pyodide.

Resultado actual: **6,3 MB comprimido**, 24 archivos, 13,6 MB extraído (el
mayor, `pyodide.asm.wasm`, 9,2 MB).

---

## 3. Subirlo a itch.io

1. **Create new project** → *Kind of project*: **HTML**.
2. **Uploads**: sube `dist/itch/carcosa-itch.zip` y marca **"This file will be
   played in the browser"**.
3. **Embed options**:
   - *Viewport dimensions*: **1280 × 720**.
   - Marca **Fullscreen button**. (Por debajo de unos 960 px de ancho la
     interfaz se amontona: el tablero, las fichas y la barra de acciones no
     caben.)
   - *Mobile friendly*: **no**.
   - *SharedArrayBuffer support*: **no** hace falta.
4. **Visibilidad**: **Draft** (o **Restricted**, para compartirlo con
   testers), nunca *Public* hasta cerrar §8. Juega una partida desde
   la página de itch. Es lo único que no se pudo probar aquí: el CDN real de
   itch (HTTPS en `html-classic.itch.zone`). Si el motor no arranca, la
   pantalla de inicio muestra el error (hay un tope de 2 minutos) y la consola
   del navegador da el detalle; lo que imprime Python sale con el prefijo `[motor]`.
5. **Imágenes** (`dist/itch/assets/`): `cover.png` como *Cover image* (está al
   doble de 630×500) y `shot-*.png` como *Screenshots*.
6. **Archivos extra recomendados**: sube también
   `docs/releases/Carcosa_Reglas_PnP_v2026-08-02.pdf` como descargable ("Reglas
   Print & Play").
7. **Publicar**: **todavía no.** El paso a *Public* espera al multijugador en
   línea y al soporte móvil/táctil (§8). Cuando estén, se actualiza la ficha
   (§4: texto, tags, *Mobile friendly*) y recién ahí se publica.

---

## 4. Ficha del proyecto

### Texto para la descripción

Borrador para la versión actual (pruebas). Al cerrar §8 hay que reescribir el
párrafo de limitaciones y sumar los tags `online` y `mobile`.

> **CARCOSA** — un cooperativo de horror para 1 a 4 jugadores.
>
> Cuatro Pobres Almas recorren una casa de tres pisos que cambia bajo sus pies.
> Para escapar, **todas** deben llegar juntas al Umbral de Amarillo con cuatro
> llaves entre ellas, antes de que la Casa y el Rey de Amarillo les arranquen
> la cordura.
>
> - Juega en solitario contra la Casa (la IA mueve a tus compañeros) o con hasta 3
>   personas más **en la misma pantalla**.
> - Cada evento se resuelve con 1d6 + tu cordura: cuanto más te hunde la casa,
>   peor te va.
> - La partida se guarda sola en tu navegador.
> - Todas las reglas se pueden consultar sin salir de la mesa.
>
> Sin multijugador en línea por ahora. Pensado para teclado y mouse (no
> móvil). La primera carga descarga unos 6 MB: el motor de reglas del juego
> corre entero en tu navegador.
>
> **Autoría:** CARCOSA es un juego de mesa original de **Cristóbal Muñoz y Juan
> Páez**.
>
> **Ambientación:** el mito de Carcosa viene de «An Inhabitant of Carcosa»
> (1886) de Ambrose Bierce y de los cuentos de Robert W. Chambers en *The King
> in Yellow* (1895), ambos en dominio público.
>
> **Licencia:** CC BY-NC-SA 4.0. Incluye Pyodide (MPL 2.0) y CPython (PSF);
> los avisos van en el paquete (`THIRD_PARTY_NOTICES.txt`).

### Metadata

- **Título:** `CARCOSA`
- **Genre:** *Strategy*. Otro que encaja es *Card Game*. "Board Game" no es un
  género de itch.io; va como tag.
- **Tags** (hasta 10, todos relevantes): `board-game`, `co-op`,
  `local-co-op`, `horror`, `isometric`, `strategy`, `turn-based`,
  `singleplayer`, `local-multiplayer`, `atmospheric`.
- **Platforms:** solo **Web** (HTML5).
- **Inputs:** Mouse, Keyboard.
- **Precio:** *$0 or donate*. Según los foros de itch.io, los juegos HTML5 solo
  aceptan donaciones, y la licencia CC BY-NC-SA ya es no comercial. Para cobrar
  habría que subirlo como descargable y relicenciar.

---

## 5. Qué se verificó y cómo

| Prueba | Resultado |
|---|---|
| `pytest -q --ignore=tests/e2e_web` | 547 pasan, 1 falla preexistente (`test_smoke_pipeline`, modelo PPO; no toca el juego) |
| `node --test tests/*.test.cjs` | 123/123 |
| `tests/test_browser_api.py` (11) | partidas completas por la API del navegador; **servidor y navegador dan el mismo estado paso a paso**; exportar/importar continúa idéntico; la pausa frena a los bots; los bots usan los parámetros afinados |
| `tools/itch/verify_build.cjs` (Chromium, iframe de otro origen) | 16/16: arranque del motor ~3 s (también si el CDN sirve el `.wasm` sin `application/wasm`); partida completa con clics en tablero y botones; recarga a mitad + «Continuar» con estado idéntico; dejar la partida, ver a la IA y volver con el historial completo; repetición; reporte; reglas; espectador con pausa/atrás; **0 errores de consola, 0 respuestas ≥ 400, 0 requests a otros dominios** |
| Servidor de playtest (`scratch/hali_smoke.cjs` contra `uvicorn`) | 17/17: la versión con servidor sigue igual tras extraer `sim/session_core.py` |
| Hotseat 2 personas (Chromium) | el turno pasa P1 → P2 en la misma pantalla; P3 y P4 los mueve la IA |
| Gecko (Zen, base Firefox 160, headless) | el motor arranca en ~3,8 s y se jugaron 30 acciones hasta la ronda 16 |
| Rendimiento en Pyodide (Node) | paso de bot ~13 ms, acción humana ~12 ms; partida de 405 pasos sin errores |

**No verificado:** Safari/WebKit (el WebKit de Playwright no corre en este
sistema) y el CDN real de itch.io (por eso el paso de Draft en §3).

---

## 6. Pendientes antes de publicar

**Bloqueantes de desarrollo (siguiente paso, §8):**

- [ ] **Multijugador en línea.**
- [ ] **Soporte para móvil y pantalla táctil.**

**Pendientes tuyos:**

- [ ] **Cuenta de itch.io** y página del proyecto (§3), en Draft.
- [ ] **Divulgación de IA generativa.** El formulario de itch.io pregunta por
      Graphics, Sound, Text y **Code**, y cuenta cualquier uso aunque se
      haya editado después. En el historial del repo hay 22 de 216 commits
      con coautoría de IA (Claude, minimax), 6 de ellos en `web/hali`. Lo
      honesto es marcar **Code**. Si alguno de los textos del juego (cartas,
      reglas, "Cómo jugar") se escribió con IA, marca también **Text**.
      Las páginas sin divulgación salen de los listados de itch.io.
      Ojo: el `README.md` dice que "todo el código es obra de los dos
      co-creadores". Si declaras código asistido por IA, conviene matizar esa
      frase para que no se contradigan.
- [ ] **Confirmar el diseño:** que el juego (3 pisos, 12 habitaciones, llaves,
      el Rey, el Libro de Cámaras) es de ustedes y no la reimplementación de
      un juego comercial.
- [ ] **Nombre exacto de Juan** en créditos y metadatos de los PDF.
- [ ] **Partida de prueba en Draft** desde la página real de itch.io.

---

## 7. Propiedad intelectual (resumen)

- **Juego:** original de Cristóbal Muñoz y Juan Páez. Créditos en la app
  (panel de reglas y pantalla de inicio), en los PDF y en los README.
- **Ambientación:** Chambers (1895) y Bierce (1886), dominio público. Evita
  "The Yellow King" en título y metadata: es marca de Pelgrane Press (*The
  Yellow King RPG*). No copies nada de las expansiones de *Arkham Horror*
  ambientadas en Carcosa (Fantasy Flight Games).
- **Terceros en el paquete:** Pyodide (MPL 2.0) y CPython (PSF License). El
  ZIP incluye `THIRD_PARTY_NOTICES.txt` y los textos de licencia en
  `LICENSES/`. El arte es procedural (Canvas 2D), sin imágenes, fuentes ni
  audio de terceros.
- Fuera del paquete (no se publican): `godot_client/addons/godot_mcp/` (MIT) y
  `get-pip.py` (MIT).

---

## 8. Siguiente paso antes del release: multijugador en línea y móvil/táctil

El release público espera a estas dos cosas. Lo que sigue es el estado actual
del código (verificado) y lo que falta para cada una.

### 8.1 Multijugador en línea

**Qué ya existe:** `sim/game_server.py` tiene partidas con asientos remotos,
`/claim` para reclamar asiento, WebSocket por partida, persistencia en
PostgreSQL y `render.yaml` para desplegarlo. El frontend ya sabe jugar contra
él (`LiveClient`).

**Qué falta, en orden:**

1. **Ocultar información por jugador.** Hoy `_state_summary`
   (`sim/session_core.py`) devuelve a todos los mazos de todas las
   habitaciones (cartas y posición), el de Motemey y el de las cajas. Contra
   un servidor público, cualquiera lo lee desde la consola. Hay que filtrar
   por asiento lo que está boca abajo, y tests que lo comprueben.
2. **Asientos con dueño real.** Hoy un asiento se reclama con un `client_id`
   que elige el navegador, y `takeover=true` permite quitárselo a otro: es un
   modelo de confianza entre amigos. Hace falta un código de sala y un token
   por asiento emitido por el servidor.
3. **Endurecer el servidor:** CORS limitado a los orígenes de itch.io (hoy
   `allow_origins=["*"]`), límite de partidas y de requests por cliente, y
   expiración de salas.
4. **Desplegarlo por HTTPS/WSS** (itch.io solo deja llamar a APIs HTTPS).
5. **Lobby en el build de itch.io:** junto a la partida local, «Crear sala» y
   «Unirse con código». El modo en línea usa el servidor como autoridad; el
   motor en el navegador sigue para jugar solo u hotseat.
6. **Reconexión:** cortes de red y pestañas cerradas a mitad de partida.

### 8.2 Móvil y pantalla táctil

**Estado actual:** el tablero solo escucha eventos de mouse (`mousedown`,
`mousemove`, `click`, `wheel` en `_bindInput`). Un toque se convierte en clic,
pero no se puede arrastrar la cámara ni hacer zoom, y la consulta de reglas
con «Mayús + clic» no existe en táctil. Bajo 900 px de ancho la interfaz se
amontona.

**Qué falta:**

1. **Entrada táctil** con Pointer Events: tocar para moverse, arrastrar con un
   dedo para la cámara, pellizcar para el zoom y mantener pulsado para
   consultar la regla de una sala.
2. **Interfaz para pantallas chicas:** fichas de jugadores plegables, barra de
   acciones como panel inferior, crónica como cajón, y objetivos táctiles de
   44 px o más. Debe funcionar en vertical y en horizontal.
3. **Probar en dispositivos reales:** Safari en iOS (el WebKit no se pudo
   probar en esta máquina) y Chrome en Android. Hay que medir el arranque del
   motor y la memoria, y avisar que la primera carga baja unos 6 MB de datos
   móviles.
4. **En itch.io:** marcar *Mobile friendly* y elegir la orientación.

### 8.3 Después del release (no bloquea)

- **Textos del catálogo de reglas:** algunas reglas muestran identificadores
  técnicos entre paréntesis (p. ej. `USE_OBJECT`, `get_legal_actions`). Vienen
  de `sim/rulebook.py`.
- **Mesa de análisis y visualizador de red:** están ocultos en el build de
  itch.io (son herramientas de playtest); siguen en la versión con servidor.
