"""
sim/rulebook.py — Catalogo de consulta contextual de reglas (consulta HALI).

Contrato: docs/RULES_LOOKUP.md. Endpoint de solo lectura `GET /rulebook`.

REGLA EDITORIAL (no negociable)
-------------------------------
Cada `effect` describe lo que el MOTOR HACE, ejecutado y observado. Nada se
afirma que no este implementado:

- Sin handler en el motor -> `reference_only`, y el texto lo dice.
- Efecto Implementado a medias -> `partial`, y el texto declara que parte falta.
- Comentarios y catalogos del motor son localizadores, NO autoridad: si un
  comentario y el handler discrepan, gana el handler y el texto refleja esto.

PROVENIENCIA
------------
Fuente actual: el motor (`engine/`) en este commit. No se importa texto del
frontend ni de PDF legacy. El texto fisico aprobado de las cartas/reglas de los
creadores no esta incorporado como fuente verificable en el material revisado, por
lo que `physical.status` es "unverified" en todas las entradas.

Sobre documentos fisicos: NO se afirma que no exista documento fisico alguno. En
`docs/` hay artefactos tecnicos (`docs/archive/Carcosa_Libro_Tecnico_v0_1_extracted.md`,
`docs/archive/Carcosa_Canon_P0_extracted.md`), un artefacto generado
(`docs/releases/Carcosa_Reglas_PnP_html_artefacto.md`) y PDF legacy; ninguno ha
sido cotejado ni aprobado contra las cartas vigentes, asi que no se usan como
fuente de efectos.

El catalogo es estatico: no expone partidas, mazos, RNG, manos ni estado oculto.
"""

from __future__ import annotations

import unicodedata
from typing import Any, Dict, Iterable, List, Optional

RULEBOOK_SCHEMA_VERSION = 1

SOURCE_NOTE = (
    "Catalogo derivado de la implementacion digital vigente (engine/ en este commit). "
    "El texto fisico aprobado de las cartas/reglas no esta incorporado como fuente "
    "verificable: cada entrada queda pendiente de cotejo con las cartas/reglas fisicas "
    "vigentes de los creadores. En docs/ existen artefactos tecnicos, un artefacto "
    "generado y PDF legacy que no han sido cotejados ni aprobados contra las cartas "
    "vigentes, por lo que no se usan como fuente de efectos. En replay, esto describe la "
    "implementacion actual y no certifica la version del motor que grabo el archivo."
)

KINDS = {"object", "event", "status", "monster", "omen", "role", "room"}
IMPLEMENTATION_STATUSES = {"implemented", "partial", "reference_only"}

_PHYSICAL_NOTE = (
    "Pendiente de cotejo con las cartas/reglas fisicas vigentes de los creadores."
)
_NO_HANDLER = (
    "Sin efecto implementado en el motor: el motor no tiene handler para esta entidad "
    "y ninguna accion lo consume ni lo activa."
)

# Etiquetas de fuente reutilizadas.
_MOTOR = "Motor digital (implementacion vigente)"
_CATALOG = "Catalogo del motor"
_LEGAL = "Legibilidad / accion legal"


def _src(path: str, locator: str, label: str) -> Dict[str, str]:
    return {"path": path, "locator": locator, "label": label}


def _entry(
    entry_id: str,
    *,
    name: str,
    kind: str,
    effect: str,
    timing: str,
    conditions: Iterable[str] = (),
    exceptions: Iterable[str] = (),
    implementation_status: str,
    action_types: Iterable[str] = (),
    sources: Iterable[Dict[str, str]],
    aliases: Iterable[str] = (),
    action_params: Optional[Dict[str, Dict[str, str]]] = None,
) -> Dict[str, Any]:
    """Construye una entrada del catalogo con el esquema de docs/RULES_LOOKUP.md.

    action_params discrimina las acciones que comparten tipo pero no objeto:
    USE_OBJECT se emite una vez POR OBJETO (data.object_id) y USE_ATTACH_TALE
    una vez por cuento (data.tale_id). Cada tipo declara el campo que lo
    identifica y el valor esperado, p. ej.
    {"USE_OBJECT": {"field": "object_id", "value": "COMPASS"}}.
    Sin esto el cliente no puede distinguir "tienes la Brújula" de "tienes un
    frasco" y afirmaría disponibilidad sobre un objeto que no es del jugador.
    """
    return {
        "id": entry_id,
        "aliases": list(aliases),
        "name": name,
        "kind": kind,
        "effect": effect,
        "timing": timing,
        "conditions": list(conditions),
        "exceptions": list(exceptions),
        "implementation_status": implementation_status,
        "action_types": list(action_types),
        "action_params": dict(action_params) if action_params else None,
        "sources": list(sources),
        "physical": {
            "status": "unverified",
            "text": None,
            "note": _PHYSICAL_NOTE,
        },
    }


# ── Secciones del catalogo ──────────────────────────────────────────────────

