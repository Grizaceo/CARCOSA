"""
tests/test_analysis_read_model.py — modelo de lectura en vivo fiel para CARCOSA.

Qué verifica: que `_state_summary` (sim/game_server.py) expone los campos
que el análisis necesita leyéndolos del MOTOR, no inventándolos:

  - tension_T               → engine/tension.py::tension_T (valor real, no
                               la aproximación que HALI derivaba en cliente).
  - monsters[].stunned_remaining_rounds → MonsterState.stunned_remaining_rounds
                               (rondas restantes de stun por monstruo).
  - boxes / box_at_room     → GameState.boxes / GameState.box_at_room (estado
                               real de las cajas y qué mazo sirve cada sala).

Regla de fidelidad (capa 2): cada valor serializado se compara contra el que
produce el motor en el MISMO estado. No se hardcodean números esperados; el
oráculo es el engine.

Read-only: _state_summary no debe mutar el estado. Se prueba con una snapshot
(deepcopy) comparada campo a campo tras la llamada.

Ejecución:  .venv/bin/python -m pytest tests/test_analysis_read_model.py -q
"""

from __future__ import annotations

import copy
from dataclasses import asdict

import pytest

from engine.config import Config
from engine.rng import RNG
from engine.state import MonsterState
from engine.tension import tension_T
from engine.types import PlayerId, RoomId
from sim.game_server import _state_summary
from sim.runner import make_smoke_state


# ── Helpers ──────────────────────────────────────────────────────────────────


def _summary_of(state, session=None):
    """Llama al serializador del server sobre un estado de engine."""
    return _state_summary(state, session)


# ── tension_T: valor REAL del motor, no una aproximación ──────────────────────


def test_tension_T_matches_engine():
    """El summary emite exactamente tension_T(state, cfg) del motor."""
    state = make_smoke_state(seed=7, cfg=Config())
    cfg = Config()
    summary = _summary_of(state)

    assert "tension_T" in summary, "el summary debe exponer tension_T"
    assert isinstance(summary["tension_T"], float)
    expected = tension_T(state, cfg)
    assert summary["tension_T"] == pytest.approx(expected), (
        "tension_T serializado debe igualar engine.tension.tension_T"
    )


def test_tension_T_uses_session_cfg_when_present():
    """Si la sesión trae su propio cfg, T se calcula con ESE cfg (no el default)."""
    state = make_smoke_state(seed=11, cfg=Config())
    cfg = Config()
    session = {"cfg": cfg}
    summary = _summary_of(state, session)

    assert summary["tension_T"] == pytest.approx(tension_T(state, cfg))


def test_tension_T_moves_when_state_moves():
    """T no es una constante: cambia cuando cambia el estado del motor."""
    cfg = Config()
    s1 = make_smoke_state(seed=7, cfg=cfg)
    t1 = tension_T(s1, cfg)

    # Cambio REAL del motor: avanzar la ronda altera P_round → altera T.
    s2 = make_smoke_state(seed=7, cfg=cfg)
    s2.round += 10
    t2 = tension_T(s2, cfg)

    assert t1 != t2, "tensión debe reaccionar a cambios reales del estado"
    assert _summary_of(s2)["tension_T"] == pytest.approx(t2)


# ── monsters[].stunned_remaining_rounds: verdad del engine ────────────────────


def test_monster_stunned_remaining_rounds_matches_engine():
    """El stun serializado es exactamente el del MonsterState del motor."""
    state = make_smoke_state(seed=3, cfg=Config())
    # Estado del motor con monstruos reales y valores de stun distintos.
    state.monsters = [
        MonsterState(monster_id="GOBLIN", room=RoomId("F1_R1"),
                     stunned_remaining_rounds=2),
        MonsterState(monster_id="REINA_HELADA", room=RoomId("F2_R3"),
                     stunned_remaining_rounds=0),
        MonsterState(monster_id="YELLOW_KING", room=RoomId("F3_R2"),
                     stunned_remaining_rounds=0),
    ]

    summary = _summary_of(state)
    assert len(summary["monsters"]) == len(state.monsters)

    for got, m in zip(summary["monsters"], state.monsters):
        assert "stunned_remaining_rounds" in got, "cada monstruo debe exponer su stun"
        assert isinstance(got["stunned_remaining_rounds"], int)
        assert got["stunned_remaining_rounds"] == m.stunned_remaining_rounds, (
            "el stun serializado debe ser el del engine, no un valor inventado"
        )


def test_monster_summary_does_not_invent_stun_default():
    """Un monstruo recién creado (sin stun aplicado) reporta 0, como el engine."""
    state = make_smoke_state(seed=3, cfg=Config())
    state.monsters = [
        MonsterState(monster_id="GOBLIN", room=RoomId("F1_R1"))
    ]
    # MonsterState default = 0 en el engine.
    assert state.monsters[0].stunned_remaining_rounds == 0

    summary = _summary_of(state)
    assert summary["monsters"][0]["stunned_remaining_rounds"] == 0


# ── boxes / box_at_room: estado real de las cajas ─────────────────────────────


def test_box_at_room_matches_engine():
    """box_at_room serializado es idéntico al del GameState del motor."""
    state = make_smoke_state(seed=5, cfg=Config())
    summary = _summary_of(state)

    assert "box_at_room" in summary
    assert summary["box_at_room"] == {
        str(rid): str(bid) for rid, bid in state.box_at_room.items()
    }, "box_at_room debe ser el mapa real del engine"


def test_boxes_matches_engine_decks():
    """Cada box serializada expone el mazo real (cards + top) del engine."""
    state = make_smoke_state(seed=5, cfg=Config())
    summary = _summary_of(state)

    assert "boxes" in summary
    assert set(summary["boxes"].keys()) == {str(b) for b in state.boxes.keys()}

    for bid, box in state.boxes.items():
        got = summary["boxes"][str(bid)]
        assert got["box_id"] == str(box.box_id)
        assert got["deck"]["cards"] == [str(c) for c in box.deck.cards]
        assert got["deck"]["top"] == box.deck.top


def test_box_at_room_points_at_a_present_box():
    """Consistencia del modelo: cada sala apunta a una box que existe en boxes."""
    state = make_smoke_state(seed=5, cfg=Config())
    summary = _summary_of(state)

    for rid, bid in summary["box_at_room"].items():
        assert bid in summary["boxes"], (
            f"la sala {rid} apunta a box {bid} inexistente en boxes"
        )


# ── Read-only: el serializador no muta el estado ───────────────────────────────


def test_state_summary_is_read_only():
    """_state_summary NO debe alterar el estado del motor."""
    state = make_smoke_state(seed=9, cfg=Config())
    state.monsters = [
        MonsterState(monster_id="GOBLIN", room=RoomId("F1_R1"),
                     stunned_remaining_rounds=2),
    ]
    before = copy.deepcopy(state.to_dict())

    _summary_of(state)

    after = state.to_dict()
    assert after == before, "el summary mutó el estado del motor"


def test_repeated_summaries_are_stable():
    """Llamar dos veces da el mismo resultado (idempotente / sin efectos laterales)."""
    state = make_smoke_state(seed=9, cfg=Config())
    a = _summary_of(state)
    b = _summary_of(state)

    assert a["tension_T"] == b["tension_T"]
    assert a["box_at_room"] == b["box_at_room"]
    assert a["boxes"] == b["boxes"]
    assert a["monsters"] == b["monsters"]
