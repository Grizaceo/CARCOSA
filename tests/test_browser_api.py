"""La API del navegador (sim/browser_api.py) juega partidas completas.

Es la API que usa el build jugable de itch.io (engine en Pyodide). Comparte
la lógica con el servidor vía sim/session_core.py; estos tests fijan que:
  · una partida humano + bots llega a game_over por la API,
  · el servidor y el navegador producen la MISMA partida con la misma semilla,
  · exportar/importar (retomar tras recargar) continúa idéntico,
  · los errores vuelven como status HTTP, no como excepciones.
"""

import json
import random

import pytest

from sim import browser_api


def call(method, path, body=None):
    out = json.loads(browser_api.handle(method, path, json.dumps(body) if body is not None else None))
    return out["status"], out["data"]


def ok(method, path, body=None):
    status, data = call(method, path, body)
    assert status == 200, data
    return data


def start(seed, human=("P1",), **extra):
    cfg = [{"pid": p, "control": "local" if p in human else "bot"} for p in ("P1", "P2", "P3", "P4")]
    return ok("POST", "/start", {"seed": seed, "players_config": cfg, "client_id": "c1",
                                 "bot_policy": "GOAL", "draw_mode": "RANDOM_UNIQUE", **extra})


def play(game_id, pick, client_id="c1", max_steps=3000):
    """Juega hasta el final: humanos con `pick`, bots con /bot_step."""
    data = ok("GET", f"/state/{game_id}")
    for _ in range(max_steps):
        if data["done"]:
            return data
        if data["pending_bots"]:
            data = ok("POST", "/bot_step", {"game_id": game_id})
            continue
        actor = data["state"]["active_actor"]
        legal = ok("GET", f"/legal/{game_id}/{actor}")["actions"]
        assert legal, f"sin acciones legales para {actor}"
        a = pick(legal)
        data = ok("POST", "/act", {"game_id": game_id, "actor": actor, "action_type": a["type"],
                                   "action_data": a["data"], "client_id": client_id})
    raise AssertionError("la partida no terminó")


@pytest.mark.parametrize("seed", [1, 7, 42])
def test_human_plus_bots_reaches_game_over(seed):
    rnd = random.Random(seed)
    res = start(seed)
    end = play(res["game_id"], lambda legal: rnd.choice(legal))
    assert end["done"] and str(end["outcome"]).startswith(("WIN", "LOSE"))
    assert end["state"]["effective_bot_policy"] == "GOAL"
    saved = ok("POST", f"/save/{res['game_id']}")
    assert saved["steps"] == end["step"] and saved["jsonl"].count("\n") >= saved["steps"] - 1


def test_browser_matches_server_logic_step_for_step():
    """Mismo seed + mismas acciones humanas → mismo estado que el servidor."""
    from fastapi.testclient import TestClient

    from sim.game_server import app

    seed = 5
    cfg = [{"pid": "P1", "control": "local"}] + [{"pid": p, "control": "bot"} for p in ("P2", "P3", "P4")]
    client = TestClient(app)
    srv = client.post("/start", json={"seed": seed, "players_config": cfg, "client_id": "c1",
                                      "bot_policy": "GOAL", "draw_mode": "RANDOM_UNIQUE"}).json()
    br = start(seed)
    for _ in range(12):
        # El browser avanza bots de a uno; el servidor lo hace dentro de /act.
        b = ok("GET", f"/state/{br['game_id']}")
        while b["pending_bots"]:
            b = ok("POST", "/bot_step", {"game_id": br["game_id"]})
        s_state = client.get(f"/state/{srv['game_id']}").json()["state"]
        assert b["state"]["players"] == s_state["players"]
        assert b["state"]["action_log"] == s_state["action_log"]
        if b["done"]:
            break
        actor = b["state"]["active_actor"]
        a = ok("GET", f"/legal/{br['game_id']}/{actor}")["actions"][0]
        body = {"actor": actor, "action_type": a["type"], "action_data": a["data"], "client_id": "c1"}
        ok("POST", "/act", {"game_id": br["game_id"], **body})
        assert client.post("/act", json={"game_id": srv["game_id"], **body}).status_code == 200