_OBJECTS: List[Dict[str, Any]] = [
    _entry(
        "COMPASS",
        name="Brujula",
        kind="object",
        aliases=["BRUJULA"],
        effect="Mueve al portador al pasillo del piso en el que ya se encuentra. "
               "Un solo uso.",
        timing="Accion gratuita (coste 0) al resolver USE_OBJECT.",
        conditions=["Tener COMPASS en el inventario."],
        exceptions=[
            "No otorga ninguna accion ni movimiento adicional: el unico efecto es la "
            "reubicacion en el pasillo del piso actual.",
            "El comentario del catalogo que lo describe como '+1 movimiento gratis' no "
            "coincide con el handler, que solo reescribe la habitacion del portador.",
        ],
        implementation_status="implemented",
        action_types=["USE_OBJECT"],
        action_params={"USE_OBJECT": {"field": "object_id", "value": "COMPASS"}},
        sources=[
            _src("engine/objects.py", "_use_compass", _MOTOR),
            _src("engine/rules/actions_cost.py", "free_action_types (USE_OBJECT)", _MOTOR),
            _src("engine/catalogs/objects.py", "OBJECT_CATALOG['COMPASS'] (uses=1)", _CATALOG),
        ],
    ),
    _entry(
        "VIAL",
        name="Vial",
        kind="object",
        effect="Recupera 2 de cordura, sin superar la maxima efectiva del jugador. "
               "Un solo uso.",
        timing="Accion gratuita (coste 0) al resolver USE_OBJECT.",
        conditions=["Tener VIAL en el inventario."],
        exceptions=[
            "La cura se limita a la maxima efectiva: si la cordura esta al tope, el resto "
            "de la cura se pierde.",
            "La maxima efectiva sube 1 con el tesoro TREASURE_RING en el inventario.",
        ],
        implementation_status="implemented",
        action_types=["USE_OBJECT"],
        action_params={"USE_OBJECT": {"field": "object_id", "value": "VIAL"}},
        sources=[
            _src("engine/objects.py", "_use_vial", _MOTOR),
            _src("engine/systems/sanity.py", "heal_player / sanity_cap", _MOTOR),
            _src("engine/catalogs/objects.py", "OBJECT_CATALOG['VIAL'] (uses=1)", _CATALOG),
        ],
    ),
    _entry(
        "BLUNT",
        name="Objeto Contundente",
        kind="object",
        aliases=["CONTUNDENTE"],
        effect="Aturde 2 rondas al PRIMER monstruo de la habitacion del portador. "
               "El Duende suelta el botin robado al ser aturdido.",
        timing="Accion de coste 1 (USE_BLUNT); coste 0 para el rol Luchador.",
        conditions=[
            "Tener BLUNT en el inventario.",
            "Debe haber al menos un monstruo en la misma habitacion.",
        ],
        exceptions=[
            "El Rey de Amarillo es inmune: nunca queda aturdido.",
            "ICE_SERVANT y BABY_SPIDER se eliminan del tablero en lugar de aturdirse.",
            "Solo afecta al primer monstruo de la habitacion: el recorrido del handler "
            "termina en el primero.",
            "El rol Luchador puede usarlo como reaccion sin coste de accion.",
        ],
        implementation_status="implemented",
        action_types=["USE_BLUNT", "USE_OBJECT"],
        sources=[
            _src("engine/objects.py", "_use_blunt", _MOTOR),
            _src("engine/systems/player.py", "USE_BLUNT (brawler_blunt_free)", _MOTOR),
            _src("engine/legality.py", "get_legal_actions (bloque USE_BLUNT)", _LEGAL),
        ],
    ),
    _entry(
        "PORTABLE_STAIRS",
        name="Escalera Portatil",
        kind="object",
        effect="Sube o baja exactamente 1 piso, dejando al portador en el pasillo del "
               "piso de destino. Un solo uso segun el catalogo.",
        timing="Accion de coste 1 (USE_PORTABLE_STAIRS).",
        conditions=[
            "Tener PORTABLE_STAIRS en el inventario.",
            "El piso de destino debe ser valido (F1-F3).",
        ],
        exceptions=[
            "NO VERIFICABLE EN ESTE COMMIT: la rama del motor que la ejecuta falla. "
            "engine/systems/player.py llama a transition.consume_object, simbolo que no "
            "existe en engine/transition.py, y la accion lanza AttributeError antes de "
            "mover a nadie.",
            "El motor ofrece acciones separadas para subir (UP) y bajar (DOWN).",
        ],
        implementation_status="partial",
        action_types=["USE_PORTABLE_STAIRS"],
        sources=[
            _src("engine/systems/player.py", "USE_PORTABLE_STAIRS (llama transition.consume_object)", _MOTOR),
            _src("engine/legality.py", "get_legal_actions (bloque USE_PORTABLE_STAIRS)", _LEGAL),
            _src("engine/catalogs/objects.py", "OBJECT_CATALOG['PORTABLE_STAIRS']", _CATALOG),
        ],
    ),
    _entry(
        "TREASURE_STAIRS",
        name="Escaleras Tesoro",
        kind="object",
        effect="Registra una escalera temporal en la habitacion actual, valida solo para "
               "el turno del jugador que la activa. 3 cargas: el objeto no se consume en "
               "el primer uso.",
        timing="Accion gratuita (coste 0) al resolver USE_OBJECT.",
        conditions=["Tener TREASURE_STAIRS en el inventario."],
        exceptions=[
            "Agotadas las 3 cargas, el objeto sale del inventario.",
            "La escalera temporal no cruza pisos: es un atajo dentro de la habitacion.",
        ],
        implementation_status="implemented",
        action_types=["USE_OBJECT"],
        action_params={"USE_OBJECT": {"field": "object_id", "value": "TREASURE_STAIRS"}},
        sources=[
            _src("engine/objects.py", "_use_treasure_stairs", _MOTOR),
            _src("engine/legality.py", "_temp_stairs_active", _LEGAL),
            _src("engine/catalogs/objects.py", "OBJECT_CATALOG['TREASURE_STAIRS'] (uses=3)", _CATALOG),
        ],
    ),
    _entry(
        "TREASURE_RING",
        name="Llavero",
        kind="object",
        aliases=["LLAVERO"],
        effect="Tesoro de efecto pasivo, sin accion de activacion propia: +1 hueco de "
               "llave y +1 a la cordura maxima efectiva mientras este en el inventario.",
        timing="Pasivo: se recalcula cada vez que el motor consulta los limites del jugador.",
        conditions=["Tener TREASURE_RING en el inventario."],
        exceptions=[
            "No se 'usa': no tiene handler de uso y no se consume.",
            "Vendible en Motemey por ser tesoro.",
            "Puede perderse por el Duende (robo de inventario) o por el omen de total "
            "alto del Duende, porque no es soulbound.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/objects.py", "has_treasure_ring / get_max_keys_capacity / get_effective_sanity_max", _MOTOR),
            _src("engine/handlers/special_rooms.py", "_motemey_sell", _MOTOR),
            _src("engine/catalogs/objects.py", "OBJECT_CATALOG['TREASURE_RING'] (is_treasure)", _CATALOG),
        ],
    ),
    _entry(
        "ROPE",
        name="Cuerda",
        kind="object",
        aliases=["CUERDA"],
        effect=_NO_HANDLER,
        timing="No se activa: el motor no le asocia ninguna accion.",
        conditions=["Solo puede estar en el inventario; no tiene acciones."],
        exceptions=[
            "No atribuirle ningun efecto: el motor lo registra en el catalogo (uses=1) "
            "pero no tiene handler de uso.",
        ],
        implementation_status="reference_only",
        action_types=[],
        sources=[
            _src("engine/catalogs/objects.py", "OBJECT_CATALOG['ROPE'] (uses=1)", _CATALOG),
            _src("engine/handlers/objects.py", "OBJECT_USE_HANDLERS (ROPE ausente)", _MOTOR),
        ],
    ),
    _entry(
        "BOOK_CHAMBERS",
        name="El Rey de Amarillo (libro)",
        kind="object",
        aliases=["CHAMBERS_BOOK"],
        effect="Libro soulbound. Permite unirle cuentos (USE_ATTACH_TALE); cada cuento "
               "unido incrementa el contador de desaparecion del Rey. Por si solo no "
               "hace desaparecer al Rey.",
        timing="Al resolver USE_ATTACH_TALE teniendo un cuento en el inventario.",
        conditions=[
            "Tener el libro y al menos un cuento (TALE_*) en el inventario.",
        ],
        exceptions=[
            "Es soulbound: no puede descartarse, venderse ni depositarse en la armeria.",
            "No desaparece al Rey por si solo: hacen falta cuentos.",
            "El contador se acumula: el contador de rondas de desaparecimiento es igual "
            "al numero de cuentos unidos.",
        ],
        implementation_status="implemented",
        action_types=["USE_ATTACH_TALE"],
        sources=[
            _src("engine/systems/player.py", "USE_ATTACH_TALE (chambers_tales_attached)", _MOTOR),
            _src("engine/legality.py", "get_legal_actions (bloque USE_ATTACH_TALE)", _LEGAL),
            _src("engine/catalogs/objects.py", "OBJECT_CATALOG['BOOK_CHAMBERS'] (is_soulbound)", _CATALOG),
        ],
    ),
    _entry(
        "TALE_SIGN",
        name="El Signo de Amarillo",
        kind="object",
        aliases=["EL_SIGNO_DE_AMARILLO"],
        effect="Cuento de Amarillo. Se une al libro BOOK_CHAMBERS mediante "
               "USE_ATTACH_TALE, lo que incrementa el contador de desaparecion del Rey.",
        timing="Al resolver USE_ATTACH_TALE teniendo el libro.",
        conditions=["Tener el libro BOOK_CHAMBERS y este cuento en el inventario."],
        exceptions=["Los cuentos no tienen efecto propio: valen por unirse al libro."],
        implementation_status="implemented",
        action_types=["USE_ATTACH_TALE"],
        action_params={"USE_ATTACH_TALE": {"field": "tale_id", "value": "TALE_SIGN"}},
        sources=[
            _src("engine/systems/player.py", "USE_ATTACH_TALE", _MOTOR),
            _src("engine/catalogs/objects.py", "OBJECT_CATALOG['TALE_SIGN'] (uses=null)", _CATALOG),
        ],
    ),
    _entry(
        "TALE_MASK",
        name="La Mascara",
        kind="object",
        aliases=["LA_MASCARA"],
        effect="Cuento de Amarillo. Se une al libro BOOK_CHAMBERS mediante "
               "USE_ATTACH_TALE, lo que incrementa el contador de desaparecion del Rey.",
        timing="Al resolver USE_ATTACH_TALE teniendo el libro.",
        conditions=["Tener el libro BOOK_CHAMBERS y este cuento en el inventario."],
        exceptions=["Los cuentos no tienen efecto propio: valen por unirse al libro."],
        implementation_status="implemented",
        action_types=["USE_ATTACH_TALE"],
        action_params={"USE_ATTACH_TALE": {"field": "tale_id", "value": "TALE_MASK"}},
        sources=[
            _src("engine/systems/player.py", "USE_ATTACH_TALE", _MOTOR),
            _src("engine/catalogs/objects.py", "OBJECT_CATALOG['TALE_MASK'] (uses=null)", _CATALOG),
        ],
    ),
    _entry(
        "TALE_REPAIRER",
        name="El Reparador de Reputaciones",
        kind="object",
        aliases=["EL_REPARADOR_DE_REPUTACIONES"],
        effect="Cuento de Amarillo. Se une al libro BOOK_CHAMBERS mediante "
               "USE_ATTACH_TALE, lo que incrementa el contador de desaparecion del Rey.",
        timing="Al resolver USE_ATTACH_TALE teniendo el libro.",
        conditions=["Tener el libro BOOK_CHAMBERS y este cuento en el inventario."],
        exceptions=["Los cuentos no tienen efecto propio: valen por unirse al libro."],
        implementation_status="implemented",
        action_types=["USE_ATTACH_TALE"],
        action_params={"USE_ATTACH_TALE": {"field": "tale_id", "value": "TALE_REPAIRER"}},
        sources=[
            _src("engine/systems/player.py", "USE_ATTACH_TALE", _MOTOR),
            _src("engine/catalogs/objects.py", "OBJECT_CATALOG['TALE_REPAIRER']", _CATALOG),
        ],
    ),
    _entry(
        "TALE_DRAGON",
        name="En la Corte del Dragon",
        kind="object",
        aliases=["EN_LA_CORTE_DEL_DRAGON"],
        effect="Cuento de Amarillo. Se une al libro BOOK_CHAMBERS mediante "
               "USE_ATTACH_TALE, lo que incrementa el contador de desaparecion del Rey.",
        timing="Al resolver USE_ATTACH_TALE teniendo el libro.",
        conditions=["Tener el libro BOOK_CHAMBERS y este cuento en el inventario."],
        exceptions=["Los cuentos no tienen efecto propio: valen por unirse al libro."],
        implementation_status="implemented",
        action_types=["USE_ATTACH_TALE"],
        action_params={"USE_ATTACH_TALE": {"field": "tale_id", "value": "TALE_DRAGON"}},
        sources=[
            _src("engine/systems/player.py", "USE_ATTACH_TALE", _MOTOR),
            _src("engine/catalogs/objects.py", "OBJECT_CATALOG['TALE_DRAGON']", _CATALOG),
        ],
    ),
    _entry(
        "TREASURE_SCROLL",
        name="Pergamino",
        kind="object",
        aliases=["PERGAMINO"],
        effect="Tesoro sin efecto propio implementado: el motor no le tiene handler. Su "
               "valor real esta en poder venderse en Motemey.",
        timing="No se activa: el motor no le asocia ninguna accion.",
        conditions=["Solo puede estar en el inventario o en la armeria."],
        exceptions=[
            "Vendible en Motemey por ser tesoro (+1 de cordura; +3 segun el catalogo).",
            "Es descartable: no es soulbound, asi que se pierde con el Duende o con el "
            "omen de total alto.",
        ],
        implementation_status="partial",
        action_types=[],
        sources=[
            _src("engine/catalogs/objects.py", "OBJECT_CATALOG['TREASURE_SCROLL'] (is_treasure)", _CATALOG),
            _src("engine/handlers/objects.py", "OBJECT_USE_HANDLERS (ausente)", _MOTOR),
            _src("engine/handlers/special_rooms.py", "_motemey_sell", _MOTOR),
        ],
    ),
    _entry(
        "TREASURE_PENDANT",
        name="Colgante",
        kind="object",
        aliases=["COLGANTE"],
        effect="Tesoro sin efecto propio implementado: el motor no le tiene handler. Su "
               "valor real esta en poder venderse en Motemey.",
        timing="No se activa: el motor no le asocia ninguna accion.",
        conditions=["Solo puede estar en el inventario o en la armeria."],
        exceptions=[
            "Vendible en Motemey por ser tesoro (+1 de cordura; +3 segun el catalogo).",
            "Es descartable: no es soulbound.",
        ],
        implementation_status="partial",
        action_types=[],
        sources=[
            _src("engine/catalogs/objects.py", "OBJECT_CATALOG['TREASURE_PENDANT'] (is_treasure)", _CATALOG),
            _src("engine/handlers/special_rooms.py", "_motemey_sell", _MOTOR),
        ],
    ),
    _entry(
        "RING",
        name="Anillo",
        kind="object",
        aliases=["ANILLO"],
        effect="Tesoro sin efecto propio implementado: el motor no le tiene handler.",
        timing="No se activa: el motor no le asocia ninguna accion.",
        conditions=["Solo puede estar en el inventario o en la armeria."],
        exceptions=[
            "El comentario del catalogo describe 'todos a maxima cordura, portador -2 por "
            "turno', pero el motor no ejecuta ese efecto. Ese estado lo activa la carta "
            "CROWN, no RING.",
            "Vendible en Motemey por ser tesoro.",
            "Es descartable: el motor lo marca soulbound=False pese al comentario del "
            "catalogo que lo presenta como no descartable.",
        ],
        implementation_status="partial",
        action_types=[],
        sources=[
            _src("engine/catalogs/objects.py", "OBJECT_CATALOG['RING'] (is_treasure, is_soulbound=False)", _CATALOG),
            _src("engine/handlers/cards.py", "resolve_card_minimal (rama CROWN)", _MOTOR),
            _src("engine/handlers/special_rooms.py", "_motemey_sell", _MOTOR),
        ],
    ),
    _entry(
        "CROWN",
        name="Corona",
        kind="object",
        aliases=["CORONA"],
        effect="Tesoro soulbound. Al revelarse la carta CROWN, activa el Falso Rey en el "
               "piso del jugador que la posee. Solo se activa una vez por partida.",
        timing="Al revelar la carta CROWN (resolve_card_minimal, rama CROWN).",
        conditions=[
            "La bandera CROWN_YELLOW no debe estar ya activa: el motor solo la activa "
            "una vez por partida.",
        ],
        exceptions=[
            "Es soulbound: no puede descartarse ni venderse.",
            "El mazo canonico de setup no reparte la carta CROWN.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/cards.py", "resolve_card_minimal (rama CROWN)", _MOTOR),
            _src("engine/catalogs/objects.py", "OBJECT_CATALOG['CROWN'] (is_soulbound)", _CATALOG),
        ],
    ),
]

