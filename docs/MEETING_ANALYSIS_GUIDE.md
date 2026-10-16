# HALI: guía de análisis para la conversación con el creador

## Abrir y volver a arrancar

URL local: http://127.0.0.1:8766/static/hali/

Si no responde, desde la raíz de CARCOSA:

```bash
.venv/bin/python tools/serve_analysis.py
```

Servidor solo en loopback, sin conexión a base de datos. Guarda sesiones y replays en `~/.local/share/carcosa-analysis/`, fuera de scratch. No abrir otro servidor en ese puerto si ya está escuchando.

## Recorrido recomendado

1. Para aprender jugando: selecciona «yo» en los cuatro asientos y crea la partida. Así controlas el equipo completo; los botones de acción proceden de `/legal`, no de reglas inventadas en la UI.
2. Consulta el rol, objeto o estado pulsando su ficha. Usa búsqueda y filtros del catálogo; **Shift+clic** sobre una sala consulta sin moverte ni consumir acciones. Un clic normal puede mover.
3. Abre **Análisis de partida**: muestra cordura, llaves, monstruos/aturdimiento, cajas y tensión observada del motor. El objetivo se lee de la configuración de la sesión, no de un número supuesto por el frontend.
4. Anota una duda concreta y descarga la nota. Conserva el hecho, paso, semilla y política conocida; no incluye el orden oculto de los mazos. Descarga local, sin enviar a terceros.
5. Pulsa **Guardar partida** para conservar también la trayectoria. Desde la lista de partidas guardadas puedes abrir el replay; la nota por sí sola no contiene toda la partida.
6. Para observar: selecciona GOAL o RANDOM y **Ver 4 bots**. Nace pausado. **Paso**, **Atrás**, **Auto** y **Pausa** permiten detenerse sobre una consecuencia y consultar sus reglas.

## Qué significa la información

- **Catálogo digital actual:** describe lo que implementa el software, con sus fuentes. No equivale a aprobación del reglamento físico: cotejar las dudas con el creador y sus cartas actuales.
- **Cambios observados:** diferencias entre estados, no explicación psicológica del bot ni atribución causal completa. Si faltan eventos intermedios, no reconstruye razones ficticias.
- **RANDOM:** decisiones aleatorias legales; no modelo validado de jugador novato. **GOAL:** heurística. **PPO:** modelo neuronal solicitado, puede caer a GOAL si no carga; el panel distingue solicitado y efectivo.
- Los replays viejos pueden carecer de tensión/configuración/cajas/política; el panel informa ausencia, no rellena con aproximaciones.

## Límites importantes

- `GameState.from_dict` conserva ahora rol, uso de habilidades por turno, aturdimiento y pila de descarte (roundtrip JSON y restauración probados). **Eso no certifica reinicios completos**: `serialize_session`/`deserialize_session` aún omiten política solicitada/efectiva y modo/pausa; la carga puede reanudar bots. Para la reunión, usar sesiones nuevas y guardar replays; no reiniciar el servidor para continuar una sesión activa.
- Step→back→step se verificó con RANDOM restaurando el RNG antes de elegir acción. No es garantía para políticas neuronales estocásticas ni para toda memoria interna de políticas.
- La API local expone datos ocultos del tablero en DevTools; la interfaz y la exportación de notas no los muestran. No es un servidor de juego adversarial seguro ni está expuesto a red.
- El pipeline de entrenamiento BC tiene un fallo separado de dimensiones 24/167 en `test_smoke_pipeline`. No se entrenaron bots ni se cambiaron reglas/balance para esta preparación.

## Evidencia

- `tests/e2e_web/e2e_hali_rules.py`: Chromium contra servidor real; consulta sin `/act`, contexto de asiento, acción humana, carta revelada, replay, espectador y móvil.
- `tests/e2e_web/e2e_hali_analysis.py`: política RANDOM efectiva, tensión real, pausa inicial, undo y redo deterministas, crónica, descarga saneada y auto/pausa.
- `tests/test_analysis_read_model.py`: igualdad con motor y lectura sin mutación.
- `tests/hali_analysis.test.cjs`: informe/render y ausencia honesta de datos.
