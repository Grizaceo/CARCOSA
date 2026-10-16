"""
tests/test_rulebook.py — TDD del catalogo de consulta contextual de reglas.

Dos capas:
  1. CONTRATO  — forma del documento, esquema, unicidad de IDs, cobertura.
  2. FIDELIDAD — ejecuta el motor y compara con lo que el catalogo afirma.

Regla de la capa 2: cada afirmacion del catalogo se verifica LLAMANDO al motor.
Nada se da por bueno por coincidir texto.

Ejecucion:  .venv/bin/python -m pytest tests/test_rulebook.py -q
"""

from __future__ import annotations

import inspect

import pytest

# ── Modulo bajo prueba (rojo inicial: ModuleNotFoundError) ────────────────────
from sim.rulebook import (  # noqa: E402
    RULEBOOK_SCHEMA_VERSION,
    get_rulebook,
    lookup_by_alias,
    lookup_entry,
    search_entries,
)

# ── Motor: fuente de verdad ──────────────────────────────────────────────────
import engine.handlers.events  # noqa: E402,F401  (registra EVENT_HANDLERS)
import engine.handlers.monsters  # noqa: E402,F401
import engine.handlers.objects  # noqa: E402,F401
import engine.handlers.omens  # noqa: E402,F401
import engine.handlers.special_rooms  # noqa: E402,F401
from engine.actions import Action, ActionType  # noqa: E402
from engine.catalogs.objects import OBJECT_CATALOG  # noqa: E402
from engine.catalogs.roles import ROLE_CATALOG  # noqa: E402
from engine.config import Config  # noqa: E402
from engine.effects.event_utils import add_status  # noqa: E402
from engine.effects.states_canonical import ALL_STATES  # noqa: E402
from engine.handlers.events import EVENT_HANDLERS  # noqa: E402
from engine.handlers.objects import OBJECT_USE_HANDLERS  # noqa: E402
from engine.handlers.special_rooms import (  # noqa: E402
    handle_special_room_action,
)
from engine.legality import get_legal_actions  # noqa: E402
from engine.objects import use_object  # noqa: E402
from engine.rng import RNG  # noqa: E402
from engine.setup import SPECIAL_ROOMS_POOL  # noqa: E402
from engine.state import MonsterState  # noqa: E402
from engine.state_factory import make_game_state  # noqa: E402
from engine.systems.monsters import (  # noqa: E402
    apply_monster_reveal,
    handle_omen_reveal,
    spawn_monster_from_card,
)
from engine.systems.sanity import apply_sanity_loss  # noqa: E402
from engine.systems.status import (  # noqa: E402
    apply_end_of_round_status_effects,
    apply_end_of_turn_status_effects,
)
from engine.types import PlayerId  # noqa: E402

ROOMS = [
    "F1_R1", "F1_R2", "F1_R3", "F1_R4", "F1_P",
    "F2_R1", "F2_R2", "F2_R3", "F2_R4", "F2_P",
    "F3_R1", "F3_R2", "F3_R3", "F3_R4", "F3_P",
]
CFG = Config()
REPO_ROOT = ROOT_PATH = __import__("pathlib").Path(__file__).resolve().parents[1]
# Palabras de prosa admitidas en un locator: no son símbolos del motor.
_PROSE = {
    "y", "de", "del", "la", "el", "los", "las", "un", "una", "no", "lo",
    "por", "para", "con", "si", "que", "se", "su", "sus", "ya", "a", "o",
    "the", "and", "or", "if", "not", "to", "of", "in", "on", "per", "is",
}


def mk_state(players=None):
    """Estado minimo con el motor real, sin tocar sesiones ni ficheros."""
    players = players or {
        "P1": {"room": "F1_R1", "sanity": 5, "sanity_max": 5, "keys": 0, "objects": []}
    }
    state = make_game_state(
        round=1,
        players=players,
        rooms=ROOMS,
        phase="PLAYER",
        king_floor=3,
        turn_pos=0,
        remaining_actions={p: 2 for p in players},
        turn_order=list(players),
    )
    state.flags = {}
    return state


def P(state, pid="P1"):
    return state.players[PlayerId(pid)]


# Semillas cuya PRIMERA tirada de d6 da exactamente el valor pedido.
# El motor usa RNG(seed) internamente, asi que esto hace los tests deterministas.
D6_SEED = {1: 2, 2: 1, 3: 7, 4: 9, 5: 5, 6: 19}


def rng_d6(value):
    """RNG cuya primera tirada devuelve `value` en un d6."""
    assert value in D6_SEED
    return RNG(D6_SEED[value])


