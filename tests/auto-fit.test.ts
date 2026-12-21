import { describe, expect, it } from 'vitest';
import { createAutoFit, extractGuideMetrics, transformGlyphUnit } from '../src/core/coord-transform';
import type { AiGlyphUnit, GuideLine } from '../src/core/types';

function rectUnit(x: number, y: number, w: number, h: number): AiGlyphUnit {
  const pt = (px: number, py: number) => ({ a: [px, py] as [number, number], l: [px, py] as [number, number], r: [px, py] as [number, number] });
  return {
    kind: 'path',
    contours: [{ closed: true, points: [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)] }],
  };
}

const guides: GuideLine[] = [
  { name: 'baseline', from: [0, 4097.5], to: [3000, 4097.5] },
  { name: 'origin', from: [0, 0], to: [0, 5000] },
  { name: 'advance', from: [3096, 0], to: [3096, 5000] },
  { name: 'ascender', from: [0, 4897.5], to: [3000, 4897.5] },
  { name: 'descender', from: [0, 3897.5], to: [3000, 3897.5] },
  { name: 'capheight', from: [0, 4797.5], to: [3000, 4797.5] },
];

describe('createAutoFit', () => {
  const metrics = extractGuideMetrics(guides);

  it('scales small artwork that sits far from the guides to cap height on the baseline', () => {
    const unit = rectUnit(177, 913, 147, 74);
    const fit = createAutoFit([unit], metrics);
    expect(fit.applied).toBe(true);
    const result = transformGlyphUnit(unit, fit.resolve(unit));
    const ys = result.contours.flatMap((c) => c.points.map((p) => p.y));
    const xs = result.contours.flatMap((c) => c.points.map((p) => p.x));
    expect(Math.min(...ys)).toBe(0);
    expect(Math.max(...ys)).toBeGreaterThan(500);
    expect(Math.max(...ys)).toBeLessThanOrEqual(700);
    expect(Math.min(...xs)).toBe(50);
    expect(result.advanceWidth).toBeLessThan(1400);
  });

  it('keeps one shared factor so relative sizes survive', () => {
    const tall = rectUnit(0, 0, 100, 100);
    const short = rectUnit(200, 0, 100, 50);
    const fit = createAutoFit([tall, short], metrics);
    const a = transformGlyphUnit(tall, fit.resolve(tall));
    const b = transformGlyphUnit(short, fit.resolve(short));
    const hA = Math.max(...a.contours.flatMap((c) => c.points.map((p) => p.y)));
    const hB = Math.max(...b.contours.flatMap((c) => c.points.map((p) => p.y)));
    expect(hA / hB).toBeCloseTo(2, 1);
  });

  it('leaves artwork that already fits the guide frame untouched', () => {
    const unit = rectUnit(100, 4097.5, 500, 700);
    const fit = createAutoFit([unit], metrics);
    expect(fit.applied).toBe(false);
    expect(fit.resolve(unit)).toBe(metrics);
  });

  it('can be disabled', () => {
    const unit = rectUnit(177, 913, 147, 74);
    expect(createAutoFit([unit], metrics, false).applied).toBe(false);
  });
});
