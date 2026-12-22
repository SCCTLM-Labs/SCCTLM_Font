import { describe, expect, it } from 'vitest';
import { composeVietnameseGlyph, flattenGlyphContours } from '../src/core/diacritic-composer';
import { adjustUpperMarks } from '../src/core/mark-scale';
import type { UfoGlyph } from '../src/core/types';
import { VIETNAMESE_PRESETS } from '../src/data/unicode-presets';

const rect = (x0: number, y0: number, x1: number, y1: number) => ({
  points: [
    { x: x0, y: y0, type: 'line' as const },
    { x: x1, y: y0, type: 'line' as const },
    { x: x1, y: y1, type: 'line' as const },
    { x: x0, y: y1, type: 'line' as const },
  ],
});
const glyph = (name: string, extra: Partial<UfoGlyph>): UfoGlyph => ({ name, advanceWidth: 600, contours: [], ...extra });

const A = glyph('A', { contours: [rect(100, 0, 500, 700)], anchors: [{ name: 'top', x: 300, y: 700 }] });
const acute = glyph('acutecomb', { contours: [rect(-50, 20, 50, 120)], anchors: [{ name: '_top', x: 0, y: 0 }] });
const bounds = (g: UfoGlyph, all: Record<string, UfoGlyph>) => {
  const p = flattenGlyphContours(g, all)[1]!.points;
  return [p[0]!.x, p[0]!.y, p[2]!.x, p[2]!.y];
};

const half = { scale: 0.5, dx: 0, dy: 0, moveDot: false };

describe('adjustUpperMarks', () => {
  it('shrinks a drawn accent around its foot and leaves the letter and lowercase alone', () => {
    const glyphs = {
      A,
      Aacute: glyph('Aacute', { contours: [rect(100, 0, 500, 700), rect(250, 720, 350, 820)] }),
      a: glyph('a', { contours: [rect(100, 0, 500, 500)] }),
      aacute: glyph('aacute', { contours: [rect(100, 0, 500, 500), rect(250, 520, 350, 620)] }),
    };
    const { updated } = adjustUpperMarks(glyphs, half);
    expect(updated.map((g) => g.name)).toEqual(['Aacute']);
    expect(bounds(updated[0]!, glyphs)).toEqual([275, 720, 325, 770]);
    expect(updated[0]!.contours[0]).toEqual(glyphs.Aacute.contours[0]);
  });

  it('scales a mark component, and composing again keeps the size', () => {
    const entry = VIETNAMESE_PRESETS.find((e) => e.glyphName === 'Aacute')!;
    const glyphs: Record<string, UfoGlyph> = { A, acutecomb: acute };
    glyphs.Aacute = composeVietnameseGlyph(entry, glyphs).glyph!;
    expect(bounds(glyphs.Aacute!, glyphs)).toEqual([250, 720, 350, 820]);
    const resized = adjustUpperMarks(glyphs, half).updated[0]!;
    expect(resized.components![1]).toMatchObject({ base: 'acutecomb', xScale: 0.5, yScale: 0.5 });
    expect(bounds(resized, glyphs)).toEqual([275, 720, 325, 770]);
    const again = composeVietnameseGlyph(entry, glyphs, resized).glyph!;
    expect(again.components![1]).toMatchObject({ xScale: 0.5, yScale: 0.5, xOffset: 300, yOffset: 700 });
  });

  it('moves marks, keeps moving one already on the letter, and survives composing again', () => {
    const entry = VIETNAMESE_PRESETS.find((e) => e.glyphName === 'Aacute')!;
    const glyphs: Record<string, UfoGlyph> = { A, acutecomb: acute };
    glyphs.Aacute = composeVietnameseGlyph(entry, glyphs).glyph!;
    const move = { scale: 1, dx: 10, dy: -40, moveDot: false };
    glyphs.Aacute = adjustUpperMarks(glyphs, move).updated[0]!;
    expect(bounds(glyphs.Aacute!, glyphs)).toEqual([260, 680, 360, 780]);
    expect(bounds(composeVietnameseGlyph(entry, glyphs, glyphs.Aacute).glyph!, glyphs)).toEqual([260, 680, 360, 780]);
    glyphs.Aacute = adjustUpperMarks(glyphs, move).updated[0]!;
    expect(bounds(glyphs.Aacute!, glyphs)).toEqual([270, 640, 370, 740]);
  });

  it('moves the dot below only when asked', () => {
    const glyphs = { A, Adotbelow: glyph('Adotbelow', { contours: [rect(100, 0, 500, 700), rect(280, -120, 320, -60)] }) };
    const move = { scale: 1, dx: 0, dy: -10, moveDot: false };
    expect(adjustUpperMarks(glyphs, move).updated).toEqual([]);
    expect(adjustUpperMarks(glyphs, { ...move, moveDot: true }).updated[0]!.contours[1]!.points[0]!.y).toBe(-130);
  });

  it('leaves Ơ alone unless asked, and never touches the horn', () => {
    const O = glyph('O', { contours: [rect(100, 0, 600, 700)] });
    const horncomb = glyph('horncomb', { contours: [rect(0, 0, 150, 200)] });
    const Ohornacute = glyph('Ohornacute', {
      contours: [rect(300, 720, 400, 820)],
      components: [{ base: 'O' }, { base: 'horncomb', xOffset: 520, yOffset: 540 }],
    });
    const glyphs = { O, horncomb, Ohornacute };
    expect(adjustUpperMarks(glyphs, half).updated).toEqual([]);
    const done = adjustUpperMarks(glyphs, { ...half, hornLetters: true }).updated[0]!;
    expect(done.components).toEqual(Ohornacute.components);
    expect(done.contours[0]!.points[2]).toMatchObject({ x: 375, y: 770 });
  });
});
