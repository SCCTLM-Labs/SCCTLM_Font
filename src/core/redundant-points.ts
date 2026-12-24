// A point sitting in the middle of a straight edge does not change the shape, but it breaks
// variable font export when only one master has it.

import type { FontContour, FontPoint } from './types';

/** Indices of the points that lie on the straight line between their neighbours. */
export function redundantPoints(points: readonly FontPoint[]): number[] {
  const n = points.length;
  if (n < 4) return [];
  return points.flatMap((p, i) => {
    const a = points[(i - 1 + n) % n];
    const b = points[(i + 1) % n];
    if (p.type !== 'line' || b.type !== 'line' || a.type === undefined) return [];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length === 0) return [];
    const off = Math.abs(dx * (p.y - a.y) - dy * (p.x - a.x)) / length;
    const along = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (length * length);
    return off <= 0.5 && along > 0 && along < 1 ? [i] : [];
  });
}

export function withoutRedundantPoints(contour: FontContour): FontContour {
  const drop = new Set(redundantPoints(contour.points));
  return drop.size === 0 ? contour : { ...contour, points: contour.points.filter((_, i) => !drop.has(i)) };
}

/** Positions inside the contour's own box, so a light and a bold shape can be compared. */
function normalized(points: readonly FontPoint[]): [number, number][] {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const left = Math.min(...xs);
  const bottom = Math.min(...ys);
  const width = Math.max(...xs) - left || 1;
  const height = Math.max(...ys) - bottom || 1;
  return points.map((p) => [(p.x - left) / width, (p.y - bottom) / height]);
}

/** Smallest total distance over all start points, for two outlines of equal length. */
function mismatch(a: readonly FontPoint[], b: readonly FontPoint[]): number {
  const from = normalized(a);
  const to = normalized(b);
  let best = Infinity;
  for (let k = 0; k < to.length; k++) {
    const total = from.reduce((sum, [x, y], i) => {
      const [u, v] = to[(i + k) % to.length];
      return sum + (x - u) ** 2 + (y - v) ** 2;
    }, 0);
    best = Math.min(best, total);
  }
  return best;
}

/**
 * Removes redundant points from the longer contour until both have the same number of points,
 * picking the ones without a counterpart. Returns the input when that is not possible.
 */
export function balancePoints(a: FontContour, b: FontContour): [FontContour, FontContour] {
  const aLonger = a.points.length > b.points.length;
  const long = aLonger ? a : b;
  const short = aLonger ? b : a;
  const extra = long.points.length - short.points.length;
  const candidates = redundantPoints(long.points);
  if (extra === 0 || candidates.length < extra) return [a, b];
  // Dropping every stray point is unambiguous however many there are. Having to choose among
  // many means the two shapes are really drawn differently.
  if (extra > 3 && candidates.length !== extra) return [a, b];

  let best: FontPoint[] | null = null;
  let bestScore = Infinity;
  const choose = (from: number, picked: number[]) => {
    if (picked.length === extra) {
      const points = long.points.filter((_, i) => !picked.includes(i));
      const score = mismatch(short.points, points);
      if (score < bestScore) {
        bestScore = score;
        best = points;
      }
      return;
    }
    for (let i = from; i < candidates.length; i++) choose(i + 1, [...picked, candidates[i]]);
  };
  choose(0, []);
  const trimmed = { ...long, points: best! };
  return aLonger ? [trimmed, b] : [a, trimmed];
}
