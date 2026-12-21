import type {
  AiContour,
  AiGlyphUnit,
  AiPathPoint,
  FontContour,
  FontPoint,
  GuideLine,
  Vec2,
} from './types';

const GUIDE_TOLERANCE = 0.01;
const SIDE_BEARING_RATIO = 0.05;

export interface GuideMetricsOptions {
  unitsPerEm?: number;
  /** Illustrator em-box size in points. 1000 pt with 1000 UPM gives a 1:1 scale. */
  aiEmSize?: number;
}

export interface GuideMetrics {
  unitsPerEm: number;
  aiEmSize: number;
  /** Font units per Illustrator point. */
  scale: number;
  /** Illustrator y of the baseline. */
  baselineY: number;
  /** Illustrator x of the glyph origin. */
  originX: number;
  /** Advance width in font units, from the `advance` vertical guide. */
  advanceWidth: number | null;
  ascender: number | null;
  descender: number | null;
  xHeight: number | null;
  capHeight: number | null;
  warnings: string[];
}

export interface TransformResult {
  contours: FontContour[];
  advanceWidth: number;
  warnings: string[];
}

interface CubicNode {
  a: Vec2;
  l: Vec2;
  r: Vec2;
  smooth?: boolean;
}

interface CubicContour {
  nodes: CubicNode[];
  closed: boolean;
}

const HORIZONTAL_GUIDES: Record<string, true> = {
  baseline: true,
  ascender: true,
  descender: true,
  xheight: true,
  capheight: true,
};
const VERTICAL_GUIDES: Record<string, true> = {
  origin: true,
  advance: true,
};

function isFiniteVec(v: Vec2): boolean {
  return Number.isFinite(v[0]) && Number.isFinite(v[1]);
}

/**
 * Reads named guides from the SCCTLM_Guides layer into font metrics.
 * Degenerate (zero-length) guides and non-axis-aligned metric guides are ignored with a warning.
 */
export function extractGuideMetrics(
  guides: readonly GuideLine[],
  options: GuideMetricsOptions = {},
): GuideMetrics {
  const unitsPerEm = options.unitsPerEm ?? 1000;
  const aiEmSize = options.aiEmSize ?? 1000;
  if (!Number.isFinite(unitsPerEm) || unitsPerEm <= 0) {
    throw new RangeError('unitsPerEm must be a positive number');
  }
  if (!Number.isFinite(aiEmSize) || aiEmSize <= 0) {
    throw new RangeError('aiEmSize must be a positive number (zero-height em box is invalid)');
  }

  const warnings: string[] = [];
  const found = new Map<string, number>();

  for (const guide of guides) {
    const name = String(guide?.name ?? '').trim().toLowerCase();
    if (!name) continue;
    const isHorizontal = Object.prototype.hasOwnProperty.call(HORIZONTAL_GUIDES, name);
    const isVertical = Object.prototype.hasOwnProperty.call(VERTICAL_GUIDES, name);
    if (!isHorizontal && !isVertical) continue;

    if (!isFiniteVec(guide.from) || !isFiniteVec(guide.to)) {
      warnings.push(`Guide "${name}" has non-finite coordinates; ignored.`);
      continue;
    }
    const dx = guide.to[0] - guide.from[0];
    const dy = guide.to[1] - guide.from[1];
    if (Math.hypot(dx, dy) <= GUIDE_TOLERANCE) {
      warnings.push(`Guide "${name}" is degenerate (zero length); ignored.`);
      continue;
    }

    if (found.has(name)) {
      warnings.push(`Duplicate guide "${name}"; keeping the first one.`);
      continue;
    }

    if (isHorizontal) {
      if (Math.abs(dy) > GUIDE_TOLERANCE) {
        warnings.push(`Guide "${name}" is not horizontal; ignored.`);
        continue;
      }
      found.set(name, (guide.from[1] + guide.to[1]) / 2);
    } else {
      if (Math.abs(dx) > GUIDE_TOLERANCE) {
        warnings.push(`Guide "${name}" is not vertical; ignored.`);
        continue;
      }
      found.set(name, (guide.from[0] + guide.to[0]) / 2);
    }
  }

  const scale = unitsPerEm / aiEmSize;
  const baselineY = found.get('baseline') ?? 0;
  const originX = found.get('origin') ?? 0;

  let ascender = found.has('ascender') ? Math.round((found.get('ascender')! - baselineY) * scale) : null;
  let descender = found.has('descender') ? Math.round((found.get('descender')! - baselineY) * scale) : null;
  const xHeight = found.has('xheight') ? Math.round((found.get('xheight')! - baselineY) * scale) : null;
  const capHeight = found.has('capheight') ? Math.round((found.get('capheight')! - baselineY) * scale) : null;

  // Zero-height em-box guard: ascender must sit above descender.
  if (ascender !== null && descender !== null && ascender <= descender) {
    warnings.push('Ascender guide is not above descender; ascender/descender metrics ignored.');
    ascender = null;
    descender = null;
  }

  const advanceWidth = found.has('advance')
    ? Math.max(0, Math.round((found.get('advance')! - originX) * scale))
    : null;

  return {
    unitsPerEm,
    aiEmSize,
    scale,
    baselineY,
    originX,
    advanceWidth,
    ascender,
    descender,
    xHeight,
    capHeight,
    warnings,
  };
}