# ═════════════════════════════════════════════════════════════════════════════
# CAPA 1 — CONTRATO
# ═════════════════════════════════════════════════════════════════════════════

REQUIRED_FIELDS = {
    "id", "aliases", "name", "kind", "effect", "timing", "conditions",
    "exceptions", "implementation_status", "action_types", "sources", "physical",
}

VALID_KINDS = {"object", "event", "status", "monster", "omen", "role", "room"}
VALID_STATUSES = {"implemented", "partial", "reference_only"}


class TestContract:
    def test_schema_version(self):
        assert RULEBOOK_SCHEMA_VERSION == 1
        assert get_rulebook()["schema_version"] == 1

    def test_entries_is_list_and_non_empty(self):
        entries = get_rulebook()["entries"]
        assert isinstance(entries, list)
        assert len(entries) > 0

    def test_source_note_present(self):
        """Provenance: el motor es la fuente; el texto fisico sigue sin cotejar."""
        note = get_rulebook()["source_note"]
        assert isinstance(note, str) and note.strip()
        # No se afirma que no exista documento fisico alguno.
        assert "no existe" not in note.lower()
        assert "inexistente" not in note.lower()
        # Se declara el estado de verificacion de la fuente.
        assert "cotejo" in note.lower()

    def test_all_entries_have_required_fields(self):
        for e in get_rulebook()["entries"]:
            missing = REQUIRED_FIELDS - set(e)
            assert not missing, f"{e.get('id')}: faltan {missing}"

    def test_field_types(self):
        for e in get_rulebook()["entries"]:
            assert isinstance(e["id"], str) and e["id"]
            assert isinstance(e["aliases"], list)
            assert isinstance(e["name"], str) and e["name"]
            assert e["kind"] in VALID_KINDS, e["id"]
            assert e["implementation_status"] in VALID_STATUSES, e["id"]
            for field in ("effect", "timing", "conditions", "exceptions",
                          "action_types", "sources"):
                assert isinstance(e[field], (str, list)), e["id"]
            # effects/conditions/exceptions son texto plano (no estructuras).
            assert isinstance(e["effect"], str)
            assert isinstance(e["conditions"], list)
            assert isinstance(e["exceptions"], list)
            assert all(isinstance(c, str) for c in e["conditions"])
            assert all(isinstance(x, str) for x in e["exceptions"])

    def test_ids_are_globally_unique(self):
        ids = [e["id"] for e in get_rulebook()["entries"]]
        dupes = {i for i in ids if ids.count(i) > 1}
        assert not dupes, f"IDs duplicados: {dupes}"

    def test_lookup_entry_does_not_shadow(self):
        """Un lookup por ID debe devolver la MISMA entrada, no una homonima."""
        entries = get_rulebook()["entries"]
        by_id = {e["id"]: e for e in entries}
        for e in entries:
            assert lookup_entry(e["id"])["name"] == e["name"], e["id"]
        assert len(by_id) == len(entries)

    def test_physical_is_unverified_everywhere(self):
        for e in get_rulebook()["entries"]:
            phys = e["physical"]
            assert phys["status"] == "unverified", e["id"]
            assert phys["text"] is None, e["id"]
            assert phys["note"].strip(), e["id"]

    def test_sources_have_shape(self):
        for e in get_rulebook()["entries"]:
            assert isinstance(e["sources"], list) and e["sources"], e["id"]
            for s in e["sources"]:
                assert set(s) == {"path", "locator", "label"}, e["id"]
                assert all(isinstance(v, str) and v for v in s.values()), e["id"]

    def test_no_game_state_leaks_into_catalog(self):
        """El catalogo es estatico: no expone partidas, RNG ni manos."""
        blob = repr(get_rulebook()).lower()
        for leak in ("rng(", "deck=", "players\":", "secret", "mano"):
            assert leak not in blob, leak


class TestLookups:
    def test_lookup_by_alias_and_id(self):
        e = lookup_by_alias("BRUJULA")
        assert e is not None and e["id"] == "COMPASS"
        assert lookup_entry("COMPASS") is not None

    def test_alias_falls_back_to_canonical_id(self):
        assert lookup_by_alias("VIAL")["id"] == "VIAL"

    def test_lookup_unknown_returns_none(self):
        assert lookup_entry("NO_EXISTE") is None
        assert lookup_by_alias("NO_EXISTE") is None
        assert lookup_entry("") is None

    def test_search_is_accent_and_case_insensitive(self):
        assert lookup_entry("TABERNA")
        assert search_entries("taberna")
        assert search_entries("BRUJULA")[0]["id"] == "COMPASS"

    def test_search_filters_by_kind(self):
        monsters = search_entries("", kind="monster")
        assert monsters and all(e["kind"] == "monster" for e in monsters)


