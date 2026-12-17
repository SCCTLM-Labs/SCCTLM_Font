"""Pytest suite for the SCCTLM_Font OTF compiler sidecar (Phase 4)."""

from __future__ import annotations

import json
import plistlib
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
import ufoLib2
from fontTools.pens.boundsPen import BoundsPen
from fontTools.ttLib import TTFont
from ufoLib2.objects import Component

COMPILER_DIR = Path(__file__).resolve().parents[1]
if str(COMPILER_DIR) not in sys.path:
    sys.path.insert(0, str(COMPILER_DIR))

import cli  # noqa: E402
import preflight  # noqa: E402

CLI_SCRIPT = COMPILER_DIR / "cli.py"

# All 134 precomposed Vietnamese NFC codepoints from src/data/unicode-presets.ts
# (67 uppercase + 67 lowercase).
VIETNAMESE_134: list[int] = [
    0x00C0, 0x00C1, 0x1EA2, 0x00C3, 0x1EA0, 0x1EB0, 0x1EAE, 0x1EB2,
    0x1EB4, 0x1EB6, 0x1EA6, 0x1EA4, 0x1EA8, 0x1EAA, 0x1EAC, 0x00C8,
    0x00C9, 0x1EBA, 0x1EBC, 0x1EB8, 0x1EC0, 0x1EBE, 0x1EC2, 0x1EC4,
    0x1EC6, 0x00CC, 0x00CD, 0x1EC8, 0x0128, 0x1ECA, 0x00D2, 0x00D3,
    0x1ECE, 0x00D5, 0x1ECC, 0x1ED2, 0x1ED0, 0x1ED4, 0x1ED6, 0x1ED8,
    0x1EDC, 0x1EDA, 0x1EDE, 0x1EE0, 0x1EE2, 0x00D9, 0x00DA, 0x1EE6,
    0x0168, 0x1EE4, 0x1EEA, 0x1EE8, 0x1EEC, 0x1EEE, 0x1EF0, 0x1EF2,
    0x00DD, 0x1EF6, 0x1EF8, 0x1EF4, 0x0110, 0x0102, 0x00C2, 0x00CA,
    0x00D4, 0x01A0, 0x01AF, 0x00E0, 0x00E1, 0x1EA3, 0x00E3, 0x1EA1,
    0x1EB1, 0x1EAF, 0x1EB3, 0x1EB5, 0x1EB7, 0x1EA7, 0x1EA5, 0x1EA9,
    0x1EAB, 0x1EAD, 0x00E8, 0x00E9, 0x1EBB, 0x1EBD, 0x1EB9, 0x1EC1,
    0x1EBF, 0x1EC3, 0x1EC5, 0x1EC7, 0x00EC, 0x00ED, 0x1EC9, 0x0129,
    0x1ECB, 0x00F2, 0x00F3, 0x1ECF, 0x00F5, 0x1ECD, 0x1ED3, 0x1ED1,
    0x1ED5, 0x1ED7, 0x1ED9, 0x1EDD, 0x1EDB, 0x1EDF, 0x1EE1, 0x1EE3,
    0x00F9, 0x00FA, 0x1EE7, 0x0169, 0x1EE5, 0x1EEB, 0x1EE9, 0x1EED,
    0x1EEF, 0x1EF1, 0x1EF3, 0x00FD, 0x1EF7, 0x1EF9, 0x1EF5, 0x0111,
    0x0103, 0x00E2, 0x00EA, 0x00F4, 0x01A1, 0x01B0,
]
assert len(VIETNAMESE_134) == 134
assert len(set(VIETNAMESE_134)) == 134

# Uppercase stacked accents (Ắ, Ế, Ổ, Ự) intentionally rise above the 800 ascender.
STACKED_ACCENTS = {0x1EAE: 1150, 0x1EBE: 1140, 0x1ED4: 1160, 0x1EF0: 1170}


def draw_rect(glyph: Any, width: int, height: int, y0: int = 0) -> None:
    pen = glyph.getPen()
    pen.moveTo((40, y0))
    pen.lineTo((40, height))
    pen.lineTo((width - 40, height))
    pen.lineTo((width - 40, y0))
    pen.closePath()


