import { describe, expect, it } from 'vitest';
import {
  extractGuideMetrics,
  transformContourToFontPoints,
  transformGlyphUnit,
} from '../src/core/coord-transform';
import type { AiContour, AiGlyphUnit, AiPathPoint, FontContour, GuideLine, Vec2 } from '../src/core/types';

function corner(x: number, y: number): AiPathPoint {
  return { a: [x, y], l: [x, y], r: [x, y] };
}

function smooth(anchor: Vec2, left: Vec2, right: Vec2): AiPathPoint {
  return { a: anchor, l: left, r: right, smooth: true };
}

function rect(x0: number, y0: number, x1: number, y1: number, clockwise = false): AiContour {
  const points = clockwise
    ? [corner(x0, y0), corner(x0, y1), corner(x1, y1), corner(x1, y0)]
    : [corner(x0, y0), corner(x1, y0), corner(x1, y1), corner(x0, y1)];
  return { closed: true, points };
}

function guide(name: string, from: Vec2, to: Vec2): GuideLine {
  return { name, from, to };
}

/** Reconstructs cubic nodes from GLIF point order (cyclic for closed contours). */
function glifToCubicNodes(points: FontContour['points']): Array<{ a: Vec2; l: Vec2; r: Vec2; type?: string }> {
  const n = points.length;
  const nodes: Array<{ a: Vec2; l: Vec2; r: Vec2; type?: string }> = [];
  const pointIndex: number[] = [];
  for (let i = 0; i < n; i++) {
    const p = points[i];
    if (p.type === undefined) continue;
    nodes.push({ a: [p.x, p.y], l: [p.x, p.y], r: [p.x, p.y], type: p.type });
    pointIndex.push(i);
  }
  const count = nodes.length;
  for (let k = 0; k < count; k++) {
    if (nodes[k].type !== 'curve') continue;
    const i = pointIndex[k];
    const c2 = points[(i - 1 + n) % n];
    const c1 = points[(i - 2 + n) % n];
    nodes[k].l = [c2.x, c2.y];
    nodes[(k - 1 + count) % count].r = [c1.x, c1.y];
  }
  return nodes;
}

function glifSignedArea(contour: FontContour): number {
  const nodes = glifToCubicNodes(contour.points);
  const n = nodes.length;
  const poly: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const from = nodes[i];
    const to = nodes[(i + 1) % n];
    if (from.type === 'curve' || to.type === 'curve') {
      for (let s = 0; s <= 8; s++) {
        const t = s / 8;
        const mt = 1 - t;
        poly.push([
          mt * mt * mt * from.a[0] + 3 * mt * mt * t * from.r[0] + 3 * mt * t * t * to.l[0] + t * t * t * to.a[0],
          mt * mt * mt * from.a[1] + 3 * mt * mt * t * from.r[1] + 3 * mt * t * t * to.l[1] + t * t * t * to.a[1],
        ]);
      }
    } else {
      poly.push(from.a);
    }
  }
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    sum += x1 * y2 - x2 * y1;
  }
  return sum / 2;
}

const metricGuides: GuideLine[] = [
  guide('baseline', [-100, 100], [2000, 100]),
  guide('origin', [50, -100], [50, 1200]),
  guide('advance', [650, -100], [650, 1200]),
  guide('ascender', [-100, 900], [2000, 900]),
  guide('descender', [-100, 50], [2000, 50]),
  guide('xheight', [-100, 600], [2000, 600]),
  guide('capheight', [-100, 800], [2000, 800]),
];

describe('coord-transform metric guides', () => {
  it('reads named guides and scales Illustrator points into font units', () => {
    const metrics = extractGuideMetrics(metricGuides, { unitsPerEm: 1000, aiEmSize: 1000 });
    expect(metrics.baselineY).toBe(100);
    expect(metrics.originX).toBe(50);
    expect(metrics.advanceWidth).toBe(600);
    expect(metrics.ascender).toBe(800);
    expect(metrics.descender).toBe(-50);
    expect(metrics.xHeight).toBe(500);
    expect(metrics.capHeight).toBe(700);
    expect(metrics.scale).toBe(1);
    expect(metrics.warnings).toEqual([]);

    const scaled = extractGuideMetrics(metricGuides, { unitsPerEm: 1000, aiEmSize: 500 });
    expect(scaled.scale).toBe(2);
    expect(scaled.advanceWidth).toBe(1200);
    expect(scaled.ascender).toBe(1600);
  });

  it('ignores degenerate zero-length guides and keeps the default baseline', () => {
    const metrics = extractGuideMetrics([
      guide('baseline', [100, 100], [100, 100]),
      guide('advance', [500, 200], [500, 200]),
    ]);
    expect(metrics.baselineY).toBe(0);
    expect(metrics.advanceWidth).toBeNull();
    expect(metrics.warnings.some((w) => /baseline.*degenerate/i.test(w))).toBe(true);
    expect(metrics.warnings.some((w) => /advance.*degenerate/i.test(w))).toBe(true);
  });

  it('rejects non-horizontal baseline guides and zero-height em boxes', () => {
    const nonHorizontal = extractGuideMetrics([guide('baseline', [0, 0], [100, 100])]);
    expect(nonHorizontal.baselineY).toBe(0);
    expect(nonHorizontal.warnings.some((w) => /not horizontal/i.test(w))).toBe(true);

    const collapsed = extractGuideMetrics([
      guide('ascender', [0, 500], [1000, 500]),
      guide('descender', [0, 500], [1000, 500]),
      guide('origin', [0, 0], [0, 1000]),
    ]);
    expect(collapsed.ascender).toBeNull();
    expect(collapsed.descender).toBeNull();
    expect(collapsed.warnings.some((w) => /not above descender/i.test(w))).toBe(true);

    expect(() => extractGuideMetrics([], { aiEmSize: 0 })).toThrow(RangeError);
    expect(() => extractGuideMetrics([], { unitsPerEm: 0 })).toThrow(RangeError);
  });
});