class TestCoverage:
    """Cobertura razonable de lo que setup/catalogos producen de verdad."""

    def test_covers_every_object_in_catalog(self):
        for obj_id in OBJECT_CATALOG:
            assert lookup_entry(obj_id) is not None, f"objeto sin entrada: {obj_id}"

    def test_covers_every_state(self):
        for st in ALL_STATES:
            assert lookup_entry(st) is not None, f"estado sin entrada: {st}"

    def test_covers_every_role(self):
        for role_id in ROLE_CATALOG:
            assert lookup_entry(role_id) is not None, f"rol sin entrada: {role_id}"

    def test_covers_every_special_room(self):
        for room in SPECIAL_ROOMS_POOL:
            assert lookup_entry(room) is not None, f"sala sin entrada: {room}"

    def test_covers_every_registered_event(self):
        """Cada evento registrado resuelve a una entrada con el MISMO id.

        REFLEJO_AMARILLO esta registrado contra el mismo handler que
        GOLPE_AMARILLO, asi que es un ALIAS, no una entrada propia: debe
        resolverse igual, pero sin duplicar la entrada.
        """
        for ev_id in EVENT_HANDLERS:
            entry = lookup_entry(ev_id) or lookup_by_alias(ev_id)
            assert entry is not None, f"evento sin entrada: {ev_id}"
        assert lookup_entry("REFLEJO_AMARILLO") is None, "es alias, no entrada"
        assert lookup_by_alias("REFLEJO_AMARILLO")["id"] == "GOLPE_AMARILLO"

    def test_covers_every_omen_handler(self):
        for omen_id in ("ARAÑA", "DUENDE", "REINA_HELADA", "TUE_TUE"):
            assert lookup_entry(f"OMEN_{omen_id}") is not None, omen_id

    def test_covers_every_monster_spawn_handler(self):
        for mid in ("TUE_TUE", "DUENDE", "REINA_HELADA", "VIEJO_DEL_SACO",
                    "ARAÑA", "BABY_SPIDER"):
            assert lookup_entry(mid) is not None, mid

    def test_engine_ids_resolve_to_right_kind(self):
        """Los IDs del motor se mapean a la entrada con el MISMO id y kind."""
        kind_by_id = {e["id"]: e["kind"] for e in get_rulebook()["entries"]}
        assert kind_by_id["DUENDE"] == "monster"
        assert kind_by_id["OMEN_DUENDE"] == "omen"
        assert kind_by_id["MALDITO"] == "status"


# ═════════════════════════════════════════════════════════════════════════════
# CAPA 2 — FIDELIDAD (ejecuta el motor)
# ═════════════════════════════════════════════════════════════════════════════

class TestObjectFidelity:
    def test_compass_moves_to_corridor_only(self):
        """COMPASS: solo reubica en el pasillo. NO da +1 movimiento."""
        for start, want in (("F1_R1", "F1_P"), ("F2_R3", "F2_P"), ("F3_R4", "F3_P")):
            s = mk_state()
            p = P(s)
            p.room = start
            p.objects.append("COMPASS")
            use_object(s, PlayerId("P1"), "COMPASS", CFG, RNG(1))
            assert p.room == want
            assert p.objects == [], "la Brujula es de un solo uso"
        e = lookup_entry("COMPASS")
        assert "pasillo" in e["effect"].lower()

    def test_vial_heals_two_capped_at_max(self):
        s = mk_state()
        p = P(s)
        p.sanity, p.sanity_max = 3, 5
        p.objects.append("VIAL")
        use_object(s, PlayerId("P1"), "VIAL", CFG, RNG(1))
        assert p.sanity == 5

    def test_blunt_stuns_two_rounds(self):
        s = mk_state()
        p = P(s)
        p.objects.append("BLUNT")
        s.monsters.append(MonsterState(monster_id="SPIDER", room=p.room))
        use_object(s, PlayerId("P1"), "BLUNT", CFG, RNG(1))
        assert s.monsters[0].stunned_remaining_rounds == 2

    def test_blunt_is_immune_against_the_king(self):
        """El Rey de Amarillo NUNCA queda aturdido."""
        s = mk_state()
        p = P(s)
        p.objects.append("BLUNT")
        s.monsters.append(MonsterState(monster_id="YELLOW_KING", room=p.room))
        use_object(s, PlayerId("P1"), "BLUNT", CFG, RNG(1))
        assert s.monsters[0].stunned_remaining_rounds == 0

    def test_blunt_removes_ice_servant_and_baby_spider(self):
        for mid in ("ICE_SERVANT", "BABY_SPIDER"):
            s = mk_state()
            p = P(s)
            p.objects.append("BLUNT")
            s.monsters.append(MonsterState(monster_id=mid, room=p.room))
            use_object(s, PlayerId("P1"), "BLUNT", CFG, RNG(1))
            assert s.monsters == [], mid

    def test_treasure_stairs_have_three_charges(self):
        s = mk_state()
        p = P(s)
        p.objects.append("TREASURE_STAIRS")
        use_object(s, PlayerId("P1"), "TREASURE_STAIRS", CFG, RNG(1))
        assert p.object_charges["TREASURE_STAIRS"] == 2

    def test_rope_has_no_implemented_effect(self):
        """ROPE existe en el catalogo pero el motor no le da efecto."""
        assert "ROPE" not in OBJECT_USE_HANDLERS
        e = lookup_entry("ROPE")
        assert e["implementation_status"] == "reference_only"
        assert "sin" in e["effect"].lower()


