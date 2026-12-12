"""Operator auth for CARCOSA game server.

Listing/downloading saved games, reading error reports and the OpenAPI schema
require `Authorization: Bearer $CARCOSA_ADMIN_TOKEN`. Gameplay routes stay
anonymous so the web and Godot clients keep working.
"""
import pytest
from fastapi.testclient import TestClient

from sim import game_server as server

TOKEN = "test-operator-token-0123456789abcdef"

START_BODY = {
    "seed": 5,
    "draw_mode": "FIXED",
    "bot_policy": "RANDOM",
    "spectator_mode": "step",
    "players_config": [{"pid": pid, "control": "bot"} for pid in ["P1", "P2", "P3", "P4"]],
}

ADMIN_GETS = ["/games", "/reports", "/openapi.json", "/games/does-not-exist/download"]


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setenv(server.ADMIN_TOKEN_ENV, TOKEN)
    monkeypatch.setattr(server, "_sessions", {})
    monkeypatch.setattr(server, "_ws_connections", {})
    with TestClient(server.app) as c:
        yield c


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


@pytest.mark.parametrize("path", ADMIN_GETS)
def test_operator_routes_reject_anonymous(client, path):
    res = client.get(path)
    assert res.status_code == 401, res.text
    assert res.headers.get("www-authenticate") == "Bearer"


@pytest.mark.parametrize(
    "header",
    [
        _auth("wrong-token"),
        _auth(""),
        {"Authorization": "Basic " + TOKEN},
        {"Authorization": TOKEN},  # sin esquema Bearer
    ],
)
def test_operator_routes_reject_wrong_credentials(client, header):
    for path in ADMIN_GETS:
        assert client.get(path, headers=header).status_code == 401, (path, header)


def test_operator_routes_accept_operator_token(client):
    assert client.get("/games", headers=_auth(TOKEN)).status_code == 200
    assert client.get("/reports", headers=_auth(TOKEN)).status_code == 200
    schema = client.get("/openapi.json", headers=_auth(TOKEN))
    assert schema.status_code == 200
    assert "/games" in schema.json()["paths"]


def test_bearer_scheme_is_case_insensitive(client):
    assert client.get("/games", headers={"Authorization": f"bearer {TOKEN}"}).status_code == 200


def test_operator_routes_fail_closed_when_token_not_configured(client, monkeypatch):
    monkeypatch.delenv(server.ADMIN_TOKEN_ENV, raising=False)
    # Ni siquiera la credencial "correcta" de antes abre la ruta.
    for path in ADMIN_GETS:
        assert client.get(path, headers=_auth(TOKEN)).status_code == 503, path
        assert client.get(path).status_code == 503, path


def test_docs_pages_are_gone_for_everyone(client):
    for path in ["/docs", "/redoc", "/docs/oauth2-redirect"]:
        assert client.get(path).status_code == 404, path
        assert client.get(path, headers=_auth(TOKEN)).status_code == 404, path


def test_health_exposes_no_session_or_game_ids(client):
    res = client.post("/start", json=START_BODY)
    assert res.status_code == 200, res.text
    health = client.get("/health").json()
    assert health == {"status": "ok", "db_connected": False}


def test_gameplay_routes_stay_anonymous(client):
    res = client.post("/start", json=START_BODY)
    assert res.status_code == 200, res.text
    gid = res.json()["game_id"]
    assert client.get(f"/state/{gid}").status_code == 200
    assert client.get("/rulebook").status_code == 200
    assert client.get("/setup_preview/1").status_code == 200
    report = client.post("/report", json={"description": "prueba de auth", "category": "otro"})
    assert report.status_code == 200, report.text
    assert client.post(f"/save/{gid}").status_code == 200


def test_save_then_list_and_download_requires_operator(client):
    res = client.post("/start", json=START_BODY)
    gid = res.json()["game_id"]
    assert client.post(f"/save/{gid}").status_code == 200

    listing = client.get("/games", headers=_auth(TOKEN))
    assert listing.status_code == 200
    assert gid in [g["id"] for g in listing.json()["games"]]

    download = client.get(f"/games/{gid}/download", headers=_auth(TOKEN))
    assert download.status_code == 200
    assert "attachment" in download.headers.get("content-disposition", "")

    # Mismo id, sin credencial: 401 y ningún contenido de la partida.
    anon = client.get(f"/games/{gid}/download")
    assert anon.status_code == 401
    assert "attachment" not in anon.headers.get("content-disposition", "")
    assert anon.json() == {"detail": "Credencial de operador requerida."}