_STATES: List[Dict[str, Any]] = [
    _entry(
        "MALDITO",
        name="Maldito",
        kind="status",
        aliases=["CURSED"],
        effect="Al final de cada ronda, todos los OTROS jugadores que esten en el mismo "
               "piso que el maldito pierden 1 de cordura. El portador no se autoafecta.",
        timing="Final de cada ronda (apply_end_of_round_status_effects).",
        conditions=["El estado dura 2 rondas por defecto."],
        exceptions=[
            "El alcance es por PISO, no por habitacion: afecta tambien a quien este en "
            "otra habitacion del mismo piso.",
            "El propio maldito no pierde cordura por su propio estado.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/statuses.py", "_status_cursed", _MOTOR),
            _src("engine/effects/states_canonical.py", "CANONICAL_STATES['MALDITO']", _CATALOG),
        ],
    ),
    _entry(
        "SANIDAD",
        name="Sanidad",
        kind="status",
        aliases=["SANITY"],
        effect="Recupera 1 de cordura al final de CADA turno de la partida (propio o de "
               "cualquier otro jugador con SANIDAD). Ademas puede "
               "descartarse gratis (DISCARD_SANIDAD) para eliminar TODOS los estados, "
               "positivos y negativos.",
        timing="Final de cada turno de la partida para la cura; al resolver DISCARD_SANIDAD "
               "para la limpieza.",
        conditions=[
            "El estado dura 2 rondas por defecto.",
            "La cura se aplica a todo jugador que tenga SANIDAD al cerrar cada turno, no solo al titular.",
            "Para la limpieza: tener SANIDAD y resolver DISCARD_SANIDAD.",
        ],
        exceptions=[
            "La cura es por turno, NO inmunidad: el jugador sigue recibiendo el dano de "
            "eventos, de la Casa y del Rey.",
            "El descarte es lo unico que limpia estados: no hay expiracion gratuita.",
        ],
        implementation_status="implemented",
        action_types=["DISCARD_SANIDAD"],
        sources=[
            _src("engine/handlers/statuses.py", "_status_sanity", _MOTOR),
            _src("engine/systems/player.py", "DISCARD_SANIDAD (remove_all_statuses)", _MOTOR),
            _src("engine/effects/states_canonical.py", "CANONICAL_STATES['SANIDAD']", _CATALOG),
        ],
    ),
    _entry(
        "ENVENENADO",
        name="Envenenado",
        kind="status",
        aliases=["POISONED", "SANGRADO"],
        effect="Al final de cada ronda, el jugador pierde 1 de maxima de cordura; si su "
               "cordura actual superaba esa nueva maxima, se recorta a ella.",
        timing="Final de cada ronda (apply_end_of_round_status_effects).",
        conditions=[
            "El estado dura 2 rondas por defecto.",
            "La perdida de maxima solo ocurre mientras el estado este activo.",
        ],
        exceptions=[
            "La perdida de maxima es permanente aunque el estado expire: no se revierte.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/statuses.py", "_status_venom", _MOTOR),
            _src("engine/effects/states_canonical.py", "CANONICAL_STATES['ENVENENADO'] (permanent_effect)", _CATALOG),
        ],
    ),
    _entry(
        "PARANOIA",
        name="Paranoia",
        kind="status",
        aliases=["PARANOID"],
        effect="El jugador no puede entrar en ninguna habitacion ni pasillo donde haya "
               "otra Pobre Alma con PARANOIA.",
        timing="Comprobacion de legalidad en cada movimiento (get_legal_actions).",
        conditions=["El estado dura 2 rondas por defecto."],
        exceptions=[
            "Afecta tanto a habitaciones como al pasillo del piso.",
            "No impide la accion en el sitio: solo bloquea moverse a un espacio ocupado.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/legality.py", "_is_paranoia_move_legal", _LEGAL),
            _src("engine/effects/states_canonical.py", "CANONICAL_STATES['PARANOIA']", _CATALOG),
        ],
    ),
    _entry(
        "VANIDAD",
        name="Vanidad",
        kind="status",
        aliases=["VANITY"],
        effect="Anade 1 extra a cada perdida de cordura que sufra el jugador mientras el "
               "estado este activo.",
        timing="En cada perdida de cordura (apply_sanity_loss).",
        conditions=[
            "Se obtiene por el Salon de Belleza a partir de su segunda activacion.",
            "El estado dura 2 rondas por defecto.",
        ],
        exceptions=[
            "Algunas perdidas la ignoran explicitamente (apply_vanidad=False) para no "
            "encadenar el coste: la 3.a revelacion de TueTue y la rama negativa del "
            "Espejo de Amarillo.",
            "No bloquea el Salon de Belleza mientras este activo: el motor no ofrece esa "
            "accion cuando ya hay VANIDAD.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/systems/sanity.py", "apply_sanity_loss (bloque VANIDAD)", _MOTOR),
            _src("engine/handlers/special_rooms.py", "_salon_belleza", _MOTOR),
            _src("engine/effects/states_canonical.py", "can_use_special_room", _MOTOR),
        ],
    ),
    _entry(
        "ILUMINADO",
        name="Iluminado",
        kind="status",
        aliases=["ILLUMINATED"],
        effect="El jugador dispone de 1 accion adicional en su turno: con una base de 2 "
               "acciones pasa a tener 3.",
        timing="Calculo de acciones disponibles (get_available_actions).",
        conditions=["El estado debe estar activo en el momento de contar acciones."],
        exceptions=[
            "ACCION_REDUCIDA tiene prioridad y lo sobrescribe a 1 accion.",
            "STUN y TRAPPED dejan 0 acciones.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/effects/states_canonical.py", "get_available_actions (ILUMINADO)", _MOTOR),
            _src("engine/effects/states_canonical.py", "CANONICAL_STATES['ILUMINADO']", _CATALOG),
        ],
    ),
    _entry(
        "ACCION_REDUCIDA",
        name="Accion Reducida",
        kind="status",
        aliases=["REDUCED_ACTION"],
        effect="El jugador queda limitado a 1 sola accion disponible en su turno.",
        timing="Calculo de acciones disponibles (get_available_actions).",
        conditions=["Se activa por el omen de la Reina Helada de total alto."],
        exceptions=[
            "Anula el bonus de ILUMINADO porque se aplica despues en el calculo.",
            "El motor lo aplica recortando remaining_actions a 1, no como estado con "
            "duracion propia.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/effects/states_canonical.py", "get_available_actions (ACCION_REDUCIDA)", _MOTOR),
            _src("engine/handlers/omens.py", "_cap_actions_on_floor", _MOTOR),
        ],
    ),
    _entry(
        "STUN",
        name="Aturdido",
        kind="status",
        aliases=["ATURDIDO"],
        effect="El jugador no puede realizar ninguna accion: el calculo de acciones "
               "devuelve 0.",
        timing="Calculo de acciones disponibles (get_available_actions).",
        conditions=[
            "Se aplica al Explorador al usar escaleras con total < 3 y a cualquier jugador "
            "revelado por la Arana Bebe (1 ronda).",
        ],
        exceptions=[
            "STUN deja 0 acciones pero NO ofrece ESCAPE_TRAPPED: solo TRAPPED lo hace.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/effects/states_canonical.py", "get_available_actions (STUN)", _MOTOR),
            _src("engine/systems/player.py", "MOVE (bloque SCOUT / add_status STUN)", _MOTOR),
            _src("engine/handlers/monsters.py", "_reveal_baby_spider", _MOTOR),
        ],
    ),
    _entry(
        "TRAPPED",
        name="Atrapado",
        kind="status",
        aliases=["TRAPPED_SPIDER", "TRAPPED_SACK", "ATRAPADO"],
        effect="El jugador queda atrapado: la unica accion que se le ofrece es "
               "ESCAPE_TRAPPED. Al escaparse (d6 + cordura >= 3) se libera y el "
               "monstruo fuente queda aturdido 1 ronda. Si falla, pierde el turno.",
        timing="Restriccion permanente mientras dure el estado (3 rondas por defecto).",
        conditions=[
            "Se aplica por la Arana (revelacion, 3 rondas) o por el Viejo del Saco "
            "(aparicion, 3 rondas).",
            "Para liberarse hace falta ESCAPE_TRAPPED con total >= 3.",
        ],
        exceptions=[
            "Al liberarse, el monstruo fuente queda aturdido 1 ronda, salvo el Rey de "
            "Amarillo.",
            "Si el estado no registra monstruo fuente, se aturde al primer monstruo de la "
            "habitacion.",
            "Un TRAPPED del Viejo del Saco cancela los efectos de entrada de habitacion.",
        ],
        implementation_status="implemented",
        action_types=["ESCAPE_TRAPPED"],
        sources=[
            _src("engine/legality.py", "get_legal_actions (bloque TRAPPED)", _LEGAL),
            _src("engine/systems/player.py", "ESCAPE_TRAPPED", _MOTOR),
            _src("engine/handlers/monsters.py", "_reveal_spider / _post_spawn_sack", _MOTOR),
        ],
    ),
    _entry(
        "MOVIMIENTO_BLOQUEADO",
        name="Movimiento Bloqueado",
        kind="status",
        aliases=["MOVEMENT_BLOCKED"],
        effect="El jugador no puede usar acciones de movimiento; conserva sus acciones de "
               "otro tipo (meditar, buscar, activar habitacion, etc.).",
        timing="Mientras la Reina Helada esta activa en su piso.",
        conditions=[
            "Se anade a los jugadores cuyo piso coincide con el de la Reina al entrar.",
        ],
        exceptions=[
            "No bloquea el resto de acciones: solo el movimiento.",
            "No es un estado con duracion: es una lista de jugadores bloqueados en el "
            "estado de partida.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/legality.py", "get_legal_actions (bloque MOVIMIENTO_BLOQUEADO)", _LEGAL),
            _src("engine/handlers/monsters.py", "_post_spawn_reina_helada", _MOTOR),
        ],
    ),
]

