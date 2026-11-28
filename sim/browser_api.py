"""
sim/browser_api.py — La API del game_server, servida dentro del navegador.

POR QUÉ EXISTE
--------------
itch.io sirve los juegos HTML5 desde su CDN: no hay proceso Python. Para que
el juego sea JUGABLE ahí (no solo un visor), el engine corre en el navegador
con Pyodide (CPython compilado a WebAssembly) dentro de un Web Worker, y el
frontend HALI le habla con las mismas rutas que a `sim/game_server.py`.

Toda la lógica de partida viene de `sim/session_core.py`, la MISMA que usa el
servidor: aquí solo se traduce "método + ruta + JSON" a esas funciones. Las
reglas siguen viviendo en `engine/` (regla de oro del repo).

Diferencias con el servidor, todas de transporte:
  · Sin auto-avance dentro de /act ni /start: el cliente JS pide los pasos de
    bot de a uno (POST /bot_step) para mostrarlos a ritmo humano, como hace
    el WebSocket del servidor.
  · /save devuelve el JSONL (el navegador lo descarga), no escribe a disco.
  · /export y /import permiten retomar la partida tras recargar la página
    (sin el historial: la repetición cubre desde que se retomó).
  · /close libera la memoria de una partida que el cliente dejó.

Contrato: `handle(method, path, body_json) -> str` con
`{"status": int, "data": {...}}` serializado como JSON.
"""

from __future__ import annotations

import copy
import json
import random
import re
from types import SimpleNamespace
from typing import Any, Callable, Dict, Optional, Tuple

from engine.actions import ActionType
from engine.config import Config
from engine.legality import get_legal_actions
from engine.rng import RNG
from engine.state import GameState
from sim.metrics import write_jsonl_to_string
from sim.rulebook import get_rulebook
from sim.session_core import (
    SessionError,
    _state_summary,
    apply_step,
    bot_step,
    load_bot_policies,
    needs_bot,
    new_session,
    undo_step,
)

# En el navegador no hay torch: los bots usan la heurística GOAL. Se acepta
# RANDOM también; cualquier otra política pedida cae a GOAL.
BROWSER_BOT_POLICIES = ("GOAL", "RANDOM")
EXPORT_FORMAT = "carcosa-browser-session-v1"

_sessions: Dict[str, Dict[str, Any]] = {}
_policies: Dict[str, Tuple[Any, Any]] = {}


class ApiError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


def _session(game_id: str) -> Dict[str, Any]:
    s = _sessions.get(game_id)
    if s is None:
        raise ApiError(404, "Partida no encontrada: " + str(game_id))
    return s


def _bots(game_id: str) -> Tuple[Any, Any]:
    if game_id not in _policies:
        _policies[game_id] = load_bot_policies(_session(game_id))
    return _policies[game_id]


def _state_payload(game_id: str, **extra: Any) -> Dict[str, Any]:
    s = _session(game_id)
    st: GameState = s["state"]
    out = {
        "game_id": game_id,
        "state": _state_summary(st, s),
        "done": bool(st.game_over),
        "outcome": st.outcome,
        "step": s["step_idx"],
        "pending_bots": needs_bot(s),
    }
    out.update(extra)
    return out


# ── Endpoints ────────────────────────────────────────────────────────────────


def _start(body: Dict[str, Any]) -> Dict[str, Any]:
    policy = str(body.get("bot_policy") or "GOAL").upper()
    if policy not in BROWSER_BOT_POLICIES:
        policy = "GOAL"
    seed = body.get("seed")
    if seed is None:
        seed = random.randrange(1_000_000)
    req = SimpleNamespace(
        seed=int(seed),
        players=list(body.get("players") or ["P1", "P2", "P3", "P4"]),
        players_config=list(body.get("players_config") or []),
        draw_mode=str(body.get("draw_mode") or ""),
        client_id=body.get("client_id"),
        bot_policy=policy,
        ppo_model_path=None,
        spectator_mode=str(body.get("spectator_mode") or "auto"),
    )
    try:
        session = new_session(req)
    except SessionError as e:
        raise ApiError(400, str(e))
    game_id = "%08x" % random.getrandbits(32)
    if not session["human_ids"]:
        # Partida 100% bots: en modo "step" nace pausada (igual que el servidor).
        session["paused"] = session["spectator_mode"] == "step"
    _sessions[game_id] = session
    _bots(game_id)  # deja requested/effective_bot_policy en la sesión
    return _state_payload(game_id)


def _legal(game_id: str, actor: str) -> Dict[str, Any]:
    s = _session(game_id)
    try:
        actions = get_legal_actions(s["state"], actor)
    except Exception as e:  # noqa: BLE001 — mismo contrato que el servidor
        raise ApiError(400, str(e))
    return {
        "game_id": game_id,
        "actor": actor,
        "actions": [{"type": a.type.value, "data": a.data} for a in actions],
    }


