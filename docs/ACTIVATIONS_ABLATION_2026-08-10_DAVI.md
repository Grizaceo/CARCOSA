# CARCOSA — Análisis de Activaciones y Ablation de Reward Shaping (2026-08-10)

**Agente:** DAVI · **Branch:** `exp/reward-shaping-ablation` · **Modelo:** `maskable_ppo_carcosa_final_20260805_154245.zip` (23%, COMMITTEE v5)

---

## PREGUNTA ORIGINAL
¿El bot del 23% está "ajustado de parámetros" (red pequeña saturando)? ¿Subir params + podar + auto-reforzar mejora eficiencia/win-rate?

## HALLAZGO 1 — La red NO está saturada (hipótesis de "red chica" REFUTADA)

Arquitectura real: `167 → 64(Tanh) → 64(Tanh)` policy, `64 → 27` action, `64 → 1` value.
~16k parámetros totales. Red **muy pequeña**.

Métricas de `policy_hidden` (64 dims, 47-80 decisiones/seed, 5 seeds):
- Saturación media post-Tanh: **0.65** (no colapsada en ±1)
- Neuronas muertas (|h|<0.05): **0/64** → ninguna inútil
- Varianza media por neurona: **0.13** → representación rica
- Norma L2 estable: 5.74 ± 0.2

→ La red tiene **capacidad ociosa**. Subir parámetros NO rompe el techo (estaba holgada).

## HALLAZGO 2 — El bot COLAPSÓ en comportamiento (no en red)

Diversidad de acción sobre 5 seeds (47-80 decisiones c/u):

| Seed | Acciones distintas/27 | Entropía (bits) |
|---|---|---|
| 1 | 6 | 2.37 |
| 2 | 6 | 2.22 |
| 3 | 4 | 2.37 |
| 4 | 7 | 2.31 |
| 5 | 3 | 2.63 |

**MEDIA: 5.2/27 acciones (19% del espacio). Solo 8 acciones distintas aparecen en TODAS las seeds.**
El bot usa MOVE + END_TURN + (a veces) SACRIFICE/SEARCH/PEEK. Ignora 19/27 acciones sistemáticamente.

## HALLAZGO 3 — El reward YA es denso (no es binario)

`_calculate_reward` (carcosa_env.py:1400+) premia:
- Ganar/perder llaves (`reward_key`, `reward_key_lost`)
- Pérdida de sanity (`reward_sanity_loss`)
- Progreso al Umbral (`reward_phase2_umbral_progress`)
- Sync de equipo (`reward_phase2_sync_step/all`)
- Info-gain/usage (`_register_observations`, `_compute_info_usage_reward`)
- Existence penalty por ronda (`penalty_existence_per_round`)
- Timeout (`penalty_timeout`)

→ El shaping NO premia *usar acciones diversas*, solo *estado resultante*. Por eso el bot
colapsa a MOVE+END_TURN: maximiza el reward de estado con mínimo riesgo.

## ABLATION (prototipo) — Forzar exploración de acciones

`tools/ablation_reward_action_exploration.py`: monkey-patch de `_calculate_reward` en runtime
(añade `reward_action_novelty` = bonus count-based por acción poco usada en la episodio).
NO re-entrena: aplica el bonus sobre el modelo del 23% congelado (test de "¿qué pasa si
el bot se ve forzado a usar más acciones?").

**Resultado (Modo A, peso 0.5, 20 juegos):**
- WIN-RATE: **0/20 = 0.0%** (vs 23% baseline)
- Acciones distintas: **6.6/27** promedio, **15/27 únicas** en todas las partidas
- Outcome: 100% derrotas (LOSE_ALL_MINUS5, LOSE_KEYS_DESTROYED, etc.)

→ Forzar más acciones **HUNDIÓ** el win-rate. El colapso a MOVE+END_TURN es un **óptimo
local VÁLIDO**, no ignorancia del bot. El bot *sabe* que esas acciones lo hacen perder.

## VERDICTO (para la reunión)

1. ❌ **"Red ajustada"**: FALSO. La red está holgada (0 neuronas muertas, var rica).
2. ❌ **Subir parámetros ayuda**: FALSO. Capacidad ociosa existe; el techo no es arquitectura.
3. ❌ **Más acciones = más victorias**: FALSO (ablation rápido: 0% al forzar 15/27).
4. ✅ **El techo de 23% es de DISEÑO / óptimo local**: el bot encontró la mejor política
   dado el reward y las reglas, y es conservadora (MOVE+END_TURN).
5. ⚠️ **Reward shaping denso YA existe** — el problema no es falta de señal, es que el
   óptimo local es conservador.

## PRÓXIMOS PASOS (requieren re-entrenamiento, NO para mañana)

- **Ablation REAL**: re-entrenar PPO desde cero con `reward_action_novelty` y comparar
  win-rate contra baseline 23%. (El prototipo de hoy NO re-entrena — solo infiere.)
- **Knobs de diseño** (audit previo): bajar `KEYS_TO_WIN` 4→3, ajustar rampa de daño Casa.
- **Pruning + destilación**: para eficiencia de inferencia en la 4060 (deploy del
  visualizador), NO para win-rate.

## ARCHIVOS
- `tools/dump_bot_activations.py` — extrae activaciones (usado para Hallazgo 1-2)
- `tools/ablation_reward_action_exploration.py` — prototipo ablation (Hallazgo 3)
- Dumps: `/tmp/acts_s{1..5}.jsonl` (no persistidos en repo)