_MONSTERS: List[Dict[str, Any]] = [
    _entry(
        "TUE_TUE",
        name="Tue Tue",
        kind="monster",
        aliases=["TUTUTUTU"],
        effect="Progresivo por numero de revelaciones y NO coloca ficha en el tablero. "
               "1.a revelacion: pierde 1 de cordura. 2.a: pierde 2. Desde la 3.a: "
               "intenta perder toda su cordura, con la proteccion del mecanismo de -5.",
        timing="Cada vez que se invoca su handler de aparicion.",
        conditions=[
            "Cada invocacion incrementa el contador global de revelaciones de TueTue.",
        ],
        exceptions=[
            "No aparece como monstruo en el tablero: no se le puede aturdir ni eliminar "
            "con el Objeto Contundente.",
            "La 3.a revelacion ignora VANIDAD (apply_vanidad=False).",
            "Si la perdida llevaria la cordura por debajo de -5, el motor ofrece primero "
            "el sacrificio, de modo que la perdida puede no llegar a aplicarse.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/monsters.py", "_spawn_tue_tue", _MOTOR),
            _src("engine/systems/monsters.py", "spawn_monster_from_card", _MOTOR),
            _src("engine/systems/sanity.py", "apply_sanity_loss (mecanismo de sacrificio)", _MOTOR),
        ],
    ),
    _entry(
        "DUENDE",
        name="Duende",
        kind="monster",
        aliases=["GOBLIN"],
        effect="Al aparecer, roba todos los objetos y llaves del jugador y se "
               "teletransporta a una habitacion vacia cercana. Al ser aturdido por el "
               "Objeto Contundente, suelta el botin.",
        timing="Post-aparicion, en el turno en que surge.",
        conditions=["Solo roba si el jugador tenia objetos o llaves."],
        exceptions=[
            "No inflige dano a la cordura: su coste es el botin.",
            "Queda aturdido 2 rondas por el contundente, pero permanece en el tablero.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/monsters.py", "_post_spawn_goblin", _MOTOR),
            _src("engine/objects.py", "_use_blunt (ramas DUENDE/GOBLIN)", _MOTOR),
        ],
    ),
    _entry(
        "VIEJO_DEL_SACO",
        name="Viejo del Saco",
        kind="monster",
        aliases=["VIEJO", "SACK", "BOGEYMAN"],
        effect="Al aparecer, atrapa al jugador (TRAPPED) y se teletransporta a una "
               "habitacion vacia arrastrando a su victima. El Objeto Contundente lo "
               "aturde y libera a la victima.",
        timing="Post-aparicion, en el turno en que surge.",
        conditions=["Puede tener una sola victima a la vez."],
        exceptions=[
            "Su victima (TRAPPED del Viejo) no dispara efectos de entrada de habitacion.",
            "Al ser aturdido queda 2 rondas inmovilizado, no eliminado del tablero.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/monsters.py", "_post_spawn_sack", _MOTOR),
            _src("engine/objects.py", "_use_blunt (ramas VIEJO/SACK)", _MOTOR),
            _src("engine/systems/rooms.py", "on_player_enters_room (excepcion Viejo)", _MOTOR),
        ],
    ),
    _entry(
        "ARAÑA",
        name="Arana",
        kind="monster",
        aliases=["SPIDER"],
        effect="Al revelarse como monstruo, atrapa al jugador (TRAPPED 3 rondas). Persigue "
               "a los jugadores y vuelve a atraparlos al entrar en su habitacion.",
        timing="Revelacion (TRAPPED) y movimiento a fin de ronda.",
        conditions=["Se mueve hacia los jugadores si no esta aturdida."],
        exceptions=[
            "Como maximo una Arana en el tablero: el omen de total bajo no la duplica.",
            "No inflige dano a la cordura: su coste es el atrapamiento.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/monsters.py", "_reveal_spider (ARAÑA y SPIDER)", _MOTOR),
            _src("engine/systems/monsters.py", "move_monsters (rama SPIDER/ARAÑA)", _MOTOR),
        ],
    ),
    _entry(
        "BABY_SPIDER",
        name="Arana Bebe",
        kind="monster",
        aliases=["ARAÑA_BEBE", "ARANA_BEBE"],
        effect="Al revelarse, aturde al jugador 1 ronda. Al moverse a su habitacion lo "
               "vuelve a aturdir. El Objeto Contundente la elimina del tablero.",
        timing="Revelacion y movimiento a fin de ronda.",
        conditions=["Se mueve hacia los jugadores si no esta aturdida."],
        exceptions=[
            "A diferencia de la Arana, esta se ELIMINA con el contundente en lugar de "
            "aturdirse.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/monsters.py", "_reveal_baby_spider", _MOTOR),
            _src("engine/objects.py", "_use_blunt (rama BABY_SPIDER)", _MOTOR),
        ],
    ),
    _entry(
        "REINA_HELADA",
        name="Reina Helada",
        kind="monster",
        aliases=["ICE_QUEEN", "FROZEN_QUEEN", "REYNA_HELADA"],
        effect="Al entrar, se coloca en el PASILLO de su piso y anade MOVIMIENTO_BLOQUEADO "
               "a los jugadores de ese piso. No inflige dano por si misma.",
        timing="Post-aparicion, en el turno de entrada.",
        conditions=[
            "Al entrar se anade MOVIMIENTO_BLOQUEADO solo a los jugadores del mismo piso.",
        ],
        exceptions=[
            "Solo es eliminable de forma indirecta: la Criatura de Hielo si, pero la Reina queda "
            "aturdida 2 rondas y permanece en el tablero.",
            "El limite de 1 accion del piso es efecto del OMEN de total alto, no de la "
            "Reina por si sola.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/monsters.py", "_post_spawn_reina_helada", _MOTOR),
            _src("engine/handlers/omens.py", "_omen_ice_queen", _MOTOR),
        ],
    ),
    _entry(
        "ICE_SERVANT",
        name="Criatura de Hielo",
        kind="monster",
        aliases=["CRIATURA_DE_HIELO"],
        effect="Aparece en el pasillo del piso cuando el omen de la Reina Helada sale de "
               "total alto. El Objeto Contundente la retira del tablero.",
        timing="Post-aparicion del omen de la Reina Helada de total alto.",
        conditions=["Solo aparece por el omen REINA_HELADA con total 2 o superior."],
        exceptions=[
            "No inflige dano: su unico efecto es existir y poder ser eliminada.",
            "Limita a 1 accion a los jugadores de su piso, por el efecto del propio omen.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/omens.py", "_omen_ice_queen (rama ICE_SERVANT)", _MOTOR),
            _src("engine/objects.py", "_use_blunt (rama ICE_SERVANT)", _MOTOR),
        ],
    ),
    _entry(
        "YELLOW_KING",
        name="Rey de Amarillo",
        kind="monster",
        aliases=["REY_DE_AMARILLO", "KING", "EL_REY"],
        effect="No es una ficha: es una fase de cierre de ronda. La Casa hace perder 1 de "
               "cordura a todos; el Rey se mueve al piso siguiente por ruleta de d4 y, "
               "desde la ronda 2, los jugadores de su piso pierden dano por presencia. "
               "Un d6 final anade un efecto aleatorio por ronda.",
        timing="Fase KING al cierre de cada ronda (resolve_king_phase).",
        conditions=[
            "El dano por presencia empieza en la ronda 2 y escala con las rondas.",
            "El sistema del Rey se puede desactivar con KING_ENABLED = False.",
        ],
        exceptions=[
            "INMUNE al Objeto Contundente: nunca queda aturdido.",
            "El d6 final sortea entre: nada, limitar acciones del piso, expulsar, "
            "expulsar y ganar cordura, o atraer jugadores.",
            "Desaparece cuando se le unen cuentos al libro (contador king_vanished_turns).",
        ],
        implementation_status="implemented",
        action_types=["KING_ENDROUND"],
        sources=[
            _src("engine/systems/king.py", "resolve_king_phase / presence_damage_for_round", _MOTOR),
            _src("engine/legality.py", "get_legal_actions (fase KING)", _LEGAL),
            _src("engine/objects.py", "_use_blunt (excepcion YELLOW_KING)", _MOTOR),
        ],
    ),
]

