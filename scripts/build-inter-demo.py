#!/usr/bin/env python3
"""Build fixtures/SCCTLM_Demo.scctlm from InterVariable.ttf (SIL OFL 1.1, github.com/rsms/inter).

Usage:
  compiler/.venv/Scripts/python.exe -I scripts/build-inter-demo.py <InterVariable.ttf> <LICENSE.txt>

Regular (400) is the root UFO; Light (300) and Bold (700) are the masters. All three are
instances of the same variable font, so their points are compatible by construction.
"""

from __future__ import annotations

import importlib.util
import shutil
import sys
from pathlib import Path

import ufoLib2
from fontTools.designspaceLib import (
    AxisDescriptor,
    DesignSpaceDocument,
    InstanceDescriptor,
    SourceDescriptor,
)
from fontTools.pens.basePen import BasePen
from fontTools.ttLib import TTFont
from fontTools.ttLib.scaleUpem import scale_upem
from fontTools.varLib.instancer import instantiateVariableFont

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "fixtures" / "SCCTLM_Demo.scctlm"
FAMILY = "SCCTLM Demo"
MASTERS = (("Light", 300), ("Regular", 400), ("Bold", 700))


def load_presets():
    """Reuses the preset reader so glyph names match the panel's Unicode presets."""
    spec = importlib.util.spec_from_file_location("demo_base", ROOT / "scripts" / "build-demo-font.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


class CubicPen(BasePen):
    """Flattens components and raises TrueType quadratics to cubics on a UFO pen."""

    def __init__(self, glyph_set, out):
        super().__init__(glyph_set)
        self.out = out

    def _moveTo(self, p):
        self.out.moveTo(rounded(p))

    def _lineTo(self, p):
        self.out.lineTo(rounded(p))

    def _curveToOne(self, a, b, c):
        self.out.curveTo(rounded(a), rounded(b), rounded(c))

    def _closePath(self):
        self.out.closePath()


def rounded(p):
    return (round(p[0]), round(p[1]))


def wanted_glyphs(base, viet, ascii_presets) -> dict[str, int]:
    names: dict[str, int] = {}
    for i in range(26):
        names[chr(0x41 + i)] = 0x41 + i
        names[chr(0x61 + i)] = 0x61 + i
    for name, (_, cp) in ascii_presets.items():
        if 0x20 <= cp <= 0x7E:
            names.setdefault(name, cp)
    for name, cp in (
        ("endash", 0x2013),
        ("emdash", 0x2014),
        ("quoteleft", 0x2018),
        ("quoteright", 0x2019),
        ("quotedblleft", 0x201C),
        ("quotedblright", 0x201D),
        ("ellipsis", 0x2026),
        # The preset reader skips escaped characters, so name these two here.
        ("quotesingle", 0x27),
        ("backslash", 0x5C),
    ):
        names[name] = cp
    for preset in viet:
        names[preset.glyph_name] = preset.codepoint
    # Every printable ASCII character must be present, whatever the preset list holds.
    covered = set(names.values())
    for cp in range(0x20, 0x7F):
        if cp not in covered:
            names[f"uni{cp:04X}"] = cp
    return names


def build_ufo(path: Path, source: Path, weight: int, style: str, names, groups, kerning, license_line):
    vf = TTFont(source)
    scale_upem(vf, 1000)
    font = instantiateVariableFont(vf, {"wght": weight, "opsz": 14})
    cmap = font.getBestCmap()
    glyph_set = font.getGlyphSet()
    hmtx = font["hmtx"]

    ufo = ufoLib2.Font()
    info = ufo.info
    info.familyName = FAMILY
    info.styleName = style
    info.unitsPerEm = 1000
    info.ascender = font["hhea"].ascent
    info.descender = font["hhea"].descent
    info.xHeight = font["OS/2"].sxHeight
    info.capHeight = font["OS/2"].sCapHeight
    info.versionMajor = 1
    info.versionMinor = 0
    info.copyright = license_line
    info.openTypeNameLicense = "SIL Open Font License, Version 1.1"
    info.openTypeNameLicenseURL = "https://openfontlicense.org"
    info.openTypeOS2WeightClass = weight

    def add(name, source_name, unicodes):
        glyph = ufo.newGlyph(name)
        glyph.width = hmtx[source_name][0]
        glyph.unicodes = unicodes
        glyph_set[source_name].draw(CubicPen(glyph_set, glyph.getPen()))

    add(".notdef", ".notdef", [])
    missing = []
    for name, cp in sorted(names.items()):
        if cp in cmap:
            add(name, cmap[cp], [cp])
        else:
            missing.append(f"{name} U+{cp:04X}")
    if missing:
        raise RuntimeError(f"Inter is missing: {missing}")

    ufo.groups = {k: [g for g in v if g in ufo] for k, v in groups.items()}
    known = set(ufo.keys()) | set(ufo.groups)
    ufo.kerning = {
        (left, right): value
        for left, row in kerning.items()
        for right, value in row.items()
        if left in known and right in known
    }
    ufo.save(path, overwrite=True)
    return len(ufo)


def write_designspace(path: Path) -> None:
    ds = DesignSpaceDocument()
    ds.formatVersion = "5.0"
    ds.addAxis(AxisDescriptor(tag="wght", name="Weight", minimum=300, default=400, maximum=700))
    for style, weight in (MASTERS[0], MASTERS[2]):
        filename = f"masters/{style}.ufo"
        ds.addSource(
            SourceDescriptor(
                name=style,
                familyName=FAMILY,
                styleName=style,
                location={"Weight": weight},
                path=str(path.parent / filename),
                filename=filename,
            )
        )
    for style, weight in MASTERS:
        ds.addInstance(
            InstanceDescriptor(
                name=style,
                familyName=FAMILY,
                styleName=style,
                filename=f"instances/SCCTLM_Demo-{style}.ufo",
                location={"Weight": weight},
            )
        )
    ds.write(str(path))


def main() -> int:
    source, license_file = Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve()
    license_line = license_file.read_text(encoding="utf-8").splitlines()[0]
    base = load_presets()
    viet, ascii_presets = base.parse_ts_presets()
    names = wanted_glyphs(base, viet, ascii_presets)
    groups, kerning = base.build_groups_and_kerning(viet)

    if OUT.exists():
        shutil.rmtree(OUT)
    (OUT / "masters").mkdir(parents=True)
    # The OFL requires the licence to travel with the font software.
    for style, weight in (MASTERS[1], MASTERS[0], MASTERS[2]):
        path = OUT if style == "Regular" else OUT / "masters" / f"{style}.ufo"
        if style == "Regular":
            # Root UFO shares the folder with masters/, so save beside it and move the files in.
            tmp = OUT / "_root.ufo"
            count = build_ufo(tmp, source, weight, style, names, groups, kerning, license_line)
            for item in tmp.iterdir():
                shutil.move(str(item), str(OUT / item.name))
            tmp.rmdir()
        else:
            count = build_ufo(path, source, weight, style, names, groups, kerning, license_line)
        print(f"{style}: {count} glyphs")
    shutil.copyfile(license_file, OUT / "LICENSE.txt")
    write_designspace(OUT / "font.designspace")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