function roundPoint(p: Vec2, metrics: GuideMetrics): Vec2 {
  return [
    Math.round((p[0] - metrics.originX) * metrics.scale),
    Math.round((p[1] - metrics.baselineY) * metrics.scale),
  ];
}

function convertNode(p: AiPathPoint, metrics: GuideMetrics): CubicNode {
  return {
    a: roundPoint(p.a, metrics),
    l: roundPoint(p.l, metrics),
    r: roundPoint(p.r, metrics),
    smooth: p.smooth === true,
  };
}

function samePoint(a: Vec2, b: Vec2): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function segmentIsCurve(from: CubicNode, to: CubicNode): boolean {
  return !samePoint(from.a, from.r) || !samePoint(to.a, to.l);
}

function cubicAt(p0: Vec2, c1: Vec2, c2: Vec2, p1: Vec2, t: number): Vec2 {
  const mt = 1 - t;
  const a = mt * mt * mt;
  const b = 3 * mt * mt * t;
  const c = 3 * mt * t * t;
  const d = t * t * t;
  return [
    a * p0[0] + b * c1[0] + c * c2[0] + d * p1[0],
    a * p0[1] + b * c1[1] + c * c2[1] + d * p1[1],
  ];
}

function flattenContour(contour: CubicContour, steps = 8): Vec2[] {
  const { nodes } = contour;
  const n = nodes.length;
  if (n === 0) return [];
  const poly: Vec2[] = [nodes[0].a];
  const segmentCount = contour.closed ? n : n - 1;
  for (let i = 0; i < segmentCount; i++) {
    const from = nodes[i];
    const to = nodes[(i + 1) % n];
    if (segmentIsCurve(from, to)) {
      for (let s = 1; s <= steps; s++) {
        poly.push(cubicAt(from.a, from.r, to.l, to.a, s / steps));
      }
    } else {
      poly.push(to.a);
    }
  }
  // Drop the closing duplicate so ray casting sees a simple polygon.
  if (poly.length > 1 && samePoint(poly[0], poly[poly.length - 1])) poly.pop();
  return poly;
}

function polygonSignedArea(poly: readonly Vec2[]): number {
  let sum = 0;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % n];
    sum += x1 * y2 - x2 * y1;
  }
  return sum / 2;
}

