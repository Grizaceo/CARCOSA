# Evidencia — Catalogo de reglas consultable (punto 1)

- **version**: v1.0
- **owner**: backend
- **verifier**: qa
- **fecha**: 2026-10-07
- **repo**: `/home/gris96/.hermes/workspace/ACTIVE/CARCOSA`
- **rama**: `main` — HEAD `8396a51c`
- **contrato**: `docs/RULES_LOOKUP.md`

---

## 1. Alcance

| Archivo | Accion |
|---|---|
| `sim/rulebook.py` | NUEVO — catalogo estatico + API de consulta |
| `sim/game_server.py` | MODIFICADO — `GET /rulebook` + 1 import |
| `tests/test_rulebook.py` | NUEVO — 72 tests (contrato + fidelidad) |

No se toco `engine/`, bots, configuracion, documentacion ni frontend. Sin commit, sin push.

---

## 2. Entregable

`GET /rulebook` devuelve `schema_version: 1`, `source_note` y 64 entradas.

```
kinds:   object 16 | status 10 | monster 8 | omen 4 | event 10 | role 6 | room 10
status:  implemented 57 | partial 6 | reference_only 1
ids unique: True
physical.status == "unverified" en las 64 entradas: True
GET /rulebook/import -> 404 (no es ruta contractual)
```

### Editorial aplicada

- `implemented` — efecto verificado ejecutando el motor.
- `partial` — hay camino ejecutable pero incompleto; el texto declara que parte falta.
- `reference_only` — existe en el catalogo del motor pero **no** tiene handler.

Discrepancias motor-comentario resueltas a favor del handler y documentadas en `exceptions`:

| Entrada | Comentario del catalogo | Comportamiento real |
|---|---|---|
| `COMPASS` | "+1 movimiento gratis" | Solo reubica en el pasillo |
| `SANIDAD` |Solo cura | Cura por turno + `DISCARD_SANIDAD` limpia estados |
| `ENVENENADO` | Pierde cordura | Reduce el maximo de forma permanente |
| `TUE_TUE` | Monstruo con ficha | Progresivo, **sin** ficha en tablero |
| `RING` | No descartable | `is_soulbound=False`; su efecto lo activa `CROWN` |
| `TANK` | Escudo + desvio de dano | Solo bloquea meditacion |

### Huecos reales del motor documentados (no inventados)

- `PORTABLE_STAIRS` → `partial`. `engine/systems/player.py` llama `transition.consume_object`, simbolo inexistente en `engine/transition.py`; la accion lanza `AttributeError`. **No corregido**: `engine/` esta fuera de alcance.
- `ROPE` → `reference_only`. En `OBJECT_CATALOG` pero sin handler.
- `TANK`, `PSYCHIC`, `TREASURE_SCROLL`, `TREASURE_PENDANT`, `RING` → `partial`.

---

## 3. RED (TDD, previo a implementar)

### 3.1 Modulo ausente

```
$ .venv/bin/python -m pytest tests/test_rulebook.py -q
ImportError while importing test module 'tests/test_rulebook.py'.
tests/test_rulebook.py:21: in <module>
    from sim.rulebook import (  # noqa: E402
E   ModuleNotFoundError: No module named 'sim.rulebook'
1 error in 0.15s
EXIT=2
```

### 3.2 Endpoint inexistente

Con el catalogo ya escrito pero **antes** de anadir la ruta, la capa de contrato cayo en rojo:

```
FAILED tests/test_rulebook.py::TestEndpoint::test_rulebook_endpoint
8 failed, 64 passed, 4 warnings in 0.54s
EXIT=1
```

Los otros 7 fallos de esa tanda eran expectativas mias que el motor contradecía (umbrales de omen, semillas d6, API de Deck). Se ajustaron los tests al motor, nunca al revés.

---

## 4. VERDE

```
$ .venv/bin/python -m pytest tests/test_rulebook.py -q --no-header --tb=line -p no:warnings
........................................................................ [100%]
72 passed in 0.36s
```

### Suite completa (sin regresiones)

```
$ .venv/bin/python -m pytest -q --no-header -p no:warnings
1 failed, 518 passed in 10.71s
FAILED tests/test_smoke_pipeline.py::test_smoke_pipeline
```

**`test_smoke_pipeline` es preexistente, NO lo causo este trabajo.** Verificado revirtiendo
`sim/game_server.py` a HEAD:

