// One-artboard-per-glyph workflow: shared layout.
// Geometry (width, height, originX, baseline, gap) is in Illustrator points; metrics
// (ascender ... defaultAdvance) are in font units; `scale` is points per font unit.
// A 400 x 500 pt artboard therefore spans 2000 x 2500 units (1000 UPM, em box = 200 pt).
// The host creates artboards with exactly this geometry; the panel reads them back with it.

import { withoutRedundantPoints } from './redundant-points';
import type { AiGlyphUnit, FontContour, UfoGlyph } from './types';
import { transformGlyphUnit, type GuideMetrics } from './coord-transform';

export interface GlyphArtboardLayout {
  width: number;
  height: number;
  /** Distance (pt) from the artboard's left edge to the glyph origin. */
  originX: number;
  /** Distance (pt) from the artboard's bottom edge to the baseline. */
  baseline: number;
  /** Illustrator points per font unit. */
  scale: number;
  ascender: number;
  descender: number;
  xHeight: number;
  capHeight: number;
  gap: number;
  columns: number;
  defaultAdvance: number;
}

export const GLYPH_ARTBOARD_LAYOUT: GlyphArtboardLayout = {
  width: 400,
  height: 500,
  originX: 30,
  baseline: 170,
  scale: 0.2,
  ascender: 800,
  descender: -200,
  xHeight: 500,
  capHeight: 700,
  gap: 20,
  columns: 12,
  defaultAdvance: 600,
};

export interface ArtboardRead {
  name: string;
  /** [left, top, right, bottom], Illustrator document coordinates (y-up). */
  rect: [number, number, number, number];
  /** X of the draggable advance guide, or null. */
  advanceX: number | null;
  unit: AiGlyphUnit | null;
}

/** Metrics for one artboard: baseline/origin/scale from the fixed layout. */
export function artboardMetrics(
  board: Pick<ArtboardRead, 'rect' | 'advanceX'>,
  layout: GlyphArtboardLayout = GLYPH_ARTBOARD_LAYOUT,
): GuideMetrics {
  const originX = board.rect[0] + layout.originX;
  const baselineY = board.rect[3] + layout.baseline;
  const unitsPerPt = 1 / layout.scale;
  return {
    unitsPerEm: 1000,
    aiEmSize: 1000 * layout.scale,
    scale: unitsPerPt,
    baselineY,
    originX,
    advanceWidth: board.advanceX === null ? null : Math.max(0, Math.round((board.advanceX - originX) * unitsPerPt)),
    ascender: layout.ascender,
    descender: layout.descender,
    xHeight: layout.xHeight,
    capHeight: layout.capHeight,
    warnings: [],
  };
}

function samePointSet(a: FontContour, b: FontContour): boolean {
  if (a.points.length !== b.points.length) return false;
  const used = new Array<boolean>(b.points.length).fill(false);
  return a.points.every((p) => {
    const index = b.points.findIndex(
      (q, i) => !used[i] && Math.abs(p.x - q.x) <= 1 && Math.abs(p.y - q.y) <= 1,
    );
    if (index < 0) return false;
    used[index] = true;
    return true;
  });
}

/**
 * True when two outlines have the same points (within 1 unit); used to keep untouched glyphs.
 * Contour order and start point are ignored: Illustrator returns paths in its own stacking order.
 */
export function sameOutline(first: readonly FontContour[], second: readonly FontContour[]): boolean {
  // Points in the middle of a straight edge (which Auto-Fix may remove) do not change the shape.
  const a = first.map(withoutRedundantPoints);
  const b = second.map(withoutRedundantPoints);
  if (a.length !== b.length) return false;
  const used = new Array<boolean>(b.length).fill(false);
  return a.every((contour) => {
    const index = b.findIndex((other, i) => !used[i] && samePointSet(contour, other));
    if (index < 0) return false;
    used[index] = true;
    return true;
  });
}

/**
 * Space glyphs have no outline, so their width comes from the advance guide alone.
 * Returns null for any other empty artboard (still to be drawn).
 */
export function readSpaceGlyph(board: ArtboardRead, codepoint: number): UfoGlyph | null {
  if (board.unit || (codepoint !== 0x20 && codepoint !== 0xa0)) return null;
  const advanceWidth = artboardMetrics(board).advanceWidth;
  if (advanceWidth === null) return null;
  return {
    name: codepoint === 0x20 ? 'space' : 'uni00A0',
    unicodes: [codepoint],
    advanceWidth,
    contours: [],
  };
}

export interface ArtboardGlyphResult {
  contours: FontContour[];
  advanceWidth: number;
  warnings: string[];
}

export function readArtboardGlyph(board: ArtboardRead, layout: GlyphArtboardLayout = GLYPH_ARTBOARD_LAYOUT): ArtboardGlyphResult | null {
  if (!board.unit) return null;
  return transformGlyphUnit(board.unit, artboardMetrics(board, layout));
}