def make_minimal_ufo(ufo_dir: Path, *, include_notdef: bool = True) -> ufoLib2.Font:
    font = ufoLib2.Font()
    font.info.familyName = "SCCTLM Test"
    font.info.styleName = "Regular"
    font.info.unitsPerEm = 1000
    font.info.ascender = 800
    font.info.descender = -200
    if include_notdef:
        notdef = font.newGlyph(".notdef")
        notdef.width = 500
        draw_rect(notdef, 500, 700)
    a = font.newGlyph("a")
    a.width = 500
    a.unicodes = [0x0061]
    draw_rect(a, 500, 500)
    a.appendAnchor({"name": "top", "x": 250, "y": 520})
    font.save(ufo_dir, overwrite=True)
    return font


def make_vietnamese_ufo(ufo_dir: Path) -> ufoLib2.Font:
    """Full Vietnamese fixture: 134 chars, combining marks, kerning groups and ccmp compounds."""
    font = ufoLib2.Font()
    font.info.familyName = "SCCTLM Vietnamese"
    font.info.styleName = "Regular"
    font.info.unitsPerEm = 1000
    font.info.ascender = 800
    font.info.descender = -200
    font.info.versionMajor = 1
    font.info.versionMinor = 0
    font.info.copyright = "Copyright 2026 SCCTLM"
    font.info.openTypeNameDesigner = "SCCTLM"

    notdef = font.newGlyph(".notdef")
    notdef.width = 500
    draw_rect(notdef, 500, 700)

    # Latin bases with anchors for mark/mkmk features.
    for name, codepoint, anchor_x in (("A", 0x0041, 260), ("V", 0x0056, 250), ("a", 0x0061, 250), ("o", 0x006F, 260)):
        glyph = font.newGlyph(name)
        glyph.width = 520
        glyph.unicodes = [codepoint]
        draw_rect(glyph, 520, 520)
        glyph.appendAnchor({"name": "top", "x": anchor_x, "y": 540})

    # 134 precomposed Vietnamese glyphs. Stacked uppercase accents exceed the ascender.
    for codepoint in VIETNAMESE_134:
        glyph = font.newGlyph(f"uni{codepoint:04X}")
        glyph.width = 540
        glyph.unicodes = [codepoint]
        height = STACKED_ACCENTS.get(codepoint, 760)
        draw_rect(glyph, 540, height)

    # Zero-width combining marks with mark anchors (mark + mkmk).
    mark_specs: list[tuple[str, int, list[tuple[str, float, float]]]] = [
        ("gravecomb", 0x0300, [("_top", 0, 750)]),
        ("acutecomb", 0x0301, [("_top", 0, 750)]),
        ("circumflexcomb", 0x0302, [("_top", 0, 700), ("top", 0, 800)]),
        ("tildecomb", 0x0303, [("_top", 0, 750)]),
        ("brevecomb", 0x0306, [("_top", 0, 700), ("top", 0, 800)]),
        ("hookabovecomb", 0x0309, [("_top", 0, 750)]),
        ("dotbelowcomb", 0x0323, [("_bottom", 0, -120)]),
        ("horncomb", 0x031B, [("_horn", 0, 0)]),
    ]
    for name, codepoint, anchors in mark_specs:
        mark = font.newGlyph(name)
        mark.width = 0
        mark.unicodes = [codepoint]
        # Small mark outline placed inside the font bbox (not necessarily positioned).
        draw_rect(mark, 80, 790, y0=700)
        for anchor_name, x, y in anchors:
            mark.appendAnchor({"name": anchor_name, "x": x, "y": y})

    # Custom stacked diacritic compounds used by GSUB ccmp (unencoded, as in production).
    compounds = [
        ("circumflexcomb_acutecomb", "circumflexcomb", "acutecomb"),
        ("circumflexcomb_gravecomb", "circumflexcomb", "gravecomb"),
        ("circumflexcomb_hookabovecomb", "circumflexcomb", "hookabovecomb"),
        ("circumflexcomb_tildecomb", "circumflexcomb", "tildecomb"),
        ("brevecomb_acutecomb", "brevecomb", "acutecomb"),
        ("brevecomb_gravecomb", "brevecomb", "gravecomb"),
        ("brevecomb_hookabovecomb", "brevecomb", "hookabovecomb"),
        ("brevecomb_tildecomb", "brevecomb", "tildecomb"),
    ]
    for name, first, second in compounds:
        compound = font.newGlyph(name)
        compound.width = 0
        compound.components.append(Component(baseGlyph=first))
        compound.components.append(
            Component(baseGlyph=second, transformation=(1, 0, 0, 1, 0, -80))
        )
        compound.appendAnchor({"name": "_top", "x": 0, "y": 800})
        compound.appendAnchor({"name": "top", "x": 0, "y": 820})

    # Kerning: one group pair and one direct glyph pair.
    font.groups["public.kern1.A"] = ["A", "uni1EAE"]
    font.groups["public.kern2.V"] = ["V"]
    font.kerning[("public.kern1.A", "public.kern2.V")] = -80
    font.kerning[("A", "a")] = -35

    font.save(ufo_dir, overwrite=True)
    return font


