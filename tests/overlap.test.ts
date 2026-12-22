import { describe, expect, it } from 'vitest';
import { analyzeContours } from '../src/core/compatibility-checker';
import { isNestedIn } from '../src/core/nesting';

type Pt = [number, number];
const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

describe('overlapping shapes', () => {
  const stem = rect(0, 0, 100, 700);

  it('does not treat a shape that pokes out as a counter', () => {
    expect(isNestedIn(rect(60, 0, 200, 80), stem)).toBe(false);
    // Mostly inside, only a tip sticks out.
    expect(isNestedIn(rect(20, 300, 110, 360), stem)).toBe(false);
    // Aligned edges, partly outside.
    expect(isNestedIn(rect(50, 0, 160, 700), rect(0, 0, 120, 700))).toBe(false);
    // Exact duplicate.
    expect(isNestedIn(stem, stem)).toBe(false);
  });

  it('still finds real counters, also ones touching the outline', () => {
    expect(isNestedIn(rect(20, 20, 80, 200), stem)).toBe(true);
    expect(isNestedIn(rect(0, 20, 80, 200), stem)).toBe(true);
  });

  it('notices an edge leaving a concave shape although its ends are inside', () => {
    const u: Pt[] = [[0, 0], [300, 0], [300, 300], [200, 300], [200, 100], [100, 100], [100, 300], [0, 300]];
    expect(isNestedIn(rect(40, 150, 260, 200), u)).toBe(false);
  });

  it('gives overlapping contours the same depth', () => {
    const points = (poly: Pt[]) => ({ points: poly.map(([x, y]) => ({ x, y, type: 'line' as const })) });
    expect(analyzeContours([points(stem), points(rect(60, 0, 200, 80))]).map((c) => c.depth)).toEqual([0, 0]);
    expect(analyzeContours([points(stem), points(rect(20, 20, 80, 200))]).map((c) => c.depth)).toEqual([0, 1]);
  });
});