class TestStateFidelity:
    def test_cursed_penalises_others_on_same_floor(self):
        s = mk_state({
            "P1": {"room": "F1_R1", "sanity": 5, "sanity_max": 5, "keys": 0, "objects": []},
            "P2": {"room": "F1_R2", "sanity": 5, "sanity_max": 5, "keys": 0, "objects": []},
            "P3": {"room": "F2_R1", "sanity": 5, "sanity_max": 5, "keys": 0, "objects": []},
        })
        add_status(P(s), "MALDITO", duration=2)
        apply_end_of_round_status_effects(s)
        assert P(s).sanity == 5, "el maldito no se autoafecta"
        assert P(s, "P2").sanity == 4, "otros en el MISMO piso pierden 1"
        assert P(s, "P3").sanity == 5, "otros en otro piso no"

    def test_sanity_heals_every_player_not_only_the_holder(self):
        s = mk_state({
            "P1": {"room": "F1_R1", "sanity": 2, "sanity_max": 5, "keys": 0, "objects": []},
            "P2": {"room": "F1_R2", "sanity": 1, "sanity_max": 5, "keys": 0, "objects": []},
            "P3": {"room": "F2_R1", "sanity": 1, "sanity_max": 5, "keys": 0, "objects": []},
        })
        add_status(P(s), "SANIDAD", duration=2)
        add_status(P(s, "P2"), "SANIDAD", duration=2)
        apply_end_of_turn_status_effects(s)
        assert P(s).sanity == 3
        assert P(s, "P2").sanity == 2, "la cura alcanza a todo jugador con SANIDAD, no solo al titular"
        assert P(s, "P3").sanity == 1, "quien no tiene SANIDAD no se cura"

    def test_scout_free_move_is_granted_once_per_turn(self):
        """La entrada SCOUT afirma +1 movimiento gratis por turno.

        El efecto ocurre en engine/systems/player.py (MOVE -> cost = 0 si el rol
        es SCOUT y no lo gastó). roles.get_scout_actions dice lo mismo pero NO lo
        llama nadie: la fuente real es la rama inline.
        """
        from engine.systems.player import apply_player_action
        from engine.roles import has_ability
        assert ROLE_CATALOG["SCOUT"].ability_id == "FREE_MOVE", "el scout declara FREE_MOVE"
        assert has_ability("SCOUT", "FREE_MOVE")
        s = mk_state({"P1": {"room": "F1_R1", "sanity": 5, "sanity_max": 5, "keys": 0, "objects": []}})
        s.players["P1"].role_id = "SCOUT"
        s.remaining_actions["P1"] = 2
        before = s.remaining_actions["P1"]
        # Primer MOVE del turno: coste 0 (rama inline de player.py).
        apply_player_action(s, Action(type=ActionType.MOVE, actor=PlayerId("P1"), data={"to": "F1_R2"}), RNG(1), CFG)
        assert s.remaining_actions["P1"] == before, "el movimiento gratis del SCOUT no cuesta acción"
        # Segundo MOVE del mismo turno: ya gastó el gratis, cuesta 1.
        apply_player_action(s, Action(type=ActionType.MOVE, actor=PlayerId("P1"), data={"to": "F1_R3"}), RNG(1), CFG)
        assert s.remaining_actions["P1"] == before - 1, "solo hay UN movimiento gratis por turno"

    def test_scout_sources_point_at_real_symbols(self):
        """Cada localizador tipo símbolo debe existir en el archivo citado."""
        import re as _re
        e = lookup_entry("SCOUT")
        for s in e["sources"]:
            path = REPO_ROOT / s["path"]
            assert path.exists(), s["path"]
            for sym in _re.findall(r"[A-Za-z_][A-Za-z_0-9]*", s["locator"]):
                if sym in _PROSE or " " in sym:
                    continue
                # Se exige que el símbolo aparezca en el archivo citado.
                if sym not in path.read_text():
                    pytest.fail(f"localizador {s['locator']!r} cita {sym!r}, ausente de {s['path']}")

    def test_sanity_entry_text_matches_the_handler(self):
        e = lookup_entry("SANIDAD")
        text = (e["effect"] + " " + e["timing"] + " " + " ".join(e["conditions"])).lower()
        assert "cada turno" in text
        # El texto antiguo decía "cada turno PROPIO": lo cura cualquier jugador
        # con SANIDAD al cerrar cada turno, no solo quien lo tiene.
        assert "turno propio" not in text, "el texto afirma una cura que el handler no hace"

    def test_venom_reduces_max_permanently(self):
        s = mk_state()
        p = P(s)
        add_status(p, "ENVENENADO", duration=2)
        apply_end_of_round_status_effects(s)
        assert p.sanity_max == 4
        apply_end_of_round_status_effects(s)
        assert p.sanity_max == 3

    def test_vanity_adds_one_to_each_loss(self):
        s = mk_state()
        p = P(s)
        add_status(p, "VANIDAD", duration=2)
        apply_sanity_loss(s, p, 2, cfg=CFG, source="TEST")
        assert p.sanity == 2, "3 perdido: 2 + 1 de VANIDAD"

    def test_paranoia_blocks_occupied_spaces(self):
        s = mk_state({
            "P1": {"room": "F1_R1", "sanity": 5, "sanity_max": 5, "keys": 0, "objects": []},
            "P2": {"room": "F1_R2", "sanity": 5, "sanity_max": 5, "keys": 0, "objects": []},
        })
        add_status(P(s, "P2"), "PARANOIA", duration=2)
        targets = {a.data.get("to") for a in get_legal_actions(s, "P1")
                   if a.type == ActionType.MOVE}
        assert "F1_R2" not in targets, "no se entra donde hay un paranoico"
        assert "F1_P" in targets, "las demas habitaciones siguen abiertas"

    def test_movement_blocked_keeps_non_move_actions(self):
        s = mk_state()
        s.movement_blocked_players.append(PlayerId("P1"))
        names = {a.type.name for a in get_legal_actions(s, "P1")}
        assert "MOVE" not in names, "movimiento bloqueado"
        assert "MEDITATE" in names, "el resto de acciones sigue disponible"

    def test_trapped_offers_only_escape(self):
        s = mk_state()
        add_status(P(s), "TRAPPED", duration=3)
        names = {a.type.name for a in get_legal_actions(s, "P1")}
        assert names == {"ESCAPE_TRAPPED"}

    def test_illuminated_grants_extra_action(self):
        from engine.effects.states_canonical import get_available_actions
        p = P(mk_state())
        assert get_available_actions(p, base_actions=2) == 2
        add_status(p, "ILUMINADO", duration=2)
        assert get_available_actions(p, base_actions=2) == 3

    def test_reduced_action_overrides_illuminated(self):
        from engine.effects.states_canonical import get_available_actions
        p = P(mk_state())
        add_status(p, "ILUMINADO", duration=2)
        add_status(p, "ACCION_REDUCIDA", duration=2)
        assert get_available_actions(p, base_actions=2) == 1