_OMENS: List[Dict[str, Any]] = [
    _entry(
        "OMEN_ARAÑA",
        name="Presagio Arana",
        kind="omen",
        aliases=["ARAÑA_OMEN", "SPIDER_OMEN", "OMEN_SPIDER"],
        effect="Se resuelve con total = d6 + cordura. Total bajo (<= 1): aparece una Arana "
               "en la habitacion del jugador. Total alto (>= 2): el jugador pierde el "
               "turno y aparece una Arana Bebe en la habitacion vacia mas cercana.",
        timing="Al revelar el presagio (handle_omen_reveal).",
        conditions=["El umbral decide la rama: total <= 1 frente a total >= 2."],
        exceptions=[
            "Si ya hay una Arana en el tablero, la rama de total bajo no la duplica.",
            "La rama de total alto si duplica: siempre coloca la Arana Bebe.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/omens.py", "_omen_spider", _MOTOR),
            _src("engine/systems/monsters.py", "handle_omen_reveal (total = d6 + cordura)", _MOTOR),
        ],
    ),
    _entry(
        "OMEN_DUENDE",
        name="Presagio Duende",
        kind="omen",
        aliases=["DUENDE_OMEN", "GOBLIN_OMEN", "OMEN_GOBLIN"],
        effect="Se resuelve con total = d6 + cordura. Total bajo (<= 1): aparece un Duende "
               "en la habitacion del jugador. Total alto (>= 2): el jugador pierde al azar "
               "un objeto descartable.",
        timing="Al revelar el presagio (handle_omen_reveal).",
        conditions=["El umbral decide la rama: total <= 1 frente a total >= 2."],
        exceptions=[
            "Si ya hay un Duende en el tablero, la rama de total bajo no lo duplica.",
            "Solo pueden perderse objetos DESCARTABLES: los soulbound (libro, corona) "
            "estan a salvo.",
            "Si el jugador no lleva objetos descartables, no se pierde nada.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/omens.py", "_omen_goblin", _MOTOR),
            _src("engine/objects.py", "can_discard", _MOTOR),
        ],
    ),
    _entry(
        "OMEN_REINA_HELADA",
        name="Presagio Reina Helada",
        kind="omen",
        aliases=["REINA_HELADA_OMEN", "ICE_QUEEN_OMEN", "OMEN_ICE_QUEEN"],
        effect="Se resuelve con total = d6 + cordura. Total bajo (<= 1): aparece la Reina "
               "Helada en el pasillo del piso. Total alto (>= 2): aparece una Criatura de "
               "Hielo en el pasillo y los jugadores del piso quedan limitados a 1 accion.",
        timing="Al revelar el presagio (handle_omen_reveal).",
        conditions=["El umbral decide la rama: total <= 1 frente a total >= 2."],
        exceptions=[
            "Si ya hay una Reina Helada en el tablero, la rama de total bajo no la duplica.",
            "El recorte a 1 accion se aplica una sola vez y se limita al piso del jugador "
            "que revelo.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/omens.py", "_omen_ice_queen", _MOTOR),
            _src("engine/handlers/omens.py", "_cap_actions_on_floor", _MOTOR),
        ],
    ),
    _entry(
        "OMEN_TUE_TUE",
        name="Presagio TueTue",
        kind="omen",
        aliases=["OMEN_TUTUTUTU", "TUE_TUE_OMEN"],
        effect="Se resuelve con total = d6 + cordura. Total bajo (<= 1): se invoca la "
               "aparicion progresiva de TueTue, sin ficha en el tablero. Total alto "
               "(>= 2): la cordura del jugador vuelve directamente a 0.",
        timing="Al revelar el presagio (handle_omen_reveal).",
        conditions=["El umbral decide la rama: total <= 1 frente a total >= 2."],
        exceptions=[
            "La rama de total alto pone la cordura a 0 de forma directa, sin pasar por el "
            "flujo de perdida, por lo que no dispara la mecanica de sacrificio de -5 ni "
            "el extra de VANIDAD.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/omens.py", "_omen_tue_tue", _MOTOR),
            _src("engine/systems/monsters.py", "handle_omen_reveal", _MOTOR),
        ],
    ),
]

