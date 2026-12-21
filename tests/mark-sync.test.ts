import { describe, expect, it } from 'vitest';
import { syncMark } from '../src/core/mark-sync';
import type { FontContour, UfoGlyph } from '../src/core/types';

const box = (x: number, y: number, w: number, h: number): FontContour => ({
  points: [
    { x, y, type: 'line' },
    { x: x + w, y, type: 'line' },
    { x: x + w, y: y + h, type: 'line' },
    { x, y: y + h, type: 'line' },
  ],
});
const glyph = (name: string, ...contours: FontContour[]): UfoGlyph => ({ name, advanceWidth: 600, contours });

const letter = box(0, 0, 500, 400);
const oldHat = box(100, 500, 200, 80);
const acute = box(150, 620, 60, 100);
const newHat = box(120, 520, 240, 60);

describe('mark sync', () => {
  const glyphs = {
    a: glyph('a', letter),
    acircumflex: glyph('acircumflex', letter, newHat),
    ocircumflex: glyph('ocircumflex', letter, oldHat),
    ocircumflexacute: glyph('ocircumflexacute', acute, oldHat, letter),
    Ocircumflex: glyph('Ocircumflex', letter, oldHat),
  };

  it('replaces the circumflex in place and leaves the tone and other case alone', () => {
    const { updated } = syncMark(glyphs, 'acircumflex');
    expect(updated.map((g) => g.name).sort()).toEqual(['ocircumflex', 'ocircumflexacute']);
    const stacked = updated.find((g) => g.name === 'ocircumflexacute')!;
    // New shape, centred where the old hat was, same bottom edge; tone and letter untouched.
    expect(stacked.contours).toEqual([acute, box(80, 500, 240, 60), letter]);
  });

  it('refuses a source with two marks', () => {
    expect(syncMark(glyphs, 'ocircumflexacute').error).toBeDefined();
  });
});
