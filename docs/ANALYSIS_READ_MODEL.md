# Modelo de lectura en vivo para análisis (ANALYSIS_READ_MODEL)

Documento del modelo de lectura que expone `GET /state` (y el WS del
espectador) vía `_state_summary` en `sim/game_server.py`. Sirve para analizar
partidas como novato frente al creador: todo lo que se lee aquí sale del
MOTOR (`engine/`), nunca de una aproximación del cliente.

## Principio

- **El engine es la única fuente de verdad en runtime.** Este modelo solo
  *serializa* lo que ya existe en `GameState`; no calcula reglas ni balance.
- **Sin valores inventados.** Cada campo serializado se verifica en
  `tests/test_analysis_read_model.py` contra el valor que produce el engine en
  el mismo estado. Si el motor cambia, el test lo caza.
- **Read-only.** `_state_summary` no muta el estado; hay un test que compara
  un `deepcopy` antes/después.

## Campos añadidos

Todos van anidados bajo `state` en `GET /state/{gid}` (el handler devuelve
`{"game_id":..., "state": _state_summary(...)}`). El WS `/ws/{gid}/observer`
manda el mismo dict plano en `data.state`.

| Campo | Tipo | Fuente del engine | Notas |
|---|---|---|---|
| `state.tension_T` | `float` (0..1) | `engine/tension.py::tension_T(state, cfg)` | Tensión **real**, no la aproximación que HALI derivaba en cliente (`view.T`). Se calcula con el `cfg` de la sesión si existe, si no con `Config()`. |
| `state.monsters[].stunned_remaining_rounds` | `int` | `MonsterState.stunned_remaining_rounds` | Rondas restantes de stun por monstruo. El Rey de Amarillo es inmune → siempre 0. Cada entrada de monstruo ya traía `id`/`monster_id`/`room`/`floor`. |
| `state.boxes` | `dict[str, {box_id, deck:{cards, top}}]` | `GameState.boxes` (`Dict[str, BoxState]`) | Estado real de las cajas; cada box expone su mazo (`cards` como strings, `top` int). |
| `state.box_at_room` | `dict[room_id, box_id]` | `GameState.box_at_room` (`Dict[RoomId, str]`) | Mapeo sala → box activa. Consistente: cada sala apunta a una box presente en `state.boxes`. |

## Tensión — de aproximación a verdad

Antes, HALI aproximaba la tensión en el cliente a partir del estado resumido
(`hali-main.js`: `view.T || 0.1`). Eso podía discrepar del motor. Ahora el
summary emite `tension_T` calculado por `engine.tension.tension_T`, que pondera
`P_sanity`, `P_round`, `P_mon`, `P_keys`, `P_crown`, `P_umbral`, `P_debuff` y
`P_king_risk` con los pesos de `Config` y una sigmoide. El frontend puede leer
este valor directamente en vez de derivarlo.

## Stun de monstruos

`MonsterState.stunned_remaining_rounds` es la verdad: contundente deja 2,
liberación de trampa 1, y se decrementa cada ronda en
`engine/systems/monsters.py`. El backend antes **no** exponía este dato; el
summary ahora lo incluye por monstruo. El Rey de Amarillo permanece en 0
(inmune al stun).

> Nota de deuda conocida (no tocar aquí): `GameState.from_dict` sigue sin
> restaurar `monsters[].stunned_remaining_rounds` ni
> `players[].role_id/double_roll/free_move` al recuperar una sesión de disco.
> El modelo de lectura refleja fielmente el estado **en memoria**; la pérdida
> ocurre en la restauración, no en la serialización.

## Cajas y box_at_room

Las cajas (`BoxState`) son el mecanismo por el que un mazo rota de sala en sala
(`engine/boxes.py`, `rotate_boxes_intra_floor` en `engine/systems/king.py`).
`box_at_room` dice qué box sirve cada sala ahora mismo; `boxes` da el contenido
de cada una. Un lector externo puede reconstruir "qué mazo está en esta sala"
sin adivinar: `boxes[box_at_room[room]].deck`.

## Alcance / límites

- Este es un **modelo de lectura** para análisis. No cambia ninguna regla, ni
  balance, ni legalidad.
- `GET /state` sigue emitiendo `special_card_id` y los mazos completos de todas
  las salas (reveladas o no). El modelo de lectura es fiel al engine pero
  **no** filtra información oculta: es un límite conocido, no una capacidad de
  ocultar identidad desde el servidor.

## Verificación

```bash
cd ~/.hermes/workspace/ACTIVE/CARCOSA
.venv/bin/python -m pytest tests/test_analysis_read_model.py -q
```

Los tests comparan cada campo serializado contra el valor del engine en el
mismo estado (oráculo = motor), y comprueban que `_state_summary` es read-only
(deepcopy antes/después) e idempotente.