class TestMonsterFidelity:
    def test_tue_tue_is_progressive_and_spawns_no_board_piece(self):
        s = mk_state()
        p = P(s)
        losses = []
        for _ in range(3):
            spawn_monster_from_card(s, PlayerId("P1"), "TUE_TUE", CFG, RNG(1))
            losses.append(p.sanity)
        assert s.monsters == [], "TueTue NO coloca ficha en el tablero"
        assert losses[0] > losses[1], "progresivo: la 2a revelation cuesta mas"
        assert losses[2] == losses[1], "la 3a se corta por el mecanismo de -5"

    def test_goblin_steals_inventory_on_spawn(self):
        s = mk_state()
        p = P(s)
        p.objects.append("VIAL")
        p.keys = 1
        m = MonsterState(monster_id="DUENDE", room="F3_R1")
        s.monsters.append(m)
        from engine.systems.monsters import apply_monster_post_spawn
        apply_monster_post_spawn(s, PlayerId("P1"), m, CFG, RNG(1))
        assert p.objects == [] and p.keys == 0
        assert s.flags.get("GOBLIN_HAS_LOOT_DUENDE") is True

    def test_bogeyman_traps_the_player(self):
        s = mk_state()
        m = MonsterState(monster_id="VIEJO_DEL_SACO", room="F3_R1")
        s.monsters.append(m)
        from engine.systems.monsters import apply_monster_post_spawn
        apply_monster_post_spawn(s, PlayerId("P1"), m, CFG, RNG(1))
        assert any(st.status_id == "TRAPPED" for st in P(s).statuses)

    def test_spider_reveal_traps_three_rounds(self):
        s = mk_state()
        apply_monster_reveal(s, PlayerId("P1"), "SPIDER", CFG, RNG(1))
        trapped = [st for st in P(s).statuses if st.status_id == "TRAPPED"]
        assert trapped and trapped[0].remaining_rounds == 3

    def test_baby_spider_reveal_stuns_one_round(self):
        s = mk_state()
        apply_monster_reveal(s, PlayerId("P1"), "BABY_SPIDER", CFG, RNG(1))
        stun = [st for st in P(s).statuses if st.status_id == "STUN"]
        assert stun and stun[0].remaining_rounds == 1

    def test_frozen_queen_blocks_movement_on_her_floor(self):
        s = mk_state({
            "P1": {"room": "F1_R1", "sanity": 5, "sanity_max": 5, "keys": 0, "objects": []},
            "P2": {"room": "F2_R1", "sanity": 5, "sanity_max": 5, "keys": 0, "objects": []},
        })
        m = MonsterState(monster_id="REINA_HELADA", room="F1_R1")
        s.monsters.append(m)
        from engine.systems.monsters import apply_monster_post_spawn
        apply_monster_post_spawn(s, PlayerId("P1"), m, CFG, RNG(1))
        assert m.room == "F1_P", "se coloca en el pasillo del piso"
        assert PlayerId("P1") in s.movement_blocked_players
        assert PlayerId("P2") not in s.movement_blocked_players

    def test_every_monster_path_is_registered(self):
        """Cada monstruo con comportamiento debe estar en algun registro real."""
        import engine.handlers.monsters as hm
        # Solo TueTue tiene handler de aparicion completa (sin ficha en tablero).
        assert set(hm.MONSTER_SPAWN_HANDLERS) == {"TUE_TUE"}
        # Revelacion: Arana y Arana Bebe.
        assert {"ARAÑA", "SPIDER", "BABY_SPIDER"} <= set(hm.MONSTER_REVEAL_HANDLERS)
        # Post-aparicion por id exacto: Reina Helada y sus alias.
        assert {"REINA_HELADA", "ICE_QUEEN", "FROZEN_QUEEN"} <= set(
            hm.MONSTER_POST_SPAWN_HANDLERS
        )
        # Duende y Viejo del Saco se despachan por token contenido en el id.
        tokens = {t for t, _ in hm.MONSTER_POST_SPAWN_CONTAINS}
        assert {"DUENDE", "GOBLIN", "VIEJO", "SACK"} <= tokens


