"""Pytest suite for the Phase 5 family & variable font compiler sidecar."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
import ufoLib2
from fontTools.ttLib import TTFont
from ufoLib2.objects import Component

COMPILER_DIR = Path(__file__).resolve().parents[1]
if str(COMPILER_DIR) not in sys.path:
    sys.path.insert(0, str(COMPILER_DIR))

import var_compile  # noqa: E402
import vietnamese_features  # noqa: E402

CLI_SCRIPT = COMPILER_DIR / "cli.py"


def run_cli(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(CLI_SCRIPT), *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=180,
    )


def read_result(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def feature_tags(ttf: TTFont) -> dict[str, list[str]]:
    result: dict[str, list[str]] = {"GPOS": [], "GSUB": []}
    for tag in ("GPOS", "GSUB"):
        if tag not in ttf:
            continue
        records = getattr(getattr(ttf[tag].table, "FeatureList", None), "FeatureRecord", []) or []
        for record in records:
            if record.FeatureTag not in result[tag]:
                result[tag].append(record.FeatureTag)
    return result


def add_rect_contour(glyph: Any, x_max: int, height: int, x_min: int = 40) -> None:
    pen = glyph.getPen()
    pen.moveTo((x_min, 0))
    pen.lineTo((x_min, height))
    pen.lineTo((x_max, height))
    pen.lineTo((x_max, 0))
    pen.closePath()


def add_cubic_oval(glyph: Any, cx: int, height: int = 500) -> None:
    """Closed 4-anchor cubic contour (same point topology in every master)."""
    half = height // 2
    pts: list[tuple[tuple[int, int], str | None, bool]] = [
        ((cx, 0), "curve", True),
        ((cx + 90, 0), None, False),
        ((cx + 180, 90), None, False),
        ((cx + 180, half), "curve", True),
        ((cx + 180, half + 90), None, False),
        ((cx + 90, height), None, False),
        ((cx, height), "curve", True),
        ((cx - 90, height), None, False),
        ((cx - 180, half + 90), None, False),
        ((cx - 180, half), "curve", True),
        ((cx - 180, 90), None, False),
        ((cx - 90, 0), None, False),
    ]
    pen = glyph.getPointPen()
    pen.beginPath()
    for coord, segment_type, smooth in pts:
        pen.addPoint(coord, segmentType=segment_type, smooth=smooth)
    pen.endPath()


def make_master(ufo_dir: Path, *, style: str, x_max: int, width: int, accent_height: int) -> None:
    font = ufoLib2.Font()
    font.info.familyName = "Test Family"
    font.info.styleName = style
    font.info.unitsPerEm = 1000
    font.info.ascender = 800
    font.info.descender = -200
    font.info.versionMajor = 1
    font.info.versionMinor = 0

    notdef = font.newGlyph(".notdef")
    notdef.width = 500
    add_rect_contour(notdef, 460, 700)

    for name, cp in (("A", 0x0041), ("V", 0x0056), ("a", 0x0061), ("o", 0x006F)):
        glyph = font.newGlyph(name)
        glyph.width = width
        glyph.unicodes = [cp]
        if name == "o":
            add_cubic_oval(glyph, x_max // 2)
        else:
            add_rect_contour(glyph, x_max, 500)
        glyph.appendAnchor({"name": "top", "x": x_max // 2, "y": 520})
        if name == "o":
            glyph.appendAnchor({"name": "bottom", "x": x_max // 2, "y": 0})

    # Stacked uppercase Vietnamese accent rising above the ascender.
    stacked = font.newGlyph("uni1EAE")
    stacked.width = width
    stacked.unicodes = [0x1EAE]
    add_rect_contour(stacked, x_max, accent_height)
    stacked.appendAnchor({"name": "top", "x": x_max // 2, "y": accent_height + 10})

    # Combining marks with anchors (mark/mkmk) and custom stacked ccmp compounds.
    marks = (
        ("gravecomb", 0x0300, [("_top", 0, 750)]),
        ("acutecomb", 0x0301, [("_top", 0, 750)]),
        ("circumflexcomb", 0x0302, [("_top", 0, 700), ("top", 0, 800)]),
        ("dotbelowcomb", 0x0323, [("_bottom", 0, -120)]),
    )
    for mark_name, cp, anchors in marks:
        mark = font.newGlyph(mark_name)
        mark.width = 0
        mark.unicodes = [cp]
        add_rect_contour(mark, 80, 790, x_min=0)
        for anchor_name, ax, ay in anchors:
            mark.appendAnchor({"name": anchor_name, "x": ax, "y": ay})

    compound = font.newGlyph("circumflexcomb_acutecomb")
    compound.width = 0
    compound.components.append(Component(baseGlyph="circumflexcomb"))
    compound.components.append(Component(baseGlyph="acutecomb", transformation=(1, 0, 0, 1, 0, -80)))
    compound.appendAnchor({"name": "_top", "x": 0, "y": 800})
    compound.appendAnchor({"name": "top", "x": 0, "y": 820})

    # Component glyph with per-component deltas stored in glyph <lib>.
    composed = font.newGlyph("Aacute")
    composed.width = width
    composed.unicodes = [0x00C1]
    composed.components.append(Component(baseGlyph="A"))
    composed.components.append(
        Component(baseGlyph="acutecomb", transformation=(1, 0, 0, 1, x_max // 2, 500))
    )
    composed.lib["com.scctlm.componentDeltas"] = {
        "acutecomb": {"x": 0 if style == "Light" else 20, "y": 10}
    }

    font.groups["public.kern1.A"] = ["A", "uni1EAE"]
    font.groups["public.kern2.V"] = ["V"]
    font.kerning[("public.kern1.A", "public.kern2.V")] = -40 if style == "Light" else -120
    font.kerning[("A", "a")] = -20 if style == "Light" else -60
    font.save(ufo_dir, overwrite=True)


def designspace_xml(
    sources: list[tuple[str, str, int]] | None = None,
    *,
    format_version: str = "5.0",
) -> str:
    source_specs = sources or [
        ("masters/Light.ufo", "Light", 300),
        ("masters/Bold.ufo", "Bold", 700),
    ]
    source_lines = []
    for filename, name, weight in source_specs:
        source_lines.append(
            f'    <source filename="{filename}" name="{name}" familyname="Test Family" stylename="{name}">\n'
            f'      <location><dimension name="Weight" xvalue="{weight}"/></location>\n'
            f'    </source>'
        )
    instances = [("Light", 300), ("Regular", 400), ("Bold", 700)]
    instance_lines = []
    for name, weight in instances:
        instance_lines.append(
            f'    <instance name="{name}" familyname="Test Family" stylename="{name}">\n'
            f'      <location><dimension name="Weight" xvalue="{weight}"/></location>\n'
            f'    </instance>'
        )
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        f'<designspace format="{format_version}">\n'
        '  <axes>\n'
        '    <axis tag="wght" name="Weight" minimum="100" default="400" maximum="900"/>\n'
        '  </axes>\n'
        '  <sources>\n'
        + "\n".join(source_lines)
        + "\n  </sources>\n"
        '  <instances>\n'
        + "\n".join(instance_lines)
        + "\n  </instances>\n"
        "</designspace>\n"
    )


def make_project(tmp_path: Path, *, include_regular_master: bool = False) -> tuple[Path, Path]:
    project = tmp_path / "Project"
    masters = project / "masters"
    masters.mkdir(parents=True)
    make_master(masters / "Light.ufo", style="Light", x_max=300, width=500, accent_height=1050)
    make_master(masters / "Bold.ufo", style="Bold", x_max=500, width=700, accent_height=1150)
    if include_regular_master:
        make_master(masters / "Regular.ufo", style="Regular", x_max=350, width=550, accent_height=1075)
    ds = project / "Test.designspace"
    sources = [
        ("masters/Light.ufo", "Light", 300),
        ("masters/Bold.ufo", "Bold", 700),
    ]
    if include_regular_master:
        sources.insert(1, ("masters/Regular.ufo", "Regular", 400))
    ds.write_text(designspace_xml(sources), encoding="utf-8")
    return project, ds


def test_two_master_light_bold_synthesizes_regular_default(tmp_path: Path) -> None:
    project, ds = make_project(tmp_path)
    out_ttf = tmp_path / "TestVariable.ttf"
    result_path = tmp_path / "variable.json"
    proc = run_cli(
        "compile-variable",
        "--designspace", str(ds),
        "--out", str(out_ttf),
        "--result-json", str(result_path),
    )
    assert proc.returncode == 0, proc.stderr
    result = read_result(result_path)
    assert result["ok"] is True
    assert result["synthesizedDefault"] is True
    assert result["defaultMaster"]["styleName"] == "Regular"
    assert result["defaultMaster"]["location"] == {"Weight": 400.0}
    assert out_ttf.is_file()

    vf = TTFont(out_ttf)
    assert "fvar" in vf
    assert "STAT" in vf
    assert "gvar" in vf
    assert "HVAR" in vf
    assert "CFF2" not in vf
    axes = [(axis.axisTag, axis.minValue, axis.defaultValue, axis.maxValue) for axis in vf["fvar"].axes]
    # The slider stops at the lightest and heaviest master.
    assert axes == [("wght", 300.0, 400.0, 700.0)]
    instances = {
        vf["name"].getDebugName(inst.subfamilyNameID): dict(inst.coordinates)
        for inst in vf["fvar"].instances
    }
    assert instances == {
        "Light": {"wght": 300.0},
        "Regular": {"wght": 400.0},
        "Bold": {"wght": 700.0},
    }
    # Default master at wght=400 is 1/4 of the way from Light (300) to Bold (700).
    assert vf["hmtx"]["A"][0] == 550
    # Vietnamese-safe win metrics cover the tallest master (Bold stacked accent 1150 + padding 20).
    assert vf["OS/2"].usWinAscent >= 1170
    assert result["usWinAscent"] >= 1170
    assert result["hasGvar"] is True
    assert result["hasSTAT"] is True
    assert result["hasHVAR"] is True


def test_compile_family_emits_static_cff_v1_otf_instances(tmp_path: Path) -> None:
    project, ds = make_project(tmp_path)
    out_dir = tmp_path / "export"
    result_path = tmp_path / "family.json"
    proc = run_cli(
        "compile-family",
        "--designspace", str(ds),
        "--out-dir", str(out_dir),
        "--result-json", str(result_path),
    )
    assert proc.returncode == 0, proc.stderr
    result = read_result(result_path)
    assert result["ok"] is True
    assert result["synthesizedDefault"] is True
    assert result["instanceCount"] == 3
    outputs = result["outputs"]
    by_style = {entry["styleName"]: entry for entry in outputs}
    assert set(by_style) == {"Light", "Regular", "Bold"}

    expected_widths = {"Light": 500, "Regular": 550, "Bold": 700}
    for style, entry in by_style.items():
        out_path = Path(entry["outputPath"])
        assert out_path.is_file()
        ttf = TTFont(out_path)
        assert "CFF " in ttf  # Static CFF v1, not CFF2
        assert "CFF2" not in ttf
        assert "glyf" not in ttf
        assert "fvar" not in ttf
        assert ttf["hmtx"]["A"][0] == expected_widths[style]
        assert ttf["OS/2"].usWinAscent >= 1070
        tags = feature_tags(ttf)
        assert "ccmp" in tags["GSUB"]
        assert {"kern", "mark", "mkmk"}.issubset(set(tags["GPOS"]))
        assert "STAT" not in ttf  # static OTF instances do not carry variable tables
        assert "gvar" not in ttf


def test_compile_variable_emits_valid_ttf_and_optional_cff2(tmp_path: Path) -> None:
    project, ds = make_project(tmp_path)
    out_ttf = tmp_path / "TestVariable.ttf"
    out_otf = tmp_path / "TestVariableCFF2.otf"
    result_path = tmp_path / "variable-cff2.json"
    proc = run_cli(
        "compile-variable",
        "--designspace", str(ds),
        "--out", str(out_ttf),
        "--cff2-out", str(out_otf),
        "--result-json", str(result_path),
    )
    assert proc.returncode == 0, proc.stderr
    result = read_result(result_path)
    assert result["ok"] is True
    assert result["synthesizedDefault"] is True
    assert Path(result["outputPath"]) == out_ttf
    assert Path(result["cff2OutputPath"]) == out_otf
    assert out_ttf.is_file() and out_otf.is_file()

    ttf = TTFont(out_ttf)
    assert {"fvar", "STAT", "gvar", "HVAR"}.issubset(set(ttf.keys()))
    assert "CFF2" not in ttf
    assert "glyf" in ttf
    assert result["hasGvar"] is True and result["hasCFF2"] is False
    assert result["features"]["gpos"] and {"kern", "mark", "mkmk"}.issubset(
        set(result["features"]["gpos"])
    )
    assert "ccmp" in result["features"]["gsub"]

    cff2 = TTFont(out_otf)
    assert {"fvar", "STAT", "CFF2", "HVAR"}.issubset(set(cff2.keys()))
    assert "gvar" not in cff2
    assert "glyf" not in cff2
    axes = [(axis.axisTag, axis.minValue, axis.defaultValue, axis.maxValue) for axis in cff2["fvar"].axes]
    # The slider stops at the lightest and heaviest master.
    assert axes == [("wght", 300.0, 400.0, 700.0)]
    assert cff2["OS/2"].usWinAscent >= 1170
    assert result["cff2"]["hasCFF2"] is True
    assert result["cff2"]["hasGvar"] is False


def test_existing_default_master_is_used_without_synthesis(tmp_path: Path) -> None:
    project, ds = make_project(tmp_path, include_regular_master=True)
    out_ttf = tmp_path / "TestVariable3.ttf"
    result_path = tmp_path / "variable3.json"
    proc = run_cli(
        "compile-variable",
        "--designspace", str(ds),
        "--out", str(out_ttf),
        "--result-json", str(result_path),
    )
    assert proc.returncode == 0, proc.stderr
    result = read_result(result_path)
    assert result["ok"] is True
    assert result["synthesizedDefault"] is False
    assert result["defaultMaster"] is None
    vf = TTFont(out_ttf)
    assert vf["hmtx"]["A"][0] == 550
    assert vf["OS/2"].usWinAscent >= 1170


@pytest.mark.parametrize(
    "bad_filename",
    [
        "../escape.ufo",
        "masters/../../escape.ufo",
        "C:\\Windows\\escape.ufo",
        "\\\\server\\share\\escape.ufo",
        "/absolute/escape.ufo",
    ],
)
def test_designspace_source_path_traversal_rejected(tmp_path: Path, bad_filename: str) -> None:
    project, ds = make_project(tmp_path)
    ds.write_text(
        designspace_xml([(bad_filename, "Light", 300), ("masters/Bold.ufo", "Bold", 700)]),
        encoding="utf-8",
    )
    out_ttf = tmp_path / "Bad.ttf"
    result_path = tmp_path / "bad.json"
    proc = run_cli(
        "compile-variable",
        "--designspace", str(ds),
        "--out", str(out_ttf),
        "--result-json", str(result_path),
    )
    assert proc.returncode == 2, proc.stderr
    result = read_result(result_path)
    assert result["ok"] is False
    assert result["error"]["code"] == "PATH_CONTAINMENT"
    assert not out_ttf.exists()


def test_designspace_instance_path_traversal_rejected(tmp_path: Path) -> None:
    project, ds = make_project(tmp_path)
    xml = designspace_xml().replace(
        '<instance name="Light" familyname="Test Family" stylename="Light">',
        '<instance name="Light" familyname="Test Family" stylename="Light" filename="../escape.ufo">',
    )
    ds.write_text(xml, encoding="utf-8")
    out_dir = tmp_path / "family"
    result_path = tmp_path / "bad-instance.json"
    proc = run_cli(
        "compile-family",
        "--designspace", str(ds),
        "--out-dir", str(out_dir),
        "--result-json", str(result_path),
    )
    assert proc.returncode == 2, proc.stderr
    result = read_result(result_path)
    assert result["ok"] is False
    assert result["error"]["code"] == "PATH_CONTAINMENT"
    assert not out_dir.exists() or not any(out_dir.glob("*.otf"))


def test_designspace_xxe_and_dtd_rejected(tmp_path: Path) -> None:
    project, ds = make_project(tmp_path)
    xml = designspace_xml()
    hostile = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<!DOCTYPE designspace [<!ENTITY xxe SYSTEM "file:///C:/Windows/win.ini">]>\n'
        + xml.split("\n", 1)[1]
    )
    ds.write_text(hostile, encoding="utf-8")
    with pytest.raises(var_compile.VarCompileError) as exc_info:
        var_compile.read_designspace(ds, project)
    assert exc_info.value.code in ("PREFLIGHT_FAILED", "PATH_CONTAINMENT")
    assert "XML" in str(exc_info.value) or "DTD" in str(exc_info.value) or "entity" in str(exc_info.value).lower()

    out_ttf = tmp_path / "Xxe.ttf"
    result_path = tmp_path / "xxe.json"
    proc = run_cli(
        "compile-variable",
        "--designspace", str(ds),
        "--out", str(out_ttf),
        "--result-json", str(result_path),
    )
    assert proc.returncode == 2
    result = read_result(result_path)
    assert result["ok"] is False
    assert not out_ttf.exists()


def test_designspace_symlink_escape_rejected(tmp_path: Path) -> None:
    project, ds = make_project(tmp_path)
    outside = tmp_path / "Outside.ufo"
    make_master(outside, style="Evil", x_max=300, width=500, accent_height=1050)
    link = project / "masters" / "Linked.ufo"
    try:
        link.symlink_to(outside, target_is_directory=True)
    except (OSError, NotImplementedError):
        if sys.platform != "win32":
            pytest.skip("directory symlinks unavailable")
        proc = subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(link), str(outside)],
            capture_output=True,
            text=True,
        )
        if proc.returncode != 0:
            pytest.skip(f"neither symlink nor junction could be created: {proc.stderr}")
    ds.write_text(
        designspace_xml([("masters/Linked.ufo", "Light", 300), ("masters/Bold.ufo", "Bold", 700)]),
        encoding="utf-8",
    )
    with pytest.raises(var_compile.VarCompileError) as exc_info:
        var_compile.read_designspace(ds, project)
    assert exc_info.value.code == "PATH_CONTAINMENT"
    assert "Symlink escapes project root" in str(exc_info.value) or "path" in str(exc_info.value).lower()


def test_axes_are_limited_to_the_range_of_the_masters() -> None:
    def source(value: float) -> var_compile.DesignSource:
        return var_compile.DesignSource(
            name=str(value), family_name="F", style_name=str(value),
            location={"Weight": value}, filename="x.ufo", path=Path("x.ufo"),
        )

    data = var_compile.DesignSpaceData(
        path=Path("f.designspace"),
        project_root=Path("."),
        axes=[var_compile.DesignAxis("wght", "Weight", 100, 400, 900)],
        sources=[source(300), source(700)],
        instances=[
            var_compile.DesignInstance("Light", "F", "Light", {"Weight": 300}),
            var_compile.DesignInstance("Black", "F", "Black", {"Weight": 900}),
        ],
    )
    warnings: list[str] = []
    var_compile.limit_axes_to_masters(data, warnings)

    assert (data.axes[0].minimum, data.axes[0].default, data.axes[0].maximum) == (300, 400, 700)
    assert [instance.name for instance in data.instances] == ["Light"]
    assert len(warnings) == 2
