#!/usr/bin/env python3
"""Generate the reproducible SCCTLM TayViet Demo Vietnamese handwritten font fixture.

Outputs:
  fixtures/SCCTLM_TayViet_Demo.scctlm/            Root Regular UFO v3 (wght 400)
    masters/Light.ufo                             Master wght 300
    masters/Bold.ufo                              Master wght 700
    font.designspace                              DesignSpace v5 (wght 300..700, default 400)
  fixtures/demo-export/
    SCCTLM_TayViet_Demo-Regular.otf               Static OTF (root Regular)
    SCCTLM_TayViet_Demo-{Light,Regular,Bold}.otf  Static family
    SCCTLM_TayViet_Demo-VF.ttf                    Variable TTF (gvar, synthesized Regular 400)

Run with the compiler venv:
  compiler/.venv/Scripts/python.exe scripts/build-demo-font.py
  compiler/.venv/bin/python scripts/build-demo-font.py

The generator uses a deterministic Elliptical Calligraphic Nib Expander over cubic
Bézier skeleton strokes so every glyph is smooth, naturally calligraphic, slanted ~7°,
and 100% point-compatible across Light (300), Regular (400), and Bold (700) masters.
The 134 Vietnamese precomposed glyphs are read from src/data/unicode-presets.ts so
glyph names and recipes stay aligned with the panel.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

try:
    import ufoLib2
    from fontTools.designspaceLib import (
        AxisDescriptor,
        DesignSpaceDocument,
        InstanceDescriptor,
        SourceDescriptor,
    )
except ModuleNotFoundError as exc:  # pragma: no cover - setup hint
    sys.stderr.write(
        "Missing ufoLib2/fontTools. Run with the compiler virtualenv, e.g.\n"
        "  compiler/.venv/Scripts/python.exe scripts/build-demo-font.py\n"
    )
    raise SystemExit(2) from exc

FAMILY = "SCCTLM TayViet Demo"
FILE_PREFIX = "SCCTLM_TayViet_Demo"
UPM = 1000
ASCENDER = 820
DESCENDER = -230
X_HEIGHT = 490
CAP_HEIGHT = 710
ASC_LOWER = 760
DESC_LOWER = -210
SLANT_DEG = 7.0
SLANT_TAN = math.tan(math.radians(SLANT_DEG))
SLANT_PIVOT_Y = X_HEIGHT * 0.5  # 245.0
NIB_ANGLE_DEG = 28.0
NIB_COS = math.cos(math.radians(NIB_ANGLE_DEG))
NIB_SIN = math.sin(math.radians(NIB_ANGLE_DEG))
KAPPA = 0.5522847498307936

ROOT_UFO = ROOT / "fixtures" / f"{FILE_PREFIX}.scctlm"
EXPORT_DIR = ROOT / "fixtures" / "demo-export"

# ---------------------------------------------------------------------------
# Unicode preset reader (single source of truth for Vietnamese names/recipes)
# ---------------------------------------------------------------------------

PUNCTUATION_CHARS = '.,!?;:-–—()[]{}"\'/@#&+%*=_'


@dataclass(frozen=True)
class VietPreset:
    glyph_name: str
    char: str
    codepoint: int
    base: str
    marks: tuple[str, ...]


def parse_ts_presets() -> tuple[list[VietPreset], dict[str, tuple[str, int]]]:
    ts_path = ROOT / "src" / "data" / "unicode-presets.ts"
    text = ts_path.read_text(encoding="utf-8")

    viet_section = text.split("export const VIETNAMESE_PRESETS")[1].split(
        "export const CUSTOM_UNICODE_PRESETS"
    )[0]
    viet_pattern = re.compile(
        r"\{\s*glyphName:\s*'([^']+)',\s*char:\s*'([^']+)',\s*codepoints:\s*\[([^\]]+)\],\s*"
        r"category:\s*'vietnamese',\s*recipe:\s*\{\s*base:\s*'([^']+)',\s*marks:\s*\[([^\]]*)\]\s*\}\s*\}"
    )
    viet: list[VietPreset] = []
    for name, char, cps, base, marks_raw in viet_pattern.findall(viet_section):
        cp = int(cps.split(",")[0].strip(), 16)
        marks = tuple(re.findall(r"'([^']+)'", marks_raw))
        viet.append(VietPreset(name, char, cp, base, marks))
    if len(viet) != 134:
        raise RuntimeError(f"Expected 134 Vietnamese presets in TS, parsed {len(viet)}")

    ascii_section = text.split("export const DIGITS_PUNCTUATION_PRESETS")[1].split(
        "export const COMBINING_MARK_SPECS"
    )[0]
    ascii_pattern = re.compile(
        r"\{\s*glyphName:\s*'([^']+)',\s*char:\s*'([^']+)',\s*codepoints:\s*\[([^\]]+)\]"
    )
    ascii_entries: dict[str, tuple[str, int]] = {}
    for name, char, cps in ascii_pattern.findall(ascii_section):
        cp = int(cps.split(",")[0].strip(), 16)
        ascii_entries[name] = (char, cp)
    return viet, ascii_entries


# ---------------------------------------------------------------------------
# Parametric Elliptical Calligraphic Nib Expander (100% Variable-Compatible)
# ---------------------------------------------------------------------------

Point = tuple[float, float]
Cubic = tuple[Point, Point, Point, Point]
Segment = tuple  # ('L', end) or ('C', c1, c2, end)


@dataclass
class Contour:
    start: Point
    segs: list[Segment]


def _pt(value: float) -> float:
    return round(float(value), 2)


def _clean_pt(p: Point) -> Point:
    return (_pt(p[0]), _pt(p[1]))


def _clean(contour: Contour) -> Contour:
    out: list[Segment] = []
    for seg in contour.segs:
        if seg[0] == "L":
            out.append(("L", _clean_pt(seg[1])))
        else:
            out.append(("C", _clean_pt(seg[1]), _clean_pt(seg[2]), _clean_pt(seg[3])))
    return Contour(_clean_pt(contour.start), out)


def _shear_pt(p: Point, pivot_y: float = SLANT_PIVOT_Y) -> Point:
    return (p[0] + (p[1] - pivot_y) * SLANT_TAN, p[1])


def _shear_contour(contour: Contour, pivot_y: float = SLANT_PIVOT_Y) -> Contour:
    out: list[Segment] = []
    for seg in contour.segs:
        if seg[0] == "L":
            out.append(("L", _shear_pt(seg[1], pivot_y)))
        else:
            out.append(
                (
                    "C",
                    _shear_pt(seg[1], pivot_y),
                    _shear_pt(seg[2], pivot_y),
                    _shear_pt(seg[3], pivot_y),
                )
            )
    return Contour(_shear_pt(contour.start, pivot_y), out)


def _eval_cubic(p0: Point, c1: Point, c2: Point, p3: Point, t: float) -> Point:
    mt = 1.0 - t
    x = mt**3 * p0[0] + 3 * mt**2 * t * c1[0] + 3 * mt * t**2 * c2[0] + t**3 * p3[0]
    y = mt**3 * p0[1] + 3 * mt**2 * t * c1[1] + 3 * mt * t**2 * c2[1] + t**3 * p3[1]
    return (x, y)


def _eval_cubic_deriv(p0: Point, c1: Point, c2: Point, p3: Point, t: float) -> Point:
    mt = 1.0 - t
    dx = (
        3 * mt**2 * (c1[0] - p0[0])
        + 6 * mt * t * (c2[0] - c1[0])
        + 3 * t**2 * (p3[0] - c2[0])
    )
    dy = (
        3 * mt**2 * (c1[1] - p0[1])
        + 6 * mt * t * (c2[1] - c1[1])
        + 3 * t**2 * (p3[1] - c2[1])
    )
    return (dx, dy)


def _normalize(dx: float, dy: float) -> Point:
    length = math.hypot(dx, dy)
    if length <= 1e-8:
        return (1.0, 0.0)
    return (dx / length, dy / length)


def _nib_support(dir_x: float, dir_y: float, rx: float, ry: float) -> Point:
    """Exact support point of an ellipse tilted by NIB_ANGLE_DEG in direction (dir_x, dir_y)."""
    # Rotate direction into nib local frame (-NIB_ANGLE_DEG)
    lx = dir_x * NIB_COS + dir_y * NIB_SIN
    ly = -dir_x * NIB_SIN + dir_y * NIB_COS
    denom = math.hypot(rx * lx, ry * ly)
    if denom <= 1e-8:
        sx_l, sy_l = rx, 0.0
    else:
        sx_l = (rx * rx * lx) / denom
        sy_l = (ry * ry * ly) / denom
    # Rotate back to glyph frame (+NIB_ANGLE_DEG)
    sx = sx_l * NIB_COS - sy_l * NIB_SIN
    sy = sx_l * NIB_SIN + sy_l * NIB_COS
    return (sx, sy)


def _sample_stations(
    cubics: list[Cubic], steps_per_seg: int, closed: bool = False
) -> tuple[list[Point], list[Point]]:
    """Sample fixed-count positions and unit tangents along a cubic Bézier chain."""
    pts: list[Point] = []
    tans: list[Point] = []
    n_segs = len(cubics)
    for seg_idx, (p0, c1, c2, p3) in enumerate(cubics):
        start_step = 0 if seg_idx == 0 else 1
        end_step = steps_per_seg - 1 if (closed and seg_idx == n_segs - 1) else steps_per_seg
        for step in range(start_step, end_step + 1):
            t = step / float(steps_per_seg)
            pos = _eval_cubic(p0, c1, c2, p3, t)
            dx, dy = _eval_cubic_deriv(p0, c1, c2, p3, t)
            if math.hypot(dx, dy) <= 1e-5:
                # Fallback to nearby finite difference if derivative vanishes at an endpoint
                t_alt = min(1.0, t + 0.02) if t < 0.5 else max(0.0, t - 0.02)
                p_alt = _eval_cubic(p0, c1, c2, p3, t_alt)
                dx = (p_alt[0] - pos[0]) * (1.0 if t < 0.5 else -1.0)
                dy = (p_alt[1] - pos[1]) * (1.0 if t < 0.5 else -1.0)
            pts.append(pos)
            tans.append(_normalize(dx, dy))
    return pts, tans


def _catmull_rom_chain(pts: list[Point], closed: bool = False) -> list[Segment]:
    """Convert ordered station points into smooth cubic Bézier segments."""
    n = len(pts)
    if n < 2:
        return []
    segs: list[Segment] = []
    count = n if closed else n - 1
    for i in range(count):
        p1 = pts[i]
        p2 = pts[(i + 1) % n]
        if closed:
            p0 = pts[(i - 1) % n]
            p3 = pts[(i + 2) % n]
        else:
            p0 = pts[i - 1] if i > 0 else (2 * p1[0] - p2[0], 2 * p1[1] - p2[1])
            p3 = pts[i + 2] if i + 2 < n else (2 * p2[0] - p1[0], 2 * p2[1] - p1[1])

        chord = math.hypot(p2[0] - p1[0], p2[1] - p1[1])
        h1x, h1y = (p2[0] - p0[0]) / 6.0, (p2[1] - p0[1]) / 6.0
        h2x, h2y = (p3[0] - p1[0]) / 6.0, (p3[1] - p1[1]) / 6.0
        max_h = chord * 0.44
        l1 = math.hypot(h1x, h1y)
        if l1 > max_h and l1 > 1e-6:
            scale = max_h / l1
            h1x *= scale
            h1y *= scale
        l2 = math.hypot(h2x, h2y)
        if l2 > max_h and l2 > 1e-6:
            scale = max_h / l2
            h2x *= scale
            h2y *= scale

        c1 = (p1[0] + h1x, p1[1] + h1y)
        c2 = (p2[0] - h2x, p2[1] - h2y)
        segs.append(("C", c1, c2, p2))
    return segs


def line_seg(p0: Point, p1: Point, bend: float = 0.0) -> Cubic:
    """Create a subtle organically curved cubic Bézier between p0 and p1."""
    dx = p1[0] - p0[0]
    dy = p1[1] - p0[1]
    length = math.hypot(dx, dy) or 1.0
    nx, ny = -dy / length, dx / length
    c1 = (p0[0] + dx * 0.33 + nx * bend, p0[1] + dy * 0.33 + ny * bend)
    c2 = (p0[0] + dx * 0.67 + nx * bend, p0[1] + dy * 0.67 + ny * bend)
    return (p0, c1, c2, p1)


def arc_cubics(
    cx: float, cy: float, rx: float, ry: float, start_deg: float, end_deg: float, segs: int = 2
) -> list[Cubic]:
    """Generate smooth cubic Bézier segments along an elliptical arc."""
    a0 = math.radians(start_deg)
    a1 = math.radians(end_deg)
    da = (a1 - a0) / segs
    k = (4.0 / 3.0) * math.tan(da / 4.0)
    out: list[Cubic] = []
    for i in range(segs):
        t0 = a0 + da * i
        t1 = a0 + da * (i + 1)
        p0 = (cx + rx * math.cos(t0), cy + ry * math.sin(t0))
        p3 = (cx + rx * math.cos(t1), cy + ry * math.sin(t1))
        d0 = (-rx * math.sin(t0), ry * math.cos(t0))
        d1 = (-rx * math.sin(t1), ry * math.cos(t1))
        c1 = (p0[0] + k * d0[0], p0[1] + k * d0[1])
        c2 = (p3[0] - k * d1[0], p3[1] - k * d1[1])
        out.append((p0, c1, c2, p3))
    return out


def expand_stroke(
    cubics: list[Cubic],
    width: float,
    steps_per_seg: int = 4,
    taper: tuple[float, float] = (0.94, 0.94),
) -> Contour:
    """Expand an open cubic skeleton into a smooth CCW calligraphic brush contour."""
    pts, tans = _sample_stations(cubics, steps_per_seg, closed=False)
    m = len(pts)
    right_pts: list[Point] = []
    left_pts: list[Point] = []

    rx_base = width * 0.56
    ry_base = width * 0.36
    ts, te = taper

    offsets: list[Point] = []
    scales: list[float] = []
    for i in range(m):
        u = i / float(max(1, m - 1))
        # Smoothly blend entry/exit taper toward 1.0 in the middle of the stroke
        if u < 0.25:
            sc = ts + (1.0 - ts) * (u / 0.25)
        elif u > 0.75:
            sc = te + (1.0 - te) * ((1.0 - u) / 0.25)
        else:
            sc = 1.0
        scales.append(sc)
        tx, ty = tans[i]
        # Left normal is (-ty, tx)
        ox, oy = _nib_support(-ty, tx, rx_base * sc, ry_base * sc)
        offsets.append((ox, oy))
        left_pts.append((pts[i][0] + ox, pts[i][1] + oy))
        right_pts.append((pts[i][0] - ox, pts[i][1] - oy))

    # Trace CCW: right_pts forward -> end elliptical cap -> left_pts backward -> start elliptical cap
    segs: list[Segment] = []
    segs.extend(_catmull_rom_chain(right_pts, closed=False))

    # End cap at pts[-1]: from right_pts[-1] through tip to left_pts[-1]
    ex_f, ey_f = _nib_support(tans[-1][0], tans[-1][1], rx_base * scales[-1], ry_base * scales[-1])
    ox_e, oy_e = offsets[-1]
    p_end = pts[-1]
    r_end = right_pts[-1]
    l_end = left_pts[-1]
    tip_end = (p_end[0] + ex_f, p_end[1] + ey_f)
    segs.append(
        (
            "C",
            (r_end[0] + KAPPA * ex_f, r_end[1] + KAPPA * ey_f),
            (tip_end[0] - KAPPA * ox_e, tip_end[1] - KAPPA * oy_e),
            tip_end,
        )
    )
    segs.append(
        (
            "C",
            (tip_end[0] + KAPPA * ox_e, tip_end[1] + KAPPA * oy_e),
            (l_end[0] + KAPPA * ex_f, l_end[1] + KAPPA * ey_f),
            l_end,
        )
    )

    # Left side backward
    segs.extend(_catmull_rom_chain(list(reversed(left_pts)), closed=False))

    # Start cap at pts[0]: from left_pts[0] through back-tip to right_pts[0]
    sx_f, sy_f = _nib_support(-tans[0][0], -tans[0][1], rx_base * scales[0], ry_base * scales[0])
    ox_s, oy_s = offsets[0]
    p_start = pts[0]
    l_start = left_pts[0]
    r_start = right_pts[0]
    tip_start = (p_start[0] + sx_f, p_start[1] + sy_f)
    segs.append(
        (
            "C",
            (l_start[0] + KAPPA * sx_f, l_start[1] + KAPPA * sy_f),
            (tip_start[0] + KAPPA * ox_s, tip_start[1] + KAPPA * oy_s),
            tip_start,
        )
    )
    segs.append(
        (
            "C",
            (tip_start[0] - KAPPA * ox_s, tip_start[1] - KAPPA * oy_s),
            (r_start[0] + KAPPA * sx_f, r_start[1] + KAPPA * sy_f),
            r_start,
        )
    )

    return Contour(r_start, segs)


def expand_closed_loop(
    cubics: list[Cubic],
    width: float,
    steps_per_seg: int = 2,
) -> list[Contour]:
    """Expand a CCW closed cubic loop into [outer_CCW, inner_CW_hole]."""
    pts, tans = _sample_stations(cubics, steps_per_seg, closed=True)
    rx_base = width * 0.56
    ry_base = width * 0.36

    outer_pts: list[Point] = []
    inner_pts: list[Point] = []
    for p, (tx, ty) in zip(pts, tans):
        # For a CCW loop, left normal (-ty, tx) points INWARD; right normal (ty, -tx) points OUTWARD.
        ox, oy = _nib_support(ty, -tx, rx_base, ry_base)
        outer_pts.append((p[0] + ox, p[1] + oy))
        inner_pts.append((p[0] - ox, p[1] - oy))

    outer_segs = _catmull_rom_chain(outer_pts, closed=True)
    inner_rev = list(reversed(inner_pts))
    inner_segs = _catmull_rom_chain(inner_rev, closed=True)
    return [Contour(outer_pts[0], outer_segs), Contour(inner_rev[0], inner_segs)]


def organic_oval_loop(
    cx: float,
    cy: float,
    rx: float,
    ry: float,
    width: float,
    steps_per_seg: int = 2,
) -> list[Contour]:
    """Hand-drawn calligraphic oval ring (CCW outer + CW hole)."""
    cubics = arc_cubics(cx, cy, rx, ry, 0.0, 360.0, segs=4)
    return expand_closed_loop(cubics, width, steps_per_seg=steps_per_seg)


def brush_dot(cx: float, cy: float, radius: float) -> Contour:
    """True smooth 4-point circular calligraphic brush dot (CCW)."""
    rx = max(radius * 1.04, 1.0)
    ry = max(radius * 0.96, 1.0)
    start = (cx + rx, cy)
    segs: list[Segment] = [
        ("C", (cx + rx, cy + ry * KAPPA), (cx + rx * KAPPA, cy + ry), (cx, cy + ry)),
        ("C", (cx - rx * KAPPA, cy + ry), (cx - rx, cy + ry * KAPPA), (cx - rx, cy)),
        ("C", (cx - rx, cy - ry * KAPPA), (cx - rx * KAPPA, cy - ry), (cx, cy - ry)),
        ("C", (cx + rx * KAPPA, cy - ry), (cx + rx, cy - ry * KAPPA), start),
    ]
    return Contour(start, segs)


def rect_contour(x0: float, y0: float, x1: float, y1: float, hole: bool = False) -> Contour:
    """Simple axis-aligned rectangle (used only for .notdef)."""
    pts = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
    if hole:
        pts = list(reversed(pts))
    return Contour(pts[0], [("L", p) for p in pts[1:]] + [("L", pts[0])])


# ---------------------------------------------------------------------------
# Glyph outline builders (SCCTLM TayViet Demo — Handwritten Felt-Tip / Brush)
# ---------------------------------------------------------------------------


@dataclass
class GlyphSpec:
    name: str
    advance: int
    contours: list[Contour] = field(default_factory=list)
    anchors: dict[str, Point] = field(default_factory=dict)
    components: list[tuple[str, float, float]] = field(default_factory=list)
    unicodes: list[int] = field(default_factory=list)
    zero_width: bool = False


class Metrics:
    def __init__(self, weight: int) -> None:
        self.weight = weight
        # Light=300 -> 36, Regular=400 -> 56, Bold=700 -> 84
        if weight <= 300:
            self.w = 36.0
        elif weight >= 700:
            self.w = 84.0
        else:
            self.w = 56.0
        self.t = (weight - 300) / 400.0
        self.mark_w = self.w * 0.78  # delicate yet legible diacritics
        self.dot_r = self.w * 0.68

    def adv(self, base: int) -> int:
        return int(round(base + 22.0 * self.t))


def build_base_glyphs(m: Metrics) -> dict[str, GlyphSpec]:
    w = m.w
    mw = m.mark_w
    out: dict[str, GlyphSpec] = {}

    def add(
        name: str,
        adv: int,
        contours: list[Contour],
        anchors: dict[str, Point] | None = None,
        zero_width: bool = False,
        unicodes: list[int] | None = None,
        shear: bool = True,
    ) -> GlyphSpec:
        pivot = 0.0 if zero_width else SLANT_PIVOT_Y
        final_contours = [_shear_contour(c, pivot) for c in contours] if shear else list(contours)
        final_anchors: dict[str, Point] = {}
        for k, pt in (anchors or {}).items():
            final_anchors[k] = _clean_pt(_shear_pt(pt, pivot) if shear else pt)
        spec = GlyphSpec(
            name=name,
            advance=0 if zero_width else m.adv(adv),
            contours=final_contours,
            anchors=final_anchors,
            unicodes=unicodes or [],
            zero_width=zero_width,
        )
        out[name] = spec
        return spec

    # Helper shorthand for open brush strokes
    def st(cubics: list[Cubic], width: float = w, steps: int = 3, taper: tuple[float, float] = (0.94, 0.94)) -> Contour:
        return expand_stroke(cubics, width, steps_per_seg=steps, taper=taper)

    # ---- Uppercase A-Z (capHeight = 710, warm handwritten proportions) ----
    add(
        "A",
        620,
        [
            st([((82, 4), (165, 240), (245, 500), (308, 706))], steps=4),
            st([((312, 706), (380, 490), (465, 230), (542, 4))], steps=4, taper=(0.94, 0.88)),
            st([((158, 238), (265, 250), (370, 256), (466, 246))], width=w * 0.92, steps=3),
        ],
        {"top": (310, 748), "bottom": (310, -24)},
    )

    add(
        "B",
        590,
        [
            st([((108, 706), (100, 470), (104, 235), (112, 6))], steps=4),
            st(
                [
                    ((112, 696), (295, 722), (462, 682), (468, 540)),
                    ((468, 540), (472, 420), (330, 368), (116, 372)),
                ],
                steps=3,
            ),
            st(
                [
                    ((118, 372), (345, 382), (508, 326), (504, 178)),
                    ((504, 178), (500, 32), (320, -4), (108, 10)),
                ],
                steps=3,
            ),
        ],
    )

    add(
        "C",
        580,
        [
            st(
                [
                    ((492, 608), (430, 718), (225, 736), (132, 578)),
                    ((132, 578), (58, 448), (62, 230), (140, 114)),
                    ((140, 114), (226, -12), (425, -8), (508, 108)),
                ],
                steps=3,
            )
        ],
    )

    add(
        "D",
        620,
        [
            st([((110, 706), (102, 470), (106, 235), (114, 6))], steps=4),
            st(
                [
                    ((112, 696), (340, 724), (534, 600), (538, 356)),
                    ((538, 356), (542, 116), (348, -10), (110, 8)),
                ],
                steps=4,
            ),
        ],
        {"stroke": (110, 368)},
    )

    add(
        "E",
        540,
        [
            st([((118, 702), (108, 470), (112, 235), (120, 8))], steps=4),
            st([((116, 696), (255, 708), (370, 710), (468, 698))], width=w * 0.94, steps=3),
            st([((116, 368), (235, 378), (330, 378), (416, 368))], width=w * 0.92, steps=3),
            st([((118, 10), (260, 4), (378, 6), (482, 18))], width=w * 0.94, steps=3),
        ],
        {"top": (290, 748), "bottom": (290, -24)},
    )

    add(
        "F",
        510,
        [
            st([((118, 702), (108, 470), (112, 235), (116, 4))], steps=4),
            st([((116, 696), (250, 708), (365, 712), (464, 696))], width=w * 0.94, steps=3),
            st([((114, 372), (225, 382), (315, 384), (398, 372))], width=w * 0.92, steps=3),
        ],
    )

    add(
        "G",
        630,
        [
            st(
                [
                    ((516, 608), (446, 720), (232, 736), (134, 578)),
                    ((134, 578), (60, 450), (62, 224), (144, 106)),
                    ((144, 106), (232, -16), (434, -14), (534, 106)),
                ],
                steps=3,
            ),
            st([((338, 326), (425, 336), (488, 336), (542, 328))], width=w * 0.92, steps=3),
            st([((540, 328), (538, 220), (536, 118), (542, 14))], steps=3),
        ],
    )

    add(
        "H",
        630,
        [
            st([((112, 708), (104, 470), (108, 235), (116, 4))], steps=4),
            st([((518, 708), (512, 470), (514, 235), (522, 4))], steps=4),
            st([((112, 366), (250, 380), (388, 384), (518, 372))], width=w * 0.92, steps=3),
        ],
    )

    add(
        "I",
        330,
        [
            st([((164, 704), (158, 470), (160, 235), (166, 6))], steps=4),
            st([((82, 700), (138, 708), (196, 708), (248, 698))], width=w * 0.86, steps=2),
            st([((82, 8), (138, 2), (196, 2), (248, 12))], width=w * 0.86, steps=2),
        ],
        {"top": (164, 748), "bottom": (164, -24)},
    )

    add(
        "J",
        470,
        [
            st(
                [
                    ((360, 704), (354, 460), (356, 240), (344, 112)),
                    ((344, 112), (328, -22), (186, -42), (96, 56)),
                ],
                steps=3,
            ),
            st([((248, 700), (308, 708), (370, 708), (424, 696))], width=w * 0.86, steps=2),
        ],
    )

    add(
        "K",
        580,
        [
            st([((112, 708), (104, 470), (108, 235), (114, 4))], steps=4),
            st([((496, 702), (368, 565), (240, 442), (116, 338))], steps=4),
            st([((236, 424), (336, 285), (425, 138), (522, 6))], steps=4, taper=(0.94, 0.88)),
        ],
    )

    add(
        "L",
        510,
        [
            st([((114, 706), (106, 470), (108, 235), (116, 10))], steps=4),
            st([((116, 10), (245, 2), (365, 2), (464, 18))], width=w * 0.94, steps=3),
        ],
    )

    add(
        "M",
        760,
        [
            st([((96, 4), (104, 245), (114, 480), (126, 704))], steps=4),
            st([((128, 702), (218, 520), (298, 340), (376, 184))], steps=3),
            st([((380, 184), (462, 345), (546, 525), (632, 702))], steps=3),
            st([((634, 704), (642, 480), (650, 245), (664, 4))], steps=4),
        ],
    )

    add(
        "N",
        630,
        [
            st([((110, 4), (106, 240), (110, 475), (118, 704))], steps=4),
            st([((120, 702), (252, 485), (382, 248), (512, 10))], steps=4),
            st([((514, 10), (516, 245), (516, 480), (522, 706))], steps=4),
        ],
    )

    add(
        "O",
        650,
        organic_oval_loop(325, 354, 238, 356, w, steps_per_seg=2),
        {"top": (325, 748), "bottom": (325, -24), "horn": (502, 588)},
    )

    add(
        "P",
        570,
        [
            st([((112, 706), (104, 470), (108, 235), (114, 4))], steps=4),
            st(
                [
                    ((112, 696), (320, 722), (496, 654), (496, 502)),
                    ((496, 502), (496, 354), (324, 304), (114, 320)),
                ],
                steps=3,
            ),
        ],
    )

    add(
        "Q",
        660,
        [
            *organic_oval_loop(325, 354, 238, 356, w, steps_per_seg=2),
            st([((388, 168), (462, 92), (534, 14), (610, -56))], width=w * 0.94, steps=3, taper=(0.94, 0.80)),
        ],
    )

    add(
        "R",
        590,
        [
            st([((112, 706), (104, 470), (108, 235), (114, 4))], steps=4),
            st(
                [
                    ((112, 696), (320, 722), (488, 656), (488, 514)),
                    ((488, 514), (488, 376), (322, 326), (114, 340)),
                ],
                steps=3,
            ),
            st([((292, 344), (376, 224), (446, 108), (528, 6))], steps=4, taper=(0.94, 0.86)),
        ],
    )

    add(
        "S",
        550,
        [
            st(
                [
                    ((462, 608), (420, 720), (168, 734), (116, 580)),
                    ((116, 580), (74, 456), (186, 396), (298, 366)),
                    ((298, 366), (426, 332), (500, 260), (470, 128)),
                    ((470, 128), (434, -18), (176, -24), (88, 104)),
                ],
                steps=3,
            )
        ],
    )

    add(
        "T",
        560,
        [
            st([((52, 692), (200, 712), (356, 712), (508, 694))], width=w * 0.96, steps=3),
            st([((280, 704), (274, 470), (276, 235), (284, 4))], steps=4),
        ],
        {"top": (280, 748), "bottom": (280, -24)},
    )

    add(
        "U",
        640,
        [
            st(
                [
                    ((106, 706), (98, 470), (96, 265), (114, 148)),
                    ((114, 148), (144, -22), (464, -22), (512, 152)),
                    ((512, 152), (534, 265), (532, 470), (530, 706)),
                ],
                steps=3,
            )
        ],
        {"top": (318, 748), "bottom": (318, -24), "horn": (530, 622)},
    )

    add(
        "V",
        590,
        [
            st([((74, 704), (148, 475), (222, 235), (294, 8))], steps=4),
            st([((298, 8), (376, 238), (452, 478), (522, 706))], steps=4),
        ],
    )

    add(
        "W",
        820,
        [
            st([((64, 704), (118, 470), (168, 235), (218, 10))], steps=3),
            st([((222, 10), (286, 210), (346, 400), (408, 560))], steps=3),
            st([((412, 560), (474, 400), (534, 210), (598, 10))], steps=3),
            st([((602, 10), (656, 235), (706, 470), (758, 704))], steps=3),
        ],
    )

    add(
        "X",
        570,
        [
            st([((84, 704), (218, 470), (354, 235), (492, 6))], steps=4),
            st([((488, 704), (352, 470), (216, 235), (82, 6))], steps=4),
        ],
    )

    add(
        "Y",
        560,
        [
            st([((74, 704), (144, 562), (212, 434), (280, 326))], steps=3),
            st([((490, 704), (418, 562), (348, 434), (280, 326))], steps=3),
            st([((280, 330), (278, 220), (278, 112), (282, 4))], steps=3),
        ],
        {"top": (280, 748), "bottom": (280, -24)},
    )

    add(
        "Z",
        550,
        [
            st([((80, 694), (210, 710), (342, 710), (472, 698))], width=w * 0.94, steps=3),
            st([((470, 696), (340, 470), (210, 235), (82, 10))], steps=4),
            st([((82, 10), (215, 2), (350, 2), (484, 16))], width=w * 0.94, steps=3),
        ],
    )

    # ---- Lowercase a-z (xHeight = 490, ascender = 760, descender = -210) ----
    # Single-story handwritten 'a': warm round bowl + curved right stem with small exit flick
    add(
        "a",
        530,
        [
            *organic_oval_loop(232, 240, 158, 224, w * 0.96, steps_per_seg=2),
            st(
                [
                    ((396, 476), (392, 320), (394, 145), (412, 34)),
                    ((412, 34), (422, -4), (456, 2), (482, 36)),
                ],
                steps=3,
                taper=(0.94, 0.80),
            ),
        ],
        {"top": (248, 526), "bottom": (248, -24)},
    )

    add(
        "b",
        540,
        [
            st([((106, 756), (96, 510), (98, 250), (108, 10))], steps=4),
            *organic_oval_loop(288, 242, 174, 226, w * 0.96, steps_per_seg=2),
        ],
    )

    add(
        "c",
        470,
        [
            st(
                [
                    ((406, 412), (350, 496), (174, 502), (106, 364)),
                    ((106, 364), (58, 262), (72, 112), (156, 38)),
                    ((156, 38), (234, -26), (366, -12), (424, 72)),
                ],
                steps=3,
            )
        ],
    )

    add(
        "d",
        540,
        [
            *organic_oval_loop(246, 242, 170, 226, w * 0.96, steps_per_seg=2),
            st(
                [
                    ((422, 758), (416, 510), (418, 220), (426, 34)),
                    ((426, 34), (434, -4), (464, 2), (486, 32)),
                ],
                steps=3,
                taper=(0.94, 0.80),
            ),
        ],
        # Authentic Vietnamese đ crossbar sits across the upper ascender stem!
        {"stroke": (420, 608)},
    )

    add(
        "e",
        500,
        [
            st([((96, 242), (218, 258), (336, 272), (424, 286))], width=w * 0.90, steps=3),
            st(
                [
                    ((424, 288), (434, 424), (328, 502), (218, 488)),
                    ((218, 488), (100, 472), (56, 326), (82, 178)),
                    ((82, 178), (112, 8), (288, -28), (426, 62)),
                ],
                steps=3,
            ),
        ],
        {"top": (254, 526), "bottom": (254, -24)},
    )

    add(
        "f",
        380,
        [
            st(
                [
                    ((344, 718), (310, 774), (192, 776), (168, 654)),
                    ((168, 654), (154, 485), (156, 245), (162, 4)),
                ],
                steps=3,
            ),
            st([((64, 466), (146, 478), (232, 482), (316, 472))], width=w * 0.88, steps=3),
        ],
    )

    # Single-story handwritten 'g': round bowl + curved descender loop
    add(
        "g",
        530,
        [
            *organic_oval_loop(240, 260, 162, 210, w * 0.96, steps_per_seg=2),
            st(
                [
                    ((410, 476), (408, 275), (408, 70), (398, -76)),
                    ((398, -76), (384, -216), (222, -234), (116, -158)),
                ],
                steps=3,
                taper=(0.94, 0.84),
            ),
        ],
    )

    add(
        "h",
        530,
        [
            st([((102, 758), (94, 510), (96, 250), (104, 4))], steps=4),
            st(
                [
                    ((106, 322), (162, 462), (288, 502), (374, 444)),
                    ((374, 444), (424, 408), (428, 224), (434, 34)),
                    ((434, 34), (440, -4), (468, 4), (488, 32)),
                ],
                steps=3,
                taper=(0.94, 0.80),
            ),
        ],
    )

    i_anchors = {"top": (132, 526), "bottom": (132, -24)}
    i_stem = st(
        [
            ((126, 482), (122, 320), (124, 156), (132, 32)),
            ((132, 32), (138, -2), (166, 2), (186, 28)),
        ],
        steps=3,
        taper=(0.94, 0.80),
    )
    add(
        "i",
        250,
        [i_stem, brush_dot(134, 626, m.dot_r)],
        i_anchors,
    )
    add(
        "dotlessi",
        250,
        [i_stem],
        i_anchors,
        unicodes=[0x0131],
    )

    add(
        "j",
        290,
        [
            st(
                [
                    ((190, 482), (186, 260), (184, 52), (176, -86)),
                    ((176, -86), (166, -214), (82, -226), (18, -162)),
                ],
                steps=3,
                taper=(0.94, 0.82),
            ),
            brush_dot(194, 626, m.dot_r),
        ],
    )

    add(
        "k",
        500,
        [
            st([((104, 758), (96, 510), (98, 250), (106, 4))], steps=4),
            st([((418, 482), (318, 390), (218, 304), (114, 232))], steps=3),
            st([((212, 300), (298, 198), (376, 98), (446, 8))], steps=3, taper=(0.94, 0.84)),
        ],
    )

    add(
        "l",
        260,
        [
            st(
                [
                    ((124, 758), (116, 510), (118, 240), (128, 34)),
                    ((128, 34), (136, -4), (172, 2), (202, 34)),
                ],
                steps=3,
                taper=(0.94, 0.80),
            )
        ],
    )

    add(
        "m",
        780,
        [
            st([((94, 482), (88, 320), (90, 160), (96, 6))], steps=3),
            st(
                [
                    ((98, 348), (154, 476), (274, 502), (344, 434)),
                    ((344, 434), (384, 392), (386, 210), (390, 6)),
                ],
                steps=3,
            ),
            st(
                [
                    ((392, 348), (452, 476), (576, 502), (646, 434)),
                    ((646, 434), (686, 392), (688, 210), (694, 34)),
                    ((694, 34), (700, -4), (728, 4), (748, 32)),
                ],
                steps=3,
                taper=(0.94, 0.80),
            ),
        ],
    )

    add(
        "n",
        530,
        [
            st([((100, 482), (94, 320), (96, 160), (102, 6))], steps=3),
            st(
                [
                    ((104, 340), (164, 474), (292, 502), (374, 436)),
                    ((374, 436), (422, 396), (426, 214), (432, 34)),
                    ((432, 34), (438, -4), (466, 4), (486, 32)),
                ],
                steps=3,
                taper=(0.94, 0.80),
            ),
        ],
    )

    add(
        "o",
        520,
        organic_oval_loop(260, 242, 184, 232, w * 0.96, steps_per_seg=2),
        {"top": (260, 526), "bottom": (260, -24), "horn": (404, 396)},
    )

    add(
        "p",
        540,
        [
            st([((106, 484), (98, 250), (98, 15), (104, -208))], steps=4),
            *organic_oval_loop(288, 246, 174, 224, w * 0.96, steps_per_seg=2),
        ],
    )

    add(
        "q",
        540,
        [
            *organic_oval_loop(246, 246, 170, 224, w * 0.96, steps_per_seg=2),
            st(
                [
                    ((422, 484), (416, 250), (416, 15), (424, -208)),
                ],
                steps=4,
            ),
        ],
    )

    add(
        "r",
        380,
        [
            st([((108, 482), (100, 320), (102, 160), (108, 6))], steps=3),
            st([((110, 320), (152, 444), (238, 496), (344, 464))], steps=3, taper=(0.94, 0.84)),
        ],
    )

    add(
        "s",
        450,
        [
            st(
                [
                    ((372, 424), (336, 502), (144, 508), (102, 404)),
                    ((102, 404), (72, 324), (164, 276), (252, 252)),
                    ((252, 252), (350, 224), (404, 172), (382, 82)),
                    ((382, 82), (356, -22), (154, -24), (78, 66)),
                ],
                steps=3,
            )
        ],
    )

    add(
        "t",
        380,
        [
            st(
                [
                    ((164, 672), (156, 450), (156, 210), (168, 72)),
                    ((168, 72), (178, -16), (264, -18), (334, 34)),
                ],
                steps=3,
                taper=(0.94, 0.82),
            ),
            st([((58, 472), (144, 486), (232, 490), (318, 478))], width=w * 0.88, steps=3),
        ],
    )

    add(
        "u",
        530,
        [
            st(
                [
                    ((98, 482), (90, 315), (90, 175), (108, 86)),
                    ((108, 86), (138, -22), (336, -16), (414, 152)),
                ],
                steps=3,
            ),
            st(
                [
                    ((422, 482), (418, 315), (420, 145), (432, 34)),
                    ((432, 34), (440, -4), (468, 4), (488, 32)),
                ],
                steps=3,
                taper=(0.94, 0.80),
            ),
        ],
        {"top": (262, 526), "bottom": (262, -24), "horn": (424, 444)},
    )

    add(
        "v",
        480,
        [
            st([((74, 482), (132, 320), (186, 160), (238, 12))], steps=3),
            st([((242, 12), (300, 164), (358, 324), (418, 482))], steps=3),
        ],
    )

    add(
        "w",
        700,
        [
            st([((64, 482), (104, 320), (144, 160), (186, 12))], steps=3),
            st([((190, 12), (242, 160), (294, 300), (346, 412))], steps=3),
            st([((350, 412), (402, 300), (454, 160), (506, 12))], steps=3),
            st([((510, 12), (554, 160), (598, 320), (642, 482))], steps=3),
        ],
    )

    add(
        "x",
        480,
        [
            st([((82, 480), (186, 320), (294, 160), (406, 6))], steps=3),
            st([((402, 480), (294, 320), (186, 160), (78, 6))], steps=3),
        ],
    )

    add(
        "y",
        490,
        [
            st([((78, 482), (134, 345), (188, 215), (244, 96))], steps=3),
            st(
                [
                    ((422, 482), (350, 290), (274, 88), (194, -104)),
                    ((194, -104), (160, -184), (112, -216), (62, -198)),
                ],
                steps=3,
                taper=(0.94, 0.82),
            ),
        ],
        {"top": (250, 526), "bottom": (306, -24)},
    )

    add(
        "z",
        460,
        [
            st([((74, 472), (180, 486), (288, 486), (392, 474))], width=w * 0.92, steps=3),
            st([((390, 472), (284, 316), (178, 160), (76, 12))], steps=3),
            st([((76, 12), (184, 4), (294, 4), (404, 18))], width=w * 0.92, steps=3),
        ],
    )

    # ---- Digits 0-9 (capHeight ~690, warm handwritten figures) ----
    add("zero", 560, organic_oval_loop(280, 346, 198, 342, w * 0.96, steps_per_seg=2))

    add(
        "one",
        500,
        [
            st([((274, 690), (268, 460), (270, 230), (276, 8))], steps=4),
            st([((142, 566), (190, 610), (234, 650), (272, 688))], width=w * 0.90, steps=2),
            st([((156, 10), (236, 4), (316, 4), (392, 14))], width=w * 0.88, steps=2),
        ],
    )

    add(
        "two",
        540,
        [
            st(
                [
                    ((96, 564), (146, 706), (392, 722), (446, 580)),
                    ((446, 580), (484, 478), (382, 340), (270, 218)),
                    ((270, 218), (198, 140), (138, 72), (88, 12)),
                ],
                steps=3,
            ),
            st([((88, 12), (218, 2), (350, 2), (468, 22))], width=w * 0.94, steps=3),
        ],
    )

    add(
        "three",
        540,
        [
            st(
                [
                    ((106, 594), (172, 712), (408, 718), (438, 570)),
                    ((438, 570), (460, 462), (356, 386), (226, 378)),
                ],
                steps=3,
            ),
            st(
                [
                    ((234, 378), (392, 374), (480, 286), (456, 146)),
                    ((456, 146), (432, -8), (186, -24), (88, 76)),
                ],
                steps=3,
            ),
        ],
    )

    add(
        "four",
        560,
        [
            st([((368, 692), (264, 530), (164, 368), (74, 218))], steps=3),
            st([((74, 218), (222, 228), (366, 232), (492, 224))], width=w * 0.92, steps=3),
            st([((384, 686), (378, 456), (380, 228), (386, 4))], steps=4),
        ],
    )

    add(
        "five",
        540,
        [
            st([((130, 686), (242, 698), (354, 700), (456, 690))], width=w * 0.94, steps=3),
            st([((132, 684), (122, 578), (116, 474), (112, 378))], steps=3),
            st(
                [
                    ((116, 382), (248, 444), (454, 412), (462, 232)),
                    ((462, 232), (470, 58), (284, -36), (92, 54)),
                ],
                steps=3,
            ),
        ],
    )

    add(
        "six",
        540,
        [
            st(
                [
                    ((416, 676), (272, 710), (128, 560), (96, 344)),
                    ((96, 344), (66, 140), (156, -18), (298, -6)),
                    ((298, -6), (446, 8), (492, 168), (442, 294)),
                    ((442, 294), (394, 416), (186, 424), (104, 286)),
                ],
                steps=3,
            )
        ],
    )

    add(
        "seven",
        530,
        [
            st([((76, 684), (208, 700), (340, 700), (466, 688))], width=w * 0.94, steps=3),
            st([((462, 686), (372, 464), (288, 234), (218, 4))], steps=4),
        ],
    )

    add(
        "eight",
        550,
        [
            *organic_oval_loop(275, 526, 152, 162, w * 0.90, steps_per_seg=2),
            *organic_oval_loop(275, 186, 182, 182, w * 0.94, steps_per_seg=2),
        ],
    )

    add(
        "nine",
        540,
        [
            st(
                [
                    ((128, 22), (274, -12), (414, 138), (446, 354)),
                    ((446, 354), (476, 558), (386, 712), (242, 698)),
                    ((242, 698), (94, 684), (52, 522), (100, 396)),
                    ((100, 396), (150, 274), (356, 268), (438, 404)),
                ],
                steps=3,
            )
        ],
    )

    # ---- Punctuation ----
    add("period", 240, [brush_dot(120, 40, m.dot_r * 1.02)])

    add(
        "comma",
        250,
        [
            brush_dot(132, 44, m.dot_r * 0.96),
            st([((142, 24), (132, -32), (112, -84), (76, -124))], width=w * 0.68, steps=2, taper=(0.90, 0.55)),
        ],
    )

    add(
        "colon",
        250,
        [
            brush_dot(124, 344, m.dot_r * 0.98),
            brush_dot(124, 44, m.dot_r * 0.98),
        ],
    )

    add(
        "semicolon",
        260,
        [
            brush_dot(132, 344, m.dot_r * 0.98),
            brush_dot(132, 44, m.dot_r * 0.96),
            st([((142, 24), (132, -32), (112, -84), (76, -124))], width=w * 0.68, steps=2, taper=(0.90, 0.55)),
        ],
    )

    add(
        "exclam",
        260,
        [
            st([((134, 706), (128, 535), (126, 360), (128, 196))], width=w * 0.96, steps=3, taper=(1.0, 0.78)),
            brush_dot(128, 44, m.dot_r * 1.0),
        ],
    )

    add(
        "question",
        500,
        [
            st(
                [
                    ((112, 586), (150, 712), (376, 722), (416, 582)),
                    ((416, 582), (446, 476), (344, 408), (272, 336)),
                    ((272, 336), (244, 306), (242, 250), (246, 196)),
                ],
                steps=3,
                taper=(0.92, 0.80),
            ),
            brush_dot(248, 44, m.dot_r * 1.0),
        ],
    )

    add("hyphen", 340, [st([((58, 286), (136, 294), (212, 294), (282, 288))], width=w * 0.90, steps=2)])
    add("endash", 520, [st([((52, 286), (190, 294), (330, 294), (468, 288))], width=w * 0.90, steps=2)])
    add("emdash", 880, [st([((52, 286), (320, 296), (560, 296), (828, 288))], width=w * 0.90, steps=3)])

    add(
        "parenleft",
        330,
        [
            st(
                [
                    ((252, 742), (154, 616), (104, 474), (104, 330)),
                    ((104, 330), (104, 186), (154, 44), (252, -88)),
                ],
                width=w * 0.88,
                steps=3,
            )
        ],
    )

    add(
        "parenright",
        330,
        [
            st(
                [
                    ((78, 742), (176, 616), (226, 474), (226, 330)),
                    ((226, 330), (226, 186), (176, 44), (78, -88)),
                ],
                width=w * 0.88,
                steps=3,
            )
        ],
    )

    add(
        "bracketleft",
        330,
        [
            st([((244, 734), (186, 738), (138, 738), (108, 732))], width=w * 0.86, steps=2),
            st([((110, 732), (104, 460), (104, 190), (110, -76))], width=w * 0.88, steps=3),
            st([((108, -76), (144, -82), (192, -82), (244, -74))], width=w * 0.86, steps=2),
        ],
    )

    add(
        "bracketright",
        330,
        [
            st([((86, 734), (144, 738), (192, 738), (222, 732))], width=w * 0.86, steps=2),
            st([((220, 732), (226, 460), (226, 190), (220, -76))], width=w * 0.88, steps=3),
            st([((222, -76), (186, -82), (138, -82), (86, -74))], width=w * 0.86, steps=2),
        ],
    )

    add(
        "braceleft",
        380,
        [
            st(
                [
                    ((292, 736), (198, 742), (174, 668), (178, 530)),
                    ((178, 530), (182, 412), (156, 356), (92, 332)),
                ],
                width=w * 0.84,
                steps=3,
            ),
            st(
                [
                    ((92, 332), (156, 308), (182, 252), (178, 134)),
                    ((178, 134), (174, -4), (198, -78), (292, -72)),
                ],
                width=w * 0.84,
                steps=3,
            ),
        ],
    )

    add(
        "braceright",
        380,
        [
            st(
                [
                    ((88, 736), (182, 742), (206, 668), (202, 530)),
                    ((202, 530), (198, 412), (224, 356), (288, 332)),
                ],
                width=w * 0.84,
                steps=3,
            ),
            st(
                [
                    ((288, 332), (224, 308), (198, 252), (202, 134)),
                    ((202, 134), (206, -4), (182, -78), (88, -72)),
                ],
                width=w * 0.84,
                steps=3,
            ),
        ],
    )

    add(
        "quotedbl",
        350,
        [
            st([((112, 718), (108, 634), (104, 560), (96, 496))], width=w * 0.82, steps=2, taper=(1.0, 0.72)),
            st([((244, 718), (240, 634), (236, 560), (228, 496))], width=w * 0.82, steps=2, taper=(1.0, 0.72)),
        ],
    )

    add(
        "quotesingle",
        210,
        [
            st([((112, 718), (108, 634), (104, 560), (96, 496))], width=w * 0.84, steps=2, taper=(1.0, 0.72)),
        ],
    )

    add("slash", 410, [st([((348, 738), (254, 480), (160, 220), (62, -52))], width=w * 0.88, steps=3)])

    add(
        "at",
        740,
        [
            *organic_oval_loop(364, 326, 118, 132, w * 0.74, steps_per_seg=2),
            st(
                [
                    ((494, 456), (484, 344), (478, 232), (512, 188)),
                    ((512, 188), (574, 152), (656, 256), (642, 408)),
                    ((642, 408), (624, 600), (434, 694), (264, 646)),
                    ((264, 646), (102, 598), (44, 404), (96, 214)),
                    ((96, 214), (150, 18), (382, -52), (576, 36)),
                ],
                width=w * 0.76,
                steps=3,
            ),
        ],
    )

    add(
        "numbersign",
        580,
        [
            st([((224, 688), (206, 464), (186, 240), (166, 22))], width=w * 0.84, steps=3),
            st([((424, 688), (406, 464), (386, 240), (366, 22))], width=w * 0.84, steps=3),
            st([((78, 454), (222, 466), (368, 468), (508, 458))], width=w * 0.82, steps=3),
            st([((58, 246), (202, 258), (348, 260), (488, 250))], width=w * 0.82, steps=3),
        ],
    )

    add(
        "ampersand",
        600,
        [
            st(
                [
                    ((512, 32), (370, 198), (218, 364), (178, 496)),
                    ((178, 496), (150, 590), (226, 704), (324, 686)),
                    ((324, 686), (414, 670), (424, 548), (322, 450)),
                    ((322, 450), (204, 340), (74, 244), (92, 122)),
                    ((92, 122), (112, -24), (344, -22), (496, 216)),
                ],
                width=w * 0.88,
                steps=3,
            )
        ],
    )

    add(
        "plus",
        500,
        [
            st([((80, 336), (194, 344), (308, 344), (420, 338))], width=w * 0.88, steps=2),
            st([((250, 512), (246, 396), (248, 280), (252, 166))], width=w * 0.88, steps=2),
        ],
    )

    add(
        "equal",
        500,
        [
            st([((80, 412), (194, 420), (308, 420), (420, 414))], width=w * 0.88, steps=2),
            st([((80, 250), (194, 258), (308, 258), (420, 252))], width=w * 0.88, steps=2),
        ],
    )

    add(
        "percent",
        680,
        [
            *organic_oval_loop(194, 558, 92, 102, w * 0.72, steps_per_seg=2),
            *organic_oval_loop(494, 134, 92, 102, w * 0.72, steps_per_seg=2),
            st([((546, 688), (406, 464), (272, 240), (138, 12))], width=w * 0.84, steps=3),
        ],
    )

    add(
        "asterisk",
        420,
        [
            st([((210, 696), (208, 586), (208, 512), (210, 434))], width=w * 0.72, steps=2),
            st([((96, 628), (172, 586), (248, 544), (324, 502))], width=w * 0.72, steps=2),
            st([((324, 628), (248, 586), (172, 544), (96, 502))], width=w * 0.72, steps=2),
        ],
    )

    add("underscore", 520, [st([((36, -112), (196, -118), (356, -118), (486, -108))], width=w * 0.84, steps=2)])
    add("space", 270, [], shear=False)

    # ---- .notdef ----
    add(
        ".notdef",
        560,
        [
            rect_contour(60, 0, 500, 700),
            rect_contour(116, 56, 444, 644, hole=True),
        ],
        shear=False,
    )

    # ---- Authentic Vietnamese Handwritten Combining Marks (zero-width Mn) ----
    def add_mark(
        name: str,
        contours: list[Contour],
        anchors: dict[str, Point],
        unicode_cp: int | None = None,
    ) -> GlyphSpec:
        return add(
            name,
            0,
            contours,
            anchors,
            zero_width=True,
            unicodes=[unicode_cp] if unicode_cp is not None else [],
            shear=True,
        )

    # acutecomb (U+0301): curved tapered brush flick angled ~38°
    add_mark(
        "acutecomb",
        [st([((-34, 14), (-6, 50), (24, 84), (56, 114))], width=mw * 0.96, steps=2, taper=(0.74, 1.06))],
        {"_top": (0, 0)},
        0x0301,
    )

    # gravecomb (U+0300): mirrored curved brush flick angled ~-38°
    add_mark(
        "gravecomb",
        [st([((-56, 114), (-24, 84), (6, 50), (34, 14))], width=mw * 0.96, steps=2, taper=(1.06, 0.74))],
        {"_top": (0, 0)},
        0x0300,
    )

    # circumflexcomb (U+0302): soft arched handwritten roof with dual _top + top anchors
    add_mark(
        "circumflexcomb",
        [
            st([((-76, 10), (-50, 54), (-24, 90), (2, 114))], width=mw * 0.94, steps=2, taper=(0.82, 0.96)),
            st([((2, 114), (28, 86), (54, 52), (78, 12))], width=mw * 0.94, steps=2, taper=(0.96, 0.82)),
        ],
        {"_top": (0, 0), "top": (0, 134)},
        0x0302,
    )

    # brevecomb (U+0306): smooth smiling arc with dual _top + top anchors
    add_mark(
        "brevecomb",
        [
            st(
                [
                    ((-72, 104), (-52, 34), (-22, 14), (0, 14)),
                    ((0, 14), (24, 14), (54, 34), (74, 106)),
                ],
                width=mw * 0.92,
                steps=2,
                taper=(0.84, 0.84),
            )
        ],
        {"_top": (0, 0), "top": (0, 118)},
        0x0306,
    )

    # tildecomb (U+0303): fluid S-wave cubic Bézier
    add_mark(
        "tildecomb",
        [
            st(
                [
                    ((-80, 38), (-56, 98), (-22, 98), (0, 62)),
                    ((0, 62), (22, 26), (56, 26), (80, 86)),
                ],
                width=mw * 0.92,
                steps=2,
                taper=(0.84, 0.84),
            )
        ],
        {"_top": (0, 0)},
        0x0303,
    )

    # hookabovecomb (U+0309): authentic Vietnamese handwritten dấu hỏi (mini question-mark hook, no dot!)
    add_mark(
        "hookabovecomb",
        [
            st(
                [
                    ((-32, 92), (-18, 134), (42, 134), (44, 88)),
                    ((44, 88), (46, 56), (12, 46), (2, 10)),
                ],
                width=mw * 0.88,
                steps=3,
                taper=(0.82, 0.78),
            )
        ],
        {"_top": (0, 0)},
        0x0309,
    )

    # horncomb (U+031B): graceful curved râu hooking smoothly from upper-right of o/u/O/U
    add_mark(
        "horncomb",
        [
            st(
                [
                    ((0, 0), (44, 18), (74, 58), (58, 96)),
                    ((58, 96), (48, 116), (26, 122), (10, 112)),
                ],
                width=mw * 0.88,
                steps=2,
                taper=(0.76, 0.84),
            )
        ],
        {"_horn": (0, 0)},
        0x031B,
    )

    # dotbelowcomb (U+0323): true smooth 4-point circular brush dot
    add_mark(
        "dotbelowcomb",
        [brush_dot(0, -60, m.dot_r * 0.94)],
        {"_bottom": (0, 0)},
        0x0323,
    )

    # strokecomb (internal for Đ / đ): gently arched handwritten crossbar
    add_mark(
        "strokecomb",
        [st([((-96, -4), (-32, 6), (32, 8), (96, 2))], width=mw * 1.02, steps=2, taper=(0.88, 0.88))],
        {"_stroke": (0, 0)},
    )

    return out


# ---------------------------------------------------------------------------
# Unicode mappings & Vietnamese composition
# ---------------------------------------------------------------------------


def build_unicode_map(
    base_glyphs: dict[str, GlyphSpec],
    viet: list[VietPreset],
    ascii_presets: dict[str, tuple[str, int]],
) -> dict[str, int]:
    mapping: dict[str, int] = {}
    for i in range(26):
        mapping[chr(ord("A") + i)] = 0x41 + i
        mapping[chr(ord("a") + i)] = 0x61 + i
    wanted = set(" 0123456789" + PUNCTUATION_CHARS)
    for glyph_name, (char, cp) in ascii_presets.items():
        if char in wanted:
            mapping[glyph_name] = cp
    mapping["endash"] = 0x2013
    mapping["emdash"] = 0x2014
    mapping["quotesingle"] = 0x0027
    for preset in viet:
        mapping[preset.glyph_name] = preset.codepoint
    return {name: cp for name, cp in mapping.items() if name in base_glyphs}


def build_vietnamese_glyphs(
    master_glyphs: dict[str, GlyphSpec],
    viet: list[VietPreset],
    marks: dict[str, dict[str, Point]],
) -> None:
    """Adds the 134 precomposed Vietnamese NFC glyphs as component composites."""
    for preset in viet:
        base_name = "dotlessi" if preset.base == "i" else preset.base
        base = master_glyphs[base_name]
        components: list[tuple[str, float, float]] = [(base_name, 0.0, 0.0)]
        top_x, top_y = base.anchors.get(
            "top", (base.advance / 2.0, 748.0 if base.name[:1].isupper() else 526.0)
        )
        stack_x, stack_y = top_x, top_y
        bottom_x, bottom_y = base.anchors.get("bottom", (base.advance / 2.0, -24.0))
        used_top = False
        used_dotbelow = False

        for mark_name in preset.marks:
            mark_anchors = marks[mark_name]
            if mark_name == "dotbelowcomb":
                anchor = mark_anchors["_bottom"]
                components.append((mark_name, bottom_x - anchor[0], bottom_y - anchor[1]))
                used_dotbelow = True
            elif mark_name == "horncomb":
                hx, hy = base.anchors.get("horn", (base.advance * 0.85, 500.0))
                anchor = mark_anchors["_horn"]
                components.append((mark_name, hx - anchor[0], hy - anchor[1]))
            elif mark_name == "strokecomb":
                sx, sy = base.anchors.get("stroke", (base.advance * 0.25, 368.0))
                anchor = mark_anchors["_stroke"]
                components.append((mark_name, sx - anchor[0], sy - anchor[1]))
            else:
                anchor = mark_anchors["_top"]
                components.append((mark_name, stack_x - anchor[0], stack_y - anchor[1]))
                used_top = True
                if "top" in mark_anchors:
                    tx, ty = mark_anchors["top"]
                    stack_x = stack_x + tx - anchor[0]
                    stack_y = stack_y + ty - anchor[1]

        anchors: dict[str, Point] = {}
        if used_top:
            anchors["top"] = (_pt(stack_x), _pt(stack_y + 28.0))
        else:
            anchors["top"] = (_pt(top_x), _pt(top_y))
        anchors["bottom"] = (
            _pt(bottom_x),
            _pt(bottom_y - (104.0 if used_dotbelow else 0.0)),
        )
        spec = GlyphSpec(
            name=preset.glyph_name,
            advance=base.advance,
            contours=[],
            anchors=anchors,
            components=components,
            unicodes=[preset.codepoint],
        )
        master_glyphs[preset.glyph_name] = spec


# ---------------------------------------------------------------------------
# Kerning & groups
# ---------------------------------------------------------------------------


def build_groups_and_kerning(viet: list[VietPreset]) -> tuple[dict[str, list[str]], dict[str, dict[str, int]]]:
    by_base: dict[str, list[str]] = {}
    for preset in viet:
        by_base.setdefault(preset.base, []).append(preset.glyph_name)
    groups: dict[str, list[str]] = {
        "public.kern1.A": ["A", *by_base.get("A", [])],
        "public.kern1.T": ["T"],
        "public.kern1.V": ["V"],
        "public.kern1.W": ["W"],
        "public.kern1.Y": ["Y", *by_base.get("Y", [])],
        "public.kern2.a": ["a", *by_base.get("a", [])],
        "public.kern2.o": ["o", *by_base.get("o", [])],
        "public.kern2.e": ["e", *by_base.get("e", [])],
        "public.kern2.period": ["period", "comma"],
    }
    kerning: dict[str, dict[str, int]] = {
        "A": {
            "V": -68,
            "W": -54,
            "T": -62,
            "Y": -66,
            "public.kern2.a": -32,
            "public.kern2.o": -28,
        },
        "V": {
            "a": -52,
            "o": -48,
            "acircumflexacute": -42,
            "public.kern2.a": -48,
            "public.kern2.o": -44,
            "public.kern2.e": -40,
        },
        "W": {
            "a": -40,
            "o": -36,
            "public.kern2.a": -40,
            "public.kern2.o": -36,
            "public.kern2.e": -34,
        },
        "T": {
            "o": -54,
            "a": -48,
            "e": -46,
            "period": -58,
            "comma": -54,
            "public.kern2.a": -40,
            "public.kern2.o": -46,
            "public.kern2.e": -40,
        },
        "Y": {
            "public.kern2.a": -48,
            "public.kern2.o": -44,
            "public.kern2.e": -42,
        },
        "L": {"T": -56, "Y": -52},
        "P": {"period": -64, "comma": -58},
        "F": {"comma": -66, "period": -60},
        "public.kern1.A": {
            "public.kern2.a": -26,
            "public.kern2.o": -24,
            "public.kern2.e": -24,
        },
        "public.kern1.T": {"public.kern2.a": -34, "public.kern2.o": -38},
        "public.kern1.V": {"public.kern2.a": -38, "public.kern2.o": -34},
    }
    return groups, kerning


# ---------------------------------------------------------------------------
# UFO construction
# ---------------------------------------------------------------------------


def draw_contour(glyph, contour: Contour) -> None:
    pen = glyph.getPen()
    pen.moveTo(contour.start)
    for seg in contour.segs:
        if seg[0] == "L":
            pen.lineTo(seg[1])
        else:
            pen.curveTo(seg[1], seg[2], seg[3])
    pen.closePath()


def write_ufo(
    path: Path,
    glyphs: dict[str, GlyphSpec],
    groups: dict[str, list[str]],
    kerning: dict[str, dict[str, int]],
    style_name: str,
    weight_class: int,
) -> None:
    if path.exists():
        shutil.rmtree(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    font = ufoLib2.Font()
    font.info.familyName = FAMILY
    font.info.styleName = style_name
    font.info.unitsPerEm = UPM
    font.info.ascender = ASCENDER
    font.info.descender = DESCENDER
    font.info.xHeight = X_HEIGHT
    font.info.capHeight = CAP_HEIGHT
    font.info.italicAngle = -SLANT_DEG
    font.info.versionMajor = 1
    font.info.versionMinor = 0
    font.info.copyright = "SCCTLM TayViet Demo — Vietnamese handwritten calligraphic demo font"
    font.info.openTypeOS2WeightClass = weight_class
    font.info.openTypeOS2WidthClass = 5
    if weight_class >= 700:
        font.info.styleMapStyleName = "bold"
    elif weight_class == 400:
        font.info.styleMapStyleName = "regular"

    from ufoLib2.objects import Anchor, Component, Kerning

    for name in sorted(glyphs):
        spec = glyphs[name]
        glyph = font.newGlyph(name)
        glyph.width = spec.advance
        if spec.unicodes:
            glyph.unicodes = list(spec.unicodes)
        for contour in spec.contours:
            draw_contour(glyph, _clean(contour))
        for base, dx, dy in spec.components:
            glyph.components.append(
                Component(baseGlyph=base, transformation=(1, 0, 0, 1, _pt(dx), _pt(dy)))
            )
        for anchor_name in sorted(spec.anchors):
            ax, ay = spec.anchors[anchor_name]
            glyph.appendAnchor(Anchor(x=_pt(ax), y=_pt(ay), name=anchor_name))

    font.groups = {k: list(v) for k, v in groups.items()}
    font.kerning = Kerning.from_nested_dicts(kerning)
    font.save(path, overwrite=True)


def validate_masters(masters: dict[str, dict[str, GlyphSpec]]) -> list[str]:
    """Asserts point compatibility across all masters (contours, points, components, anchors)."""
    errors: list[str] = []
    names = sorted(masters["Regular"])
    for label, glyphs in masters.items():
        if sorted(glyphs) != names:
            errors.append(f"{label}: glyph set differs from Regular")
    signatures: dict[str, dict[str, tuple]] = {label: {} for label in masters}
    for label, glyphs in masters.items():
        for name in names:
            spec = glyphs[name]
            contour_sig = tuple(
                tuple(
                    (seg[0],) + tuple("off" if seg[0] == "C" and idx in (1, 2) else "on" for idx in range(len(seg) - 1))
                    for seg in contour.segs
                )
                for contour in spec.contours
            )
            point_counts = tuple(len(c.segs) for c in spec.contours)
            signatures[label][name] = (
                len(spec.contours),
                point_counts,
                contour_sig,
                tuple((base,) for base, _, _ in spec.components),
                tuple(sorted(spec.anchors)),
            )
    base_sig = signatures["Regular"]
    for label in ("Light", "Bold"):
        for name in names:
            if signatures[label][name] != base_sig[name]:
                errors.append(f"Incompatible master {label} for glyph {name!r}")
                if len(errors) > 20:
                    return errors
    return errors


def write_designspace(path: Path) -> None:
    ds = DesignSpaceDocument()
    ds.formatVersion = "5.0"
    axis = AxisDescriptor()
    axis.tag = "wght"
    axis.name = "Weight"
    axis.minimum = 300
    axis.default = 400
    axis.maximum = 700
    ds.addAxis(axis)

    for name, style, weight, filename in (
        ("Light", "Light", 300, "masters/Light.ufo"),
        ("Bold", "Bold", 700, "masters/Bold.ufo"),
    ):
        src = SourceDescriptor()
        src.name = name
        src.familyName = FAMILY
        src.styleName = style
        src.location = {"Weight": weight}
        src.path = str(path.parent / filename)
        src.filename = filename
        ds.addSource(src)

    for name, style, weight in (
        ("Light", "Light", 300),
        ("Regular", "Regular", 400),
        ("Bold", "Bold", 700),
    ):
        inst = InstanceDescriptor()
        inst.name = name
        inst.familyName = FAMILY
        inst.styleName = style
        inst.filename = f"instances/{FILE_PREFIX}-{style}.ufo"
        inst.location = {"Weight": weight}
        ds.addInstance(inst)

    path.parent.mkdir(parents=True, exist_ok=True)
    ds.write(str(path))


# ---------------------------------------------------------------------------
# Compile binaries via the packaged sidecar
# ---------------------------------------------------------------------------


def find_compiler() -> Path | None:
    candidates = [
        ROOT / "dist" / "bin" / "compiler" / "scctlm-font-compiler.exe",
        ROOT / "bin" / "compiler" / "scctlm-font-compiler.exe",
        ROOT / "dist" / "bin" / "compiler" / "scctlm-font-compiler",
        ROOT / "bin" / "compiler" / "scctlm-font-compiler",
    ]
    for path in candidates:
        if path.is_file():
            return path
    return None


def run_compiler(exe: Path, args: list[str], temp_dir: Path | None = None) -> dict:
    env = dict(os.environ)
    if temp_dir is not None:
        temp_dir.mkdir(parents=True, exist_ok=True)
        env["TEMP"] = str(temp_dir)
        env["TMP"] = str(temp_dir)
        env["TMPDIR"] = str(temp_dir)
    completed = subprocess.run(
        [str(exe), *args],
        cwd=str(ROOT),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if completed.returncode != 0:
        raise RuntimeError(
            f"Compiler failed ({completed.returncode}): {' '.join(args)}\n"
            f"stdout: {completed.stdout}\nstderr: {completed.stderr}"
        )
    json_arg = next((a for a in args if a.endswith(".json")), None)
    if json_arg and Path(json_arg).is_file():
        return json.loads(Path(json_arg).read_text(encoding="utf-8"))
    return {"ok": True}


def compile_exports() -> dict:
    exe = find_compiler()
    if exe is None:
        print("Compiler sidecar not found under dist/bin or bin; skipping binary export.")
        return {}
    EXPORT_DIR.mkdir(parents=True, exist_ok=True)
    compiler_tmp = ROOT / "fixtures" / ".compiler-tmp"
    if compiler_tmp.exists():
        shutil.rmtree(compiler_tmp, ignore_errors=True)
    compiler_tmp.mkdir(parents=True, exist_ok=True)

    results: dict[str, object] = {}

    otf_out = EXPORT_DIR / f"{FILE_PREFIX}-Regular.otf"
    res_otf = EXPORT_DIR / "res-otf.json"
    results["otf"] = run_compiler(
        exe,
        [
            "compile-otf",
            "--ufo",
            str(ROOT_UFO),
            "--out",
            str(otf_out),
            "--project-root",
            str(ROOT_UFO),
            "--result-json",
            str(res_otf),
        ],
        compiler_tmp,
    )

    family_tmp = EXPORT_DIR / "_family_tmp"
    if family_tmp.exists():
        shutil.rmtree(family_tmp)
    family_tmp.mkdir(parents=True)
    res_family = EXPORT_DIR / "res-family.json"
    results["family"] = run_compiler(
        exe,
        [
            "compile-family",
            "--designspace",
            str(ROOT_UFO / "font.designspace"),
            "--out-dir",
            str(family_tmp),
            "--project-root",
            str(ROOT_UFO),
            "--result-json",
            str(res_family),
        ],
        compiler_tmp,
    )
    family_files = sorted(family_tmp.glob("*.otf"))
    wanted_styles = {"Light", "Regular", "Bold"}
    moved: list[str] = []
    for src in family_files:
        style = src.stem.rsplit("-", 1)[-1]
        if style not in wanted_styles:
            continue
        dst = EXPORT_DIR / f"{FILE_PREFIX}-{style}.otf"
        if dst.exists():
            dst.unlink()
        shutil.move(str(src), str(dst))
        moved.append(dst.name)
    shutil.rmtree(family_tmp, ignore_errors=True)
    expected_family = [f"{FILE_PREFIX}-Bold.otf", f"{FILE_PREFIX}-Light.otf", f"{FILE_PREFIX}-Regular.otf"]
    if sorted(moved) != expected_family:
        raise RuntimeError(f"Unexpected family outputs: {moved}")
    results["familyFiles"] = moved
    if res_family.is_file():
        try:
            payload = json.loads(res_family.read_text(encoding="utf-8"))
            for output in payload.get("outputs", []):
                style = output.get("styleName") or Path(output.get("outputPath", "")).stem.rsplit("-", 1)[-1]
                normalized = EXPORT_DIR / f"{FILE_PREFIX}-{style}.otf"
                if normalized.is_file():
                    output["outputPath"] = str(normalized)
            outputs = payload.get("outputs") or []
            if outputs:
                payload["primaryOutputPath"] = outputs[0]["outputPath"]
            res_family.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception:
            pass

    vf_out = EXPORT_DIR / f"{FILE_PREFIX}-VF.ttf"
    res_vf = EXPORT_DIR / "res-vf.json"
    results["vf"] = run_compiler(
        exe,
        [
            "compile-variable",
            "--designspace",
            str(ROOT_UFO / "font.designspace"),
            "--out",
            str(vf_out),
            "--project-root",
            str(ROOT_UFO),
            "--result-json",
            str(res_vf),
        ],
        compiler_tmp,
    )
    shutil.rmtree(compiler_tmp, ignore_errors=True)
    return results


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def build_project() -> tuple[dict[str, dict[str, GlyphSpec]], dict[str, list[str]], dict[str, dict[str, int]]]:
    viet, ascii_presets = parse_ts_presets()

    masters: dict[str, dict[str, GlyphSpec]] = {}
    marks_by_weight: dict[int, dict[str, dict[str, Point]]] = {}
    for label, weight in (("Light", 300), ("Regular", 400), ("Bold", 700)):
        metrics = Metrics(weight)
        glyphs = build_base_glyphs(metrics)
        marks_by_weight[weight] = {
            name: dict(spec.anchors) for name, spec in glyphs.items() if spec.zero_width
        }
        build_vietnamese_glyphs(glyphs, viet, marks_by_weight[weight])
        unicode_map = build_unicode_map(glyphs, viet, ascii_presets)
        for name, cp in unicode_map.items():
            if name in glyphs and cp not in glyphs[name].unicodes:
                glyphs[name].unicodes = [cp]
        masters[label] = glyphs

    regular = masters["Regular"]
    missing_viet = [p.glyph_name for p in viet if p.glyph_name not in regular]
    if missing_viet:
        raise RuntimeError(f"Missing Vietnamese glyphs: {missing_viet[:10]}")
    for mark in (
        "gravecomb",
        "acutecomb",
        "circumflexcomb",
        "tildecomb",
        "brevecomb",
        "hookabovecomb",
        "dotbelowcomb",
        "horncomb",
    ):
        if mark not in regular:
            raise RuntimeError(f"Missing combining mark {mark}")

    incompatibilities = validate_masters(masters)
    if incompatibilities:
        raise RuntimeError("Master incompatibility:\n" + "\n".join(incompatibilities))

    groups, kerning = build_groups_and_kerning(viet)
    # Root Regular UFO must be written first: write_ufo clears an existing project
    # directory, which would otherwise delete masters/Light.ufo.
    write_ufo(ROOT_UFO, masters["Regular"], groups, kerning, "Regular", 400)
    for label, weight in (("Light", 300), ("Bold", 700)):
        write_ufo(ROOT_UFO / "masters" / f"{label}.ufo", masters[label], groups, kerning, label, weight)
    write_designspace(ROOT_UFO / "font.designspace")
    return masters, groups, kerning


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build SCCTLM TayViet Demo handwritten fixture font")
    parser.add_argument("--no-compile", action="store_true", help="Generate UFO project only; skip OTF/TTF exports")
    args = parser.parse_args(argv)

    masters, groups, kerning = build_project()
    regular = masters["Regular"]
    unicode_count = sum(1 for spec in regular.values() if spec.unicodes)
    kern_pair_count = sum(len(v) for v in kerning.values())
    print(f"Generated {ROOT_UFO}")
    print(
        f"  glyphs={len(regular)} unicodes={unicode_count} groups={len(groups)} kerningPairs={kern_pair_count} "
        f"masters={len(masters)}"
    )

    if not args.no_compile:
        results = compile_exports()
        for key in ("otf", "family", "vf"):
            payload = results.get(key)
            if isinstance(payload, dict) and payload:
                extra = payload.get("glyphCount") or payload.get("instanceCount") or len(payload.get("tables", []))
                print(f"  compiled {key}: ok={payload.get('ok')} summary={extra}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
