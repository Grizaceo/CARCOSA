"""Persisted engine fields must survive restore without resetting role abilities."""
import json
from engine.config import Config
from engine.state import GameState, MonsterState
from engine.types import RoomId
from sim.runner import make_smoke_state
from sim.game_server import serialize_session, deserialize_session, StartRequest
from engine.rng import RNG


def populated_state():
    state = make_smoke_state(seed=11, cfg=Config(ROLE_DRAW_MODE='FIXED'))
    state.players['P1'].free_move_used_this_turn = True
    state.players['P2'].double_roll_used_this_turn = True
    state.monsters.append(MonsterState('GOBLIN', RoomId('F1_R1'), stunned_remaining_rounds=2))
    state.discard_pile = ['OMEN:CAMPANA']
    return state


def test_game_state_json_roundtrip_preserves_all_fields():
    state = populated_state()
    payload = json.loads(json.dumps(state.to_dict()))
    restored = GameState.from_dict(payload)
    assert json.loads(json.dumps(restored.to_dict())) == payload


def test_session_restore_preserves_roles_usage_and_stun():
    state = populated_state()
    session = {'state':state, 'rng':RNG(11), 'seed':11, 'human_ids':set(state.players),
               'bot_ids':set(), 'has_human':True, 'step_idx':0, 'records':[],
               'start_request':StartRequest(seed=11,bot_policy='RANDOM')}
    restored = deserialize_session(json.loads(json.dumps(serialize_session(session))))
    assert json.loads(json.dumps(restored['state'].to_dict())) == json.loads(json.dumps(state.to_dict()))


def test_legacy_state_missing_new_fields_keeps_dataclass_defaults():
    payload = populated_state().to_dict()
    for p in payload['players'].values():
        for field in ['role_id','double_roll_used_this_turn','free_move_used_this_turn']:
            p.pop(field)
    for m in payload['monsters']: m.pop('stunned_remaining_rounds')
    restored = GameState.from_dict(payload)
    assert all(p.role_id=='DEFAULT' and not p.double_roll_used_this_turn and not p.free_move_used_this_turn for p in restored.players.values())
    assert all(m.stunned_remaining_rounds==0 for m in restored.monsters)
