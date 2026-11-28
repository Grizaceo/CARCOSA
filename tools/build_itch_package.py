"""
tools/build_itch_package.py — Empaqueta CARCOSA como juego HTML5 JUGABLE para itch.io.

POR QUÉ ESTO EXISTE
-------------------
itch.io sirve los juegos HTML5 desde SU CDN: no hay backend ni proceso Python.
Las reglas de CARCOSA viven solo en `engine/` (Python) y el frontend HALI nunca
decide legalidad: pide /legal y envía /act. Para que el juego se pueda JUGAR en
itch.io (no solo mirar una partida grabada), este build mete el engine en el
navegador:

  · Pyodide (CPython compilado a WebAssembly) corre en un Web Worker
    (`web/hali/engine-worker.js`).
  · `engine/` + los módulos de `sim/` que hacen falta viajan en
    `carcosa-engine.zip`, y `sim/browser_api.py` atiende las mismas rutas que
    `sim/game_server.py` usando la MISMA lógica (`sim/session_core.py`).
  · `web/hali/js/hali-local.js` es el cliente: mismo contrato que LiveClient.

Una sola fuente de verdad de las reglas; cero servidores.

REGLAS DE itch.io QUE ESTE SCRIPT VERIFICA
------------------------------------------
  · `index.html` en la RAÍZ del ZIP.
  · Rutas RELATIVAS (el juego vive en un subdirectorio del CDN).
  · Sin requests a otros dominios: Pyodide va dentro del ZIP, no por CDN.
  · Límites: < 1.000 archivos, < 500 MB extraído, < 200 MB por archivo,
    rutas < 240 caracteres.
  · Los módulos ES se sirven como `.js` (no `.mjs`), para no depender de que el
    CDN declare bien el MIME de `.mjs`.

Uso:
    .venv/bin/python tools/build_itch_package.py -o dist/itch/carcosa-itch.zip
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HALI = ROOT / "web" / "hali"
LICENSES = Path(__file__).resolve().parent / "itch" / "licenses"
sys.path.insert(0, str(ROOT))

# Pyodide fijado por versión y checksum del tarball de npm (reproducible).
PYODIDE_VERSION = "314.0.8"  # CPython 3.14.2
PYODIDE_SHA256 = "9a52704e0ae5b07aaacb8e4fed9f1658e8024694a078695ea45ac79dee4cefcb"
PYODIDE_URL = f"https://registry.npmjs.org/pyodide/-/pyodide-{PYODIDE_VERSION}.tgz"
# Archivos del runtime: origen en el paquete npm → nombre servido.
PYODIDE_FILES = {
    "pyodide.mjs": "pyodide.esm.js",
    "pyodide.asm.mjs": "pyodide.asm.js",
    "pyodide.asm.wasm": "pyodide.asm.wasm",
    "python_stdlib.zip": "python_stdlib.zip",
    "pyodide-lock.json": "pyodide-lock.json",
}

# Módulos de sim/ que necesita el engine en el navegador (engine/ va entero).
# El build lo VERIFICA importándolos aislado del repo: si falta uno, falla.
SIM_MODULES = [
    "__init__", "session_core", "browser_api", "runner", "metrics",
    "policies", "rulebook", "memory", "pathing",
]
# Datos que esos módulos leen del disco. Sin policy_params.json los bots GOAL
# caen en silencio a los parámetros por defecto y juegan OTRA partida.
SIM_DATA = ["policy_params.json"]

DEMO_REPLAY = HALI / "replays" / "goal_s4_win.json"

ITCH_MAX_FILES = 1000
ITCH_MAX_TOTAL = 500 * 1024 * 1024
ITCH_MAX_FILE = 200 * 1024 * 1024
ITCH_MAX_PATH = 240


# ── Pyodide ──────────────────────────────────────────────────────────────────


def _cache_dir() -> Path:
    base = os.environ.get("XDG_CACHE_HOME") or str(Path.home() / ".cache")
    return Path(base) / "carcosa"


def pyodide_tarball(explicit: str | None) -> Path:
    """Devuelve el tarball de Pyodide verificado (lo descarga una vez)."""
    path = Path(explicit) if explicit else _cache_dir() / f"pyodide-{PYODIDE_VERSION}.tgz"
    if not path.exists():
        if explicit:
            raise SystemExit(f"No existe {path}")
        path.parent.mkdir(parents=True, exist_ok=True)
        print(f"Descargando Pyodide {PYODIDE_VERSION} (una vez) → {path}")
        with urllib.request.urlopen(PYODIDE_URL, timeout=120) as r:
            data = r.read()
        tmp = path.with_suffix(".part")
        tmp.write_bytes(data)
        tmp.replace(path)
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if digest != PYODIDE_SHA256:
        raise SystemExit(
            f"Checksum de Pyodide inesperado para {path}:\n  {digest}\n"
            f"esperado {PYODIDE_SHA256}. Borra el archivo y vuelve a ejecutar."
        )
    return path


def _patch_runtime(name: str, data: bytes) -> bytes:
    """Sirve los módulos como .js: renombra la única referencia interna."""
    if name not in ("pyodide.mjs", "pyodide.asm.mjs"):
        return data
    text = data.decode("utf-8")
    n = text.count("pyodide.asm.mjs")
    if n != 1:
        raise SystemExit(
            f"{name}: se esperaba 1 referencia a 'pyodide.asm.mjs' y hay {n}. "
            "¿Cambió la versión de Pyodide? Revisa _patch_runtime."
        )
    return text.replace("pyodide.asm.mjs", "pyodide.asm.js").encode("utf-8")


def stage_pyodide(tgz: Path, dest: Path) -> None:
    dest.mkdir(parents=True)
    with tarfile.open(tgz, "r:gz") as tf:
        for src, served in PYODIDE_FILES.items():
            member = tf.getmember(f"package/{src}")
            data = tf.extractfile(member).read()
            (dest / served).write_bytes(_patch_runtime(src, data))


# ── Engine ───────────────────────────────────────────────────────────────────


def build_engine_zip() -> bytes:
    """engine/ completo + los módulos de sim/ del navegador y sus datos."""
    buf = io.BytesIO()
    files = sorted(
        p for p in (ROOT / "engine").rglob("*") if p.is_file() and "__pycache__" not in p.parts
        and p.suffix in (".py", ".json")
    ) + [ROOT / "sim" / f"{m}.py" for m in SIM_MODULES] + [ROOT / "sim" / f for f in SIM_DATA]
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for p in files:
            info = zipfile.ZipInfo(p.relative_to(ROOT).as_posix(), date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            zf.writestr(info, p.read_bytes())
    return buf.getvalue()


_ENGINE_CHECK = r"""
import hashlib, json, random, sys
sys.path.insert(0, sys.argv[1])
from sim import browser_api as api
from sim.policies import _load_policy_params
assert _load_policy_params(), 'policy_params.json no se cargó: los bots usarían otros parámetros' 
for name, mod in list(sys.modules.items()):
    f = getattr(mod, '__file__', None) or ''
    if name.split('.')[0] in ('engine', 'sim', 'train') and not f.startswith(sys.argv[1]):
        raise SystemExit(f'{name} se importó desde fuera del paquete: {f}')