def run_cli(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(CLI_SCRIPT), *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=60,
    )


def read_result(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def feature_lookup_indices(ttf: TTFont, table_tag: str, feature_tag: str) -> list[int]:
    if table_tag not in ttf:
        return []
    table = ttf[table_tag].table
    records = getattr(getattr(table, "FeatureList", None), "FeatureRecord", []) or []
    indices: list[int] = []
    for record in records:
        if record.FeatureTag == feature_tag:
            indices.extend(record.Feature.LookupListIndex)
    return sorted(set(indices))


def extract_gpos_kern_pairs(ttf: TTFont) -> dict[tuple[str, str], int]:
    """Extracts direct and class-based kerning values from GPOS PairPos subtables."""
    pairs: dict[tuple[str, str], int] = {}
    if "GPOS" not in ttf:
        return pairs
    gpos = ttf["GPOS"].table
    for lookup_index in feature_lookup_indices(ttf, "GPOS", "kern"):
        lookup = gpos.LookupList.Lookup[lookup_index]
        if lookup.LookupType != 2:
            continue
        for subtable in lookup.SubTable:
            coverage = list(subtable.Coverage.glyphs)
            if subtable.Format == 1:
                for first, pair_set in zip(coverage, subtable.PairSet):
                    for record in pair_set.PairValueRecord:
                        value = getattr(record.Value1, "XAdvance", 0) if record.Value1 else 0
                        pairs[(first, record.SecondGlyph)] = value
            elif subtable.Format == 2:
                class1_defs = getattr(subtable.ClassDef1, "classDefs", {})
                class2_defs = getattr(subtable.ClassDef2, "classDefs", {})
                for first in coverage:
                    c1 = class1_defs.get(first, 0)
                    for second, c2 in class2_defs.items():
                        if c2 == 0:
                            continue
                        record = subtable.Class1Record[c1].Class2Record[c2]
                        value = getattr(record.Value1, "XAdvance", 0) if record.Value1 else 0
                        pairs[(first, second)] = value
                    # Class 0 right-side glyphs (not defined in ClassDef2).
                    record = subtable.Class1Record[c1].Class2Record[0]
                    value = getattr(record.Value1, "XAdvance", 0) if record.Value1 else 0
                    if value:
                        pairs[(first, "__class0__")] = value
    return pairs


def extract_gsub_ccmp_rules(ttf: TTFont) -> set[tuple[str, str, str]]:
    """Returns (first, second, ligature_target) triples from ccmp LigatureSubst lookups."""
    rules: set[tuple[str, str, str]] = set()
    if "GSUB" not in ttf:
        return rules
    gsub = ttf["GSUB"].table
    for lookup_index in feature_lookup_indices(ttf, "GSUB", "ccmp"):
        lookup = gsub.LookupList.Lookup[lookup_index]
        if lookup.LookupType != 4:
            continue
        for subtable in lookup.SubTable:
            # fontTools exposes LigatureSubst via either the compiled ``ligatures``
            # mapping or Coverage/LigatureSet depending on decompile state.
            ligature_map = getattr(subtable, "ligatures", None)
            if ligature_map is not None:
                for first, ligatures in ligature_map.items():
                    for ligature in ligatures:
                        components = list(ligature.Component)
                        if len(components) == 1:
                            rules.add((first, components[0], ligature.LigGlyph))
                continue
            for first, ligature_set in zip(subtable.Coverage.glyphs, subtable.LigatureSet):
                for ligature in ligature_set.Ligature:
                    components = list(ligature.Component)
                    if len(components) == 1:
                        rules.add((first, components[0], ligature.LigGlyph))
    return rules


def compiled_glyph_bounds(ttf: TTFont) -> tuple[float, float]:
    glyph_set = ttf.getGlyphSet()
    y_min = float("inf")
    y_max = float("-inf")
    for glyph_name in ttf.getGlyphOrder():
        pen = BoundsPen(glyph_set)
        glyph_set[glyph_name].draw(pen)
        if pen.bounds is None:
            continue
        x_min, glyph_min_y, x_max, glyph_max_y = pen.bounds
        y_min = min(y_min, glyph_min_y)
        y_max = max(y_max, glyph_max_y)
    return y_min, y_max


def test_compile_vietnamese_ufo_to_otf(tmp_path: Path) -> None:
    ufo_dir = tmp_path / "Vietnamese.scctlm"
    make_vietnamese_ufo(ufo_dir)
    out_path = tmp_path / "Vietnamese-Regular.otf"
    result_path = tmp_path / "result.json"

    proc = run_cli(
        "compile-otf",
        "--ufo", str(ufo_dir),
        "--out", str(out_path),
        "--result-json", str(result_path),
    )

    assert proc.returncode == 0, f"stderr={proc.stderr}\nresult={result_path.read_text(encoding='utf-8') if result_path.exists() else 'missing'}"
    assert proc.stdout == ""  # structured output lives in --result-json, not stdout
    result = read_result(result_path)
    assert result["ok"] is True
    assert result["command"] == "compile-otf"
    assert result["familyName"] == "SCCTLM Vietnamese"
    assert result["glyphCount"] >= 134
    assert result["kernPairs"] >= 2
    assert result["ccmpRuleCount"] >= 8
    assert result["ccmpInjected"] is True
    assert result["subroutinized"] is False
    assert result["usWinAscent"] > 1170
    assert result["usWinDescent"] >= 200
    assert {"kern", "mark", "mkmk"}.issubset(set(result["features"]["gpos"]))
    assert "ccmp" in result["features"]["gsub"]
    assert out_path.exists()
    assert list(tmp_path.glob("*.tmp.*")) == []

    with TTFont(out_path) as ttf:
        assert "CFF " in ttf
        assert "glyf" not in ttf

        cmap = ttf.getBestCmap()
        assert cmap is not None
        missing = [cp for cp in VIETNAMESE_134 if cp not in cmap]
        assert missing == [], f"missing Vietnamese codepoints: {missing}"

        # GPOS: kern (PairPos type 2), mark (MarkBasePos type 4), mkmk (MarkMarkPos type 6).
        gpos = ttf["GPOS"].table
        feature_tags = {record.FeatureTag for record in gpos.FeatureList.FeatureRecord}
        assert {"kern", "mark", "mkmk"}.issubset(feature_tags)
        lookup_types = {lookup.LookupType for lookup in gpos.LookupList.Lookup}
        assert {2, 4, 6}.issubset(lookup_types)

        kern_pairs = extract_gpos_kern_pairs(ttf)
        assert kern_pairs.get(("A", "V")) == -80
        assert kern_pairs.get(("uni1EAE", "V")) == -80
        assert kern_pairs.get(("A", "a")) == -35

        # GSUB ccmp ligature substitutions for stacked diacritics.
        gsub_tags = {record.FeatureTag for record in ttf["GSUB"].table.FeatureList.FeatureRecord}
        assert "ccmp" in gsub_tags
        gsub_types = {lookup.LookupType for lookup in ttf["GSUB"].table.LookupList.Lookup}
        assert 4 in gsub_types
        rules = extract_gsub_ccmp_rules(ttf)
        assert ("circumflexcomb", "acutecomb", "circumflexcomb_acutecomb") in rules
        assert ("circumflexcomb", "gravecomb", "circumflexcomb_gravecomb") in rules
        assert ("brevecomb", "acutecomb", "brevecomb_acutecomb") in rules

        # Vertical metrics: usWinAscent/usWinDescent cover real bounds incl. stacked accents.
        os2 = ttf["OS/2"]
        glyph_y_min, glyph_y_max = compiled_glyph_bounds(ttf)
        assert glyph_y_max >= 1150
        assert os2.usWinAscent >= glyph_y_max
        assert os2.usWinDescent >= -glyph_y_min
        assert os2.usWinAscent >= int(result["yMax"])
        assert os2.usWinDescent >= abs(min(0, int(result["yMin"])))
        assert os2.fsSelection & 0x80  # USE_TYPO_METRICS
        assert os2.sTypoAscender == 800
        assert os2.sTypoDescender == -200
        assert ttf["hhea"].ascent == os2.sTypoAscender
        assert ttf["hhea"].descent == os2.sTypoDescender
        assert ttf["hhea"].lineGap == 0

        # CFF output is non-subroutinized by default.
        cff_top = ttf["CFF "].cff.topDictIndex[0]
        subrs = getattr(getattr(cff_top, "Private", None), "Subrs", None)
        assert not subrs

        # Valid metrics/name tables.
        assert ttf["head"].unitsPerEm == 1000
        names = {record.nameID: record.toUnicode() for record in ttf["name"].names}
        assert names[1] == "SCCTLM Vietnamese"
        assert names[4] == "SCCTLM Vietnamese Regular"
        assert names[5] == "Version 1.000"
        assert names[9] == "SCCTLM"
        assert names[0] == "Copyright 2026 SCCTLM"


def test_dev_family_suffix_and_metadata_override_do_not_mutate_source(tmp_path: Path) -> None:
    ufo_dir = tmp_path / "Base.scctlm"
    make_minimal_ufo(ufo_dir)
    fontinfo_path = ufo_dir / "fontinfo.plist"
    original_fontinfo = fontinfo_path.read_bytes()
    out_path = tmp_path / "Base-Italic.otf"
    result_path = tmp_path / "dev-result.json"

    proc = run_cli(
        "compile-otf",
        "--ufo", str(ufo_dir),
        "--out", str(out_path),
        "--result-json", str(result_path),
        "--family-name", "Base Family",
        "--style-name", "Italic",
        "--version", "2.005",
        "--designer", "Designer X",
        "--copyright", "Copyright 2026 Example",
        "--units-per-em", "1000",
        "--ascender", "850",
        "--descender", "-250",
        "--dev-family-suffix", "Dev 001",
    )

    assert proc.returncode == 0, proc.stderr
    result = read_result(result_path)
    assert result["ok"] is True
    assert result["familyName"] == "Base Family Dev 001"
    assert result["styleName"] == "Italic"
    assert result["typoAscender"] == 850
    assert result["typoDescender"] == -250

    with TTFont(out_path) as ttf:
        names = {record.nameID: record.toUnicode() for record in ttf["name"].names}
        assert names[1] == "Base Family Dev 001"
        assert names[2] == "Italic"
        assert names[4] == "Base Family Dev 001 Italic"
        assert names[5] == "Version 2.005"
        assert names[6] == "BaseFamilyDev001-Italic"
        assert names[9] == "Designer X"
        assert names[0] == "Copyright 2026 Example"
        os2 = ttf["OS/2"]
        assert os2.sTypoAscender == 850
        assert os2.sTypoDescender == -250
        assert ttf["hhea"].ascent == 850
        assert ttf["hhea"].descent == -250
        # Win metrics cover real glyph bounds (yMax 520) / ascender plus padding.
        _, glyph_y_max = compiled_glyph_bounds(ttf)
        assert os2.usWinAscent >= glyph_y_max
        assert os2.usWinDescent >= 250

    # Source UFO metadata was never rewritten by the dev suffix or overrides.
    assert fontinfo_path.read_bytes() == original_fontinfo
    source_info = plistlib.loads(original_fontinfo)
    assert source_info["familyName"] == "SCCTLM Test"
    assert source_info["styleName"] == "Regular"
    assert "Dev 001" not in original_fontinfo.decode("utf-8")


def test_missing_notdef_is_auto_generated_in_memory_only(tmp_path: Path) -> None:
    ufo_dir = tmp_path / "NoNotdef.scctlm"
    make_minimal_ufo(ufo_dir, include_notdef=False)
    assert not (ufo_dir / "glyphs" / ".notdef.glif").exists()

    validate_result_path = tmp_path / "validate.json"
    validate_proc = run_cli(
        "validate-ufo", "--ufo", str(ufo_dir), "--result-json", str(validate_result_path)
    )
    assert validate_proc.returncode == 0, validate_proc.stderr
    validate_result = read_result(validate_result_path)
    assert validate_result["ok"] is True
    assert validate_result["needsNotdef"] is True
    assert any(".notdef" in warning for warning in validate_result["warnings"])

    out_path = tmp_path / "NoNotdef.otf"
    compile_result_path = tmp_path / "compile.json"
    compile_proc = run_cli(
        "compile-otf",
        "--ufo", str(ufo_dir),
        "--out", str(out_path),
        "--result-json", str(compile_result_path),
    )
    assert compile_proc.returncode == 0, compile_proc.stderr
    result = read_result(compile_result_path)
    assert result["ok"] is True
    assert any(".notdef" in warning for warning in result["warnings"])
    with TTFont(out_path) as ttf:
        assert ".notdef" in ttf.getGlyphOrder()
    # The source UFO remains untouched: no .notdef glif or contents entry was written.
    assert not (ufo_dir / "glyphs" / ".notdef.glif").exists()
    contents = plistlib.loads((ufo_dir / "glyphs" / "contents.plist").read_bytes())
    assert ".notdef" not in contents


def test_component_cycle_is_rejected_and_existing_output_preserved(tmp_path: Path) -> None:
    ufo_dir = tmp_path / "Cycle.scctlm"
    font = make_minimal_ufo(ufo_dir)
    loop_a = font.newGlyph("loopA")
    loop_a.width = 500
    loop_a.components.append(Component(baseGlyph="loopB"))
    loop_b = font.newGlyph("loopB")
    loop_b.width = 500
    loop_b.components.append(Component(baseGlyph="loopA"))
    self_ref = font.newGlyph("selfRef")
    self_ref.width = 500
    self_ref.components.append(Component(baseGlyph="selfRef"))
    font.save(ufo_dir, overwrite=True)

    report = preflight.preflight_ufo(ufo_dir)
    assert not report.ok
    assert any("Component cycle detected: loopA -> loopB -> loopA" in err for err in report.errors)
    assert any("Component cycle detected: selfRef -> selfRef" in err for err in report.errors)

    out_path = tmp_path / "Cycle.otf"
    sentinel = b"existing-output-must-not-be-corrupted"
    out_path.write_bytes(sentinel)
    result_path = tmp_path / "cycle-result.json"
    proc = run_cli(
        "compile-otf",
        "--ufo", str(ufo_dir),
        "--out", str(out_path),
        "--result-json", str(result_path),
    )
    assert proc.returncode == 2
    result = read_result(result_path)
    assert result["ok"] is False
    assert result["error"]["code"] == "PREFLIGHT_FAILED"
    assert any("Component cycle" in err for err in result["errors"])
    assert out_path.read_bytes() == sentinel
    assert list(tmp_path.glob("Cycle.otf.tmp.*")) == []


@pytest.mark.parametrize(
    "bad_path",
    [
        "../escape.glif",
        "..\\escape.glif",
        "glyphs/../../escape.glif",
        "C:\\Windows\\win.ini",
        "\\\\server\\share\\glyph.glif",
        "//server/share/glyph.glif",
        "/etc/passwd",
        "glyphs/a.glif:stream",
        "",
    ],
)
def test_resolve_inside_rejects_traversal_and_escapes(tmp_path: Path, bad_path: str) -> None:
    root = tmp_path / "root"
    root.mkdir()
    with pytest.raises(preflight.PathContainmentError):
        preflight.resolve_inside(root, bad_path)
    assert (preflight.resolve_inside(root, "glyphs/a.glif")).is_relative_to(root.resolve())
    assert preflight.resolve_inside(root, "glyphs/sub/b.glif").parts[-2:] == ("sub", "b.glif")


def test_path_traversal_in_contents_plist_rejected_by_validate_and_compile(tmp_path: Path) -> None:
    ufo_dir = tmp_path / "Traversal.scctlm"
    make_minimal_ufo(ufo_dir)
    contents_path = ufo_dir / "glyphs" / "contents.plist"
    contents = plistlib.loads(contents_path.read_bytes())
    contents["a"] = "../escape.glif"
    contents_path.write_bytes(plistlib.dumps(contents))

    report = preflight.preflight_ufo(ufo_dir)
    assert not report.ok
    assert report.has_path_violation is True
    assert any("Path containment" in err for err in report.errors)

    result_path = tmp_path / "traversal.json"
    validate_proc = run_cli(
        "validate-ufo", "--ufo", str(ufo_dir), "--result-json", str(result_path)
    )
    assert validate_proc.returncode == 2
    result = read_result(result_path)
    assert result["ok"] is False
    assert result["error"]["code"] == "PATH_CONTAINMENT"

    out_path = tmp_path / "Traversal.otf"
    compile_result_path = tmp_path / "traversal-compile.json"
    compile_proc = run_cli(
        "compile-otf",
        "--ufo", str(ufo_dir),
        "--out", str(out_path),
        "--result-json", str(compile_result_path),
    )
    assert compile_proc.returncode == 2
    compile_result = read_result(compile_result_path)
    assert compile_result["ok"] is False
    assert compile_result["error"]["code"] == "PATH_CONTAINMENT"
    assert not out_path.exists()


def test_ufo_outside_project_root_rejected(tmp_path: Path) -> None:
    project_root = tmp_path / "project"
    project_root.mkdir()
    ufo_dir = tmp_path / "Outside.scctlm"
    make_minimal_ufo(ufo_dir)
    out_path = tmp_path / "Outside.otf"
    result_path = tmp_path / "outside.json"
    proc = run_cli(
        "compile-otf",
        "--ufo", str(ufo_dir),
        "--project-root", str(project_root),
        "--out", str(out_path),
        "--result-json", str(result_path),
    )
    assert proc.returncode == 2
    result = read_result(result_path)
    assert result["ok"] is False
    assert result["error"]["code"] == "PATH_CONTAINMENT"
    assert not out_path.exists()


def test_symlink_escape_in_ufo_is_rejected(tmp_path: Path) -> None:
    ufo_dir = tmp_path / "Symlink.scctlm"
    make_minimal_ufo(ufo_dir)
    outside = tmp_path / "outside.glif"
    shutil.copyfile(ufo_dir / "glyphs" / "a.glif", outside)
    victim = ufo_dir / "glyphs" / "a.glif"
    victim.unlink()
    used_junction = False
    try:
        victim.symlink_to(outside)
    except (OSError, NotImplementedError):
        # Windows without SeCreateSymbolicLinkPrivilege still allows junctions.
        if sys.platform != "win32":
            pytest.skip("symlink creation unavailable on this platform")
        glyphs_dir = ufo_dir / "glyphs"
        outside_glyphs = tmp_path / "outside-glyphs"
        shutil.move(str(glyphs_dir), str(outside_glyphs))
        proc = subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(glyphs_dir), str(outside_glyphs)],
            capture_output=True,
            text=True,
        )
        if proc.returncode != 0:
            pytest.skip(f"neither symlink nor junction could be created: {proc.stderr}")
        used_junction = True

    report = preflight.preflight_ufo(ufo_dir)
    assert not report.ok
    assert report.has_path_violation is True
    assert any(
        "Symlink escapes project root" in err
        or "Path escapes project root" in err
        or "Path containment" in err
        for err in report.errors
    ), report.errors
    assert used_junction or (ufo_dir / "glyphs" / "a.glif").is_symlink()