_EVENTS: List[Dict[str, Any]] = [
    _entry(
        "GOLPE_AMARILLO",
        name="Golpe de Amarillo",
        kind="event",
        aliases=["REFLEJO_AMARILLO"],
        effect="Pierdes 2 de cordura. Se resuelve con total = d6 + cordura, pero el total "
               "es irrelevante: el efecto es fijo.",
        timing="Al revelar la carta de evento (resolve_event).",
        conditions=["Requiere no estar cubierto por Proteccion Amarillo."],
        exceptions=[
            "REFLEJO_AMARILLO esta registrado contra el MISMO handler: es el mismo efecto "
            "bajo otro ID de carta.",
            "La Proteccion Amarillo anula el evento y lo devuelve al fondo del mazo.",
            "El Apostador puede sumar un segundo d6 al total, pero eso no cambia el "
            "efecto fijo de -2.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/events.py", "_event_golpe_amarillo (registrado para GOLPE_AMARILLO y REFLEJO_AMARILLO)", _MOTOR),
            _src("engine/handlers/events.py", "resolve_event (bloque de Proteccion Amarillo)", _MOTOR),
        ],
    ),
    _entry(
        "ESPEJO_AMARILLO",
        name="Espejo de Amarillo",
        kind="event",
        effect="Invierte tu cordura: pasa a ser el valor negativo. Si la cordura ya era "
               "negativa, se aplica como perdida de la distancia hasta cero.",
        timing="Al revelar la carta de evento (resolve_event).",
        conditions=["Requiere no estar cubierto por Proteccion Amarillo."],
        exceptions=[
            "La rama negativa ignora el extra de VANIDAD (apply_vanidad=False).",
            "La Proteccion Amarillo anula el evento.",
            "Al ser una perdida, puede activar la mecanica de sacrificio de -5.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/events.py", "_event_espejo_amarillo", _MOTOR),
        ],
    ),
    _entry(
        "HAY_CADAVER",
        name="Hay un cadaver",
        kind="event",
        effect="Por total: 0-2 pierdes el turno siguiente; 3-4 pierdes 1 de cordura; "
               "5 o mas obtienes un Objeto Contundente.",
        timing="Al revelar la carta de evento (resolve_event).",
        conditions=[],
        exceptions=[
            "No es un evento amarillo: la Proteccion Amarillo no lo anula.",
            "Si no puedes llevar el Objeto Contundente, va a la pila de descarte.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/events.py", "_event_hay_cadaver", _MOTOR),
        ],
    ),
    _entry(
        "COMIDA_SERVIDA",
        name="Una comida servida",
        kind="event",
        effect="Por total: 0 pierdes 3 de cordura; 1-2 te envenenas (ENVENENADO 2 rondas); "
               "3-6 ganas 2 de cordura; 7 o mas un jugador es traido a tu habitacion y "
               "ambos ganan 2 de cordura.",
        timing="Al revelar la carta de evento (resolve_event).",
        conditions=[],
        exceptions=[
            "No es un evento amarillo: la Proteccion Amarillo no lo anula.",
            "Si no hay otro jugador en la partida, la rama de total alto no hace nada.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/events.py", "_event_comida_servida", _MOTOR),
        ],
    ),
    _entry(
        "DIVAN_AMARILLO",
        name="Un divan de Amarillo",
        kind="event",
        effect="Por total: 0-3 quitas todos tus estados; 4-7 quitas todos tus estados y "
               "ganas 1 de cordura; 8 o mas obtienes el estado SANIDAD (2 rondas).",
        timing="Al revelar la carta de evento (resolve_event).",
        conditions=[],
        exceptions=[
            "Es un evento amarillo: la Proteccion Amarillo lo anula.",
            "Quitar estados no distingue positivos de negativos: limpia ambos.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/events.py", "_event_divan_amarillo", _MOTOR),
        ],
    ),
    _entry(
        "CAMBIA_CARAS",
        name="Cambia caras",
        kind="event",
        effect="Intercambias tu posicion con otro jugador: total 0-3 cambia con el jugador "
               "a tu derecha (siguiente en el orden de turno); total 4 o mas, con el de tu "
               "izquierda. Ambos revelan la carta de la habitacion a la que llegan.",
        timing="Al revelar la carta de evento (resolve_event).",
        conditions=["Requiere al menos 2 jugadores en la partida."],
        exceptions=[
            "No es un evento amarillo: la Proteccion Amarillo no lo anula.",
            "Con 1 solo jugador, el evento no hace nada.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/events.py", "_event_cambia_caras", _MOTOR),
            _src("engine/effects/event_utils.py", "get_player_by_turn_offset", _MOTOR),
        ],
    ),
    _entry(
        "FURIA_AMARILLO",
        name="La furia de Amarillo",
        kind="event",
        effect="Por total: 0 el dano del Rey se dobla de forma permanente; 1-4 el Rey se "
               "mueve al piso del jugador y aplica el dano de llegada a ese piso; 5 o mas "
               "el Rey desaparece 1 ronda.",
        timing="Al revelar la carta de evento (resolve_event).",
        conditions=["Requiere no estar cubierto por Proteccion Amarillo."],
        exceptions=[
            "El doblaje es PERMANENTE (bandera KING_DAMAGE_DOUBLE_PERMANENT), no de una "
            "ronda.",
            "La Proteccion Amarillo anula el evento y lo devuelve al fondo del mazo.",
            "La desaparición dura 1 ronda, no es definitiva.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/events.py", "_event_furia_amarillo", _MOTOR),
            _src("engine/systems/king.py", "king_vanished_turns", _MOTOR),
        ],
    ),
    _entry(
        "ASCENSOR",
        name="Ascensor",
        kind="event",
        effect="Por total: 0 pierdes el turno; 1-3 subes 1 piso; 4-6 subes 2 pisos. "
               "Conservas el numero de habitacion y revelas la carta del destino.",
        timing="Al revelar la carta de evento (resolve_event).",
        conditions=[],
        exceptions=[
            "No es un evento amarillo: la Proteccion Amarillo no lo anula.",
            "La rotacion de pisos es ciclica: al subir desde el piso 3 se vuelve al piso 1.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/events.py", "_event_ascensor", _MOTOR),
        ],
    ),
    _entry(
        "TRAMPILLA",
        name="Trampilla",
        kind="event",
        effect="Por total: 0 pierdes el turno; 1-3 bajas 2 pisos; 4-6 bajas 1 piso. "
               "Conservas el numero de habitacion y revelas la carta del destino.",
        timing="Al revelar la carta de evento (resolve_event).",
        conditions=[],
        exceptions=[
            "No es un evento amarillo: la Proteccion Amarillo no lo anula.",
            "La rotacion de pisos es ciclica: al bajar desde el piso 1 se vuelve al piso 3.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/events.py", "_event_trampilla", _MOTOR),
        ],
    ),
    _entry(
        "EVENTO_MOTEMEY",
        name="Evento Motemey",
        kind="event",
        effect="Abre la tienda de Motemey sin necesidad de entrar en la habitacion: se "
               "puede comprar o vender durante el turno en curso.",
        timing="Al revelar la carta de evento (resolve_event).",
        conditions=["Debe quedar al menos 1 carta en el mazo de Motemey."],
        exceptions=[
            "No es un evento amarillo: la Proteccion Amarillo no lo anula.",
            "Comprar sigue costando 2 de cordura; la tienda no es gratuita por abrirla aqui.",
        ],
        implementation_status="implemented",
        action_types=["USE_MOTEMEY_BUY", "USE_MOTEMEY_SELL"],
        sources=[
            _src("engine/handlers/events.py", "_event_motemey_trigger", _MOTOR),
            _src("engine/handlers/special_rooms.py", "_motemey_buy / _motemey_sell", _MOTOR),
        ],
    ),
]

