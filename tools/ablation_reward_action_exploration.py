"""
PROTOTIPO ABLATION — Reward shaping por exploración de acciones (exp/reward-shaping-ablation)

OBJETIVO: testear si premiar el USO de acciones infra-usadas rompe el colapso
a 5.2/27 acciones y (o no) sube el win-rate. NO toca el modelo del 23%.

Dos variantes:
  A) ACTION_NOVELTY: bonus por acción poco usada en la episodio (count-based).
  B) ACTION_ENTROPY: bonus por entropía de la distribución de acciones en la episodio.

El script monkey-patchea _calculate_reward en runtime (no muta carcosa_env.py),
corre N partidas headless con el bot del 23%, y reporta:
  - diversidad de acciones (cuántas de 27 usa)
  - entropía de política
  - win-rate aproximado (si el env tiene reward de victoria, lo leemos de info/outcome)
"""
from __future__ import annotations
import numpy as np
import torch
from collections import Counter
from pathlib import Path

import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sb3_contrib import MaskablePPO
from train.carcosa_env import CarcosaEnv
from engine.config import Config
from engine.rng import RNG
from engine.transition import step as engine_step
from engine.legality import get_legal_actions
from engine.actions import Action, ActionType
from sim.runner import make_smoke_state
from sim.policies import PPOCARCOPlayerPolicy

MODEL = "models/maskable_ppo_carcosa_final_20260805_154245.zip"
N_GAMES = 20
MODE = "A"  # A=novelty, B=entropy

# ----- parchear reward en runtime -----
_base_calc = CarcosaEnv._calculate_reward

class ActionVisitTracker:
    """Cuenta visitas por acción DENTRO de una episodio."""
    def __init__(self):
        self.counts = Counter()
    def bump(self, action_type: str):
        self.counts[action_type] += 1
    def novelty(self, action_type: str) -> float:
        # inverse count: acciones raras => bonus alto
        c = self.counts.get(action_type, 0)
        return 1.0 / (1.0 + c)

trackers = {}  # actor -> tracker (se resetea por episodio externamente)

def patched_calculate_reward(self, prev_state, next_state, action, actor,
                             legal_actions, observations, illegal_action_intent=False):
    r = _base_calc(self, prev_state, next_state, action, actor, legal_actions,
                   observations, illegal_action_intent)
    atype = action.type.name if hasattr(action.type, "name") else str(action.type)
    tr = trackers.get(actor)
    if tr is not None:
        if MODE == "A":
            r += self.ablation_novelty_weight * tr.novelty(atype)
        tr.bump(atype)
    return r

CarcosaEnv._calculate_reward = patched_calculate_reward
CarcosaEnv.ablation_novelty_weight = 0.5  # hiperparam a tunear

def run_game(seed: int, weight: float):
    CarcosaEnv.ablation_novelty_weight = weight
    trackers.clear()
    env = CarcosaEnv(seed=seed)
    # limpiamos tracker global y creamos uno por actor al reset
    obs, info = env.reset()
    for pid in env.state.players:
        trackers[pid] = ActionVisitTracker()

    model = MaskablePPO.load(MODEL, device="cpu")
    policy = model.policy
    policy.eval()

    action_counter = Counter()
    steps = 0
    terminated = truncated = False
    while not (terminated or truncated) and steps < env.max_steps:
        steps += 1
        actor = env.state.turn_order[env.state.turn_pos]
        # tracker por actor
        if actor not in trackers:
            trackers[actor] = ActionVisitTracker()
        obs_t = torch.as_tensor(obs, dtype=torch.float32).unsqueeze(0)
        with torch.no_grad():
            latent = policy.extract_features(obs_t, None)
            p_lat = policy.mlp_extractor.policy_net(latent)
            logits = policy.action_net(p_lat)
            try:
                mask = policy.action_masks(obs_t)
                if mask is not None:
                    logits = torch.where(mask, logits, torch.tensor(-1e10))
            except Exception:
                pass
            aidx = int(torch.argmax(logits, dim=-1).item())
        # nombre de la acción elegida via get_legal_actions (como dump original)
        legal = get_legal_actions(env.state, actor)
        chosen = legal[aidx] if 0 <= aidx < len(legal) else (legal[0] if legal else None)
        if chosen is not None:
            action_counter[chosen.type.name] += 1
        obs, reward, terminated, truncated, info = env.step(aidx)

    outcome = env.state.outcome if env.state.game_over else "TIMEOUT"
    won = outcome == "WIN"
    n_actions = len(action_counter)
    return {"seed": seed, "won": won, "n_actions": n_actions,
            "actions": dict(action_counter), "steps": steps, "outcome": outcome}

if __name__ == "__main__":
    print(f"=== ABLATION MODE {MODE} | {N_GAMES} juegos | peso novelty={CarcosaEnv.ablation_novelty_weight} ===")
    results = [run_game(s, CarcosaEnv.ablation_novelty_weight) for s in range(1, N_GAMES + 1)]
    wins = sum(r["won"] for r in results)
    nact = [r["n_actions"] for r in results]
    print(f"\nWIN-RATE: {wins}/{N_GAMES} = {100*wins/N_GAMES:.1f}%")
    print(f"ACCIONES distintas promedio: {np.mean(nact):.1f}/27 (rango {min(nact)}-{max(nact)})")
    # acciones únicas en todas las partidas
    all_used = set()
    for r in results:
        all_used.update(r["actions"].keys())
    print(f"ACCIONES únicas usadas (todas las partidas): {len(all_used)}/27")
    print(f"  -> {sorted(all_used)}")
    print(f"\n(outcome desglose: " + ", ".join(f"{r['outcome']}" for r in results) + ")")