class TestOmenFidelity:
    def test_omen_uses_d6_plus_sanity_threshold(self):
        e = lookup_entry("OMEN_DUENDE")
        assert e is not None
        # El umbral total<=1 decide la rama: con cordura 0 hace falta d6=1,
        # y con cordura 5 cualquier d6 da total alto.
        low = mk_state()
        P(low).sanity = 0
        handle_omen_reveal(low, PlayerId("P1"), "DUENDE", rng_d6(1), CFG)
        assert [m.monster_id for m in low.monsters] == ["DUENDE"]

        high = mk_state()
        P(high).sanity = 5
        P(high).objects.append("VIAL")
        handle_omen_reveal(high, PlayerId("P1"), "DUENDE", rng_d6(1), CFG)
        assert high.monsters == [], "con total alto no aparece el Duende"
        assert P(high).objects == [], "pierde un objeto descartable"

    def test_omen_spider_low_vs_high(self):
        low = mk_state()
        P(low).sanity = 0
        handle_omen_reveal(low, PlayerId("P1"), "ARAÑA", rng_d6(1), CFG)
        assert [m.monster_id for m in low.monsters] == ["SPIDER"]

        high = mk_state()
        P(high).sanity = 5
        handle_omen_reveal(high, PlayerId("P1"), "ARAÑA", rng_d6(1), CFG)
        assert [m.monster_id for m in high.monsters] == ["BABY_SPIDER"]
        assert high.flags.get("SKIP_TURN_P1") is True

    def test_omen_frozen_queen_high_spawns_ice_servant(self):
        s = mk_state()
        P(s).sanity = 5
        handle_omen_reveal(s, PlayerId("P1"), "REINA_HELADA", RNG(1), CFG)
        assert [m.monster_id for m in s.monsters] == ["ICE_SERVANT"]
        assert s.remaining_actions[PlayerId("P1")] == 1

    def test_omen_tue_tue_high_sets_sanity_to_zero(self):
        s = mk_state()
        P(s).sanity = 5
        handle_omen_reveal(s, PlayerId("P1"), "TUE_TUE", RNG(1), CFG)
        assert P(s).sanity == 0
        assert s.monsters == []


