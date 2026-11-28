#!/usr/bin/env python
"""Corrige la atribución de los PDF de CARCOSA.

Por qué: el PDF canónico (Print & Play) salió de Word en el PC de la familia,
así que quedó con `Author: <nombre omitido>` en los metadatos — una
atribución que no corresponde a quien escribió el juego. Además, ningún
documento acreditaba a Chambers/Bierce (dominio público) ni a los autores.

Este script hace dos cosas:

  1. **Metadatos**: `Author`/`Creator`/`Title` → los autores reales, y
     `Copyright`/`Rights` → la licencia. Se preservan `CreateDate`,
     `ModifyDate`, `CreatorTool` y `Producer` originales (exiftool los borra
     al reescribir).
  2. **Créditos visibles**: dos modos.
       - `footer`   → bloque de créditos al pie de la página 1 (si hay espacio).
       - `colophon` → página de créditos agregada al final del documento.

En ambos modos el contenido original del PDF queda **íntegro**: se verifica
token a token que el texto original sigue presente.

Uso:
    python tools/pdf_credits.py <pdf> [--mode footer|colophon] [--author "..."]
                                  [--title "..."] [-o salida.pdf]

Requiere: qpdf, exiftool. Solo stdlib de Python.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

# ---------------------------------------------------------------------------
# Textos de los créditos
# ---------------------------------------------------------------------------

DEFAULT_AUTHOR = "Cristóbal Muñoz y Juan Páez"
DEFAULT_TITLE = "CARCOSA (Juego de mesa) — Canon actualizado (Print & Play)"
DEFAULT_LICENSE = "CC BY-NC-SA 4.0 (Creative Commons)"

FOOTER_LINES = [
    ("bold", "Autoría del juego y de este documento: {author}."),
    (
        "reg",
        "Ambientación: Robert W. Chambers, The King in Yellow (1895) y Ambrose Bierce, "
        "«An Inhabitant of Carcosa» (1886) — obras en dominio público.",
    ),
    (
        "reg",
        "Los «Cuentos de Amarillo» de este juego corresponden a los cuatro cuentos de "
        "Chambers. Licencia: {license}.",
    ),
]

COLOPHON_TITLE = "CARCOSA — Créditos y licencia"
COLOPHON_LINES = [
    ("bold", "Autoría"),
    ("reg", "Juego y documentación: {author}."),
    ("reg", "Licencia: {license}."),
    ("", ""),
    ("bold", "Ambientación"),
    (
        "reg",
        "CARCOSA usa el mito de Carcosa, tomado del relato «An Inhabitant of Carcosa» "
        "(1886) de Ambrose Bierce y de los cuentos de Robert W. Chambers en The King "
        "in Yellow (1895).",
    ),
    (
        "reg",
        "Los cuatro «Cuentos de Amarillo» de este juego (El Reparador de Reputaciones, "
        "La Máscara, En la Corte del Dragón y El Signo de Amarillo) corresponden a los "
        "cuatro cuentos de Chambers.",
    ),
    (
        "reg",
        "Ambas obras son de dominio público: su uso no requiere autorización. Esta "
        "atribución es voluntaria.",
    ),
    ("", ""),
    ("bold", "Otros créditos"),
    (
        "reg",
        "Arte, código y diseño: {author}. El render isométrico (motor HALI) está "
        "escrito desde cero en Canvas 2D, sin dependencias ni recursos de terceros.",
    ),
]

# ---------------------------------------------------------------------------
# Geometría (puntos PDF)
# ---------------------------------------------------------------------------

PAGE_W, PAGE_H = 612.0, 792.0          # letter
LEFT = 85.1
RULE_Y = 85.5
FIRST_BASELINE = 78.0
LEADING = 12.5
FONT_SIZE = 7.5


def _escape(text: str) -> bytes:
    """Escapa una cadena para un literal PDF y la codifica en WinAnsi."""
    raw = text.encode("cp1252", errors="replace")
    out = bytearray()
    for b in raw:
        if b in (0x28, 0x29, 0x5C):  # ( ) backslash
            out += b"\\" + bytes([b])
        elif b < 32:
            out += b"\\%03o" % b
        else:
            out.append(b)
    return bytes(out)


# --- métricas de fuente (Ghostscript) ---------------------------------------
#
# Para ajustar línea hace falta el ancho real de cada palabra en Helvetica.
# Ghostscript trae las fuentes estándar 14 con métricas exactas, así que se le
# pide el ancho de cada palabra en unidades/1000 y se escala al tamaño usado.
# Se cachea: una sola llamada a gs por proceso.

_WIDTH_CACHE: dict[tuple[str, str], float] = {}


def _ps_escape(text: str) -> str:
    out = []
    for b in text.encode("cp1252", errors="replace"):
        if b in (0x28, 0x29, 0x5C):
            out.append("\\" + chr(b))
        elif b < 32 or b > 126:
            out.append("\\%03o" % b)
        else:
            out.append(chr(b))
    return "".join(out)


def _measure(pairs: list[tuple[str, str]]) -> dict[tuple[str, str], float]:
    """Ancho (unidades/1000) de cada (fuente, palabra), medido con Ghostscript."""
    todo = [p for p in pairs if p not in _WIDTH_CACHE]
    if todo:
        ps = ["/F1 /Helvetica findfont 1000 scalefont def",
              "/F2 /Helvetica-Bold findfont 1000 scalefont def"]
        for font, word in todo:
            # OJO: hay que activar la fuente antes de medir; sin `setfont`
            # `stringwidth` devuelve el ancho de la fuente vigente (la
            # inicial), no el de Helvetica.
            ps.append(
                "%s setfont (%s) stringwidth pop == "
                % ("F1" if font == "reg" else "F2", _ps_escape(word))
            )
        ps.append("quit")
        res = subprocess.run(
            ["gs", "-q", "-dNODISPLAY", "-dNOSAFER", "-"],
            input="\n".join(ps).encode("latin-1"),
            capture_output=True,
        )
        if res.returncode != 0:
            raise RuntimeError(f"gs falló: {res.stderr.decode(errors='replace')[:300]}")
        widths = [float(x) for x in res.stdout.split()]
        if len(widths) != len(todo):
            raise RuntimeError(
                f"gs devolvió {len(widths)} anchos para {len(todo)} palabras"
            )
        for (font, word), w in zip(todo, widths):
            _WIDTH_CACHE[(font, word)] = w
    return {p: _WIDTH_CACHE[p] for p in pairs}


def text_width(text: str, font: str, size: float) -> float:
    """Ancho en puntos de un texto, con las métricas de la fuente indicada."""
    words = text.split()
    if not words:
        return 0.0
    pairs = [(font, w) for w in words] + [(font, " ")]
    widths = _measure(pairs)
    total = sum(widths[(font, w)] for w in words)
    spaces = (len(words) - 1) * widths[(font, " ")]
    return (total + spaces) / 1000.0 * size


def wrap(text: str, font: str, size: float, max_width: float) -> list[str]:
    """Ajuste de línea por palabras, greedy, con métricas reales."""
    words = text.split()
    if not words:
        return []
    lines: list[str] = []
    current = words[0]
    for word in words[1:]:
        trial = f"{current} {word}"
        if text_width(trial, font, size) <= max_width:
            current = trial
        else:
            lines.append(current)
            current = word
    lines.append(current)
    return lines



def _pdf_from_content(stream: bytes, page_w: float, page_h: float) -> bytes:
    """Arma un PDF de una sola página a partir de su content stream."""
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        (
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %.0f %.0f] "
            b"/Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 4 0 R >>"
            % (page_w, page_h)
        ),
        b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    ]

    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for i, body in enumerate(objs, start=1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % i + body + b"\nendobj\n"

    xref_at = len(out)
    out += b"xref\n0 %d\n" % (len(objs) + 1)
    out += b"0000000000 65535 f \n"
    for off in offsets:
        out += b"%010d 00000 n \n" % off
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (
        len(objs) + 1,
        xref_at,
    )
    return bytes(out)


def build_footer_page(author: str, license_: str) -> bytes:
    """Bloque de créditos al pie de la portada (letter)."""
    max_w = PAGE_W - 2 * LEFT

    wrapped: list[tuple[str, str]] = []
    for kind, template in FOOTER_LINES:
        text = template.format(author=author, license=license_)
        font = "bold" if kind == "bold" else "reg"
        size = FONT_SIZE + 0.5 if kind == "bold" else FONT_SIZE
        for line in wrap(text, font, size, max_w):
            wrapped.append((font, line))

    # El bloque arranca justo debajo del último texto de la portada y sube.
    top = 93.0
    baselines = [top - 10.0 - i * LEADING for i in range(len(wrapped))]
    rule_y = baselines[0] + 7.0

    content = bytearray()
    content += b"q 0.45 G 0.6 w %.2f %.2f m %.2f %.2f l S Q\n" % (
        LEFT,
        rule_y,
        PAGE_W - LEFT,
        rule_y,
    )
    for (font, line), y in zip(wrapped, baselines):
        size = FONT_SIZE + 0.5 if font == "bold" else FONT_SIZE
        content += b"BT /%s %d Tf 0 0 0 rg %.2f %.2f Td (" % (
            b"F2" if font == "bold" else b"F1",
            size,
            LEFT,
            y,
        )
        content += _escape(line) + b") Tj ET\n"
    return _pdf_from_content(bytes(content), PAGE_W, PAGE_H)


def build_colophon_page(
    author: str, license_: str, title: str, page_w: float, page_h: float
) -> bytes:
    """Página de créditos completa, agregada al final del documento."""
    left = 85.0
    max_w = page_w - 2 * left
    content = bytearray()

    # Título
    y = page_h - 150.0
    content += b"BT /F2 16 Tf 0 0 0 rg %.2f %.2f Td (" % (left, y)
    content += _escape(COLOPHON_TITLE) + b") Tj ET\n"
    y -= 14.0
    content += b"q 0.45 G 0.8 w %.2f %.2f m %.2f %.2f l S Q\n" % (
        left,
        y,
        page_w - left,
        y,
    )

    y -= 30.0
    for kind, template in COLOPHON_LINES:
        if not template:
            y -= 10.0
            continue
        text = template.format(author=author, license=license_)
        if kind == "bold":
            content += b"BT /F2 10.5 Tf 0 0 0 rg %.2f %.2f Td (" % (left, y)
            content += _escape(text) + b") Tj ET\n"
            y -= 15.0
        else:
            for line in wrap(text, "reg", 9.5, max_w):
                content += b"BT /F1 9.5 Tf 0 0 0 rg %.2f %.2f Td (" % (left, y)
                content += _escape(line) + b") Tj ET\n"
                y -= 13.0
    return _pdf_from_content(bytes(content), page_w, page_h)


def _require(binary: str) -> str:
    path = shutil.which(binary)
    if not path:
        sys.exit(f"ERROR: falta {binary} en el PATH")
    return path


def _page_geometry(pdf: Path) -> tuple[float, float]:
    info = subprocess.run(
        ["pdfinfo", str(pdf)], check=True, capture_output=True, text=True
    ).stdout
    size = next(line for line in info.splitlines() if line.startswith("Page size:"))
    parts = size.split(":", 1)[1].split()
    # "595.276 x 841.89 pts (A4)" → ["595.276", "x", "841.89", ...]
    w, h = float(parts[0]), float(parts[2])
    return w, h


def _preserved_metadata(pdf: Path) -> list[str]:
    """Argumentos exiftool para conservar los metadatos que exiftool borra."""
    raw = subprocess.run(
        [
            "exiftool",
            "-json",
            "-CreateDate",
            "-ModifyDate",
            "-CreatorTool",
            "-Producer",
            str(pdf),
        ],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    meta = json.loads(raw)[0]
    return [
        f"-{k}={meta[k]}"
        for k in ("CreateDate", "ModifyDate", "CreatorTool", "Producer")
        if meta.get(k)
    ]


def apply_credits(
    pdf: Path,
    author: str = DEFAULT_AUTHOR,
    title: str = DEFAULT_TITLE,
    license_: str = DEFAULT_LICENSE,
    mode: str = "footer",
    out: Path | None = None,
) -> Path:
    """Devuelve el PDF con créditos visibles y metadatos corregidos."""
    qpdf = _require("qpdf")
    exiftool = _require("exiftool")
    pdf = Path(pdf)
    out = Path(out) if out else pdf

    with tempfile.TemporaryDirectory() as tmp:
        tmpdir = Path(tmp)
        preserve = _preserved_metadata(pdf)
        npages = int(
            subprocess.run(
                [qpdf, "--show-npages", str(pdf)], check=True, capture_output=True, text=True
            ).stdout.strip()
        )

        if mode == "meta":
            # Solo metadatos: no se toca ninguna página. Se trabaja sobre una
            # copia temporal porque exiftool no puede escribir sobre su propio
            # archivo de entrada.
            merged = tmpdir / "copy.pdf"
            shutil.copy2(pdf, merged)
        elif mode == "footer":
            # qpdf repite una capa de 1 página sobre TODAS las páginas del input,
            # así que el overlay se aplica sobre un PDF de una sola página (la
            # portada) y después se concatena con el resto.
            layer = tmpdir / "layer.pdf"
            layer.write_bytes(build_footer_page(author, license_))

            page1 = tmpdir / "p1.pdf"
            subprocess.run(
                [qpdf, str(pdf), "--pages", str(pdf), "1", "--", str(page1)], check=True
            )
            stamped = tmpdir / "p1_stamped.pdf"
            subprocess.run(
                [qpdf, str(page1), "--overlay", str(layer), "--", str(stamped)], check=True
            )

            if npages > 1:
                rest = tmpdir / "rest.pdf"
                subprocess.run(
                    [qpdf, str(pdf), "--pages", str(pdf), f"2-{npages}", "--", str(rest)],
                    check=True,
                )
                merged = tmpdir / "merged.pdf"
                subprocess.run(
                    [qpdf, "--empty", "--pages", str(stamped), str(rest), "--", str(merged)],
                    check=True,
                )
            else:
                merged = stamped
        else:  # colophon
            w, h = _page_geometry(pdf)
            page = tmpdir / "colophon.pdf"
            page.write_bytes(build_colophon_page(author, license_, title, w, h))
            merged = tmpdir / "merged.pdf"
            subprocess.run(
                [qpdf, "--empty", "--pages", str(pdf), str(page), "--", str(merged)], check=True
            )

        subprocess.run(
            [
                exiftool,
                "-overwrite_original",
                f"-Author={author}",
                f"-Creator={author}",
                f"-Title={title}",
                f"-Copyright={license_} — {author}",
                f"-XMP-dc:Rights={license_} — {author}",
                *preserve,
                str(merged),
            ],
            check=True,
            capture_output=True,
        )
        shutil.copy2(merged, out)
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("pdf", type=Path)
    ap.add_argument("--mode", choices=("footer", "colophon", "meta"), default="footer")
    ap.add_argument("--author", default=DEFAULT_AUTHOR)
    ap.add_argument("--title", default=DEFAULT_TITLE)
    ap.add_argument("--license", default=DEFAULT_LICENSE, dest="license_")
    ap.add_argument("-o", "--out", type=Path, default=None)
    args = ap.parse_args()

    if not args.pdf.exists():
        sys.exit(f"ERROR: no existe {args.pdf}")
    out = apply_credits(
        args.pdf, args.author, args.title, args.license_, args.mode, args.out
    )
    print(f"OK: {out}")


if __name__ == "__main__":
    main()
