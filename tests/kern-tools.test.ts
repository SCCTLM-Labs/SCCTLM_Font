import { describe, expect, it } from 'vitest';
import { autoKernGroups, kernTarget, suggestKerning } from '../src/core/kern-tools';
import { lookupKerning } from '../src/core/glyph-layout';
import type { UfoGlyph } from '../src/core/types';

const shape = (name: string, advanceWidth: number, ...polygons: [number, number][][]): UfoGlyph => ({
  name,
  advanceWidth,
  contours: polygons.map((points) => ({ points: points.map(([x, y]) => ({ x, y, type: 'line' as const })) })),
});
const stem = (x: number, h: number): [number, number][] => [[x, 0], [x + 100, 0], [x + 100, h], [x, h]];

describe('kern groups', () => {
  const names = ['A', 'Aacute', 'V', 'O', 'Ohorn', 'Oacute'];

  it('carries an existing pair over to accented letters', () => {
    const { groups, kernings } = autoKernGroups(names, {}, [{ A: { V: -80 }, Aacute: { O: -5 } }]);
    expect(lookupKerning('Aacute', 'V', kernings[0], groups).value).toBe(-80);
    expect(lookupKerning('Aacute', 'O', kernings[0], groups).value).toBe(-5);
    // The horn changes the right side of O, not the left.
    expect(groups['public.kern1.O']).toEqual(['O', 'Oacute']);
    expect(groups['public.kern2.O']).toEqual(['O', 'Ohorn', 'Oacute']);
    // Running again changes nothing.
    expect(autoKernGroups(names, groups, kernings).added).toBe(0);
  });

  it('writes a drag to the group pair', () => {
    const { groups } = autoKernGroups(names, {}, [{}]);
    expect(kernTarget('Aacute', 'V', {}, groups)).toEqual(['public.kern1.A', 'V']);
    expect(kernTarget('Aacute', 'V', { Aacute: { V: -10 } }, groups)).toEqual(['Aacute', 'V']);
  });
});

describe('kern suggestions', () => {
  const glyphs = {
    H: shape('H', 400, stem(50, 700), stem(250, 700)),
    n: shape('n', 400, stem(50, 500), stem(250, 500)),
    x: shape('x', 400, stem(150, 500)),
    T: shape('T', 500, [[0, 600], [500, 600], [500, 700], [0, 700]], stem(200, 600)),
    o: shape('o', 400, stem(50, 500), stem(250, 500)),
  };

  it('tucks a letter under an overhang and leaves set pairs alone', () => {
    const [to] = suggestKerning(glyphs, {}, {});
    expect(to).toMatchObject({ left: 'T', right: 'o' });
    expect(to.value).toBeLessThan(-50);
    expect(suggestKerning(glyphs, { T: { o: -1 } }, {})).toEqual([]);
  });
});