def _act(body: Dict[str, Any]) -> Dict[str, Any]:
    game_id = str(body.get("game_id"))
    s = _session(game_id)
    actor = str(body.get("actor"))
    valid_actors = s.get("human_ids", set()) | s.get("bot_ids", set())
    if actor not in valid_actors:
        raise ApiError(403, f"Actor '{actor}' no pertenece a esta partida.")
    owner = s.get("seat_claims", {}).get(actor)
    if owner and owner != body.get("client_id"):
        raise ApiError(403, f"El asiento {actor} está controlado por otro jugador.")
    if s["state"].game_over:
        raise ApiError(400, "La partida ya terminó.")
    action_type = str(body.get("action_type"))
    try:
        ActionType(action_type)
    except ValueError:
        raise ApiError(400, "Tipo de acción desconocido: " + action_type)
    try:
        apply_step(s, actor, action_type, body.get("action_data") or {}, "human")
    except ValueError as e:
        raise ApiError(400, f"Acción ilegal: {e}")
    return _state_payload(game_id)


def _bot_step(body: Dict[str, Any]) -> Dict[str, Any]:
    """Un paso del Rey o de un bot. No hace nada si le toca a un humano."""
    game_id = str(body.get("game_id"))
    s = _session(game_id)
    # El cliente decide con la última respuesta que recibió: si entretanto
    # llegó una pausa (o un paso manual), este pedido ya no debe avanzar.
    if needs_bot(s) and not s.get("paused"):
        kpol, ppol = _bots(game_id)
        if not bot_step(s, kpol, ppol):
            raise ApiError(500, "El bot no encontró ninguna acción legal.")
        if s.get("spectator_mode") == "step" and not s.get("manual_resume"):
            s["paused"] = True
    return _state_payload(game_id)


def _advance(body: Dict[str, Any]) -> Dict[str, Any]:
    """Control del espectador (partidas 100% bots): step | back | resume | pause."""
    game_id = str(body.get("game_id"))
    s = _session(game_id)
    action = str(body.get("action") or "step").lower()
    if action not in ("step", "back", "resume", "pause"):
        raise ApiError(400, "action debe ser 'step', 'back', 'resume' o 'pause'.")
    if s["state"].game_over:
        raise ApiError(400, "La partida ya terminó.")
    if action == "back":
        s["paused"] = True
        s["manual_resume"] = False
        if not undo_step(s):
            raise ApiError(400, "No hay paso anterior que deshacer (estás en el paso inicial).")
    elif action == "step":
        s["manual_resume"] = False
        if needs_bot(s):
            kpol, ppol = _bots(game_id)
            if not bot_step(s, kpol, ppol):
                raise ApiError(500, "El bot no encontró ninguna acción legal.")
        s["paused"] = True
    elif action == "resume":
        s["paused"] = False
        s["manual_resume"] = True
    else:
        s["paused"] = True
        s["manual_resume"] = False
    return _state_payload(game_id, action=action, paused=bool(s.get("paused")))


def _claim(body: Dict[str, Any]) -> Dict[str, Any]:
    """Un solo navegador: el cliente que crea la partida ya tiene sus asientos."""
    game_id = str(body.get("game_id"))
    s = _session(game_id)
    claims = s.setdefault("seat_claims", {})
    client_id = body.get("client_id")
    for seat in body.get("seats") or []:
        if seat in s.get("human_ids", set()):
            claims[seat] = client_id
    return {
        "game_id": game_id,
        "claimed": [k for k, v in claims.items() if v == client_id],
        "seats": {
            "humans": sorted(s.get("human_ids", set())),
            "bots": sorted(s.get("bot_ids", set())),
            "claims": dict(claims),
        },
    }


def _close(game_id: str) -> Dict[str, Any]:
    """Libera una partida que el cliente ya no usa (historial + snapshots)."""
    _sessions.pop(game_id, None)
    _policies.pop(game_id, None)
    return {"game_id": game_id, "closed": True, "open_games": len(_sessions)}


def _save(game_id: str) -> Dict[str, Any]:
    s = _session(game_id)
    return {
        "game_id": game_id,
        "saved_to": None,
        "steps": len(s["records"]),
        "outcome": s["state"].outcome,
        "jsonl": write_jsonl_to_string(s["records"]),
    }


# ── Retomar tras recargar la página ──────────────────────────────────────────


def _export(game_id: str) -> Dict[str, Any]:
    """Estado mínimo para retomar: estado + RNG + asientos (sin historial).

    El historial de pasos (`records`) no viaja: pesa demasiado para
    localStorage. Tras retomar, "Guardar partida" exporta desde ese punto.
    """
    s = _session(game_id)
    rng: RNG = s["rng"]
    req = s.get("start_request")
    return {
        "format": EXPORT_FORMAT,
        "game_id": game_id,
        "seed": s["seed"],
        "step_idx": s["step_idx"],
        "state": s["state"].to_dict(),
        "rng": {
            "seed": rng.seed,
            "last_king_d6": rng.last_king_d6,
            "last_king_d4": rng.last_king_d4,
            "random_state": list(rng._r.getstate()) if rng._r else None,
        },
        "human_ids": sorted(s["human_ids"]),
        "bot_ids": sorted(s["bot_ids"]),
        "seat_claims": dict(s.get("seat_claims", {})),
        "draw_mode": getattr(req, "draw_mode", ""),
        "bot_policy": getattr(req, "bot_policy", "GOAL"),
        "spectator_mode": s.get("spectator_mode", "auto"),
    }