def test_export_import_resumes_identically():
    rnd_a, rnd_b = random.Random(3), random.Random(3)
    res = start(11)
    gid = res["game_id"]
    # Avanzar unos pasos
    data = ok("GET", f"/state/{gid}")
    for _ in range(25):
        if data["pending_bots"]:
            data = ok("POST", "/bot_step", {"game_id": gid})
        else:
            actor = data["state"]["active_actor"]
            a = rnd_a.choice(ok("GET", f"/legal/{gid}/{actor}")["actions"])
            rnd_b.choice([0])  # mantener los dos RNG de prueba alineados
            data = ok("POST", "/act", {"game_id": gid, "actor": actor, "action_type": a["type"],
                                       "action_data": a["data"], "client_id": "c1"})
    blob = json.loads(json.dumps(ok("GET", f"/export/{gid}")))
    # "Recargar la página": se pierde el proceso y se importa en limpio
    browser_api._sessions.clear()
    browser_api._policies.clear()
    resumed = ok("POST", "/import", blob)
    assert resumed["state"]["players"] == data["state"]["players"]
    assert resumed["step"] == data["step"]

    # Las dos continuaciones (original re-importada dos veces) son idénticas
    browser_api._sessions.clear()
    browser_api._policies.clear()
    ok("POST", "/import", dict(blob, game_id="a"))
    ok("POST", "/import", dict(blob, game_id="b"))
    end_a = play("a", lambda legal: legal[0])
    end_b = play("b", lambda legal: legal[0])
    assert end_a["state"]["action_log"] == end_b["state"]["action_log"]


def test_spectator_step_back_resume():
    res = ok("POST", "/start", {"seed": 2, "players_config": [{"pid": p, "control": "bot"} for p in ("P1", "P2", "P3", "P4")],
                                "bot_policy": "GOAL", "spectator_mode": "step"})
    gid = res["game_id"]
    assert res["state"]["paused"] is True and res["step"] == 0
    s1 = ok("POST", "/advance", {"game_id": gid, "action": "step"})
    assert s1["step"] == 1 and s1["paused"]
    s2 = ok("POST", "/advance", {"game_id": gid, "action": "back"})
    assert s2["step"] == 0
    ok("POST", "/advance", {"game_id": gid, "action": "resume"})
    s3 = ok("POST", "/bot_step", {"game_id": gid})
    assert s3["step"] == 1 and not s3["state"]["paused"]


def test_errors_are_status_codes():
    assert call("GET", "/state/nope")[0] == 404
    assert call("GET", "/games/x/download")[0] == 404
    gid = start(1)["game_id"]
    status, data = call("POST", "/act", {"game_id": gid, "actor": "P1", "action_type": "NOPE", "client_id": "c1"})
    assert status == 400 and "desconocido" in data["detail"]
    status, _ = call("POST", "/act", {"game_id": gid, "actor": "P1", "action_type": "END_TURN", "client_id": "otro"})
    assert status == 403
    assert len(ok("GET", "/rulebook")["entries"]) > 0


def test_bot_step_respects_pause():
    """Un /bot_step que llega después de una pausa no avanza (carrera del cliente)."""
    res = ok("POST", "/start", {"seed": 4, "players_config": [{"pid": p, "control": "bot"} for p in ("P1", "P2", "P3", "P4")],
                                "bot_policy": "GOAL", "spectator_mode": "step"})
    gid = res["game_id"]
    ok("POST", "/advance", {"game_id": gid, "action": "resume"})
    s1 = ok("POST", "/bot_step", {"game_id": gid})
    ok("POST", "/advance", {"game_id": gid, "action": "pause"})
    s2 = ok("POST", "/bot_step", {"game_id": gid})
    assert s2["step"] == s1["step"] and s2["state"]["paused"]


def test_close_frees_the_session():
    gid = start(9)["game_id"]
    assert ok("POST", f"/close/{gid}")["closed"] is True
    assert call("GET", f"/state/{gid}")[0] == 404


def test_browser_bots_use_tuned_policy_params():
    """Sin sim/policy_params.json los bots GOAL juegan otra partida (lo exige el build)."""
    from sim.policies import _load_policy_params

    assert _load_policy_params(), "los bots del navegador deben usar los parámetros afinados"


def test_explicit_empty_players_means_no_humans():
    """Compat del servidor: players=[] sin players_config es una partida 100% bots."""
    from types import SimpleNamespace

    from sim.session_core import new_session

    s = new_session(SimpleNamespace(seed=1, players=[], players_config=[], draw_mode="", client_id=None,
                                    bot_policy="GOAL", ppo_model_path=None, spectator_mode="auto"))
    assert s["human_ids"] == set() and len(s["bot_ids"]) == 4
    s = new_session(SimpleNamespace(seed=1, players_config=[], draw_mode="", client_id=None,
                                    bot_policy="GOAL", ppo_model_path=None, spectator_mode="auto"))
    assert len(s["human_ids"]) == 4
