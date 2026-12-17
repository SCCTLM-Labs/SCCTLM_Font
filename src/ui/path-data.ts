import type { FontContour } from '../core/types';

function fmt(value: number): string {
  if (!Number.isFinite(value)) throw new RangeError('Non-finite outline coordinate');
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

/**
 * Builds an SVG path `d` string from GLIF-order contours using only validated finite
 * numbers. Never concatenates user-controlled text; safe to pass as a React prop.
 */
export function contoursToPathData(contours: readonly FontContour[]): string {
  const parts: string[] = [];
  for (const contour of contours) {
    const pts = contour.points;
    if (!pts || pts.length === 0) continue;
    const first = pts[0];
    // A GLIF contour starts on-curve; off-curve points must not be the first point.
    if (first.type === undefined) continue;
    parts.push(`M ${fmt(first.x)} ${fmt(first.y)}`);

    let pending: Array<{ x: number; y: number }> = [];
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i];
      if (p.type === undefined) {
        pending.push(p);
        continue;
      }
      if (pending.length === 2) {
        const c1 = pending[0];
        const c2 = pending[1];
        parts.push(`C ${fmt(c1.x)} ${fmt(c1.y)} ${fmt(c2.x)} ${fmt(c2.y)} ${fmt(p.x)} ${fmt(p.y)}`);
      } else {
        parts.push(`L ${fmt(p.x)} ${fmt(p.y)}`);
      }
      pending = [];
    }

    if (first.type !== 'move') {
      if (pending.length === 2) {
        const c1 = pending[0];
        const c2 = pending[1];
        parts.push(`C ${fmt(c1.x)} ${fmt(c1.y)} ${fmt(c2.x)} ${fmt(c2.y)} ${fmt(first.x)} ${fmt(first.y)}`);
      }
      parts.push('Z');
    }
  }
  return parts.join(' ');
}

export interface OutlineBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function contourBounds(contours: readonly FontContour[]): OutlineBounds | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let seen = false;
  for (const contour of contours) {
    for (const p of contour.points) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      seen = true;
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  return seen ? { minX, minY, maxX, maxY } : null;
}
