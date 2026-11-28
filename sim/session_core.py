"""
sim/session_core.py — Núcleo de una partida, sin servidor HTTP.

POR QUÉ EXISTE
--------------
`sim/game_server.py` (FastAPI) y el build jugable de itch.io (el engine corre
en el navegador con Pyodide, ver `sim/browser_api.py`) tienen que hacer
EXACTAMENTE lo mismo: crear la partida, aplicar un paso, mover a los bots y
resumir el estado para el frontend. Si cada uno tuviera su copia, los dos
divergirían — el problema que la regla de oro del repo existe para evitar.

Este módulo solo depende de `engine/` y `sim/` (biblioteca estándar), así que
importa igual en CPython y en Pyodide. Aquí no hay asyncio, ni locks, ni
WebSocket: eso queda en cada transporte.
"""

from __future__ import annotations

import copy
import dataclasses
from typing import Any, Dict, Optional, Tuple

from engine.actions import Action, ActionType
from engine.config import Config
from engine.inventory import get_inventory_limits
from engine.legality import get_legal_actions
from engine.rng import RNG
from engine.state import GameState
from engine.tension import tension_T
from engine.transition import step
from sim.metrics import transition_record
from sim.runner import make_smoke_state

# Cuántos pasos atrás puede deshacer el espectador ("back")
MAX_SNAPSHOTS = 200

# Modelo PPO por defecto del servidor (models/ está gitignored).
DEFAULT_PPO_MODEL = "models/maskable_ppo_carcosa_final_20260805_154245.zip"

VALID_PIDS = ("P1", "P2", "P3", "P4")


class SessionError(ValueError):
    """Error de petición (el transporte lo traduce a HTTP 400)."""


def _active_actor(state: GameState) -> str:
    """Devuelve el actor que debe actuar en este momento."""
    if state.phase == "KING":
        return "KING"
    # CANON Fix #A: Sacrifice Interrupt — el actor activo puede ser distinto del turn_pos
    pending_sacrifice = state.flags.get("PENDING_SACRIFICE_CHECK")
    if pending_sacrifice:
        if isinstance(pending_sacrifice, list):
            if pending_sacrifice:
                return str(pending_sacrifice[0])
        else:
            return str(pending_sacrifice)
    return str(state.turn_order[state.turn_pos])