def test_invalid_groups_prefix_duplicate_unicode_and_invalid_anchor_rejected(tmp_path: Path) -> None:
    ufo_dir = tmp_path / "Invalid.scctlm"
    font = make_minimal_ufo(ufo_dir)
    dup = font.newGlyph("a.alt")
    dup.width = 500
    dup.unicodes = [0x0061]  # duplicate of "a"
    bad_anchor = font.newGlyph("badanchor")
    bad_anchor.width = 500
    bad_anchor.appendAnchor({"name": "bad anchor", "x": 10, "y": 20})
    font.save(ufo_dir, overwrite=True)
    (ufo_dir / "groups.plist").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" '
        '"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
        '<plist version="1.0"><dict><key>BadGroupName</key><array><string>a</string></array></dict></plist>\n',
        encoding="utf-8",
    )
    report = preflight.preflight_ufo(ufo_dir)
    assert not report.ok
    assert any("Duplicate unicode U+0061" in err for err in report.errors)
    assert any("invalid anchor name" in err for err in report.errors)
    assert any("invalid group name" in err for err in report.errors)


def test_open_contour_rejected(tmp_path: Path) -> None:
    ufo_dir = tmp_path / "OpenContour.scctlm"
    make_minimal_ufo(ufo_dir)
    glif_path = ufo_dir / "glyphs" / "a.glif"
    text = glif_path.read_text(encoding="utf-8")
    assert "<contour>" in text
    glif_path.write_text(text.replace("<contour>", '<contour open="yes">', 1), encoding="utf-8")
    report = preflight.preflight_ufo(ufo_dir)
    assert not report.ok
    assert any("open contour" in err.lower() for err in report.errors)