def call(m, p, b=None):
    o = json.loads(api.handle(m, p, json.dumps(b) if b is not None else None))
    assert o['status'] == 200, (p, o)
    return o['data']
cfg = [{'pid': 'P1', 'control': 'local'}] + [{'pid': p, 'control': 'bot'} for p in ('P2', 'P3', 'P4')]
d = call('POST', '/start', {'seed': 3, 'players_config': cfg, 'client_id': 'c', 'bot_policy': 'GOAL'})
gid, rnd = d['game_id'], random.Random(3)
for _ in range(4000):
    if d['done']:
        break
    if d['pending_bots']:
        d = call('POST', '/bot_step', {'game_id': gid}); continue
    actor = d['state']['active_actor']
    a = rnd.choice(call('GET', f'/legal/{gid}/{actor}')['actions'])
    d = call('POST', '/act', {'game_id': gid, 'actor': actor, 'action_type': a['type'],
                               'action_data': a['data'], 'client_id': 'c'})
assert d['done'], 'la partida de prueba no terminó'
# Partida 100% IA (sin azar del test): huella para comparar con el repo.
b = call('POST', '/start', {'seed': 11, 'players_config': [{'pid': p, 'control': 'bot'} for p in ('P1', 'P2', 'P3', 'P4')], 'bot_policy': 'GOAL'})
while not b['done']:
    b = call('POST', '/bot_step', {'game_id': b['game_id']})
