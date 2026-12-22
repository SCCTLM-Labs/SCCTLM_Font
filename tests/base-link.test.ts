import { describe, expect, it } from 'vitest';
import { accentsFromArtboard, dependentsOf, followBaseWidths, linkDependents, linkToBases } from '../src/core/base-link';
import { flattenGlyphContours, generateVietnameseGlyphs } from '../src/core/diacritic-composer';
import type { FontContour, UfoGlyph } from '../src/core/types';

const box = (x: number, y: number, w: number, h: number): FontContour => ({
  points: [
    { x, y, type: 'line' },
    { x: x + w, y, type: 'line' },
    { x: x + w, y: y + h, type: 'line' },
    { x, y: y + h, type: 'line' },
  ],
});
const glyph = (name: string, contours: FontContour[], advanceWidth = 600): UfoGlyph => ({
  name,
  advanceWidth,
  contours,
});

const a = glyph('a', [box(50, 0, 500, 400)]);
const aacute = glyph('aacute', [box(250, 500, 80, 120), box(-25, 0, 500, 400)]);

describe('base link', () => {
  it('links a hand-drawn accented glyph and follows later edits of the base', () => {
    const result = linkToBases([{ a, aacute }]);
    expect(result.linked).toEqual(['aacute']);
    const linked = result.changed[0].aacute;
    expect(linked.components).toEqual([{ base: 'a', xOffset: -75, yOffset: 0 }]);
    expect(linked.contours).toEqual([aacute.contours[0]]);

    const wider = glyph('a', [box(50, 0, 520, 420)], 640);
    const flat = flattenGlyphContours(linked, { a: wider, aacute: linked });
    expect(flat[1].points[2]).toMatchObject({ x: 495, y: 420 });
    const updates = followBaseWidths({ a, aacute: linked }, [wider]);
    expect(updates.find((g) => g.name === 'aacute')?.advanceWidth).toBe(640);
  });

  it('ignores an extra point left on a straight edge', () => {
    const extra = box(-25, 0, 500, 400);
    extra.points.splice(1, 0, { x: 200, y: 0, type: 'line' });
    const marked = glyph('aacute', [aacute.contours[0], extra]);
    expect(linkToBases([{ a, aacute: marked }]).linked).toEqual(['aacute']);
  });

  it('skips a glyph unless every master can be linked', () => {
    const other = glyph('aacute', [box(250, 500, 80, 120), box(0, 0, 300, 300)]);
    const result = linkToBases([{ a, aacute }, { a, aacute: other }]);
    expect(result.linked).toEqual([]);
    expect(result.skipped).toEqual(['aacute']);
  });

  it('reads only the accent back from an artboard that still shows the old letter', () => {
    const accents = accentsFromArtboard([aacute.contours[0]], [box(-25, 0, 500, 400), box(260, 540, 80, 120)]);
    expect(accents).toEqual([box(260, 540, 80, 120)]);
  });

  it('is not overwritten by "Tạo 134 chữ Tiếng Việt"', () => {
    const linked = linkToBases([{ a, aacute }]).changed[0].aacute;
    expect(generateVietnameseGlyphs({ a, aacute: linked }).preservedDirect).toContain('aacute');
  });
});

describe('editing a base letter', () => {
  it('links the accented letters that still hold the old shape, so they follow', () => {
    const e = glyph('e', [box(50, 0, 500, 400)]);
    const ecircumflex = glyph('ecircumflex', [box(20, 500, 200, 80), box(-25, 0, 500, 400)]);
    const ecircumflexacute = glyph('ecircumflexacute', [box(20, 500, 200, 80), box(100, 600, 60, 90), box(50, 0, 500, 400)]);
    const other = glyph('eacute', [box(100, 500, 60, 90), box(50, 0, 450, 400)]);
    const glyphs = { e, ecircumflex, ecircumflexacute, eacute: other, a, aacute };
    const link = linkDependents([glyphs], new Set(['e']));
    expect(link.linked.sort()).toEqual(['ecircumflex', 'ecircumflexacute']);
    expect(link.skipped).toEqual(['eacute']);

    const next = { ...glyphs, ...link.changed[0], e: glyph('e', [box(50, 0, 520, 430)]) };
    expect(dependentsOf(next, new Set(['e'])).sort()).toEqual(['ecircumflex', 'ecircumflexacute']);
    expect(flattenGlyphContours(next.ecircumflex, next)[1]!.points[2]).toMatchObject({ x: 495, y: 430 });
  });
});