class TestEventFidelity:
    def test_yellow_blow_costs_two_sanity(self):
        s = mk_state()
        P(s).sanity = 5
        from engine.handlers.events import resolve_event
        resolve_event(s, PlayerId("P1"), "GOLPE_AMARILLO", CFG, RNG(1))
        assert P(s).sanity == 3

    def test_yellow_protection_wards_off_the_blow(self):
        s = mk_state()
        P(s).sanity = 5
        s.flags["PROTECCION_AMARILLO_P1"] = 5
        from engine.handlers.events import resolve_event
        resolve_event(s, PlayerId("P1"), "GOLPE_AMARILLO", CFG, RNG(1))
        assert P(s).sanity == 5, "la proteccion anula el evento"

    def test_protection_only_wards_yellow_events(self):
        s = mk_state()
        P(s).sanity = 0
        s.flags["PROTECCION_AMARILLO_P1"] = 2  # vigente: prot_flag > round(1)
        from engine.handlers.events import resolve_event
        resolve_event(s, PlayerId("P1"), "HAY_CADAVER", CFG, rng_d6(3))
        assert P(s).sanity == -1, "HAY_CADAVER no es evento amarillo"

    def test_mirror_inverts_sanity(self):
        s = mk_state()
        P(s).sanity = 3
        from engine.handlers.events import resolve_event
        resolve_event(s, PlayerId("P1"), "ESPEJO_AMARILLO", CFG, RNG(1))
        assert P(s).sanity == -3

    def test_corpse_high_total_grants_blunt(self):
        s = mk_state()
        P(s).sanity = 0
        from engine.handlers.events import resolve_event
        resolve_event(s, PlayerId("P1"), "HAY_CADAVER", CFG, RNG(6))
        assert "BLUNT" in P(s).objects

    def test_corpse_low_total_skips_turn(self):
        s = mk_state()
        P(s).sanity = 0
        from engine.handlers.events import resolve_event
        resolve_event(s, PlayerId("P1"), "HAY_CADAVER", CFG, RNG(1))
        assert s.flags.get("SKIP_TURN_P1") is True

    def test_divan_high_total_grants_sanity_status(self):
        s = mk_state()
        P(s).sanity = 2
        from engine.handlers.events import resolve_event
        resolve_event(s, PlayerId("P1"), "DIVAN_AMARILLO", CFG, rng_d6(6))  # total 8
        assert any(st.status_id == "SANIDAD" for st in P(s).statuses)

    def test_high_roller_gets_double_die_once(self):
        s = mk_state()
        P(s).role_id = "HIGH_ROLLER"
        P(s).sanity = 5
        from engine.handlers.events import resolve_event
        resolve_event(s, PlayerId("P1"), "GOLPE_AMARILLO", CFG, RNG(1))
        assert P(s).double_roll_used_this_turn is True

    def test_reflejo_and_golpe_are_the_same_handler(self):
        assert EVENT_HANDLERS["REFLEJO_AMARILLO"] is EVENT_HANDLERS["GOLPE_AMARILLO"]


class TestRoomFidelity:
    def test_taberna_is_free_action(self):
        from engine.rules.actions_cost import consume_action_cost
        assert consume_action_cost(ActionType.USE_TABERNA_ROOMS) == 0

    def test_yellow_doors_costs_one_and_drains_target(self):
        from engine.rules.actions_cost import consume_action_cost
        assert consume_action_cost(ActionType.USE_YELLOW_DOORS) == 1

        s = mk_state({
            "P1": {"room": "F1_R1", "sanity": 5, "sanity_max": 5, "keys": 0, "objects": []},
            "P2": {"room": "F3_R1", "sanity": 5, "sanity_max": 5, "keys": 0, "objects": []},
        })
        handle_special_room_action(
            s, PlayerId("P1"),
            Action(actor="P1", type=ActionType.USE_YELLOW_DOORS,
                   data={"target_player": "P2"}),
            RNG(1), CFG,
        )
        assert P(s, "P1").room == "F3_R1", "te teletransporta a la sala del objetivo"
        assert P(s, "P2").sanity == 4, "el objetivo pierde 1 de cordura"

    def test_motemey_buy_costs_two_sanity(self):
        from engine.state import DeckState

        s = mk_state()
        s.motemey_deck = DeckState(["VIAL", "BLUNT"], 0)
        P(s).sanity = 5
        handle_special_room_action(
            s, PlayerId("P1"),
            Action(actor="P1", type=ActionType.USE_MOTEMEY_BUY,
                   data={"chosen_index": 0}),
            RNG(1), CFG,
        )
        assert P(s).sanity == 3
        assert P(s).objects == ["VIAL"]

    def test_beauty_salon_protects_then_adds_vanity(self):
        s = mk_state()
        act = Action(actor="P1", type=ActionType.USE_SALON_BELLEZA, data={})
        handle_special_room_action(s, PlayerId("P1"), act, RNG(1), CFG)
        assert s.flags["PROTECCION_AMARILLO_P1"] == s.round + 1
        assert not any(st.status_id == "VANIDAD" for st in P(s).statuses)

        handle_special_room_action(s, PlayerId("P1"), act, RNG(1), CFG)
        assert any(st.status_id == "VANIDAD" for st in P(s).statuses)

    def test_madhouse_chapel_heals_and_may_add_paranoia(self):
        s = mk_state()
        P(s).sanity = 1
        handle_special_room_action(
            s, PlayerId("P1"),
            Action(actor="P1", type=ActionType.USE_CAPILLA, data={}),
            rng_d6(1), CFG,
        )
        assert P(s).sanity == 4, "d6=1 -> cura 1+2 = 3"
        assert any(st.status_id == "PARANOIA" for st in P(s).statuses)