function pointInPolygon(point: Vec2, poly: readonly Vec2[]): boolean {
  const [px, py] = point;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const crosses = yi > py !== yj > py;
    if (crosses && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function reverseContour(contour: CubicContour): CubicContour {
  return {
    closed: contour.closed,
    nodes: contour.nodes
      .slice()
      .reverse()
      .map((n) => ({ a: n.a, l: n.r, r: n.l, smooth: n.smooth })),
  };
}

// CFF/PostScript winding: outer contours counter-clockwise (positive area, y-up),
// holes clockwise. Nesting depth decides outer vs hole, so any input winding works.
function normalizeWinding(contours: CubicContour[], warnings: string[]): CubicContour[] {
  const polys = contours.map((c) => flattenContour(c));
  const result: CubicContour[] = [];

  for (let i = 0; i < contours.length; i++) {
    const contour = contours[i];
    const poly = polys[i];
    const area = polygonSignedArea(poly);
    if (!Number.isFinite(area) || Math.abs(area) < 1e-6) {
      warnings.push('Zero-area contour skipped.');
      continue;
    }

    let depth = 0;
    for (let j = 0; j < contours.length; j++) {
      if (i === j) continue;
      const otherPoly = polys[j];
      if (Math.abs(polygonSignedArea(otherPoly)) <= Math.abs(area)) continue;
      // Sample the middle of the first segment; anchors may sit on another boundary.
      let probe: Vec2;
      if (contour.nodes.length > 1) {
        const from = contour.nodes[0];
        const to = contour.nodes[1];
        probe = segmentIsCurve(from, to)
          ? cubicAt(from.a, from.r, to.l, to.a, 0.5)
          : [(from.a[0] + to.a[0]) / 2, (from.a[1] + to.a[1]) / 2];
      } else {
        probe = contour.nodes[0].a;
      }
      if (pointInPolygon(probe, otherPoly)) depth++;
    }

    const wantPositive = depth % 2 === 0;
    const isPositive = area > 0;
    result.push(isPositive === wantPositive ? contour : reverseContour(contour));
  }
  return result;
}

/**
 * Converts a closed cubic contour into GLIF point order: for every on-curve point,
 * its preceding off-curve controls come first; the controls wrapping into the first
 * point are emitted at the end of the list (per GLIF v2 convention for closed contours).
 */
function cubicToFontContour(contour: CubicContour): FontContour {
  const { nodes, closed } = contour;
  const n = nodes.length;
  const out: FontPoint[] = [];
  if (n === 0) return { points: out };

  const first = nodes[0];
  if (!closed) {
    out.push({ x: first.a[0], y: first.a[1], type: 'move', ...(first.smooth ? { smooth: true } : {}) });
    for (let i = 1; i < n; i++) {
      const from = nodes[i - 1];
      const to = nodes[i];
      if (segmentIsCurve(from, to)) {
        out.push({ x: from.r[0], y: from.r[1] });
        out.push({ x: to.l[0], y: to.l[1] });
        out.push({ x: to.a[0], y: to.a[1], type: 'curve', ...(to.smooth ? { smooth: true } : {}) });
      } else {
        out.push({ x: to.a[0], y: to.a[1], type: 'line', ...(to.smooth ? { smooth: true } : {}) });
      }
    }
    return { points: out };
  }

  const wrapCurved = segmentIsCurve(nodes[n - 1], first);
  out.push({
    x: first.a[0],
    y: first.a[1],
    type: wrapCurved ? 'curve' : 'line',
    ...(first.smooth ? { smooth: true } : {}),
  });
  for (let i = 1; i < n; i++) {
    const from = nodes[i - 1];
    const to = nodes[i];
    if (segmentIsCurve(from, to)) {
      out.push({ x: from.r[0], y: from.r[1] });
      out.push({ x: to.l[0], y: to.l[1] });
      out.push({ x: to.a[0], y: to.a[1], type: 'curve', ...(to.smooth ? { smooth: true } : {}) });
    } else {
      out.push({ x: to.a[0], y: to.a[1], type: 'line', ...(to.smooth ? { smooth: true } : {}) });
    }
  }
  if (wrapCurved) {
    out.push({ x: nodes[n - 1].r[0], y: nodes[n - 1].r[1] });
    out.push({ x: first.l[0], y: first.l[1] });
  }
  return { points: out };
}

function prepareContours(unit: AiGlyphUnit, metrics: GuideMetrics, warnings: string[]): CubicContour[] {
  const result: CubicContour[] = [];
  for (const contour of unit.contours ?? []) {
    if (!contour.closed) {
      warnings.push('Open path skipped; glyph contours must be closed.');
      continue;
    }
    if (!contour.points || contour.points.length < 2) {
      warnings.push('Contour with fewer than two points skipped.');
      continue;
    }
    const nodes = contour.points.map((p) => convertNode(p, metrics));
    // Drop duplicate trailing node that repeats the first node (Illustrator often emits it).
    if (nodes.length > 2 && samePoint(nodes[0].a, nodes[nodes.length - 1].a)) {
      const last = nodes[nodes.length - 1];
      const firstNode = nodes[0];
      const merged: CubicNode = {
        a: firstNode.a,
        l: last.l,
        r: firstNode.r,
        smooth: firstNode.smooth,
      };
      nodes[0] = merged;
      nodes.pop();
    }
    result.push({ nodes, closed: true });
  }
  return result;
}

function maxXOfContours(contours: readonly CubicContour[]): number {
  let maxX = 0;
  for (const contour of contours) {
    for (const p of flattenContour(contour, 6)) {
      if (p[0] > maxX) maxX = p[0];
    }
  }
  return maxX;
}

export function transformGlyphUnit(unit: AiGlyphUnit, metrics: GuideMetrics): TransformResult {
  const warnings: string[] = [...(unit.warnings ?? [])];
  const prepared = prepareContours(unit, metrics, warnings);
  const normalized = normalizeWinding(prepared, warnings);
  const contours = normalized.map(cubicToFontContour);

  let advanceWidth = metrics.advanceWidth;
  if (advanceWidth === null) {
    if (normalized.length === 0) {
      advanceWidth = Math.round(metrics.unitsPerEm / 2);
    } else {
      const maxX = maxXOfContours(normalized);
      advanceWidth = Math.max(0, Math.round(maxX + metrics.unitsPerEm * SIDE_BEARING_RATIO));
    }
  }

  return { contours, advanceWidth, warnings };
}

export interface AutoFit {
  /** True when the artwork was outside the guide frame and a fit was computed. */
  applied: boolean;
  /** Font units per Illustrator point used for the fit (equals metrics.scale when not applied). */
  scale: number;
  /** Factor relative to the guide scale (1 = no change). */
  factor: number;
  /** Metrics to use for one unit of the selection. */
  resolve: (unit: AiGlyphUnit) => GuideMetrics;
}

interface AiBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function unitBounds(unit: AiGlyphUnit): AiBounds | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const contour of unit.contours ?? []) {
    for (const p of contour.points ?? []) {
      if (!isFiniteVec(p.a)) continue;
      if (p.a[0] < minX) minX = p.a[0];
      if (p.a[1] < minY) minY = p.a[1];
      if (p.a[0] > maxX) maxX = p.a[0];
      if (p.a[1] > maxY) maxY = p.a[1];
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

/**
 * Makes artwork that is much smaller/larger than, or far away from, the guide frame usable:
 * the whole selection is scaled with ONE shared factor (so relative sizes stay correct) until
 * its height equals the cap height (width capped at 1.2 em); every unit sits on the shared
 * baseline with its left edge at a small left side bearing. Artwork already inside the guide
 * frame is left untouched (factor 1).
 */
export function createAutoFit(
  units: readonly AiGlyphUnit[],
  metrics: GuideMetrics,
  enabled = true,
): AutoFit {
  const identity: AutoFit = { applied: false, scale: metrics.scale, factor: 1, resolve: () => metrics };
  if (!enabled) return identity;

  const boxes = units.map(unitBounds);
  const valid = boxes.filter((b): b is AiBounds => b !== null);
  if (valid.length === 0) return identity;

  const union = valid.reduce((a, b) => ({
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  }));
  const height = union.maxY - union.minY;
  if (!(height > 0)) return identity;

  const upm = metrics.unitsPerEm;
  const top = metrics.baselineY + (metrics.ascender ?? upm * 0.8) / metrics.scale;
  const bottom = metrics.baselineY + (metrics.descender ?? -upm * 0.25) / metrics.scale;
  const emHeight = top - bottom;
  const inFrame =
    union.minY >= bottom - 0.1 * emHeight &&
    union.maxY <= top + 0.25 * emHeight &&
    height >= 0.2 * emHeight &&
    union.minX >= metrics.originX - 0.1 * emHeight;
  if (inFrame) return identity;

  const targetHeight = metrics.capHeight && metrics.capHeight > 0 ? metrics.capHeight : upm * 0.7;
  const widest = Math.max(...valid.map((b) => b.maxX - b.minX), 1e-6);
  const scale = Math.min(targetHeight / height, (upm * 1.2) / widest);
  const lsb = upm * SIDE_BEARING_RATIO;

  return {
    applied: true,
    scale,
    factor: scale / metrics.scale,
    resolve: (unit) => {
      const box = unitBounds(unit);
      if (!box) return metrics;
      return {
        ...metrics,
        scale,
        aiEmSize: upm / scale,
        baselineY: union.minY,
        originX: box.minX - lsb / scale,
        advanceWidth: null,
      };
    },
  };
}

/** Convenience helper for a raw Illustrator contour (no winding normalization). */
export function transformContourToFontPoints(contour: AiContour, metrics: GuideMetrics): FontContour {
  const nodes = contour.points.map((p) => convertNode(p, metrics));
  return cubicToFontContour({ nodes, closed: contour.closed });
}

