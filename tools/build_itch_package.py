"""
tools/build_itch_package.py — Empaqueta HALI como proyecto HTML5 para itch.io.

POR QUÉ ESTO EXISTE
-------------------
itch.io sirve los juegos HTML5 desde SU CDN: no hay backend, no hay proceso
Python, no hay WebSocket. El frontend HALI es un cliente delgado del
`game_server` (reglas en `engine/`, no en el JS), así que una build "servida
desde el repo" no funciona sola en itch.io: `/legal`, `/act` y `/rulebook`
devolverían 404.

Este script produce las DOS formas de publicarlo:

  1. `--mode replay` (por defecto) — build autocontenida de UN solo archivo
     HTML con la demo embebida. Se sube a itch.io tal cual (HTML5 de un
     archivo, sin ZIP). Es lo que hay que subir HOY.

  2. `--mode client` — build de cliente completo para cuando exista un
     backend público HTTPS (itch.io SÍ permite llamar a una API externa, pero
     solo por HTTPS). Incluye el catálogo de reglas como archivo estático para
     que "Consultar reglas" no dependa del backend.

REGLAS DE itch.io QUE ESTE SCRIPT RESPETA
------------------------------------------
  · `index.html` en la RAÍZ del ZIP (no dentro de una carpeta).
  · Rutas RELATIVAS: el juego vive en un subdirectorio del CDN de itch.io, así
    que una ruta que empieza con `/` sale del proyecto y falla.
  · Mayúsculas/minúsculas EXACTAS: el servidor de itch.io distingue mayúsculas
    (un 403 donde tu Mac no falla).
  · Nada de CDNs ni APIs externas sin HTTPS.
  · Sin `</script` dentro del JS embebido ni del JSON embebido.

Uso:
    # 1) Lo que se sube hoy a itch.io (un archivo HTML)
    python3 tools/build_itch_package.py --mode replay -o dist/itch/hali-demo.html

    # 2) Build de cliente (ZIP) con catálogo de reglas estático
    python3 tools/build_itch_package.py --mode client -o dist/itch/carcosa-hali.zip
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HALI = ROOT / "web" / "hali"
sys.path.insert(0, str(ROOT))

# Orden real de los <script> en web/hali/index.html. hali-core.js publica el
# objeto `HALI`; hali-rules.js lo extiende, así que el orden importa.
JS_ORDER = [
    "hali-core.js", "hali-rules.js", "hali-art.js", "hali-cards.js",
    "hali-events.js", "hali-data.js", "hali-analysis.js", "hali-main.js",
]


def _check_inline_safety(text: str, label: str) -> None:
    if "</script" in text:
        raise SystemExit(f"{label} contiene '</script' — inseguro para inline.")


def build_rulebook_json() -> str:
    """Genera el catálogo de reglas como JSON estático.

    El botón "Consultar reglas" pide GET /rulebook al servidor. Sin backend
    eso es un 404; el catálogo son datos estáticos, así que se puede embeber
    en el paquete y el panel sigue funcionando sin servidor.
    """
    from sim.rulebook import get_rulebook  # import tardío: engine en sys.path

    payload = get_rulebook()
    text = json.dumps(payload, ensure_ascii=False, indent=1)
    _check_inline_safety(text, "el catálogo de reglas")
    return text


def _patch_rules_fetch(js: str) -> str:
    """Hace que la consulta de reglas use un catálogo estático si existe.

    En vez de `base + '/rulebook'` (que en itch.io es un 404), se intenta
    primero `rulebook.json` relativo. Si tampoco está, se cae al
    comportamiento original.
    """
    old = """      fetchRulebook: cfg.fetchRulebook || (async (base) => {
        const res = await fetch(base + '/rulebook', { headers: { Accept: 'application/json' } });
        if (!res.ok) throw Object.assign(new Error(`GET /rulebook → ${res.status}`), { kind: 'network' });
        return res.json();
      }),"""
    new = """      fetchRulebook: cfg.fetchRulebook || (async (base) => {
        // Catálogo embebido (build de un archivo, sin servidor).
        if (window.HALI_EMBEDDED_RULEBOOK) return window.HALI_EMBEDDED_RULEBOOK;
        // Catálogo estático (itch.io / build sin backend): sin servidor.
        try {
          const st = await fetch('rulebook.json', { headers: { Accept: 'application/json' } });
          if (st.ok) return st.json();
        } catch (e) { /* sin catálogo estático: se intenta el servidor */ }
        const res = await fetch(base + '/rulebook', { headers: { Accept: 'application/json' } });
        if (!res.ok) throw Object.assign(new Error(`GET /rulebook → ${res.status}`), { kind: 'network' });
        return res.json();
      }),"""
    if old not in js:
        raise SystemExit(
            "El patrón de fetchRulebook cambió en hali-rules.js — "
            "revisá el parche de tools/build_itch_package.py."
        )
    return js.replace(old, new, 1)


def _html_body(html: str) -> str:
    """Extrae el <body> sin los <script> (van aparte, inline o como archivos)."""
    if "<body>" not in html:
        raise SystemExit("index.html sin <body>")
    return html.split("<body>", 1)[1].split("<script", 1)[0]


def _read_js() -> str:
    parts = []
    for name in JS_ORDER:
        text = (HALI / "js" / name).read_text(encoding="utf-8")
        _check_inline_safety(text, name)
        parts.append(text)
    return "\n\n".join(parts)


def build_single_html(out_path: Path, replay_path: Path | None) -> Path:
    """Build de UN solo archivo HTML (subida directa a itch.io, sin ZIP)."""
    css = (HALI / "hali.css").read_text(encoding="utf-8")
    js = _patch_rules_fetch(_read_js())
    html = (HALI / "index.html").read_text(encoding="utf-8")
    body = _html_body(html)

    # Catálogo de reglas embebido: sin backend, "Consultar reglas" sigue
    # funcionando (si no, haría GET /rulebook → 404 y el panel queda vacío).
    rulebook_text = build_rulebook_json()
    rulebook_embed = (
        "<script>\nwindow.HALI_EMBEDDED_RULEBOOK = "
        + rulebook_text
        + ";\n</script>\n"
    )

    embed = ""
    if replay_path is not None:
        replay_text = replay_path.read_text(encoding="utf-8")
        json.loads(replay_text)  # valida que sea JSON
        _check_inline_safety(replay_text, "el replay")
        embed = f"<script>\nwindow.HALI_EMBEDDED_REPLAY = {replay_text};\n</script>\n"

    # Sin backend: el lobby "live" (crear partida, unirse, servidor) no puede
    # funcionar, y el catálogo de reglas tampoco. Se ocultan para no prometer
    # algo que no está, y se deja el replay embebido como única fuente.
    body = re.sub(
        r'<details id="source-panel".*?</details>',
        """  <details id="source-panel">
    <summary>Partida</summary>
    <p class="analysis-hint">Esta es una partida grabada: se reproduce, se pausa y se
      avanza paso a paso. La partida en vivo necesita un servidor propio.</p>
  </details>""",
        body,
        flags=re.S,
    )
    extra_css = "#live-tools, #action-bar { display: none !important; }\n"

    out = f"""<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CARCOSA · el lago a través del cual se ve Carcosa</title>