class TestRoleFidelity:
    def test_role_stats_match_catalog(self):
        for role_id, role in ROLE_CATALOG.items():
            e = lookup_entry(role_id)
            assert e["kind"] == "role"
            assert str(role.sanity_max) in e["effect"], role_id

    def test_healer_ability_requires_sanity_and_other_players(self):
        from engine.roles import can_use_healer_ability
        P(mk_state()).role_id = "HEALER"
        rich = type("P", (), {"role_id": "HEALER", "sanity": 1})()
        broke = type("P", (), {"role_id": "HEALER", "sanity": 0})()
        assert can_use_healer_ability(rich, ["P2"]) is True
        assert can_use_healer_ability(broke, ["P2"]) is False

    def test_scout_stuns_on_stairs_when_total_below_three(self):
        from engine.roles import should_stun_scout_on_stairs
        scout = type("P", (), {"role_id": "SCOUT", "sanity": 1})()
        assert should_stun_scout_on_stairs(scout, 1) is True   # 1+1 = 2 < 3
        assert should_stun_scout_on_stairs(scout, 3) is False  # 3+1 = 4 >= 3

    def test_brawler_blunt_is_free(self):
        from engine.roles import brawler_blunt_free
        brawler = type("P", (), {"role_id": "BRAWLER", "objects": ["BLUNT"]})()
        other = type("P", (), {"role_id": "SCOUT", "objects": ["BLUNT"]})()
        assert brawler_blunt_free(brawler) is True
        assert brawler_blunt_free(other) is False

    def test_brawler_blunt_free_cost_is_zero(self):
        s = mk_state()
        p = P(s)
        p.role_id = "BRAWLER"
        p.objects.append("BLUNT")
        from engine.systems.player import apply_player_action
        s.monsters.append(MonsterState(monster_id="SPIDER", room=p.room))
        s.remaining_actions[PlayerId("P1")] = 2
        apply_player_action(
            s, Action(actor="P1", type=ActionType.USE_BLUNT, data={}), RNG(1), CFG
        )
        assert s.remaining_actions[PlayerId("P1")] == 2, "coste 0 para el Luchador"
        assert s.monsters[0].stunned_remaining_rounds == 2


class TestEndpoint:
    def test_rulebook_endpoint(self):
        from fastapi.testclient import TestClient
        from sim.game_server import app
        client = TestClient(app)
        r = client.get("/rulebook")
        assert r.status_code == 200
        body = r.json()
        assert body["schema_version"] == 1
        assert isinstance(body["entries"], list) and body["entries"]
        assert body["source_note"].strip()
        assert body["entries"] == get_rulebook()["entries"]


class TestKnownEngineGaps:
    """Documenta huecos REALES del motor: el catalogo no puede prometer mas."""

    def test_portable_stairs_action_is_broken_in_engine(self):
        """engine/systems/player.py llama transition.consume_object, que no existe."""
        from engine import transition
        assert not hasattr(transition, "consume_object"), (
            "Si esto pasa, el motor fue arreglado: actualiza la entrada "
            "PORTABLE_STAIRS del catalogo."
        )

    def test_catalog_marks_portable_stairs_as_partial(self):
        e = lookup_entry("PORTABLE_STAIRS")
        assert e["implementation_status"] == "partial"
        assert "consume_object" in " ".join(e["exceptions"])