def _json_safe(value: Any) -> Any:
    """Convierte recursivamente a tipos JSON-serializables (claves/objetos custom → str)."""
    if isinstance(value, dict):
        return {str(k): _json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [_json_safe(v) for v in value]
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return str(value)


def _state_summary(
    state: GameState, session: Optional[Dict[str, Any]] = None
) -> Dict[str, Any]:
    """Resumen serializable del estado para la respuesta API."""
    cfg = (session or {}).get("cfg") or Config()

    players: Dict[str, Any] = {}
    for pid, p in state.players.items():
        key_slots, obj_slots = get_inventory_limits(p)
        players[str(pid)] = {
            "sanity": p.sanity,
            "sanity_max": p.sanity_max,
            "keys": p.keys,
            "keys_capacity": key_slots,
            "object_slots": obj_slots,
            "room": str(p.room),
            "objects": list(p.objects),
            "role_id": p.role_id,
            "statuses": [s.status_id for s in p.statuses],
            "remaining_actions": state.remaining_actions.get(pid, 0),
            "shield": getattr(p, "shield", 0),
            "at_minus5": getattr(p, "at_minus5", False),
            "free_move_used_this_turn": getattr(p, "free_move_used_this_turn", False),
            "double_roll_used_this_turn": getattr(
                p, "double_roll_used_this_turn", False
            ),
            "soulbound_items": list(getattr(p, "soulbound_items", [])),
            "object_charges": dict(getattr(p, "object_charges", {})),
            "object_slots_penalty": getattr(p, "object_slots_penalty", 0),
        }

    summary = {
        "umbral_node": str(cfg.UMBRAL_NODE),
        "requested_bot_policy": (session or {}).get("requested_bot_policy"),
        "effective_bot_policy": (session or {}).get("effective_bot_policy"),
        "game_over": state.game_over,
        "outcome": state.outcome,
        "round": state.round,
        "phase": state.phase,
        "active_actor": _active_actor(state),
        "players": players,
        "monsters": [
            {
                "id": str(m.monster_id),
                "monster_id": str(m.monster_id),
                "room": str(m.room),
                # Floor is encoded in room name: "F1_R2" → floor 1
                "floor": int(str(m.room).split("_")[0][1:])
                if str(m.room).startswith("F")
                else 1,
                # Rondas restantes de stun del monstruo (engine truth:
                # MonsterState.stunned_remaining_rounds). El Rey de Amarillo
                # es inmune y permanece en 0.
                "stunned_remaining_rounds": int(
                    getattr(m, "stunned_remaining_rounds", 0)
                ),
            }
            for m in state.monsters
        ],
        "rooms": {
            str(rid): {
                "special_card_id": r.special_card_id,
                "special_revealed": r.special_revealed,
                "special_destroyed": r.special_destroyed,
                "deck": {
                    "cards": [str(c) for c in r.deck.cards],
                    "top": r.deck.top,
                }
                if r.deck
                else None,
            }
            for rid, r in state.rooms.items()
        },
        # P3-1: Motemey deck for frontend deck counters
        "motemey_deck": {
            "cards": [str(c) for c in state.motemey_deck.cards],
            "top": state.motemey_deck.top,
        }
        if state.motemey_deck
        else None,
        "king_floor": state.king_floor,
        # Tensión T: valor REAL del engine (engine/tension.py::tension_T),
        # no una aproximación del cliente. El frontend lee esto en vez de
        # derivar T; así HALI y el motor coinciden.
        "tension_T": float(tension_T(state, cfg)),
        # Estado real de las cajas (engine truth: GameState.boxes /
        # box_at_room). Cada box expone su mazo para que un lector externo
        # reconstruya qué mazo sirve a cada sala.
        "boxes": {
            str(bid): {
                "box_id": str(b.box_id),
                "deck": {
                    "cards": [str(c) for c in b.deck.cards],
                    "top": b.deck.top,
                },
            }
            for bid, b in state.boxes.items()
        },
        # Mapeo sala → box activa (engine truth: GameState.box_at_room).
        "box_at_room": {str(rid): str(bid) for rid, bid in state.box_at_room.items()},
        "action_log": _json_safe(list(state.action_log)),
        # Estado global que el frontend necesita para render fiel al canon
        "flags": _json_safe(dict(state.flags)),
        "pending_motemey_choice": _json_safe(state.pending_motemey_choice)
        if state.pending_motemey_choice
        else None,
        "movement_blocked_players": [str(x) for x in state.movement_blocked_players],
        "tue_tue_revelations": state.tue_tue_revelations,
        "salon_belleza_uses": state.salon_belleza_uses,
        "false_king_floor": state.false_king_floor,
        "king_vanished_turns": state.king_vanished_turns,
        "keys_destroyed": state.keys_destroyed,
        "keys_total": getattr(cfg, "KEYS_TOTAL", 6),
        "keys_to_win": getattr(cfg, "KEYS_TO_WIN", 4),
        "ring_activated_by": str(state.ring_activated_by)
        if state.ring_activated_by
        else None,
        "chambers_book_holder": str(state.chambers_book_holder)
        if state.chambers_book_holder
        else None,
        "chambers_tales_attached": state.chambers_tales_attached,
        "taberna_used_this_turn": {
            str(k): bool(v) for k, v in state.taberna_used_this_turn.items()
        },
        "armory_storage": {
            str(k): [str(i) for i in v] for k, v in state.armory_storage.items()
        },
        # Escaleras por piso: sin esto el frontend no puede renderizar la conectividad
        # vertical canónica (canon 4.2). {"1": "F1_R1", ...}
        "stairs": {str(f): str(rid) for f, rid in state.stairs.items()},
    }

    if session is not None:
        summary["seats"] = {
            "humans": sorted(str(x) for x in session.get("human_ids", set())),
            "bots": sorted(str(x) for x in session.get("bot_ids", set())),
            "claims": dict(session.get("seat_claims", {})),
        }
        summary["saved_to"] = session.get("saved_to")
        summary["seed"] = session.get("seed")
        # [STEP] Control de espectador: modo ("auto"|"step") y estado del loop
        summary["spectator_mode"] = session.get("spectator_mode", "auto")
        summary["paused"] = bool(session.get("paused", False))
        # Contador monotónico: el frontend descarta estados que lleguen fuera de orden
        # (la respuesta HTTP de /act y los broadcasts WS viajan por canales distintos).
        summary["step"] = session.get("step_idx", 0)
        # Acción más reciente (para el visualizador de red en vivo, línea [092])
        la = session.get("last_action")
        if la is not None:
            summary["last_action"] = {
                "actor": la.get("actor"),
                "type": la.get("type"),
                "data": la.get("data", {}),
            }
        # [LIVE-ACT] Activaciones del último paso de bot (PPO). Se envía por WS
        # para que el frontend pinte el "cerebro" del bot en tiempo real.
        la_act = session.get("last_activations")
        if la_act is not None:
            summary["last_activations"] = la_act
        # [LIVE-ACT] Nombres de acciones (27) para etiquetar logits
        an = session.get("action_names")
        if an is not None:
            summary["action_names"] = an

    return summary


# ── Crear la partida ──────────────────────────────────────────────────────────


def new_session(req: Any) -> Dict[str, Any]:
    """Crea la sesión de una partida nueva (sin avanzar bots).

    `req` es cualquier objeto con los atributos de `StartRequest` (el modelo
    pydantic del servidor o un SimpleNamespace en el navegador).

    Asientos: players_config = [{pid, roleId?, control}] con control:
      - "local":  humano en el navegador del host (hotseat)
      - "remote": humano que se unirá desde otro navegador (amigo)
      - "bot":    IA (policy configurable)
    Compat: si players_config viene vacío, `players` = lista de humanos (todos locales).

    Roles: draw_mode = RANDOM_UNIQUE (canónico) | FIXED | RANDOM_WITH_REPLACEMENT.
    En FIXED, roleId por asiento se respeta si viene en players_config.
    """
    cfg = Config()

    draw_mode = (getattr(req, "draw_mode", "") or "").upper()
    if draw_mode in ("FIXED", "RANDOM_UNIQUE", "RANDOM_WITH_REPLACEMENT"):
        cfg = dataclasses.replace(cfg, ROLE_DRAW_MODE=draw_mode)

    human_ids: set = set()
    local_ids: set = set()
    explicit_roles: Dict[str, str] = {}

    players_config = list(getattr(req, "players_config", None) or [])
    if players_config:
        for pc in players_config:
            pid = str(pc.get("pid", ""))
            if pid not in VALID_PIDS:
                continue
            control = str(pc.get("control", "")).lower()
            if not control:
                control = "local" if pc.get("isHuman") else "bot"
            if control in ("local", "human", "yo"):
                human_ids.add(pid)
                local_ids.add(pid)
            elif control in ("remote", "friend", "amigo"):
                human_ids.add(pid)
            role_id = pc.get("roleId") or pc.get("role_id")
            if role_id:
                explicit_roles[pid] = str(role_id).upper()
    else:
        # Igual que StartRequest: solo si no viene. Una lista vacía explícita
        # significa 0 humanos (partida 100% bots), no 4.
        players = getattr(req, "players", None)
        if players is None:
            players = list(VALID_PIDS)
        human_ids = {p for p in players if p in VALID_PIDS}
        local_ids = set(human_ids)

    seed = int(getattr(req, "seed", 1))
    # Siempre crear estado completo (4 jugadores). El engine lo requiere.
    state = make_smoke_state(seed=seed, cfg=cfg)

    # Roles explícitos del lobby (solo en FIXED: asignación determinista elegida por el host)
    if draw_mode == "FIXED" and explicit_roles:
        from engine.roles import get_sanity_max, get_starting_items
        from engine.catalogs.roles import ROLE_CATALOG

        for pid_obj, p in state.players.items():
            role = explicit_roles.get(str(pid_obj))
            if role and role in ROLE_CATALOG and role != p.role_id:
                p.role_id = role
                p.sanity_max = get_sanity_max(role)
                p.sanity = p.sanity_max
                p.objects = list(get_starting_items(role))
        state.roles_assigned = {str(pid): p.role_id for pid, p in state.players.items()}

    # RNG independiente para gameplay (igual que runner.py)
    game_rng = RNG(seed)

    all_ids = [str(pid) for pid in state.players.keys()]
    bot_ids = [pid for pid in all_ids if pid not in human_ids]

    # Validación: debe haber al menos un jugador (humano o bot).
    # Permitimos 0 humanos (partida 100% bots = modo espectador en vivo).
    if not human_ids and not bot_ids:
        raise SessionError("Debe haber al menos un jugador (humano o bot).")

    seat_claims: Dict[str, str] = {}
    client_id = getattr(req, "client_id", None)
    if client_id:
        # El host reclama TODOS los asientos humanos (local + remote) al
        # crear la partida: así puede jugar hotseat completo (P1→P2→P3→P4).
        # Un amigo remoto puede hacer takeover vía POST /claim (takeover=true).
        for pid in human_ids:
            seat_claims[pid] = client_id

    return {
        "state": state,
        "rng": game_rng,
        "cfg": cfg,
        "seed": seed,
        "records": [],
        "step_idx": 0,
        # [STEP-BACK] Snapshots por paso (state+rng PRE-paso).
        "snapshots": {},
        "human_ids": human_ids,
        "bot_ids": set(bot_ids),
        "has_human": bool(human_ids),
        "seat_claims": seat_claims,
        "saved_to": None,
        # [092] Andamiaje PPO: se guarda el request para que la carga de
        # políticas lea bot_policy/ppo_model_path sin acoplar la firma.
        "start_request": req,
        # [STEP] Modo espectador: "auto" (ritmo humano) o "step" (pausado).
        "spectator_mode": str(getattr(req, "spectator_mode", "auto") or "auto").lower(),
        "paused": False,
        # [STEP] "manual_resume"=true → el usuario pulsó ▶ Auto: el loop de
        # modo step NO se re-pausa tras cada paso (corre hasta que pausen).
        "manual_resume": False,
    }


# ── Aplicar un paso ───────────────────────────────────────────────────────────


def apply_step(
    session: Dict[str, Any],
    actor: str,
    action_type: str,
    action_data: Dict[str, Any],
    policy_label: str,
) -> GameState:
    """Ejecuta un step, registra la transición, retorna el nuevo estado.

    Antes de mutar el estado, guarda un snapshot de (state, rng) en
    session["snapshots"] indexado por el step_idx ANTES del paso, para poder
    deshacer ("back") sin re-ejecutar la política del bot.

    `step()` valida legalidad: una acción ilegal levanta ValueError.
    """
    state: GameState = session["state"]
    rng: RNG = session["rng"]
    cfg: Config = session["cfg"]
    step_idx: int = session["step_idx"]

    # [STEP-BACK] Snapshot del estado PRE-paso (deepcopy: engine nunca
    # re-utiliza estas copias, solo las restaura en back).
    if session.get("snapshots") is not None:
        session["snapshots"][step_idx] = {
            "state": state.clone(),
            "rng": session.pop("pre_choice_rng", copy.deepcopy(rng)),
        }
        # Ventana de deshacer acotada: sin poda, una partida larga (miles de
        # pasos de bots) acumula un deepcopy del estado por paso y se come la
        # memoria. 200 pasos atrás es de sobra para revisar.
        for old in [k for k in session["snapshots"] if k <= step_idx - MAX_SNAPSHOTS]:
            session["snapshots"].pop(old, None)

    at = ActionType(action_type)
    action = Action(actor=actor, type=at, data=action_data)
    next_state = step(state, action, rng, cfg)

    action_dict: Dict[str, Any] = {
        "actor": actor,
        "type": action_type,
        "data": action_data,
    }
    if action_type == "KING_ENDROUND" and rng.last_king_d6 is not None:
        action_dict["d6"] = rng.last_king_d6
        # Anotar d6/d4 en la entrada del action_log para que el frontend pueda
        # desglosar la fase del Rey (el engine no los incluye en su log).
        if (
            next_state.action_log
            and next_state.action_log[-1].get("type") == "KING_ENDROUND"
        ):
            next_state.action_log[-1]["d6"] = rng.last_king_d6
            if rng.last_king_d4 is not None:
                next_state.action_log[-1]["d4"] = rng.last_king_d4

    record = transition_record(state, action_dict, next_state, cfg, step_idx)
    record["policy"] = policy_label
    session["last_action"] = action_dict  # para el visualizador de red en vivo ([092])

    session["records"].append(record)
    session["state"] = next_state
    session["step_idx"] = step_idx + 1
    return next_state


def undo_step(session: Dict[str, Any]) -> bool:
    """Deshace el último paso restaurando su snapshot. False si no hay."""
    idx = session["step_idx"]
    snap = session["snapshots"].get(idx - 1)
    if snap is None:
        return False
    session["state"] = snap["state"]
    session["rng"] = snap["rng"]
    session["step_idx"] = idx - 1
    # El último record es el del paso que deshacemos: quitar también
    # last_action para que el visualizador de red no pinte un paso que ya no existe.
    if session["records"]:
        session["records"].pop()
    session.pop("last_action", None)
    session.pop("last_activations", None)
    # Poda: descartar snapshots que apuntan al futuro deshecho
    for k in [x for x in session["snapshots"] if x >= session["step_idx"]]:
        session["snapshots"].pop(k, None)
    return True


# ── Bots ──────────────────────────────────────────────────────────────────────


def load_bot_policies(session: Dict[str, Any]) -> Tuple[Any, Any]:
    """Carga (rey, bots) según lo pedido al crear la partida.

    PPO/COMMITTEE necesitan torch y el modelo en disco; si fallan (o en el
    navegador, donde no hay torch) se cae a GOAL y se anota la política
    efectiva en la sesión para que el frontend la muestre tal cual.
    """
    from sim.policies import get_king_policy, get_player_policy

    cfg: Config = session["cfg"]
    kpol = get_king_policy(getattr(cfg, "KING_POLICY", "RANDOM"), cfg)
    # [092]/[093] Política de bots = TECHO REAL 23.0% (COMMITTEE v5).
    # Default: PPO con models/maskable_ppo_carcosa_final_20260805_154245.zip
    # (modelo 23.0% real, no el FALSIFICADO de jitter 20260806_185139).
    # Si se pide GOAL explícitamente en el request, se respeta (override abajo).
    req = session.get("start_request")
    bot_policy_name = "PPO"
    model_path = getattr(req, "ppo_model_path", None) or DEFAULT_PPO_MODEL
    req_bot_policy = str(getattr(req, "bot_policy", "PPO") or "PPO").upper()
    session["requested_bot_policy"] = req_bot_policy
    if req_bot_policy in ("GOAL", "RANDOM"):
        bot_policy_name = req_bot_policy
        model_path = None
    elif req_bot_policy in ("PPO", "COMMITTEE") and model_path:
        bot_policy_name = req_bot_policy
    try:
        ppol = get_player_policy(bot_policy_name, cfg, model_path=model_path)
    except Exception as e:
        print(
            f"[AUTO_ADVANCE] No se pudo cargar policy '{bot_policy_name}': {e}. "
            f"Usando GOAL."
        )
        ppol = get_player_policy("GOAL", cfg)
        bot_policy_name = "GOAL"
    session["effective_bot_policy"] = bot_policy_name
    # [LIVE-ACT] Nombres de acciones para el visualizador de activaciones
    act_names = getattr(ppol, "_action_types", None)
    if act_names is not None:
        session["action_names"] = [str(at.value) for at in act_names]
    return kpol, ppol


def bot_step(session: Dict[str, Any], kpol: Any, ppol: Any) -> bool:
    """Ejecuta UN paso del actor activo (Rey o bot).

    Devuelve False si no se pudo avanzar (la acción del bot y el END_TURN de
    respaldo fueron ilegales): el llamador debe detener su loop.
    """
    state: GameState = session["state"]
    actor: str = _active_actor(state)
    rng: RNG = session["rng"]
    session["pre_choice_rng"] = copy.deepcopy(rng)
    try:
        if actor == "KING":
            action = kpol.choose(state, rng)
            legal = get_legal_actions(state, "KING")
            if action not in legal:
                action = (
                    legal[0]
                    if legal
                    else Action(actor="KING", type=ActionType.KING_ENDROUND, data={})
                )
            apply_step(session, "KING", action.type.value, action.data, "bot_king")
        else:
            action = ppol.choose(state, rng)
            # [LIVE-ACT] Capturar activaciones del policy PPO (si el policy
            # las expone; las heurísticas tipo GOAL no tienen).
            session["last_activations"] = getattr(ppol, "last_activations", None)
            legal = get_legal_actions(state, actor)
            if action not in legal:
                action = (
                    legal[0]
                    if legal
                    else Action(actor=actor, type=ActionType.END_TURN, data={})
                )
            apply_step(session, actor, action.type.value, action.data, "bot")
    except ValueError as e:
        # Bot eligió acción ilegal y el fallback también falló: forzar END_TURN
        print(f"[AUTO_ADVANCE] Illegal bot action for {actor}: {e}. Forcing END_TURN.")
        try:
            apply_step(session, actor, "END_TURN", {}, "bot_fallback")
        except ValueError as e2:
            print(
                f"[AUTO_ADVANCE] END_TURN also illegal for {actor}: {e2}. Stopping loop."
            )
            return False
    return True


def needs_bot(session: Dict[str, Any]) -> bool:
    """True si el actor activo no es humano y la partida sigue viva."""
    state: GameState = session["state"]
    if state.game_over:
        return False
    human_ids: set = session.get("human_ids", set())
    has_human: bool = session.get("has_human", bool(human_ids))
    return not (has_human and _active_actor(state) in human_ids)