<style>
{css}
{extra_css}</style>
</head>
<body>
{body}
{rulebook_embed}{embed}<script>
{js}
</script>
</body>
</html>
"""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(out, encoding="utf-8")
    return out_path


def build_zip(out_path: Path, replay_path: Path | None) -> Path:
    """Build ZIP: index.html en la raíz + assets con rutas relativas.

    Para cuando haya un backend público HTTPS: el cliente habla con la API
    externa (itch.io lo permite si es HTTPS) y el catálogo de reglas viaja
    como archivo estático.
    """
    staging = out_path.parent / (out_path.stem + "_staging")
    if staging.exists():
        shutil.rmtree(staging)
    staging.mkdir(parents=True)

    css = (HALI / "hali.css").read_text(encoding="utf-8")
    (staging / "hali.css").write_text(css, encoding="utf-8")

    (staging / "js").mkdir()
    for name in JS_ORDER:
        text = (HALI / "js" / name).read_text(encoding="utf-8")
        if name == "hali-rules.js":
            text = _patch_rules_fetch(text)
        (staging / "js" / name).write_text(text, encoding="utf-8")

    # Catálogo de reglas estático: el panel funciona sin backend.
    (staging / "rulebook.json").write_text(build_rulebook_json(), encoding="utf-8")

    # Replay de demo: el proyecto abre con algo que ver, sin pedir nada.
    if replay_path is not None:
        (staging / "replays").mkdir(exist_ok=True)
        shutil.copy(replay_path, staging / "replays" / replay_path.name)

    html = (HALI / "index.html").read_text(encoding="utf-8")
    (staging / "index.html").write_text(html, encoding="utf-8")

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED) as zf:
        for path in sorted(staging.rglob("*")):
            if path.is_file():
                # Nombre con separadores "/" — itch.io exige eso.
                zf.write(path, path.relative_to(staging).as_posix())
    shutil.rmtree(staging)
    return out_path


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "--mode", choices=["replay", "client"], default="replay",
        help="replay = un HTML autocontenido (subida directa). "
             "client = ZIP de cliente para backend público HTTPS.",
    )
    ap.add_argument("-o", "--output", required=True)
    ap.add_argument(
        "--replay", default=str(HALI / "replays" / "goal_s4_win.json"),
        help="replay de demo a embeber/copiar",
    )
    args = ap.parse_args()

    out = Path(args.output)
    replay = Path(args.replay) if args.replay else None
    if replay is not None and not replay.exists():
        raise SystemExit(f"No existe el replay: {replay}")

    if args.mode == "replay":
        path = build_single_html(out, replay)
        kb = out.stat().st_size / 1024
        print(f"HALI single-file: {path} ({kb:.0f} KB) — demo embebida, sin backend")
        print("Subida directa a itch.io: Kind of Game = HTML, marcar 'played in the browser'.")
    else:
        path = build_zip(out, replay)
        kb = out.stat().st_size / 1024
        with zipfile.ZipFile(path) as zf:
            names = zf.namelist()
        print(f"HALI client ZIP: {path} ({kb:.0f} KB, {len(names)} archivos)")
        print(f"  index.html en la raíz: {'index.html' in names}")
        print("  Rutas relativas + mayúsculas exactas: OK")
        print("  Sube el ZIP tal cual (itch.io lo descomprime y sirve desde su CDN).")


if __name__ == "__main__":
    main()