log = json.dumps(b['state']['action_log'], sort_keys=True)
print(json.dumps({'outcome': d['outcome'], 'steps': d['step'], 'bots_outcome': b['outcome'],
                  'bots_steps': b['step'], 'bots_hash': hashlib.sha256(log.encode()).hexdigest()}))
"""


def _run_check(src_dir: str) -> dict:
    res = subprocess.run(
        [sys.executable, "-I", "-c", _ENGINE_CHECK, src_dir],
        capture_output=True, text=True, cwd=src_dir, timeout=600,
    )
    if res.returncode != 0:
        raise SystemExit(f"El engine no funciona desde {src_dir}:\n" + res.stderr[-3000:])
    return json.loads(res.stdout.strip().splitlines()[-1])


def verify_engine_zip(engine_zip: bytes) -> dict:
    """El paquete, AISLADO del repo, juega la MISMA partida que el repo.

    Si falta un módulo, el import falla; si falta un dato (p. ej. los
    parámetros de los bots), la partida de la IA diverge y el build falla.
    """
    with tempfile.TemporaryDirectory() as tmp:
        zipfile.ZipFile(io.BytesIO(engine_zip)).extractall(tmp)
        packaged = _run_check(tmp)
    repo = _run_check(str(ROOT))
    if packaged != repo:
        raise SystemExit(
            "El engine empaquetado juega distinto que el repo (¿falta un archivo de datos?):\n"
            f"  paquete: {packaged}\n  repo:    {repo}"
        )
    return packaged


# ── Frontend ─────────────────────────────────────────────────────────────────


def script_order(html: str) -> list[str]:
    """El orden real de los <script src> de index.html (hali-core.js primero)."""
    return re.findall(r'<script src="(js/[^"]+\.js)"></script>', html)


def build_index(html: str) -> str:
    html, n = re.subn(r"<title>.*?</title>", "<title>CARCOSA</title>", html, count=1, flags=re.S)
    if n != 1:
        raise SystemExit("index.html sin <title>")
    flag = (
        "<!-- Build sin servidor (itch.io): el engine corre en el navegador. -->\n"
        "  <script>window.HALI_STANDALONE = true;</script>\n  "
    )
    first = html.find('<script src="js/')
    if first < 0:
        raise SystemExit("index.html sin <script src=\"js/...\">")
    return html[:first] + flag + html[first:]


def build_rulebook_json() -> str:
    from sim.rulebook import get_rulebook  # import tardío: engine en sys.path

    return json.dumps(get_rulebook(), ensure_ascii=False, indent=1)


NOTICES = f"""CARCOSA — avisos de terceros
============================

Este paquete incluye software de terceros para ejecutar el motor del juego
(escrito en Python) dentro del navegador. No se modificó su código, salvo
renombrar dos archivos de .mjs a .js (y la referencia interna entre ellos).

Pyodide {PYODIDE_VERSION}  (carpeta pyodide/)
  Licencia: Mozilla Public License 2.0 — texto en LICENSES/Pyodide-MPL-2.0.txt
  Código fuente: https://github.com/pyodide/pyodide

CPython 3.14.2 (incluido en Pyodide: pyodide.asm.wasm y python_stdlib.zip)
  Licencia: PSF License Agreement — texto en LICENSES/CPython-PSF-LICENSE.txt
  Código fuente: https://github.com/python/cpython