def _import(body: Dict[str, Any]) -> Dict[str, Any]:
    if body.get("format") != EXPORT_FORMAT:
        raise ApiError(400, "Formato de partida guardada desconocido.")
    game_id = str(body["game_id"])
    cfg = Config()
    draw_mode = str(body.get("draw_mode") or "").upper()
    if draw_mode in ("FIXED", "RANDOM_UNIQUE", "RANDOM_WITH_REPLACEMENT"):
        import dataclasses

        cfg = dataclasses.replace(cfg, ROLE_DRAW_MODE=draw_mode)
    r = body["rng"]
    rng = RNG(r["seed"])
    rng.last_king_d6 = r.get("last_king_d6")
    rng.last_king_d4 = r.get("last_king_d4")
    if r.get("random_state") and rng._r:
        st = list(r["random_state"])
        st[1] = tuple(st[1])
        rng._r.setstate(tuple(st))
    human_ids = set(body.get("human_ids") or [])
    _sessions[game_id] = {
        "state": GameState.from_dict(copy.deepcopy(body["state"])),
        "rng": rng,
        "cfg": cfg,
        "seed": body["seed"],
        "records": [],
        "step_idx": int(body.get("step_idx") or 0),
        "snapshots": {},
        "human_ids": human_ids,
        "bot_ids": set(body.get("bot_ids") or []),
        "has_human": bool(human_ids),
        "seat_claims": dict(body.get("seat_claims") or {}),
        "saved_to": None,
        "start_request": SimpleNamespace(
            bot_policy=str(body.get("bot_policy") or "GOAL"),
            ppo_model_path=None,
            draw_mode=draw_mode,
        ),
        "spectator_mode": str(body.get("spectator_mode") or "auto"),
        "paused": True if not human_ids else False,
        "manual_resume": False,
    }
    _policies.pop(game_id, None)
    _bots(game_id)
    return _state_payload(game_id)


# ── Router ───────────────────────────────────────────────────────────────────

_ROUTES: Tuple[Tuple[str, "re.Pattern[str]", Callable[..., Dict[str, Any]]], ...] = (
    ("POST", re.compile(r"^/start$"), lambda m, b: _start(b)),
    ("GET", re.compile(r"^/state/([^/]+)$"), lambda m, b: _state_payload(m[1])),
    ("GET", re.compile(r"^/legal/([^/]+)/([^/]+)$"), lambda m, b: _legal(m[1], m[2])),
    ("POST", re.compile(r"^/act$"), lambda m, b: _act(b)),
    ("POST", re.compile(r"^/bot_step$"), lambda m, b: _bot_step(b)),
    ("POST", re.compile(r"^/advance$"), lambda m, b: _advance(b)),
    ("POST", re.compile(r"^/claim$"), lambda m, b: _claim(b)),
    ("POST", re.compile(r"^/save/([^/]+)$"), lambda m, b: _save(m[1])),
    ("POST", re.compile(r"^/close/([^/]+)$"), lambda m, b: _close(m[1])),
    ("GET", re.compile(r"^/export/([^/]+)$"), lambda m, b: _export(m[1])),
    ("POST", re.compile(r"^/import$"), lambda m, b: _import(b)),
    ("GET", re.compile(r"^/rulebook$"), lambda m, b: get_rulebook()),
    ("GET", re.compile(r"^/games$"), lambda m, b: {"games": []}),
    ("GET", re.compile(r"^/health$"), lambda m, b: {"status": "ok", "engine": "browser"}),
)


def handle(method: str, path: str, body_json: Optional[str] = None) -> str:
    """Despacha una petición y devuelve `{"status", "data"}` como JSON."""
    path = path.split("?", 1)[0]
    try:
        body = json.loads(body_json) if body_json else {}
        if body is None:
            body = {}
        for verb, pattern, fn in _ROUTES:
            m = pattern.match(path)
            if m and verb == method.upper():
                return json.dumps({"status": 200, "data": fn(m, body)})
        raise ApiError(404, f"Ruta no disponible sin servidor: {method} {path}")
    except ApiError as e:
        return json.dumps({"status": e.status, "data": {"detail": e.detail}})
    except Exception as e:  # noqa: BLE001 — el worker nunca debe morir por una petición
        import traceback

        traceback.print_exc()
        return json.dumps({"status": 500, "data": {"detail": f"{type(e).__name__}: {e}"}})