_ROLES: List[Dict[str, Any]] = [
    _entry(
        "HEALER",
        name="Sanador",
        kind="role",
        aliases=["SANADOR"],
        effect="Cordura maxima 4, 1 hueco de llave, 2 huecos de objeto. Habilidad: "
               "sacrificando 1 de su propia cordura, cura 2 de cordura a todos los OTROS "
               "jugadores y les aplica un estado a eleccion (por defecto SANIDAD).",
        timing="Accion de coste 1 (USE_HEALER_HEAL).",
        conditions=[
            "Tener al menos 1 de cordura para el sacrificio.",
            "Debe existir al menos otro jugador al que curar.",
        ],
        exceptions=[
            "Afecta a OTROS, nunca a si mismo: el Sanador no se cura con su habilidad.",
            "El sacrificio pasa por el flujo central de perdida, asi que puede activar la "
            "mecanica de sacrificio de -5.",
        ],
        implementation_status="implemented",
        action_types=["USE_HEALER_HEAL"],
        sources=[
            _src("engine/roles.py", "can_use_healer_ability", _MOTOR),
            _src("engine/systems/player.py", "USE_HEALER_HEAL", _MOTOR),
            _src("engine/catalogs/roles.py", "ROLE_CATALOG['HEALER']", _CATALOG),
        ],
    ),
    _entry(
        "TANK",
        name="Tanque",
        kind="role",
        aliases=["TANQUE"],
        effect="Cordura maxima 7, 1 hueco de llave, 3 huecos de objeto. El motor implementa "
               "una sola habilidad suya: impide que un aliado en la MISMA habitacion medite.",
        timing="Al calcular si un jugador puede usar MEDITATE.",
        conditions=["El aliado debe compartir habitacion con el Tanque."],
        exceptions=[
            "No implementa el desvio de dano ni el escudo al inicio de ronda que describe "
            "el catalogo del motor: no hay accion ni handler asociado a ninguno.",
            "Por eso la entrada queda marcada como parcial.",
        ],
        implementation_status="partial",
        action_types=[],
        sources=[
            _src("engine/roles.py", "blocks_meditation", _MOTOR),
            _src("engine/catalogs/roles.py", "ROLE_CATALOG['TANK']", _CATALOG),
        ],
    ),
    _entry(
        "HIGH_ROLLER",
        name="Apostador",
        kind="role",
        aliases=["APOSTADOR"],
        effect="Cordura maxima 5, 2 huecos de llave, 2 huecos de objeto. Habilidad: puede "
               "lanzar un segundo d6 y sumarlo al total de un evento, una vez por turno.",
        timing="Al resolver un evento (resolve_event).",
        conditions=["Su marca de doble tirada del turno debe estar libre."],
        exceptions=[
            "Solo 1 vez por turno: despues de usarlo, los eventos ya no le dan doble d6.",
            "Solo afecta a la rama de total del evento; no altera eventos de efecto fijo.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/handlers/events.py", "resolve_event (bloque HIGH_ROLLER)", _MOTOR),
            _src("engine/roles.py", "can_use_double_roll", _MOTOR),
            _src("engine/catalogs/roles.py", "ROLE_CATALOG['HIGH_ROLLER']", _CATALOG),
        ],
    ),
    _entry(
        "SCOUT",
        name="Explorador",
        kind="role",
        aliases=["EXPLORADOR"],
        effect="Cordura maxima 3, 1 hueco de llave, 1 hueco de objeto. Habilidades: una "
               "accion de movimiento adicional gratis por turno; y al cambiar de piso con "
               "escaleras, si d6 + cordura < 3 queda aturdido 1 ronda.",
        timing="Movimiento: al calcular el coste. Escaleras: al resolver el movimiento.",
        conditions=[
            "El movimiento extra solo se aplica una vez por turno.",
            "El aturdido se comprueba con total = d6 + cordura.",
        ],
        exceptions=[
            "El +1 de movimiento es del ROL, no del objeto Brujula: la Brujula solo mueve "
            "al pasillo.",
            "El aturdido por escaleras no aplica al moverse entre habitaciones del mismo "
            "piso: solo al cambiar de piso.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/roles.py", "should_stun_scout_on_stairs", _MOTOR),
            # El +1 de movimiento ocurre AQUÍ, en línea: si MOVE y el rol es SCOUT
            # y no lo gastó, coste 0 y marca free_move_used_this_turn.
            # roles.get_scout_actions existe pero NO lo llama nadie (código muerto).
            _src("engine/systems/player.py", "MOVE: free_move_used_this_turn -> cost = 0", _MOTOR),
            _src("engine/catalogs/roles.py", "ROLE_CATALOG['SCOUT']", _CATALOG),
        ],
    ),
    _entry(
        "BRAWLER",
        name="Luchador",
        kind="role",
        aliases=["LUCHADOR"],
        effect="Cordura maxima 3, 1 hueco de llave, 2 huecos de objeto. Empieza con un Objeto "
               "Contundente. Su uso del contundente tiene coste 0 y puede actuar como "
               "reaccion ante un ataque de monstruo.",
        timing="Al resolver USE_BLUNT: el coste se anula a 0.",
        conditions=["Tener el Objeto Contundente en el inventario."],
        exceptions=[
            "Solo el uso del contundente es gratis: el resto de sus acciones cuestan lo normal.",
            "La reaccion se limita a monstruos que le ataquen.",
        ],
        implementation_status="implemented",
        action_types=["USE_BLUNT"],
        sources=[
            _src("engine/roles.py", "brawler_blunt_free / can_brawler_react", _MOTOR),
            _src("engine/systems/player.py", "USE_BLUNT (cost_override=0)", _MOTOR),
            _src("engine/catalogs/roles.py", "ROLE_CATALOG['BRAWLER']", _CATALOG),
        ],
    ),
    _entry(
        "PSYCHIC",
        name="Psiquico",
        kind="role",
        aliases=["PSIQUICO"],
        effect="Cordura maxima 4, 1 hueco de llave, 2 huecos de objeto. Habilidad: al "
               "entrar en una habitacion, ve las 2 cartas superiores de su mazo.",
        timing="Al entrar en una habitacion (on_player_enters_room).",
        conditions=[
            "El mazo de la habitacion debe tener al menos 2 cartas.",
            "La vision no consume ni la revelacion ni el turno.",
        ],
        exceptions=[
            "El motor declara la habilidad como de vision de 2 cartas, sin reordenarlas: "
            "no hay eleccion de que carta ver ni de manipulating el orden.",
            "Solo actua al entrar, no al buscar.",
        ],
        implementation_status="partial",
        action_types=[],
        sources=[
            _src("engine/systems/rooms.py", "on_player_enters_room (bloque PSYCHIC)", _MOTOR),
            _src("engine/catalogs/roles.py", "ROLE_CATALOG['PSYCHIC']", _CATALOG),
        ],
    ),
]