```
$ git checkout -- sim/game_server.py
$ .venv/bin/python -m pytest tests/test_smoke_pipeline.py -q
1 failed in 5.08s      # mismo fallo sin ninguno de mis cambios
```

Causa: `RuntimeError: mat1 and mat2 shapes cannot be multiplied (8x24 and 167x128)` — dim
de observacion obsoleto en el modelo SB3, fuera de alcance.

---

## 5. Fidelidad: los tests LLAMAN al motor

Ningun `effect` se acepta por busqueda textual. La capa 2 ejecuta el motor y compara.
Ejemplos de lo que queda demostrado:

- `COMPASS` mueve al pasillo del piso actual y se consume; no da accion extra.
- `BLUNT` aturde 2 rondas; el Rey de Amarillo queda **inmune**; Criatura de Hielo y
  Arana Bebe se **eliminan**. El rol Luchador lo usa con coste 0.
- `MALDITO` penaliza a otros del **mismo piso** (no habitacion) y no al portador.
- `VANIDAD` anade 1 a cada perdida; `ENVENENADO` reduce el maximo de forma acumulativa.
- `PARANOIA` bloquea entrar donde hay otro paranoico, pero deja el resto de pasos libres.
- `TRAPPED` ofrece **solo** `ESCAPE_TRAPPED`; `MOVIMIENTO_BLOQUEADO` deja las demas acciones.
- `REFLEJO_AMARILLO` resuelve contra el **mismo handler** que `GOLPE_AMARILLO`.
- `HAY_CADAVER` no es evento amarillo: la Proteccion Amarillo no lo anula.
- Presagios: umbral real `total = d6 + cordura`, `<= 1` rama baja, `>= 2` rama alta.
- Sala: Taberna y Motemey coste 0; Puertas de Amarillo coste 1 y cobra 1 al objetivo.

Determinismo: `rng_d6(n)` usa semillas cuya **primera** tirada da exactamente `n`
({1:2, 2:1, 3:7, 4:9, 5:5, 6:19}), asi que las ramas por total no dependen del azar.

---

## 6. Provenancia

Fuente actual: **el motor** (`engine/` en este commit). Frontend y PDF legacy no son fuente.

`source_note` declara explicitamente:
- que el catalogo refleja la implementacion digital vigente;
- que el texto fisico **no esta incorporado como fuente verificable**;
- que `docs/archive/Carcosa_Libro_Tecnico_v0_1_extracted.md`,
  `docs/archive/Carcosa_Canon_P0_extracted.md`,
  `docs/releases/Carcosa_Reglas_PnP_html_artefacto.md` y los PDF legacy existen pero
  **no han sido cotejados ni aprobados** contra las cartas vigentes, por lo que no se
  usan como fuente de efectos;
- que en replay esto describe la implementacion actual y no certifica la version del
  motor que grabo el archivo.

**No se afirma que no exista documento fisico alguno.** Nota fisica en las 64 entradas:
> "Pendiente de cotejo con las cartas/reglas fisicas vigentes de los creadores."

Un test lo blinda (`test_source_note_present`): falla si el texto dice "no existe" o
"inexistente", y exige que mencione "cotejo".

---

## 7. Seguridad

Sin credenciales, tokens, contrasenas, connection strings ni secretos en los tres
archivos: `[REDACTED]`. `TestClient(app)` se usa **sin lifespan**, asi que la suite no
restaura ni persiste sesiones.

---

## 8. Verificacion independiente (para qa)

```
cd /home/gris96/.hermes/workspace/ACTIVE/CARCOSA
.venv/bin/python -m pytest tests/test_rulebook.py -q --no-header
.venv/bin/python -c "
from fastapi.testclient import TestClient
from sim.game_server import app
b = TestClient(app).get('/rulebook').json()
ids = [e['id'] for e in b['entries']]
print(b['schema_version'], len(ids), len(set(ids)))
print(all(e['physical']['status']=='unverified' for e in b['entries']))
"
```

Comprobaciones sugeridas mas alla de la suite:
- `grep -c 'reference_only' sim/rulebook.py` y comprobar que `ROPE` no tiene handler.
- `grep 'consume_object' engine/systems/player.py engine/transition.py` → confirmar que
  el bug de `PORTABLE_STAIRS` sigue vivo (si alguien lo arregla, la entrada debe
  pasar a `implemented`; `test_portable_stairs_action_is_broken_in_engine` lo delata).
- Revisar `exceptions` de las 6 entradas `partial` y decidir si el motor debe completarlas.