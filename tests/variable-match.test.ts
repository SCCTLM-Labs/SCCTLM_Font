import { describe, expect, it } from 'vitest';
import type { MasterFontData } from '../src/core/compatibility-checker';
import { limitAxesToMasters, DEFAULT_WEIGHT_AXIS } from '../src/core/designspace-store';
import type { FontContour, UfoGlyph } from '../src/core/types';
import { keepContourOrder, matchGlyph, matchSummary } from '../src/core/variable-match';

const line = (x: number, y: number) => ({ x, y, type: 'line' as const });
const square = (size: number): FontContour => ({
  points: [line(0, 0), line(size, 0), line(size, size), line(0, size)],
});
const glyph = (contours: FontContour[]): UfoGlyph => ({ name: 'o', advanceWidth: 500, contours });
const masters = (light: FontContour[], bold: FontContour[]) => [
  { name: 'Light', glyphs: { o: glyph(light) } },
  { name: 'Bold', glyphs: { o: glyph(bold) } },
];

describe('matchGlyph', () => {
  it('matches two drawings with the same points', () => {
    expect(matchGlyph('o', masters([square(100)], [square(200)]))).toEqual({ matched: true, details: [] });
    expect(matchSummary(['o'], masters([square(100)], [square(200)]))).toContain('đã khớp');
  });

  it('names the contour and the point counts that differ', () => {
    const extra: FontContour = { points: [line(0, 0), line(200, 0), line(200, 200), line(100, 260), line(0, 200)] };
    const match = matchGlyph('o', masters([square(100)], [extra]));
    expect(match.matched).toBe(false);
    expect(match.details.join(' ')).toContain('Light 4 điểm, Bold 5 điểm');
    expect(matchSummary(['o'], masters([square(100)], [extra]))).toContain('CHƯA khớp');
  });

  it('says which master has no drawing', () => {
    const only: MasterFontData[] = [
      { name: 'Light', glyphs: { o: glyph([square(100)]) } },
      { name: 'Bold', glyphs: {} },
    ];
    expect(matchGlyph('o', only).details[0]).toContain('Bold');
  });
});

describe('limitAxesToMasters', () => {
  it('stops the axis at the lightest and heaviest master', () => {
    const [axis] = limitAxesToMasters(
      [{ ...DEFAULT_WEIGHT_AXIS }],
      [{ location: { wght: 300 } }, { location: { wght: 700 } }],
    );
    expect(axis).toMatchObject({ min: 300, default: 400, max: 700 });
  });

  it('pulls the default inside and keeps an axis with one position', () => {
    const [moved] = limitAxesToMasters(
      [{ ...DEFAULT_WEIGHT_AXIS }],
      [{ location: { wght: 500 } }, { location: { wght: 900 } }],
    );
    expect(moved).toMatchObject({ min: 500, default: 500, max: 900 });
    const [kept] = limitAxesToMasters([{ ...DEFAULT_WEIGHT_AXIS }], [{ location: { wght: 400 } }]);
    expect(kept).toMatchObject({ min: 100, max: 900 });
  });
});

describe('keepContourOrder', () => {
  const box = (x: number, y: number, size: number): FontContour => ({
    points: [line(x, y), line(x + size, y), line(x + size, y + size), line(x, y + size)],
  });
  const body = box(0, 0, 300);
  const mark = box(100, 400, 80);

  it('restores the old order after the paths come back the other way round', () => {
    const editedMark = box(110, 410, 80);
    expect(keepContourOrder([body, mark], [editedMark, body])).toEqual([body, editedMark]);
  });

  it('leaves a glyph whose number of contours changed', () => {
    expect(keepContourOrder([body], [mark, body])).toEqual([mark, body]);
  });
});
describe('many stray points', () => {
  // Every edge of the light square carries two extra points; the bold one has none.
  const busy: FontContour = {
    points: [
      line(0, 0), line(30, 0), line(60, 0), line(100, 0), line(100, 30), line(100, 60),
      line(100, 100), line(60, 100), line(30, 100), line(0, 100), line(0, 60), line(0, 30),
    ],
  };

  it('are reported as fixable', () => {
    expect(matchGlyph('o', masters([busy], [square(200)])).details[0]).toContain('Light có 8 điểm thừa');
  });
});