_ROOMS_KINDS: List[Dict[str, Any]] = [
    _entry(
        "HABITACION",
        name="Habitacion normal",
        kind="room",
        aliases=["NORMAL", "ROOM"],
        effect="Nodo de habitacion (R1-R4) de cualquiera de los tres pisos. Al entrar se "
               "revela y se resuelve la carta superior de su mazo; al buscar se resuelve "
               "la siguiente carta del mazo.",
        timing="Al entrar (enter_room_and_reveal) o al buscar (SEARCH).",
        conditions=[
            "El movimiento debe ser legal segun los estados activos (TRAPPED, PARANOIA, "
            "MOVIMIENTO_BLOQUEADO).",
        ],
        exceptions=[
            "Su mazo puede contener cualquier carta del mazo canonico: eventos, estados, "
            "objetos, monstruos y presagios.",
        ],
        implementation_status="implemented",
        action_types=["SEARCH", "MOVE"],
        sources=[
            _src("engine/systems/rooms.py", "enter_room_and_reveal", _MOTOR),
            _src("engine/systems/player.py", "SEARCH", _MOTOR),
        ],
    ),
    _entry(
        "CORRIDOR",
        name="Pasillo",
        kind="room",
        aliases=["PASILLO", "HALLWAY", "F1_P", "F2_P", "F3_P"],
        effect="Nodo de conexion de cada piso (F1_P, F2_P, F3_P): une las cuatro "
               "habitaciones del piso. Tiene mazo propio y revela carta como cualquier "
               "habitacion, salvo al entrar desde una habitacion del mismo piso.",
        timing="Al entrar o al moverse dentro del piso.",
        conditions=["Movimiento legal segun los estados activos."],
        exceptions=[
            "Al pasar de una habitacion al pasillo del MISMO piso se dispara un peek: se "
            "puede ver la carta superior de una habitacion del piso o saltarlo, sin coste "
            "de accion.",
            "Entrar al pasillo desde el pasillo o desde otro piso si revela su carta: el "
            "peek solo evita el reveal al venir de una habitacion del mismo piso.",
        ],
        implementation_status="implemented",
        action_types=["MOVE", "PEEK_ROOM_DECK", "SKIP_PEEK"],
        sources=[
            _src("engine/systems/rooms.py", "enter_room_and_reveal / handle_hallway_peek_action", _MOTOR),
            _src("engine/rules/actions_cost.py", "free_action_types (PEEK_ROOM_DECK, SKIP_PEEK)", _MOTOR),
        ],
    ),
    _entry(
        "UMBRAL",
        name="Umbral de Amarillo",
        kind="room",
        aliases=["UMBRAL_DE_AMARILLO"],
        effect="El Umbral es el pasillo del piso 2 (F2_P). Ocuparlo marca la bandera "
               "at_umbral del jugador.",
        timing="Se evalua al final de cada movimiento (update_umbral_flags).",
        conditions=["El jugador debe ocupar exactamente F2_P."],
        exceptions=[
            "No es una sala especial: no se sortean, no se revelan por habilidad y no se "
            "destruyen.",
            "No aporta por si mismo ninguna ventaja en el motor: es un hito posicional.",
        ],
        implementation_status="implemented",
        action_types=[],
        sources=[
            _src("engine/config.py", "UMBRAL_NODE", _MOTOR),
            _src("engine/systems/rooms.py", "update_umbral_flags", _MOTOR),
        ],
    ),
    _entry(
        "TABERNA",
        name="Taberna",
        kind="room",
        effect="Sala especial gratuita. Por 1 de cordura, ves la carta superior de dos "
               "habitaciones que elijas del mismo piso, sin revelarlas.",
        timing="Accion gratuita (coste 0) al resolver USE_TABERNA_ROOMS.",
        conditions=[
            "Estar en la habitacion Taberna.",
            "Las dos habitaciones espiadas deben tener cartas.",
        ],
        exceptions=[
            "Solo espia: no revela ni resuelve la carta, y aun asi cuesta 1 de cordura.",
        ],
        implementation_status="implemented",
        action_types=["USE_TABERNA_ROOMS"],
        sources=[
            _src("engine/handlers/special_rooms.py", "_taberna_rooms", _MOTOR),
            _src("engine/legality.py", "get_legal_actions (bloque TABERNA)", _LEGAL),
            _src("engine/rules/actions_cost.py", "free_action_types", _MOTOR),
        ],
    ),
    _entry(
        "MOTEMEY",
        name="Motemey",
        kind="room",
        effect="Sala especial gratuita. Vende 1 objeto de tu inventario (gratis) o compra 1 "
               "carta entre 2 ofrecidas por 2 de cordura.",
        timing="Acciones gratuitas (coste 0): USE_MOTEMEY_SELL y USE_MOTEMEY_BUY.",
        conditions=[
            "Para comprar: tener al menos 2 de cordura y al menos 2 cartas en el mazo.",
            "Para vender: tener el objeto en el inventario y que no sea soulbound.",
        ],
        exceptions=[
            "Los objetos soulbound (libro, corona) no se pueden vender.",
            "La compra no puede entregar mas llaves de las que quedan en el mazo, ni "
            "sobrepasar el limite de llaves del rol.",
        ],
        implementation_status="implemented",
        action_types=[
            "USE_MOTEMEY_SELL",
            "USE_MOTEMEY_BUY",
            "USE_MOTEMEY_BUY_START",
            "USE_MOTEMEY_BUY_CHOOSE",
        ],
        sources=[
            _src("engine/handlers/special_rooms.py", "_motemey_buy / _motemey_sell", _MOTOR),
            _src("engine/rules/actions_cost.py", "free_action_types (MOTEMEY)", _MOTOR),
        ],
    ),
    _entry(
        "ARMERIA",
        name="Armeria",
        kind="room",
        aliases=["ARMERY"],
        effect="Sala especial gratuita. Almacena hasta 2 objetos o llaves, y permite "
               "recuperar lo depositado.",
        timing="Acciones gratuitas (coste 0): USE_ARMORY_DROP y USE_ARMORY_TAKE.",
        conditions=[
            "Para depositar: tener el objeto o la llave, y espacio (maximo 2).",
            "Los objetos soulbound no se pueden depositar.",
        ],
        exceptions=[
            "Se vacia por completo si un monstruo entra en la Armeria.",
            "El almacenamiento es compartido: cualquier jugador puede retirar lo que otro "
            "deposito.",
        ],
        implementation_status="implemented",
        action_types=["USE_ARMORY_DROP", "USE_ARMORY_TAKE"],
        sources=[
            _src("engine/handlers/special_rooms.py", "_armory_drop / _armory_take", _MOTOR),
            _src("engine/systems/monsters.py", "on_monster_enters_room (caso ARMERIA)", _MOTOR),
        ],
    ),
    _entry(
        "PUERTAS_AMARILLO",
        name="Puertas de Amarillo",
        kind="room",
        effect="Sala especial de coste 1. Teletransporta al jugador a la habitacion de "
               "otro jugador y hace que ese jugador pierda 1 de cordura.",
        timing="Accion de coste 1 (USE_YELLOW_DOORS).",
        conditions=[
            "Estar en la habitacion Puertas de Amarillo.",
            "El objetivo debe ser otro jugador de la partida.",
        ],
        exceptions=[
            "No es un teletransporte libre: siempre pasa por otro jugador y le cobra 1 de "
            "cordura.",
        ],
        implementation_status="implemented",
        action_types=["USE_YELLOW_DOORS"],
        sources=[
            _src("engine/handlers/special_rooms.py", "_yellow_doors", _MOTOR),
            _src("engine/rules/actions_cost.py", "paid_action_types (USE_YELLOW_DOORS)", _MOTOR),
        ],
    ),
    _entry(
        "CAMARA_LETAL",
        name="Camara Letal",
        kind="room",
        effect="Sala especial de coste 1. Su ritual otorga 1 llave segun un d6: 1-2 el actor "
               "pierde 7 de cordura; 3-6 el actor pierde 4 y el otro 3.",
        timing="Accion de coste 1 (USE_CAMARA_LETAL_RITUAL).",
        conditions=[
            "Estar en la Camara Letal, presente y no destruida.",
            "El ritual no debe haberse completado antes.",
            "Debe haber exactamente 2 jugadores en la habitacion.",
        ],
        exceptions=[
            "El ritual solo puede hacerse una vez por partida.",
            "Con 3 o mas jugadores en la habitacion, el motor no ofrece la accion.",
        ],
        implementation_status="implemented",
        action_types=["USE_CAMARA_LETAL_RITUAL"],
        sources=[
            _src("engine/handlers/special_rooms.py", "_camara_letal", _MOTOR),
            _src("engine/legality.py", "get_legal_actions (bloque CAMARA_LETAL)", _LEGAL),
        ],
    ),
    _entry(
        "SALON_BELLEZA",
        name="Salon de Belleza",
        kind="room",
        effect="Sala especial de coste 1. Cada activacion otorga Proteccion Amarillo para "
               "la ronda siguiente; a partir de la SEGUNDA activacion, cada uso vuelve a "
               "aplicar VANIDAD.",
        timing="Accion de coste 1 (USE_SALON_BELLEZA).",
        conditions=[
            "Estar en el Salon de Belleza y que no este destruido.",
            "No tener VANIDAD activo: el motor no ofrece la accion en ese caso.",
        ],
        exceptions=[
            "La Proteccion Amarillo es inmunidad a eventos amarillos durante 1 ronda, no "
            "inmunidad permanente.",
            "Al primer uso NO se aplica VANIDAD: solo a partir del segundo.",
        ],
        implementation_status="implemented",
        action_types=["USE_SALON_BELLEZA"],
        sources=[
            _src("engine/handlers/special_rooms.py", "_salon_belleza", _MOTOR),
            _src("engine/legality.py", "get_legal_actions (bloque SALON_BELLEZA)", _LEGAL),
            _src("engine/effects/states_canonical.py", "can_use_special_room", _MOTOR),
        ],
    ),
    _entry(
        "MONASTERIO_LOCURA",
        name="Monasterio de la Locura",
        kind="room",
        effect="Sala especial de coste 1. Su capilla tira 1d6 y cura d6 + 2 de cordura; si "
               "sale 1, ademas aplica PARANOIA.",
        timing="Accion de coste 1 (USE_CAPILLA).",
        conditions=[
            "Estar en el Monasterio de la Locura y que no este destruido.",
        ],
        exceptions=[
            "La PARANOIA es un efecto secundario del d6 == 1, no un coste aparte: en ese "
            "caso se cura Y ademas queda con PARANOIA.",
        ],
        implementation_status="implemented",
        action_types=["USE_CAPILLA"],
        sources=[
            _src("engine/handlers/special_rooms.py", "_capilla", _MOTOR),
            _src("engine/legality.py", "get_legal_actions (bloque MONASTERIO)", _LEGAL),
        ],
    ),
]

_ENTRIES: List[Dict[str, Any]] = (
    list(_OBJECTS)
    + list(_STATES)
    + list(_MONSTERS)
    + list(_OMENS)
    + list(_EVENTS)
    + list(_ROLES)
    + list(_ROOMS_KINDS)
)


# ── Indices y API publica ───────────────────────────────────────────────────


def _fold(text: str) -> str:
    """Minusculas sin acentos, para busqueda insensible."""
    decomposed = unicodedata.normalize("NFD", text or "")
    stripped = "".join(
        ch for ch in decomposed if unicodedata.category(ch) != "Mn"
    )
    return unicodedata.normalize("NFC", stripped).casefold()


def _build_indexes(entries: List[Dict[str, Any]]):
    by_id: Dict[str, Dict[str, Any]] = {}
    by_alias: Dict[str, Dict[str, Any]] = {}
    for e in entries:
        if e["id"] in by_id:
            raise ValueError(f"ID duplicado en el catalogo: {e['id']}")
        by_id[e["id"]] = e
        for alias in e["aliases"]:
            if alias in by_alias or alias in by_id:
                raise ValueError(f"Alias en conflicto: {alias}")
            by_alias[alias] = e
    return by_id, by_alias


_BY_ID, _BY_ALIAS = _build_indexes(_ENTRIES)


def get_rulebook() -> Dict[str, Any]:
    """Devuelve el catalogo completo. Solo lectura, sin estado de partida."""
    return {
        "schema_version": RULEBOOK_SCHEMA_VERSION,
        "source_note": SOURCE_NOTE,
        "entries": _ENTRIES,
    }


def lookup_entry(entry_id: str) -> Optional[Dict[str, Any]]:
    """Busca una entrada por su ID canonico exacto (case-sensitive)."""
    if not entry_id:
        return None
    return _BY_ID.get(entry_id)


def lookup_by_alias(alias: str) -> Optional[Dict[str, Any]]:
    """Busca por alias; si no hay alias, cae al ID canonico."""
    if not alias:
        return None
    found = _BY_ALIAS.get(alias)
    return found if found is not None else _BY_ID.get(alias)


def search_entries(query: str, kind: Optional[str] = None) -> List[Dict[str, Any]]:
    """Busca por ID, alias o nombre; insensible a acentos y mayusculas."""
    pool = [e for e in _ENTRIES if kind is None or e["kind"] == kind]
    if not query:
        return list(pool)
    needle = _fold(query)
    return [
        e
        for e in pool
        if any(
            needle in _fold(str(item))
            for item in (e["id"], e["name"], *e["aliases"])
        )
    ]


__all__ = [
    "RULEBOOK_SCHEMA_VERSION",
    "SOURCE_NOTE",
    "KINDS",
    "IMPLEMENTATION_STATUSES",
    "get_rulebook",
    "lookup_entry",
    "lookup_by_alias",
    "search_entries",
]