El juego CARCOSA (motor de reglas, frontend HALI y textos) es de Cristóbal
Muñoz y Juan Páez, bajo CC BY-NC-SA 4.0 (LICENSES/CARCOSA-CC-BY-NC-SA-4.0.txt).
"""


# ── Verificación de límites de itch.io ───────────────────────────────────────


def verify_staging(staging: Path) -> dict:
    files = [p for p in staging.rglob("*") if p.is_file()]
    rel = [p.relative_to(staging).as_posix() for p in files]
    total = sum(p.stat().st_size for p in files)
    biggest = max(files, key=lambda p: p.stat().st_size)
    problems = []
    if "index.html" not in rel:
        problems.append("falta index.html en la raíz")
    if len(files) >= ITCH_MAX_FILES:
        problems.append(f"{len(files)} archivos (límite {ITCH_MAX_FILES})")
    if total >= ITCH_MAX_TOTAL:
        problems.append(f"{total} bytes extraído (límite {ITCH_MAX_TOTAL})")
    if biggest.stat().st_size >= ITCH_MAX_FILE:
        problems.append(f"{biggest.name} supera {ITCH_MAX_FILE} bytes")
    long_paths = [r for r in rel if len(r) >= ITCH_MAX_PATH]
    if long_paths:
        problems.append(f"rutas demasiado largas: {long_paths[:3]}")
    # Rutas absolutas en lo que escribimos nosotros (no en el runtime de Pyodide).
    for p in files:
        if p.suffix not in (".html", ".css", ".js") or "pyodide" in p.parts:
            continue
        text = p.read_text(encoding="utf-8")
        for m in re.finditer(r'(?:src|href)="/(?!/)|url\(\s*["\']?/(?!/)|fetch\(\s*["\']/', text):
            problems.append(f"ruta absoluta en {p.relative_to(staging)}: …{text[m.start():m.start() + 40]}")
    if problems:
        raise SystemExit("El paquete no cumple los requisitos de itch.io:\n  - " + "\n  - ".join(problems))
    return {"files": len(files), "bytes": total, "biggest": (biggest.relative_to(staging).as_posix(), biggest.stat().st_size)}


# ── Build ────────────────────────────────────────────────────────────────────


def build(out_path: Path, tgz: Path) -> dict:
    with tempfile.TemporaryDirectory() as tmp:
        staging = Path(tmp) / "carcosa"
        staging.mkdir()

        html = (HALI / "index.html").read_text(encoding="utf-8")
        (staging / "index.html").write_text(build_index(html), encoding="utf-8")
        shutil.copy(HALI / "hali.css", staging / "hali.css")
        shutil.copy(HALI / "engine-worker.js", staging / "engine-worker.js")
        (staging / "js").mkdir()
        scripts = script_order(html)
        if "js/hali-local.js" not in scripts:
            raise SystemExit("index.html no carga js/hali-local.js (cliente sin servidor)")
        for rel in scripts:
            shutil.copy(HALI / rel, staging / rel)

        stage_pyodide(tgz, staging / "pyodide")

        engine_zip = build_engine_zip()
        smoke = verify_engine_zip(engine_zip)
        (staging / "carcosa-engine.zip").write_bytes(engine_zip)

        (staging / "rulebook.json").write_text(build_rulebook_json(), encoding="utf-8")
        (staging / "replays").mkdir()
        shutil.copy(DEMO_REPLAY, staging / "replays" / DEMO_REPLAY.name)

        lic = staging / "LICENSES"
        lic.mkdir()
        shutil.copy(LICENSES / "Pyodide-MPL-2.0.txt", lic / "Pyodide-MPL-2.0.txt")
        shutil.copy(LICENSES / "CPython-PSF-LICENSE.txt", lic / "CPython-PSF-LICENSE.txt")
        shutil.copy(ROOT / "LICENSE", lic / "CARCOSA-CC-BY-NC-SA-4.0.txt")
        (staging / "THIRD_PARTY_NOTICES.txt").write_text(NOTICES, encoding="utf-8")

        stats = verify_staging(staging)

        out_path.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED) as zf:
            for path in sorted(staging.rglob("*")):
                if path.is_file():
                    # Separadores "/" en los nombres — itch.io lo exige.
                    zf.write(path, path.relative_to(staging).as_posix())
    stats["smoke"] = smoke
    return stats


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-o", "--output", default=str(ROOT / "dist" / "itch" / "carcosa-itch.zip"))
    ap.add_argument("--pyodide-tgz", default=None,
                    help=f"tarball de npm pyodide-{PYODIDE_VERSION}.tgz ya descargado (build sin red)")
    args = ap.parse_args()

    out = Path(args.output)
    stats = build(out, pyodide_tarball(args.pyodide_tgz))
    mb = out.stat().st_size / 1024 / 1024
    print(f"CARCOSA jugable para itch.io: {out} ({mb:.1f} MB comprimido)")
    print(f"  {stats['files']} archivos · {stats['bytes'] / 1024 / 1024:.1f} MB extraído · "
          f"el mayor: {stats['biggest'][0]} ({stats['biggest'][1] / 1024 / 1024:.1f} MB)")
    print(f"  engine aislado del repo: partida completa → {stats['smoke']['outcome']} "
          f"en {stats['smoke']['steps']} pasos; partida de IA idéntica a la del repo")
    print("  Sube el ZIP tal cual: Kind of project = HTML, 'This file will be played in the browser'.")


if __name__ == "__main__":
    main()
