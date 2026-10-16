"""Real API RANDOM undo/redo: engine state, RNG and records, not UI similarity."""
import copy
import pytest
from fastapi.testclient import TestClient
from sim import game_server as server


@pytest.mark.parametrize('seed', [11, 777])
def test_random_redo_across_players_and_rounds(seed, tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv('DATABASE_URL', raising=False)
    # Separate process/module session storage is restored after this test.
    monkeypatch.setattr(server, '_sessions', {})
    monkeypatch.setattr(server, '_ws_connections', {})
    with TestClient(server.app) as client:
        res = client.post('/start', json={
            'seed': seed, 'draw_mode': 'FIXED', 'bot_policy': 'RANDOM',
            'spectator_mode': 'step',
            'players_config': [{'pid': pid, 'control': 'bot'} for pid in ['P1','P2','P3','P4']],
        })
        assert res.status_code == 200, res.text
        gid = res.json()['game_id']
        session = server._sessions[gid]
        actors, rounds = set(), set()
        def capture():
            return copy.deepcopy((session['state'].to_dict(), server.serialize_rng(session['rng']), session['records']))
        def advance(action):
            response = client.post('/advance', json={'game_id': gid, 'action': action})
            assert response.status_code == 200, response.text
            return response.json()
        for _ in range(24):
            before = capture()
            result = advance('step')
            assert result['paused']
            assert session['effective_bot_policy'] == 'RANDOM'
            forward = capture()
            actors.add(result['state']['active_actor'])
            rounds.add(result['state']['round'])
            advance('back')
            assert capture() == before
            advance('step')
            assert capture() == forward
        assert {'P1','P2','P3','P4'}.issubset(actors)
        assert max(rounds) >= 2
