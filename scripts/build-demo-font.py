#!/usr/bin/env python3
"""Generate the reproducible SCCTLM Sans Demo Vietnamese font fixture.

Outputs:
  fixtures/SCCTLM_Sans_Demo.scctlm/            Root Regular UFO v3 (wght 400)
    masters/Light.ufo                          Master wght 300
    masters/Bold.ufo                           Master wght 700
    font.designspace                           DesignSpace v5 (wght 300..700, default 400)
  fixtures/demo-export/
    SCCTLM_Sans_Demo-Regular.otf               Static OTF (root Regular)
    SCCTLM_Sans_Demo-{Light,Regular,Bold}.otf  Static family
    SCCTLM_Sans_Demo-VF.ttf                    Variable TTF (gvar, synthesized Regular 400)

Run with the compiler venv:
  compiler/.venv/Scripts/python.exe scripts/build-demo-font.py
  compiler/.venv/bin/python scripts/build-demo-font.py

The generator is self-contained: geometric letterforms are parameterized by
stroke weight (point-compatible Light/Regular/Bold masters), Vietnamese
precomposed glyphs are composed from base + combining-mark components using
anchors, and the 134 Vietnamese recipe table is read from
src/data/unicode-presets.ts so glyph names/recipes stay aligned with the panel.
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
from typing import Iterable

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

FAMILY = "SCCTLM Sans Demo"
UPM = 1000
ASCENDER = 800
DESCENDER = -200
X_HEIGHT = 520
CAP_HEIGHT = 700
ASC_LOWER = 740
DESC_LOWER = -180
KAPPA = 0.5522847498307936

ROOT_UFO = ROOT / "fixtures" / "SCCTLM_Sans_Demo.scctlm"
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
# Geometry helpers: cubic-segment contours with consistent CCW outer winding
# ---------------------------------------------------------------------------

Point = tuple[float, float]
Segment = tuple  # ('L', end) or ('C', c1, c2, end)


@dataclass
class Contour:
    start: Point
    segs: list[Segment]


def _pt(value: float) -> float:
    return round(float(value), 3)


def _clean(contour: Contour) -> Contour:
    def clean_pair(p: Point) -> Point:
        return (_pt(p[0]), _pt(p[1]))

    out: list[Segment] = []
    for seg in contour.segs:
        if seg[0] == "L":
            out.append(("L", clean_pair(seg[1])))
        else:
            out.append(("C", clean_pair(seg[1]), clean_pair(seg[2]), clean_pair(seg[3])))
    return Contour(clean_pair(contour.start), out)


def _sample_contour(contour: Contour) -> list[Point]:
    pts: list[Point] = []
    cur = contour.start

    def sample_cubic(p0: Point, c1: Point, c2: Point, p3: Point) -> None:
        for i in (1, 2, 3, 4):
            t = i / 4.0
            mt = 1 - t
            x = mt**3 * p0[0] + 3 * mt**2 * t * c1[0] + 3 * mt * t**2 * c2[0] + t**3 * p3[0]
            y = mt**3 * p0[1] + 3 * mt**2 * t * c1[1] + 3 * mt * t**2 * c2[1] + t**3 * p3[1]
            pts.append((x, y))

    for seg in contour.segs:
        if seg[0] == "L":
            pts.append(seg[1])
            cur = seg[1]
        else:
            sample_cubic(cur, seg[1], seg[2], seg[3])
            cur = seg[3]
    return pts


def _signed_area(points: list[Point]) -> float:
    area = 0.0
    n = len(points)
    for i in range(n):
        x1, y1 = points[i]
        x2, y2 = points[(i + 1) % n]
        area += x1 * y2 - x2 * y1
    return area / 2.0


def reverse_contour(contour: Contour) -> Contour:
    ons: list[Point] = [contour.start]
    for seg in contour.segs[:-1]:
        ons.append(seg[-1])
    new_segs: list[Segment] = []
    n = len(contour.segs)
    for i in range(n - 1, -1, -1):
        seg = contour.segs[i]
        if seg[0] == "L":
            new_segs.append(("L", ons[i]))
        else:
            new_segs.append(("C", seg[2], seg[1], ons[i]))
    return Contour(contour.start, new_segs)


def ensure_ccw(contour: Contour) -> Contour:
    c = _clean(contour)
    if _signed_area(_sample_contour(c)) < 0:
        c = reverse_contour(c)
    return c


def poly(points: Iterable[Point], hole: bool = False) -> Contour:
    pts = [(_pt(x), _pt(y)) for x, y in points]
    start = pts[0]
    segs: list[Segment] = [("L", p) for p in pts[1:]] + [("L", start)]
    c = Contour(start, segs)
    if hole:
        return reverse_contour(ensure_ccw(c))
    return ensure_ccw(c)


def rect(x0: float, y0: float, x1: float, y1: float, hole: bool = False) -> Contour:
    x0, x1 = sorted((x0, x1))
    y0, y1 = sorted((y0, y1))
    return poly([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], hole=hole)


def oval(cx: float, cy: float, rx: float, ry: float, hole: bool = False, k: float = KAPPA) -> Contour:
    rx = max(rx, 1.0)
    ry = max(ry, 1.0)
    start = (cx + rx, cy)
    segs: list[Segment] = [
        ("C", (cx + rx, cy + ry * k), (cx + rx * k, cy + ry), (cx, cy + ry)),
        ("C", (cx - rx * k, cy + ry), (cx - rx, cy + ry * k), (cx - rx, cy)),
        ("C", (cx - rx, cy - ry * k), (cx - rx * k, cy - ry), (cx, cy - ry)),
        ("C", (cx + rx * k, cy - ry), (cx + rx, cy - ry * k), start),
    ]
    c = Contour(start, segs)
    return reverse_contour(c) if hole else c


def d_shape(
    x_left: float,
    x_right: float,
    y_bottom: float,
    y_top: float,
    cap_rx: float,
    hole: bool = False,
) -> Contour:
    width = x_right - x_left
    cap = max(1.0, min(cap_rx, width * 0.85))
    x_cap = x_right - cap
    cy = (y_bottom + y_top) / 2.0
    ry = (y_top - y_bottom) / 2.0
    start = (x_left, y_bottom)
    segs: list[Segment] = [
        ("L", (x_cap, y_bottom)),
        ("C", (x_cap + cap * KAPPA, y_bottom), (x_right, cy - ry * KAPPA), (x_right, cy)),
        ("C", (x_right, cy + ry * KAPPA), (x_cap + cap * KAPPA, y_top), (x_cap, y_top)),
        ("L", (x_left, y_top)),
        ("L", start),
    ]
    c = ensure_ccw(Contour(start, segs))
    return reverse_contour(c) if hole else c


def band(p1: Point, p2: Point, width: float, clamp_y: tuple[float, float] | None = None) -> Contour:
    dx = p2[0] - p1[0]
    dy = p2[1] - p1[1]
    length = math.hypot(dx, dy)
    if length <= 1e-6:
        raise ValueError("zero-length band")
    nx = -dy / length * width / 2.0
    ny = dx / length * width / 2.0
    pts = [
        (p1[0] + nx, p1[1] + ny),
        (p2[0] + nx, p2[1] + ny),
        (p2[0] - nx, p2[1] - ny),
        (p1[0] - nx, p1[1] - ny),
    ]
    if clamp_y is not None:
        y0, y1 = clamp_y
        pts = [(x, max(y0, min(y1, y))) for x, y in pts]
    return poly(pts)


def _arc_segments(
    cx: float, cy: float, rx: float, ry: float, start_deg: float, end_deg: float, count: int
) -> list[Segment]:
    a0 = math.radians(start_deg)
    a1 = math.radians(end_deg)
    da = (a1 - a0) / count
    k = (4.0 / 3.0) * math.tan(da / 4.0)
    segs: list[Segment] = []
    for i in range(count):
        t0 = a0 + da * i
        t1 = a0 + da * (i + 1)
        p1 = (cx + rx * math.cos(t0), cy + ry * math.sin(t0))
        p2 = (cx + rx * math.cos(t1), cy + ry * math.sin(t1))
        d0 = (-rx * math.sin(t0), ry * math.cos(t0))
        d1 = (-rx * math.sin(t1), ry * math.cos(t1))
        c1 = (p1[0] + k * d0[0], p1[1] + k * d0[1])
        c2 = (p2[0] - k * d1[0], p2[1] - k * d1[1])
        segs.append(("C", c1, c2, p2))
    return segs


def arc_band(
    cx: float,
    cy: float,
    rx: float,
    ry: float,
    bx: float,
    by: float,
    start_deg: float,
    end_deg: float,
    count: int,
    hole: bool = False,
) -> Contour:
    rx_in = max(rx - bx, 1.0)
    ry_in = max(ry - by, 1.0)
    start_pt = (cx + rx * math.cos(math.radians(start_deg)), cy + ry * math.sin(math.radians(start_deg)))
    inner_end = (
        cx + rx_in * math.cos(math.radians(end_deg)),
        cy + ry_in * math.sin(math.radians(end_deg)),
    )
    segs = _arc_segments(cx, cy, rx, ry, start_deg, end_deg, count)
    segs.append(("L", inner_end))
    segs.extend(_arc_segments(cx, cy, rx_in, ry_in, end_deg, start_deg, count))
    segs.append(("L", start_pt))
    c = ensure_ccw(Contour(start_pt, segs))
    return reverse_contour(c) if hole else c


def stroke_polyline_outline(points: list[Point], width: float, miter_limit: float = 3.0) -> Contour:
    pts = [(_pt(x), _pt(y)) for x, y in points]
    n = len(pts)
    if n < 2:
        raise ValueError("polyline needs >= 2 points")
    normals: list[Point] = []
    tangents: list[Point] = []
    for i in range(n):
        if i == 0:
            t = (pts[1][0] - pts[0][0], pts[1][1] - pts[0][1])
        elif i == n - 1:
            t = (pts[-1][0] - pts[-2][0], pts[-1][1] - pts[-2][1])
        else:
            a = (pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
            b = (pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1])
            la = math.hypot(*a) or 1.0
            lb = math.hypot(*b) or 1.0
            t = (a[0] / la + b[0] / lb, a[1] / la + b[1] / lb)
        lt = math.hypot(*t) or 1.0
        tangents.append((t[0] / lt, t[1] / lt))
    for i in range(n):
        tx, ty = tangents[i]
        normals.append((-ty, tx))
    left: list[Point] = []
    right: list[Point] = []
    half = width / 2.0
    for i in range(n):
        tx, ty = tangents[i]
        nx, ny = normals[i]
        scale = half
        if 0 < i < n - 1:
            prev = (pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
            prev_len = math.hypot(*prev) or 1.0
            pn = (-prev[1] / prev_len, prev[0] / prev_len)
            denom = nx * pn[0] + ny * pn[1]
            if abs(denom) > 1e-4:
                scale = min(half / abs(denom), half * miter_limit)
        left.append((pts[i][0] + nx * scale, pts[i][1] + ny * scale))
        right.append((pts[i][0] - nx * scale, pts[i][1] - ny * scale))
    return poly(left + list(reversed(right)))


def chevron(x_l: float, x_r: float, top_y: float, bottom_y: float, thickness: float) -> Contour:
    mid = (x_l + x_r) / 2.0
    inner_rise = thickness * (top_y - bottom_y) / ((x_r - x_l) / 2.0)
    return poly(
        [
            (x_l, top_y),
            (mid, bottom_y),
            (x_r, top_y),
            (x_r - thickness, top_y),
            (mid, bottom_y + inner_rise),
            (x_l + thickness, top_y),
        ]
    )


def inverted_chevron(x_l: float, x_r: float, top_y: float, bottom_y: float, thickness: float) -> Contour:
    mid = (x_l + x_r) / 2.0
    inner_drop = thickness * (top_y - bottom_y) / ((x_r - x_l) / 2.0)
    return poly(
        [
            (x_l, bottom_y),
            (mid, top_y),
            (x_r, bottom_y),
            (x_r - thickness, bottom_y),
            (mid, top_y - inner_drop),
            (x_l + thickness, bottom_y),
        ]
    )


# ---------------------------------------------------------------------------
# Glyph outline builders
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
        t = (weight - 300) / 400.0
        self.t = t
        self.s = 56.0 + 56.0 * t  # vertical stem width: 56 (Light) .. 112 (Bold)
        self.h = 46.0 + 50.0 * t  # horizontal stroke: 46 .. 96
        self.bar = self.h
        self.mark = 28.0 + 22.0 * t  # accent stroke thickness: 28 .. 50
        self.dot_r = max(26.0, self.s * 0.62)

    def adv(self, base: int) -> int:
        return int(round(base + 20.0 * self.t))


def _anchor_point(x: float, y: float, name: str, anchors: dict[str, Point]) -> None:
    anchors[name] = (_pt(x), _pt(y))


def build_base_glyphs(m: Metrics) -> dict[str, GlyphSpec]:
    s, h, t = m.s, m.h, m.t
    out: dict[str, GlyphSpec] = {}

    def add(
        name: str,
        adv: int,
        contours: list[Contour],
        anchors: dict[str, Point] | None = None,
        zero_width: bool = False,
        unicodes: list[int] | None = None,
    ) -> GlyphSpec:
        spec = GlyphSpec(
            name=name,
            advance=0 if zero_width else m.adv(adv),
            contours=contours,
            anchors=anchors or {},
            unicodes=unicodes or [],
            zero_width=zero_width,
        )
        out[name] = spec
        return spec

    # ---- Uppercase A-Z ----
    add(
        "A",
        640,
        [
            inverted_chevron(40, 600, 700, 0, s * 1.15),
            rect(158, 220, 482, 220 + h),
        ],
        {"top": (320, 740), "bottom": (320, -10)},
    )

    add(
        "B",
        m.adv(620),
        [
            d_shape(50, 520, 350, 700, 150),
            d_shape(50 + s, 520 - s, 350 + h / 2, 700 - h, 120, hole=True),
            d_shape(50, 540, 0, 350, 160),
            d_shape(50 + s, 540 - s, h, 350 - h / 2, 125, hole=True),
        ],
    )

    add("C", m.adv(650), [arc_band(325, 350, 285, 360, s, h, 40, 320, 4)])

    add(
        "D",
        m.adv(660),
        [
            d_shape(50, 610, 0, 700, 300),
            d_shape(50 + s, 610 - s, h, 700 - h, 240, hole=True),
        ],
        {"stroke": (100, 380)},
    )

    add(
        "E",
        m.adv(580),
        [
            rect(50, 0, 50 + s, 700),
            rect(50, 700 - h, 520, 700),
            rect(50, 350 - h / 2, 470, 350 + h / 2),
            rect(50, 0, 520, h),
        ],
        {"top": (290, 740), "bottom": (290, -10)},
    )

    add(
        "F",
        m.adv(560),
        [
            rect(50, 0, 50 + s, 700),
            rect(50, 700 - h, 510, 700),
            rect(50, 350 - h / 2, 460, 350 + h / 2),
        ],
    )

    add(
        "G",
        m.adv(670),
        [
            arc_band(335, 350, 290, 360, s, h, 45, 320, 4),
            rect(405, 330 - h / 2, 625, 330 + h / 2),
            rect(625 - h, 30, 625, 370),
        ],
    )

    add(
        "H",
        m.adv(680),
        [
            rect(50, 0, 50 + s, 700),
            rect(630 - s, 0, 630, 700),
            rect(50, 350 - h / 2, 630, 350 + h / 2),
        ],
    )

    add(
        "I",
        m.adv(260),
        [rect(130 - s / 2, 0, 130 + s / 2, 700)],
        {"top": (130, 740), "bottom": (130, -10)},
    )

    add(
        "J",
        m.adv(500),
        [
            rect(420 - s, 180, 420, 700),
            arc_band(270, 180, 150, 180, s, h, 0, -200, 4),
        ],
    )

    add(
        "K",
        m.adv(640),
        [
            rect(50, 0, 50 + s, 700),
            band((50 + s * 0.55, 350), (560, 700), s * 1.0, clamp_y=(0, 700)),
            band((250, 360), (590, 0), s * 1.0, clamp_y=(0, 700)),
        ],
    )

    add(
        "L",
        m.adv(540),
        [
            rect(50, 0, 50 + s, 700),
            rect(50, 0, 490, h),
        ],
    )

    add(
        "M",
        m.adv(800),
        [
            rect(40, 0, 40 + s, 700),
            rect(760 - s, 0, 760, 700),
            band((40 + s * 0.55, 700), (400, 90), s * 0.95, clamp_y=(0, 700)),
            band((760 - s * 0.55, 700), (400, 90), s * 0.95, clamp_y=(0, 700)),
        ],
    )

    add(
        "N",
        m.adv(680),
        [
            rect(50, 0, 50 + s, 700),
            rect(630 - s, 0, 630, 700),
            band((50 + s * 0.5, 700), (630 - s * 0.5, 0), s * 0.98, clamp_y=(0, 700)),
        ],
    )

    add(
        "O",
        m.adv(700),
        [
            oval(350, 350, 310, 360),
            oval(350, 350, 310 - s, 360 - h, hole=True),
        ],
        {"top": (350, 740), "bottom": (350, -10), "horn": (528, 645)},
    )

    add(
        "P",
        m.adv(620),
        [
            rect(50, 0, 50 + s, 700),
            d_shape(50, 580, 290, 700, 190),
            d_shape(50 + s, 580 - s, 290 + h / 2, 700 - h, 140, hole=True),
        ],
    )

    add(
        "Q",
        m.adv(720),
        [
            oval(350, 350, 310, 360),
            oval(350, 350, 310 - s, 360 - h, hole=True),
            band((440, 130), (640, -60), s * 1.0),
        ],
    )

    add(
        "R",
        m.adv(640),
        [
            rect(50, 0, 50 + s, 700),
            d_shape(50, 580, 320, 700, 190),
            d_shape(50 + s, 580 - s, 320 + h / 2, 700 - h, 140, hole=True),
            band((300, 340), (590, 0), s * 1.0, clamp_y=(0, 700)),
        ],
    )

    add(
        "S",
        m.adv(600),
        [
            stroke_polyline_outline(
                _sample_chain(
                    [
                        ((500, 600), (430, 705), (150, 705), (120, 560)),
                        ((120, 560), (95, 425), (170, 360), (300, 350)),
                        ((300, 350), (430, 340), (505, 290), (480, 150)),
                        ((480, 150), (455, 10), (160, 0), (100, 130)),
                    ],
                    6,
                ),
                s * 1.05,
            )
        ],
    )

    add(
        "T",
        m.adv(600),
        [
            rect(40, 700 - h, 560, 700),
            rect(300 - s / 2, 0, 300 + s / 2, 700),
        ],
        {"top": (300, 740), "bottom": (300, -10)},
    )

    add(
        "U",
        m.adv(680),
        [
            rect(50, 180, 50 + s, 700),
            rect(630 - s, 180, 630, 700),
            arc_band(340, 180, 290, 190, s, h, 180, 360, 4),
        ],
        {"top": (340, 740), "bottom": (340, -10), "horn": (620, 600)},
    )

    add("V", m.adv(640), [chevron(40, 600, 700, 0, s * 1.15)])

    add(
        "W",
        m.adv(880),
        [
            chevron(40, 450, 700, 0, s * 1.05),
            chevron(430, 840, 700, 0, s * 1.05),
        ],
    )

    add(
        "X",
        m.adv(640),
        [
            band((60, 700), (580, 0), s * 1.05, clamp_y=(0, 700)),
            band((580, 700), (60, 0), s * 1.05, clamp_y=(0, 700)),
        ],
    )

    add(
        "Y",
        m.adv(620),
        [
            band((50, 700), (310, 350), s * 1.0, clamp_y=(0, 700)),
            band((570, 700), (310, 350), s * 1.0, clamp_y=(0, 700)),
            rect(310 - s / 2, 0, 310 + s / 2, 380),
        ],
        {"top": (310, 740), "bottom": (310, -10)},
    )

    add(
        "Z",
        m.adv(600),
        [
            rect(50, 700 - h, 550, 700),
            rect(50, 0, 550, h),
            band((545, 680), (55, 20), s * 1.05, clamp_y=(0, 700)),
        ],
    )

    # ---- Lowercase a-z ----
    add(
        "a",
        m.adv(560),
        [
            oval(240, 260, 200, 250),
            oval(240, 260, 200 - s, 250 - h, hole=True),
            rect(420, 0, 420 + s, 520),
        ],
        {"top": (250, 560), "bottom": (250, -10)},
    )

    add(
        "b",
        m.adv(600),
        [
            rect(50, 0, 50 + s, 740),
            oval(300, 260, 220, 250),
            oval(300, 260, 220 - s, 250 - h, hole=True),
        ],
    )

    add("c", m.adv(540), [arc_band(280, 260, 230, 250, s, h, 45, 315, 4)])

    add(
        "d",
        m.adv(600),
        [
            rect(550 - s, 0, 550, 740),
            oval(300, 260, 220, 250),
            oval(300, 260, 220 - s, 250 - h, hole=True),
        ],
        {"stroke": (500, 280)},
    )

    add(
        "e",
        m.adv(580),
        [
            arc_band(290, 260, 240, 250, s, h, 0, 320, 4),
            rect(50, 260 - h / 2, 530, 260 + h / 2),
        ],
        {"top": (290, 560), "bottom": (290, -10)},
    )

    add(
        "f",
        m.adv(400),
        [
            rect(110, 0, 110 + s, 650),
            arc_band(270, 650, 160, 90, s, h * 0.85, 180, 40, 3),
            rect(40, 480 - h / 2, 330, 480 + h / 2),
        ],
    )

    add(
        "g",
        m.adv(600),
        [
            oval(280, 330, 210, 190),
            oval(280, 330, 210 - s, 190 - h, hole=True),
            rect(490 - s, -30, 490, 520),
            arc_band(320, -30, 170, 150, s, h, 0, -170, 3),
        ],
    )

    add(
        "h",
        m.adv(600),
        [
            rect(50, 0, 50 + s, 740),
            arc_band(300, 400, 250, 120, s, h, 180, 0, 2),
            rect(550 - s, 0, 550, 400),
        ],
    )

    i_anchors = {"top": (120, 560), "bottom": (120, -10)}
    add(
        "i",
        m.adv(240),
        [
            rect(120 - s / 2, 0, 120 + s / 2, 520),
            oval(120, 660, m.dot_r, m.dot_r),
        ],
        i_anchors,
    )
    add(
        "dotlessi",
        m.adv(240),
        [rect(120 - s / 2, 0, 120 + s / 2, 520)],
        i_anchors,
        unicodes=[0x0131],
    )

    add(
        "j",
        m.adv(300),
        [
            rect(190, -20, 190 + s, 520),
            arc_band(150, -20, 110, 160, s, h, 0, -165, 3),
            oval(190 + s / 2, 660, m.dot_r, m.dot_r),
        ],
    )

    add(
        "k",
        m.adv(560),
        [
            rect(50, 0, 50 + s, 740),
            band((50 + s * 0.5, 300), (480, 520), s * 0.98, clamp_y=(0, 520)),
            band((230, 330), (510, 0), s * 0.98, clamp_y=(0, 520)),
        ],
    )

    add("l", m.adv(240), [rect(120 - s / 2, 0, 120 + s / 2, 740)])

    rx2 = 200 + s / 2
    cx2 = 630 - s / 2
    add(
        "m",
        m.adv(880),
        [
            rect(50, 0, 50 + s, 390),
            arc_band(240, 390, 190, 130, s, h, 180, 0, 2),
            rect(430 - s, 0, 430, 390),
            arc_band(cx2, 390, rx2, 130, s, h, 180, 0, 2),
            rect(830 - s, 0, 830, 390),
        ],
    )

    add(
        "n",
        m.adv(600),
        [
            rect(50, 0, 50 + s, 390),
            arc_band(300, 390, 250, 130, s, h, 180, 0, 2),
            rect(550 - s, 0, 550, 390),
        ],
    )

    add(
        "o",
        m.adv(600),
        [
            oval(300, 260, 250, 260),
            oval(300, 260, 250 - s, 260 - h, hole=True),
        ],
        {"top": (300, 560), "bottom": (300, -10), "horn": (443, 473)},
    )

    add(
        "p",
        m.adv(600),
        [
            rect(50, -180, 50 + s, 520),
            oval(300, 260, 220, 250),
            oval(300, 260, 220 - s, 250 - h, hole=True),
        ],
    )

    add(
        "q",
        m.adv(600),
        [
            rect(550 - s, -180, 550, 520),
            oval(300, 260, 220, 250),
            oval(300, 260, 220 - s, 250 - h, hole=True),
        ],
    )

    add(
        "r",
        m.adv(420),
        [
            rect(50, 0, 50 + s, 390),
            arc_band(230, 390, 180, 130, s, h, 180, 30, 3),
        ],
    )

    add(
        "s",
        m.adv(520),
        [
            stroke_polyline_outline(
                _sample_chain(
                    [
                        ((420, 440), (380, 530), (130, 530), (110, 420)),
                        ((110, 420), (90, 330), (160, 285), (260, 270)),
                        ((260, 270), (360, 255), (440, 230), (420, 130)),
                        ((420, 130), (395, 0), (130, 0), (90, 100)),
                    ],
                    6,
                ),
                s * 1.05,
            )
        ],
    )

    add(
        "t",
        m.adv(400),
        [
            rect(100, 80, 100 + s, 680),
            arc_band(210, 80, 110, 80, s, h, 180, 360, 2),
            rect(40, 470 - h / 2, 350, 470 + h / 2),
        ],
    )

    add(
        "u",
        m.adv(600),
        [
            rect(50, 140, 50 + s, 520),
            rect(550 - s, 140, 550, 520),
            arc_band(300, 140, 250, 140, s, h, 180, 360, 2),
        ],
        {"top": (300, 560), "bottom": (300, -10), "horn": (545, 470)},
    )

    add("v", m.adv(560), [chevron(40, 520, 520, 0, s * 1.05)])

    add(
        "w",
        m.adv(780),
        [
            chevron(40, 400, 520, 0, s * 0.95),
            chevron(380, 740, 520, 0, s * 0.95),
        ],
    )

    add(
        "x",
        m.adv(560),
        [
            band((50, 520), (510, 0), s * 1.02, clamp_y=(0, 520)),
            band((510, 520), (50, 0), s * 1.02, clamp_y=(0, 520)),
        ],
    )

    add(
        "y",
        m.adv(560),
        [
            band((80, 520), (285, 120), s * 1.02, clamp_y=(0, 520)),
            band((480, 520), (170, -180), s * 1.02, clamp_y=(-200, 520)),
        ],
        {"top": (280, 560), "bottom": (370, -10)},
    )

    add(
        "z",
        m.adv(520),
        [
            rect(50, 520 - h, 470, 520),
            rect(50, 0, 470, h),
            band((460, 510), (60, 10), s * 1.0, clamp_y=(0, 520)),
        ],
    )

    # ---- Digits 0-9 (tabular 600) ----
    add(
        "zero",
        m.adv(600),
        [
            oval(300, 350, 240, 360),
            oval(300, 350, 240 - s, 360 - h, hole=True),
        ],
    )
    add(
        "one",
        m.adv(600),
        [
            rect(300 - s / 2, 0, 300 + s / 2, 700),
            band((185, 550), (300, 680), s * 0.85, clamp_y=(0, 700)),
        ],
    )
    add(
        "two",
        m.adv(600),
        [
            arc_band(300, 545, 205, 155, s, h, 170, -20, 3),
            band((480, 480), (120, 50), s * 0.98, clamp_y=(0, 700)),
            rect(60, 0, 540, h),
        ],
    )
    add(
        "three",
        m.adv(600),
        [
            arc_band(300, 535, 200, 165, s, h, 170, -35, 3),
            arc_band(300, 195, 200, 165, s, h, 35, -170, 3),
            rect(190, 320 - h / 2, 490, 320 + h / 2),
        ],
    )
    add(
        "four",
        m.adv(600),
        [
            rect(430 - s / 2, 0, 430 + s / 2, 700),
            band((430, 690), (90, 255), s * 0.95, clamp_y=(0, 700)),
            rect(60, 220, 540, 220 + h),
        ],
    )
    add(
        "five",
        m.adv(600),
        [
            rect(90, 700 - h, 520, 700),
            rect(90, 390, 90 + s, 700),
            rect(90, 390 - h / 2, 300, 390 + h / 2),
            arc_band(300, 220, 230, 190, s, h, 100, -150, 3),
        ],
    )
    add(
        "six",
        m.adv(600),
        [
            oval(300, 220, 230, 220),
            oval(300, 220, 230 - s, 220 - h, hole=True),
            arc_band(300, 470, 230, 230, s, h, 60, 240, 3),
        ],
    )
    add(
        "seven",
        m.adv(600),
        [
            rect(70, 700 - h, 530, 700),
            band((505, 680), (240, 0), s * 1.05, clamp_y=(0, 700)),
        ],
    )
    add(
        "eight",
        m.adv(600),
        [
            oval(300, 535, 190, 175),
            oval(300, 535, 190 - s, 175 - h, hole=True),
            oval(300, 175, 220, 185),
            oval(300, 175, 220 - s, 185 - h, hole=True),
        ],
    )
    add(
        "nine",
        m.adv(600),
        [
            oval(300, 480, 230, 220),
            oval(300, 480, 230 - s, 220 - h, hole=True),
            arc_band(300, 230, 230, 230, s, h, 60, -140, 3),
        ],
    )

    # ---- Punctuation ----
    dot_cy = m.dot_r
    add("period", m.adv(260), [oval(130, dot_cy, m.dot_r * 0.9, m.dot_r * 0.9)])
    add(
        "comma",
        m.adv(260),
        [
            oval(130, dot_cy, m.dot_r * 0.9, m.dot_r * 0.9),
            band((125, dot_cy * 0.6), (85, -90), s * 0.62),
        ],
    )
    add(
        "semicolon",
        m.adv(260),
        [
            oval(130, 360, m.dot_r * 0.85, m.dot_r * 0.85),
            oval(130, dot_cy, m.dot_r * 0.9, m.dot_r * 0.9),
            band((125, dot_cy * 0.6), (85, -90), s * 0.62),
        ],
    )
    add(
        "colon",
        m.adv(260),
        [
            oval(130, 360, m.dot_r * 0.85, m.dot_r * 0.85),
            oval(130, dot_cy, m.dot_r * 0.9, m.dot_r * 0.9),
        ],
    )
    add(
        "exclam",
        m.adv(280),
        [
            rect(140 - s * 0.43, 180, 140 + s * 0.43, 700),
            oval(140, 70, m.dot_r * 0.82, m.dot_r * 0.82),
        ],
    )
    add(
        "question",
        m.adv(560),
        [
            arc_band(280, 545, 185, 150, s, h, 170, -20, 3),
            band((430, 470), (300, 220), s * 0.95),
            oval(300, 70, m.dot_r * 0.82, m.dot_r * 0.82),
        ],
    )
    add("hyphen", m.adv(360), [rect(50, 320 - h / 2, 310, 320 + h / 2)])
    add("endash", m.adv(560), [rect(40, 320 - h / 2, 520, 320 + h / 2)])
    add("emdash", m.adv(1000), [rect(40, 320 - h / 2, 960, 320 + h / 2)])
    add("parenleft", m.adv(360), [arc_band(380, 350, 250, 360, s, h, 110, 250, 3)])
    add("parenright", m.adv(360), [arc_band(-20, 350, 250, 360, s, h, 70, -70, 3)])
    add(
        "bracketleft",
        m.adv(340),
        [
            rect(80, 0, 80 + s, 700),
            rect(80, 700 - h, 260, 700),
            rect(80, 0, 260, h),
        ],
    )
    add(
        "bracketright",
        m.adv(340),
        [
            rect(260 - s, 0, 260, 700),
            rect(80, 700 - h, 260, 700),
            rect(80, 0, 260, h),
        ],
    )
    brace_pts = [
        (300, 700),
        (220, 700),
        (190, 670),
        (190, 400),
        (140, 350),
        (190, 300),
        (190, 30),
        (220, 0),
        (300, 0),
    ]
    add("braceleft", m.adv(400), [stroke_polyline_outline(brace_pts, s * 0.92)])
    add(
        "braceright",
        m.adv(400),
        [stroke_polyline_outline([(400 - x, y) for x, y in brace_pts], s * 0.92)],
    )
    add(
        "quotedbl",
        m.adv(380),
        [
            rect(100, 480, 100 + s * 0.72, 700),
            rect(230, 480, 230 + s * 0.72, 700),
        ],
    )
    add("quotesingle", m.adv(220), [rect(110, 480, 110 + s * 0.72, 700)])
    add("slash", m.adv(440), [band((360, 700), (80, 0), s * 0.9, clamp_y=(0, 700))])

    add(
        "at",
        m.adv(800),
        [
            oval(400, 350, 330, 350),
            oval(400, 350, 330 - s * 0.72, 350 - h * 0.72, hole=True),
            oval(415, 340, 110, 130),
            oval(415, 340, 110 - s * 0.65, 130 - h * 0.65, hole=True),
            rect(500, 210, 500 + s * 0.75, 400),
        ],
    )

    bw = s * 0.8
    add(
        "numbersign",
        m.adv(620),
        [
            rect(170, 0, 170 + bw, 700),
            rect(390, 0, 390 + bw, 700),
            rect(80, 420 - h / 2, 560, 420 + h / 2),
            rect(80, 250 - h / 2, 560, 250 + h / 2),
        ],
    )

    add(
        "ampersand",
        m.adv(640),
        [
            oval(240, 530, 125, 155),
            oval(240, 530, 125 - s * 0.85, 155 - h * 0.85, hole=True),
            arc_band(290, 180, 205, 175, s, h, 120, 420, 4),
            band((330, 430), (560, 110), s * 0.95),
        ],
    )

    add(
        "plus",
        m.adv(520),
        [
            rect(60, 350 - h / 2, 460, 350 + h / 2),
            rect(260 - s / 2, 150, 260 + s / 2, 550),
        ],
    )
    add(
        "equal",
        m.adv(520),
        [
            rect(60, 390 - h / 2, 460, 390 + h / 2),
            rect(60, 230 - h / 2, 460, 230 + h / 2),
        ],
    )
    add(
        "percent",
        m.adv(720),
        [
            oval(200, 560, 110, 110),
            oval(200, 560, 110 - s * 0.78, 110 - h * 0.78, hole=True),
            oval(520, 140, 110, 110),
            oval(520, 140, 110 - s * 0.78, 110 - h * 0.78, hole=True),
            band((600, 650), (120, 50), s * 0.82),
        ],
    )
    add(
        "asterisk",
        m.adv(420),
        [
            band((210, 400), (210, 640), s * 0.68),
            band((90, 460), (330, 580), s * 0.68),
            band((90, 580), (330, 460), s * 0.68),
        ],
    )
    add("underscore", m.adv(560), [rect(20, -95, 540, -95 + h * 0.9)])
    add("space", m.adv(280), [])

    # ---- .notdef ----
    add(
        ".notdef",
        m.adv(600),
        [
            rect(60, 0, 540, 700),
            rect(120, 60, 480, 640, hole=True),
        ],
    )

    # ---- Combining marks (zero width, anchor-relative coordinates) ----
    mark_m = m.mark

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
        )

    add_mark(
        "gravecomb",
        [band((-50, 110), (50, 10), mark_m * 0.9)],
        {"_top": (0, 0)},
        0x0300,
    )
    add_mark(
        "acutecomb",
        [band((-50, 10), (50, 110), mark_m * 0.9)],
        {"_top": (0, 0)},
        0x0301,
    )
    add_mark(
        "circumflexcomb",
        [
            band((-68, 10), (0, 122), mark_m * 0.9),
            band((68, 10), (0, 122), mark_m * 0.9),
        ],
        {"_top": (0, 0), "top": (0, 155)},
        0x0302,
    )
    add_mark(
        "tildecomb",
        [
            stroke_polyline_outline(
                [(-72, 42), (-46, 86), (-16, 72), (14, 42), (44, 26), (70, 66)],
                mark_m * 0.85,
            )
        ],
        {"_top": (0, 0)},
        0x0303,
    )
    add_mark(
        "brevecomb",
        [arc_band(0, 105, 68, 92, mark_m * 1.35, mark_m * 0.95, 200, 340, 3)],
        {"_top": (0, 0), "top": (0, 120)},
        0x0306,
    )
    add_mark(
        "hookabovecomb",
        [
            stroke_polyline_outline(
                [(32, 18), (46, 68), (32, 108), (2, 120), (-34, 106), (-46, 76), (-32, 56)],
                mark_m * 0.85,
            )
        ],
        {"_top": (0, 0)},
        0x0309,
    )
    add_mark(
        "dotbelowcomb",
        [oval(0, -65, m.dot_r * 0.95, m.dot_r * 0.95)],
        {"_bottom": (0, 0)},
        0x0323,
    )
    add_mark(
        "horncomb",
        [
            stroke_polyline_outline(
                [(0, 0), (28, 42), (52, 88), (74, 118)],
                mark_m * 1.05,
            )
        ],
        {"_horn": (0, 0)},
        0x031B,
    )
    add_mark(
        "strokecomb",
        [rect(-90, -mark_m * 0.72, 90, mark_m * 0.72)],
        {"_stroke": (0, 0)},
    )

    return out


def _sample_chain(cubics: list[tuple[Point, Point, Point, Point]], steps: int) -> list[Point]:
    pts: list[Point] = []
    for idx, (p0, c1, c2, p3) in enumerate(cubics):
        if idx == 0:
            pts.append((_pt(p0[0]), _pt(p0[1])))
        for step in range(1, steps + 1):
            t = step / steps
            mt = 1 - t
            x = mt**3 * p0[0] + 3 * mt**2 * t * c1[0] + 3 * mt * t**2 * c2[0] + t**3 * p3[0]
            y = mt**3 * p0[1] + 3 * mt**2 * t * c1[1] + 3 * mt * t**2 * c2[1] + t**3 * p3[1]
            pts.append((_pt(x), _pt(y)))
    return pts


# ---------------------------------------------------------------------------
# Unicode mappings & Vietnamese composition
# ---------------------------------------------------------------------------


def build_unicode_map(
    base_glyphs: dict[str, GlyphSpec],
    viet: list[VietPreset],
    ascii_presets: dict[str, tuple[str, int]],
) -> dict[str, int]:
    mapping: dict[str, int] = {}
    # Basic latin A-Z a-z
    for i in range(26):
        mapping[chr(ord("A") + i)] = 0x41 + i
        mapping[chr(ord("a") + i)] = 0x61 + i
    # Digits & required punctuation read from the panel preset table
    wanted = set(" 0123456789" + PUNCTUATION_CHARS)
    for glyph_name, (char, cp) in ascii_presets.items():
        if char in wanted:
            mapping[glyph_name] = cp
    # Endash/emdash are not in the panel's punctuation preset table.
    mapping["endash"] = 0x2013
    mapping["emdash"] = 0x2014
    mapping["quotesingle"] = 0x0027
    for preset in viet:
        mapping[preset.glyph_name] = preset.codepoint
    # Filter to glyphs that actually exist (drop punctuation presets we didn't draw).
    return {name: cp for name, cp in mapping.items() if name in base_glyphs}


def build_vietnamese_glyphs(
    master_glyphs: dict[str, GlyphSpec],
    viet: list[VietPreset],
    marks: dict[str, dict[str, Point]],
) -> None:
    """Adds the 134 precomposed Vietnamese NFC glyphs as component composites."""
    for preset in viet:
        glyphs_map = master_glyphs
        base_name = "dotlessi" if preset.base == "i" else preset.base
        base = glyphs_map[base_name]
        components: list[tuple[str, float, float]] = [(base_name, 0.0, 0.0)]
        top_x, top_y = base.anchors.get("top", (base.advance / 2.0, 700.0 if base.name[:1].isupper() else 520.0))
        stack_x, stack_y = top_x, top_y
        bottom_x, bottom_y = base.anchors.get("bottom", (base.advance / 2.0, -10.0))
        used_top = False
        used_dotbelow = False

        for mark_name in preset.marks:
            mark_anchors = marks[mark_name]
            if mark_name == "dotbelowcomb":
                anchor = mark_anchors["_bottom"]
                components.append((mark_name, bottom_x - anchor[0], bottom_y - anchor[1]))
                used_dotbelow = True
            elif mark_name == "horncomb":
                hx, hy = base.anchors.get("horn", (base.advance * 0.85, 520.0))
                anchor = mark_anchors["_horn"]
                components.append((mark_name, hx - anchor[0], hy - anchor[1]))
            elif mark_name == "strokecomb":
                sx, sy = base.anchors.get("stroke", (base.advance * 0.25, 360.0))
                anchor = mark_anchors["_stroke"]
                components.append((mark_name, sx - anchor[0], sy - anchor[1]))
            else:
                anchor = mark_anchors["_top"]
                components.append((mark_name, stack_x - anchor[0], stack_y - anchor[1]))
                used_top = True
                # Structural marks carry a `top` anchor for stacking tone marks above.
                if "top" in mark_anchors:
                    tx, ty = mark_anchors["top"]
                    stack_x = stack_x + tx - anchor[0]
                    stack_y = stack_y + ty - anchor[1]

        anchors: dict[str, Point] = {}
        if used_top:
            anchors["top"] = (_pt(stack_x), _pt(stack_y + 30.0))
        else:
            anchors["top"] = (_pt(top_x), _pt(top_y))
        anchors["bottom"] = (
            _pt(bottom_x),
            _pt(bottom_y - (110.0 if used_dotbelow else 0.0)),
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
            "V": -72,
            "W": -58,
            "T": -66,
            "Y": -70,
            "public.kern2.a": -38,
            "public.kern2.o": -32,
        },
        "V": {
            "a": -55,
            "o": -50,
            "acircumflexacute": -46,
            "public.kern2.a": -50,
            "public.kern2.o": -46,
            "public.kern2.e": -42,
        },
        "W": {
            "a": -42,
            "o": -38,
            "public.kern2.a": -42,
            "public.kern2.o": -38,
            "public.kern2.e": -36,
        },
        "T": {
            "o": -56,
            "a": -50,
            "e": -48,
            "period": -60,
            "comma": -55,
            "public.kern2.a": -42,
            "public.kern2.o": -48,
            "public.kern2.e": -42,
        },
        "Y": {
            "public.kern2.a": -52,
            "public.kern2.o": -48,
            "public.kern2.e": -45,
        },
        "L": {"T": -60, "Y": -55},
        "P": {"period": -70, "comma": -64},
        "F": {"comma": -72, "period": -66},
        "public.kern1.A": {
            "public.kern2.a": -30,
            "public.kern2.o": -26,
            "public.kern2.e": -26,
        },
        "public.kern1.T": {"public.kern2.a": -35, "public.kern2.o": -40},
        "public.kern1.V": {"public.kern2.a": -40, "public.kern2.o": -36},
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
    font.info.versionMajor = 1
    font.info.versionMinor = 0
    font.info.copyright = "SCCTLM Sans Demo — synthetic geometric Vietnamese demo font"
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
            # Compare segment topology and point counts. Last segment closes to start.
            signatures[label][name] = (
                len(spec.contours),
                point_counts,
                contour_sig,
                tuple((base, ) for base, _, _ in spec.components),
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
        inst.filename = f"instances/SCCTLM_Sans_Demo-{style}.ufo"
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
        # The compiler writes its worked-on DesignSpace under tempfile.gettempdir();
        # keep it on the same drive as the project so fontTools can write relative
        # source paths (cross-drive relpath raises ValueError on Windows).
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

    otf_out = EXPORT_DIR / "SCCTLM_Sans_Demo-Regular.otf"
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
    # compile-family derives filenames from the family name (spaces -> hyphens).
    # Normalize to the documented SCCTLM_Sans_Demo-<Style>.otf names.
    family_files = sorted(family_tmp.glob("*.otf"))
    wanted_styles = {"Light", "Regular", "Bold"}
    moved: list[str] = []
    for src in family_files:
        style = src.stem.rsplit("-", 1)[-1]
        if style not in wanted_styles:
            continue
        dst = EXPORT_DIR / f"SCCTLM_Sans_Demo-{style}.otf"
        if dst.exists():
            dst.unlink()
        shutil.move(str(src), str(dst))
        moved.append(dst.name)
    shutil.rmtree(family_tmp, ignore_errors=True)
    if sorted(moved) != ["SCCTLM_Sans_Demo-Bold.otf", "SCCTLM_Sans_Demo-Light.otf", "SCCTLM_Sans_Demo-Regular.otf"]:
        raise RuntimeError(f"Unexpected family outputs: {moved}")
    results["familyFiles"] = moved
    if res_family.is_file():
        try:
            payload = json.loads(res_family.read_text(encoding="utf-8"))
            for output in payload.get("outputs", []):
                style = output.get("styleName") or Path(output.get("outputPath", "")).stem.rsplit("-", 1)[-1]
                normalized = EXPORT_DIR / f"SCCTLM_Sans_Demo-{style}.otf"
                if normalized.is_file():
                    output["outputPath"] = str(normalized)
            outputs = payload.get("outputs") or []
            if outputs:
                payload["primaryOutputPath"] = outputs[0]["outputPath"]
            res_family.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception:
            pass

    vf_out = EXPORT_DIR / "SCCTLM_Sans_Demo-VF.ttf"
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

    # Sanity: all 134 Vietnamese glyphs, all 8 Mn marks, numbered Latin coverage.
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
    parser = argparse.ArgumentParser(description="Build SCCTLM Sans Demo fixture font")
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