def test_xxe_and_entity_declarations_rejected_by_defusedxml(tmp_path: Path) -> None:
    ufo_dir = tmp_path / "Xxe.scctlm"
    make_minimal_ufo(ufo_dir)
    glif_path = ufo_dir / "glyphs" / "a.glif"
    original = glif_path.read_text(encoding="utf-8")
    hostile = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<!DOCTYPE glyph [<!ENTITY xxe SYSTEM "file:///C:/Windows/win.ini">]>\n'
        + original.split("\n", 1)[1]
    )
    glif_path.write_text(hostile, encoding="utf-8")
    report = preflight.preflight_ufo(ufo_dir)
    assert not report.ok
    assert any("Unsafe XML" in err or "unsafe XML" in err for err in report.errors)
    assert all("for 16-bit app support" not in err for err in report.errors)


def test_invalid_arguments_written_to_result_json(tmp_path: Path) -> None:
    result_path = tmp_path / "invalid.json"
    proc = run_cli("compile-otf", "--ufo", "missing", "--result-json", str(result_path))
    assert proc.returncode == 2
    result = read_result(result_path)
    assert result["ok"] is False
    assert result["error"]["code"] == "INVALID_ARGUMENTS"

    result_path2 = tmp_path / "bad-version.json"
    ufo_dir = tmp_path / "V.scctlm"
    make_minimal_ufo(ufo_dir)
    proc2 = run_cli(
        "compile-otf",
        "--ufo", str(ufo_dir),
        "--out", str(tmp_path / "v.otf"),
        "--version", "not-a-version",
        "--result-json", str(result_path2),
    )
    assert proc2.returncode == 2
    result2 = read_result(result_path2)
    assert result2["ok"] is False
    assert result2["error"]["code"] == "INVALID_ARGUMENTS"
    assert not (tmp_path / "v.otf").exists()


def test_classify_write_error_maps_windows_lock_codes() -> None:
    permission = PermissionError(13, "locked")
    permission.winerror = 32  # type: ignore[attr-defined]
    code, details = cli._classify_write_error(permission)
    assert code == "OUTPUT_LOCKED"
    assert details.get("winerror") == 32

    busy = OSError(16, "busy")
    busy.winerror = 32  # type: ignore[attr-defined]
    code2, details2 = cli._classify_write_error(busy)
    assert code2 == "OUTPUT_LOCKED"
    assert details2.get("winerror") == 32

    generic = ValueError("bad")
    code3, _ = cli._classify_write_error(generic)
    assert code3 == "IO_ERROR"