describe('coord-transform outlines', () => {
  const metrics = extractGuideMetrics(metricGuides);

  it('converts Illustrator coordinates to UPM, aligns baseline, and rounds to integers', () => {
    const unit: AiGlyphUnit = {
      kind: 'path',
      contours: [
        {
          closed: true,
          points: [
            corner(50.4, 100),
            corner(50.4, 800.6),
            corner(550, 800.6),
            corner(550, 100),
          ],
        },
      ],
    };
    const result = transformGlyphUnit(unit, metrics);
    expect(result.advanceWidth).toBe(600);
    expect(result.warnings).toEqual([]);
    expect(result.contours).toHaveLength(1);
    const onCurves = result.contours[0].points.filter((p) => p.type !== undefined).map((p) => [p.x, p.y]);
    expect(onCurves).toEqual(expect.arrayContaining([[0, 0], [0, 701], [500, 701], [500, 0]]));
    expect(result.contours[0].points.every((p) => Number.isInteger(p.x) && Number.isInteger(p.y))).toBe(true);
  });

  it('preserves cubic Bézier handles and smooth flags in GLIF order', () => {
    const contour: AiContour = {
      closed: true,
      points: [
        smooth([50, 100], [-50, 0], [150, 300]),
        smooth([450, 100], [350, 300], [550, 0]),
      ],
    };
    const fontContour = transformContourToFontPoints(contour, metrics);
    expect(fontContour.points).toEqual([
      { x: 0, y: 0, type: 'curve', smooth: true },
      { x: 100, y: 200 },
      { x: 300, y: 200 },
      { x: 400, y: 0, type: 'curve', smooth: true },
      { x: 500, y: -100 },
      { x: -100, y: -100 },
    ]);
  });

  it('normalizes CFF winding for compound and grouped paths (outer CCW, holes CW)', () => {
    const outerCW = rect(50, 100, 650, 800, true);
    const holeCCW = rect(150, 300, 550, 600, false);
    const compound: AiGlyphUnit = { kind: 'compound', contours: [outerCW, holeCCW] };
    const result = transformGlyphUnit(compound, metrics);
    expect(result.contours).toHaveLength(2);
    // transformGlyphUnit preserves input contour order: outer first, hole second.
    expect(glifSignedArea(result.contours[0])).toBeGreaterThan(0);
    expect(glifSignedArea(result.contours[1])).toBeLessThan(0);
    // Handles of straight edges stay on-curve lines.
    expect(result.contours[0].points.every((p) => p.type === 'line')).toBe(true);
  });

  it('handles disjoint group contours (glyph "i") as independent outer contours', () => {
    const group: AiGlyphUnit = {
      kind: 'group',
      contours: [rect(50, 100, 250, 800, true), rect(50, 850, 250, 1000, false)],
    };
    const result = transformGlyphUnit(group, metrics);
    expect(result.contours).toHaveLength(2);
    for (const contour of result.contours) expect(glifSignedArea(contour)).toBeGreaterThan(0);
  });

  it('normalizes curved contours without losing control points', () => {
    const circle = (cx: number, cy: number, r: number, clockwise: boolean): AiContour => {
      const k = 0.5522847498 * r;
      const pts: AiPathPoint[] = [
        smooth([cx + r, cy], [cx + r, cy - k], [cx + r, cy + k]),
        smooth([cx, cy + r], [cx + k, cy + r], [cx - k, cy + r]),
        smooth([cx - r, cy], [cx - r, cy + k], [cx - r, cy - k]),
        smooth([cx, cy - r], [cx - k, cy - r], [cx + k, cy - r]),
      ];
      return { closed: true, points: clockwise ? pts : pts.slice().reverse() };
    };
    const unit: AiGlyphUnit = { kind: 'compound', contours: [circle(350, 450, 250, true), circle(350, 450, 100, false)] };
    const result = transformGlyphUnit(unit, metrics);
    expect(result.contours).toHaveLength(2);
    expect(glifSignedArea(result.contours[0])).toBeGreaterThan(0);
    expect(glifSignedArea(result.contours[1])).toBeLessThan(0);
    const offCurves = result.contours[0].points.filter((p) => p.type === undefined);
    expect(offCurves).toHaveLength(8);
  });

  it('skips open and zero-area contours with warnings and never emits NaN', () => {
    const unit: AiGlyphUnit = {
      kind: 'path',
      contours: [
        { closed: false, points: [corner(50, 100), corner(250, 200)] },
        { closed: true, points: [corner(50, 100), corner(50, 100)] },
      ],
    };
    const result = transformGlyphUnit(unit, metrics);
    expect(result.contours).toEqual([]);
    expect(result.warnings.some((w) => /open path/i.test(w))).toBe(true);
    expect(result.warnings.some((w) => /zero-area/i.test(w))).toBe(true);
    expect(Number.isFinite(result.advanceWidth)).toBe(true);
    expect(result.advanceWidth).toBe(600);
  });

  it('derives a default advance width from the outline when no advance guide exists', () => {
    const noAdvance = extractGuideMetrics([guide('baseline', [0, 0], [1000, 0]), guide('origin', [0, -10], [0, 1000])]);
    const unit: AiGlyphUnit = { kind: 'path', contours: [rect(0, 0, 500, 700)] };
    const result = transformGlyphUnit(unit, noAdvance);
    expect(result.advanceWidth).toBe(550);
  });
});
