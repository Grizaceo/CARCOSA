# Consulta contextual de reglas (HALI)

## Objetivo y alcance autorizado

Poder recordar efectos, momento de activación, condiciones y excepciones sin salir de la partida. Es una herramienta para jugar y diseñar el original físico, no un cambio de reglas, bots o balance.

## Contrato backend / frontend

`GET /rulebook` devuelve JSON de solo lectura:

```json
{
  "schema_version": 1,
  "source_note": "Referencia de la implementación digital; no sustituye las cartas físicas aprobadas.",
  "entries": [
    {
      "id": "VIAL",
      "aliases": [],
      "name": "Vial",
      "kind": "object",
      "effect": "Texto plano verificado contra el motor.",
      "timing": "Texto plano sobre cuándo se aplica.",
      "conditions": ["Condiciones comprobadas en el motor."],
      "exceptions": ["Excepciones y límites comprobados."],
      "implementation_status": "implemented",
      "action_types": ["USE_VIAL"],
      // action_params discrimina las acciones que comparten tipo pero no
      // objeto: USE_OBJECT se emite una vez POR OBJETO (data.object_id) y
      // USE_ATTACH_TALE una vez por cuento (data.tale_id). El cliente compara
      // field Y value; sin esto atribuiría a esta regla la acción de otro
      // objeto y afirmaría "el servidor ofrece ahora mismo" sobre algo que el
      // jugador no tiene. P. ej. COMPASS:
      //   {"USE_OBJECT": {"field": "object_id", "value": "COMPASS"}}
      // Sin action_params, un tipo solo es atribuible si el catálogo entero
      // confirma que ninguna otra entrada lo comparte; si no, se degrada a
      // "unknown" en vez de afirmar disponibilidad.
      "action_params": null,
      "sources": [{"path": "engine/objects.py", "locator": "_use_vial", "label": "Motor digital"}],
      "physical": {"status": "unverified", "text": null, "note": "Texto físico aprobado no incorporado; pendiente de cotejo con los creadores."}
    }
  ]
}
```

Tipos: `object`, `event`, `status`, `monster`, `omen`, `role`, `room`.
Estados de implementación: `implemented`, `partial`, `reference_only`.
Todos los textos son texto plano. `sources` tiene localizadores de símbolos/secciones, no números de línea frágiles. Las entradas pueden incluir `variant_note` solamente si existe una variante comprobada; no inventar aprobación ni comparaciones.

El servidor tiene una referencia propia en `sim/rulebook.py`. No se importa texto del frontend para afirmar efectos del motor. Las reglas permanecen en `engine/`. No hay endpoint de mutación del catálogo.

## Fuentes y límites

- `documentos/reglas_simuladas.md` se define como descripción de la simulación, NO como transcripción del original físico. Etiquetarlo correctamente.
- Catálogos/comentarios pueden estar desactualizados: corroborar efectos con handlers, legalidad y transición.
- Efectos ausentes/parciales deben decirlo; nunca convertir un hueco en una regla inventada.
- El texto físico aprobado no se encuentra incorporado como fuente verificable en el material inspeccionado. Mostrarlo como pendiente de cotejo, no atribuir canon al código.
- En replay, el catálogo describe la implementación actual, no certifica la versión del motor que grabó el archivo.

## Interfaz mínima

- Botón visible «Consultar reglas», buscador por nombre/ID (insensible a acentos) y filtro por tipo.
- Panel persistente de consulta con efecto, cuándo, condiciones, excepciones, estado y fuentes, diferenciados del original físico.
- Acceso contextual desde rol, inventario, estados, carta revelada/crónica y sala (botón de sala o Shift+clic; NO reemplazar el clic normal que mueve).
- Ocultar la identidad de salas especiales aún boca abajo. Los resultados generales del catálogo no indican qué sala oculta corresponde a qué posición.

### Límite conocido del transporte, no de la capa de consulta

Esta capacidad **no** oculta nada en el cable. `GET /state` (`sim/game_server.py:520`) emite `special_card_id` y el mazo completo de **todas** las salas, reveladas o no, y `web/hali/js/hali-data.js` los copia tal cual a `frame.SP`. Quien abra DevTools ve la identidad de cada sala especial boca abajo.

- Es una decisión de transporte **preexistente** (`cc47b107f`, 2026-06-10), no introducida aquí: el cliente depende de `special_card_id` para saber que una sala tiene mazo, y `deck.cards` alimenta el contador de cartas restantes. Ocultarlo exige un contrato de Visibility más amplio.
- Lo que sí garantiza esta capacidad: la **interfaz** no resuelve ni nombra una sala boca abajo. `roomContext()` devuelve `ref:null`, `specialId:null`, `hidden:true`, y Shift+clic no puede construir una referencia válida a algo no develado. La regla se respeta donde se lee, no donde se transmite.
- Corregirlo requiere cambiar el contrato de `/state` para todos los clientes, no solo HALI. Queda como trabajo aparte y declarado.
- Mostrar datos observados del jugador/sala (cordura, acciones, cargas). Disponibilidad solo desde `GET /legal`; no inferir reglas ni razones de bloqueo en JS. Consultar NUNCA hace `POST /act`.
- Los avances del juego actualizan el contexto sin cerrar el panel ni cambiar la regla seleccionada.
- Error de red y entidad desconocida tienen mensajes explícitos, sin mostrar una ficha anterior como si correspondiera.
- Navegación por teclado, cierre con botón y Escape; móvil sin desbordamiento horizontal.

## Estrategia de verificación

Criticidad MEDIUM-HIGH: función principal para los dos cocreadores.

| Tipo | Alcance | Resultado requerido |
|---|---|---|
| Unit | catálogo, aliases, cobertura de setup/catálogos, búsqueda y selección | rojo antes de implementar; verde después |
| Integración | ruta HTTP de solo lectura y contenido verificable | JSON contractual, sin estado/mazos ni escrituras |
| E2E | navegador real + servidor local, partida humana/espectador/replay | buscar y consultar fuentes, contexto estable, chips y salas, sin acciones involuntarias |
| Regresión | suite Python existente + checks JS | separar fallo previo de entrenamiento de cualquier regresión nueva |
| Revisión independiente | precisión de efectos y UI/HTTP | hallazgos reproducidos y corregidos antes del cierre |

Se omiten benchmarks/RL, carga/performance intensiva, despliegue público y contratos de proveedores externos: no son necesarios para esta consulta y no están autorizados.

## Cierre

Entrega funcionando en servidor local, URL y commit local verificados. No publicar ni hacer push. Conservar sin modificar el WIP previo (`reports/experiments.csv` y archivos no rastreados ajenos a esta función).
