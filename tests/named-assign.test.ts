import { describe, expect, it } from 'vitest';
import { buildDirectGlyphsFromNames, codepointFromObjectName } from '../src/core/batch-assign';
import { extractGuideMetrics } from '../src/core/coord-transform';
import type { AiGlyphUnit } from '../src/core/types';

function rect(name: string, x: number, y: number, w: number, h: number): AiGlyphUnit {
  const pt = (px: number, py: number) => ({ a: [px, py] as [number, number], l: [px, py] as [number, number], r: [px, py] as [number, number] });
  return { kind: 'group', name, contours: [{ closed: true, points: [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)] }] };
}

describe('codepointFromObjectName', () => {
  it('reads uniXXXX, single chars and preset glyph names', () => {
    expect(codepointFromObjectName('uni1EF4')).toBe(0x1ef4);
    expect(codepointFromObjectName('A')).toBe(0x41);
    expect(codepointFromObjectName('Aacute')).toBe(0xc1);
    expect(codepointFromObjectName('  ')).toBeNull();
    expect(codepointFromObjectName('Layer 1')).toBeNull();
  });
});

describe('buildDirectGlyphsFromNames', () => {
  const metrics = extractGuideMetrics([]);

  it('scales so caps reach cap height and puts each row on its own baseline', () => {
    const units = [
      rect('uni0041', 100, 1000, 140, 70), // A, row 1
      rect('uni0042', 300, 1000, 140, 70), // B, row 1
      rect('uni0061', 100, 500, 100, 50), // a, row 2 (different baseline)
      rect('junk', 0, 0, 10, 10),
    ];
    const result = buildDirectGlyphsFromNames(units, metrics);
    expect(result.glyphs.map((g) => g.name)).toEqual(['A', 'B', 'a']);
    expect(result.skipped).toEqual(['junk']);
    for (const glyph of result.glyphs) {
      const ys = glyph.contours.flatMap((c) => c.points.map((p) => p.y));
      expect(Math.min(...ys)).toBe(0);
    }
    const aTop = Math.max(...result.glyphs[0].contours.flatMap((c) => c.points.map((p) => p.y)));
    expect(aTop).toBe(700);
  });
});
