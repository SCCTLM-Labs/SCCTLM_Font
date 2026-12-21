import { describe, expect, it } from 'vitest';
import { autoFixWorkspaceState, checkCompatibility } from '../src/core/compatibility-checker';
import { sameOutline } from '../src/core/artboard-layout';
import type { UfoGlyph } from '../src/core/types';

const glyph = (points: [number, number][]): UfoGlyph => ({
  name: 'd',
  advanceWidth: 600,
  contours: [{ points: points.map(([x, y]) => ({ x, y, type: 'line' as const })) }],
});

// The second master has one extra point halfway up its right side.
const light = glyph([[0, 0], [100, 0], [100, 700], [0, 700]]);
const bold = glyph([[0, 0], [300, 0], [300, 350], [300, 700], [0, 700]]);

describe('redundant points', () => {
  it('are removed by Auto-Fix so both masters can interpolate', () => {
    const masters = [
      { name: 'Light', glyphs: { d: light } },
      { name: 'Bold', glyphs: { d: bold } },
    ];
    expect(checkCompatibility(masters as never).incompatibleGlyphs).toEqual(['d']);
    expect(checkCompatibility(masters as never).glyphs.d.fixable.autoFix).toBe(true);
    const fixed = autoFixWorkspaceState({ masters }).masters;
    expect(checkCompatibility(fixed as never).incompatibleGlyphs).toEqual([]);
    expect(fixed[1].glyphs.d.contours[0].points).toHaveLength(4);
  });

  it('do not count as a change when the artboard is read again', () => {
    const trimmed = glyph([[0, 0], [300, 0], [300, 700], [0, 700]]);
    expect(sameOutline(trimmed.contours, bold.contours)).toBe(true);
    expect(sameOutline(trimmed.contours, light.contours)).toBe(false);
  });
});
