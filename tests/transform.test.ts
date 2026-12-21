import { describe, expect, it } from 'vitest';
import { findBeaks, findSerifs, measure, NO_CHANGE, transformGlyph, type Zones } from '../src/core/transform';
import type { UfoGlyph } from '../src/core/types';

const zones: Zones = { unitsPerEm: 1000, xHeight: 500, capHeight: 700, ascender: 800, descender: -200 };

const contour = (...xy: number[][]) => ({ points: xy.map(([x, y]) => ({ x: x!, y: y!, type: 'line' as const })) });
const glyph = (name: string, ...contours: ReturnType<typeof contour>[]): UfoGlyph => ({
  name,
  advanceWidth: 600,
  contours,
});

// A sans H: stems 100 wide, crossbar 60 thick.
const sansH = glyph(
  'H',
  contour([50, 0], [150, 0], [150, 320], [450, 320], [450, 0], [550, 0], [550, 700], [450, 700], [450, 380], [150, 380], [150, 700], [50, 700]),
);
// An I with wedge serifs sticking out 40, 50 tall.
const serifI = glyph('I', contour([60, 0], [240, 0], [200, 50], [200, 650], [240, 700], [60, 700], [100, 650], [100, 50]));

const xs = (g: UfoGlyph) => g.contours[0]!.points.map((p) => p.x);
const ys = (g: UfoGlyph) => g.contours[0]!.points.map((p) => p.y);

describe('outline transform', () => {
  it('leaves a glyph alone when nothing changes', () => {
    expect(transformGlyph(sansH, zones, NO_CHANGE).glyph).toEqual(sansH);
  });

  it('measures stem, stroke and serif from the letters themselves', () => {
    expect(measure({ H: sansH }, zones)).toEqual({ stem: 100, stroke: 60, serif: null });
    expect(measure({ I: serifI }, zones).serif).toEqual({ length: 40, thickness: 50 });
    expect(findSerifs(sansH.contours, zones)).toEqual([]);
  });

  it('widens stems only, keeping the side bearings and height', () => {
    const { glyph: out } = transformGlyph(sansH, zones, { ...NO_CHANGE, stemDelta: 40 });
    expect(out.advanceWidth).toBe(640);
    const p = out.contours[0]!.points;
    expect(p[1]!.x - p[0]!.x).toBe(140);
    expect(p[0]!.x).toBe(50);
    expect(p[9]!.y - p[2]!.y).toBe(60);
    expect([Math.min(...ys(out)), Math.max(...ys(out))]).toEqual([0, 700]);
  });

  it('thickens horizontal strokes to the wanted size without growing the letter', () => {
    const { glyph: out } = transformGlyph(sansH, zones, { ...NO_CHANGE, strokeFrom: 60, strokeTo: 100 });
    const p = out.contours[0]!.points;
    expect(Math.abs(p[9]!.y - p[2]!.y - 100)).toBeLessThanOrEqual(1);
    expect(p[1]!.x - p[0]!.x).toBe(100);
    expect([Math.min(...ys(out)), Math.max(...ys(out))]).toEqual([0, 700]);
    expect(out.advanceWidth).toBe(600);
  });

  it('keeps serifs at their size while strokes change, and resizes them on request', () => {
    const size = (g: UfoGlyph) => measure({ I: g }, zones).serif;
    const bold = { ...NO_CHANGE, serifs: true, stemDelta: 60, strokeFrom: 40, strokeTo: 70 };
    expect(size(transformGlyph(serifI, zones, bold).glyph)).toEqual({ length: 40, thickness: 50 });
    const longer = { ...NO_CHANGE, serifs: true, serifLength: 30, serifThickness: -20 };
    const out = transformGlyph(serifI, zones, longer).glyph;
    expect(size(out)).toEqual({ length: 70, thickness: 30 });
    expect(out.contours[0]!.points.length).toBe(8);
  });

  it('finds serifs below a low x-height, on short inner sides and on slanted stems', () => {
    // Top drawn at 467 although the stated x-height is 500, with a foot on a short side.
    const low = glyph('i', contour([60, 0], [240, 0], [200, 50], [200, 180], [240, 210], [200, 240], [200, 417], [240, 467], [60, 467], [100, 417], [100, 50]));
    expect(findSerifs(low.contours, zones)).toHaveLength(4);
    // A leaning stem 80 wide with wedge feet.
    const slanted = glyph('v', contour([60, 0], [220, 0], [190, 40], [390, 660], [430, 700], [270, 700], [300, 660], [100, 40]));
    const found = findSerifs(slanted.contours, zones);
    expect(found).toHaveLength(4);
    const longer = transformGlyph(slanted, zones, { ...NO_CHANGE, serifs: true, serifLength: 20 }).glyph;
    const again = findSerifs(longer.contours, zones);
    again.forEach((serif, i) => expect(Math.abs(serif.length - found[i]!.length - 20)).toBeLessThanOrEqual(1));
  });

  it('finds and resizes the beak at the end of an arm', () => {
    const l = glyph('L', contour([450, 40], [150, 40], [150, 700], [50, 700], [50, 0], [580, 0], [520, 120]));
    const beaks = findBeaks(l.contours, zones);
    expect(beaks).toHaveLength(1);
    expect([beaks[0]!.length, beaks[0]!.depth]).toEqual([80, 130]);
    const out = transformGlyph(l, zones, { ...NO_CHANGE, serifs: true, serifLength: 40 }).glyph;
    expect(out.contours[0]!.points[6]).toMatchObject({ x: 520, y: 160 });
    expect(out.contours[0]!.points[5]).toMatchObject({ x: 580, y: 0 });
    expect(findBeaks(sansH.contours, zones)).toEqual([]);
  });

  it('slants around half the x-height and does not care about the winding', () => {
    const { glyph: out } = transformGlyph(sansH, zones, { ...NO_CHANGE, slant: 10 });
    expect(xs(out)[0]).toBe(Math.round(50 - Math.tan(Math.PI / 18) * 250));
    expect(ys(out)).toEqual(ys(sansH));
    const reversed = { ...sansH, contours: [{ points: [...sansH.contours[0]!.points].reverse() }] };
    const fat = transformGlyph(reversed, zones, { ...NO_CHANGE, stemDelta: 40 }).glyph;
    expect(Math.max(...xs(fat)) - Math.min(...xs(fat))).toBe(540);
  });

  it('leaves hairlines alone when only the stems change', () => {
    // A thick stem of 100 next to a hairline of 30.
    const n = glyph('n', contour([0, 0], [100, 0], [100, 500], [0, 500]), contour([300, 0], [330, 0], [330, 500], [300, 500]));
    const plan = { ...NO_CHANGE, stemDelta: -40, stemFrom: 100, strokeFrom: 30, strokeTo: 30 };
    const out = transformGlyph(n, zones, plan).glyph;
    const width = (i: number) => out.contours[i]!.points[1]!.x - out.contours[i]!.points[0]!.x;
    expect([width(0), width(1)]).toEqual([60, 30]);
  });

  it('flags a counter that closes up', () => {
    const o = glyph('o', contour([0, 0], [400, 0], [400, 500], [0, 500]), contour([100, 100], [100, 400], [300, 400], [300, 100]));
    expect(transformGlyph(o, zones, { ...NO_CHANGE, stemDelta: 60 }).suspect).toBe(false);
    expect(transformGlyph(o, zones, { ...NO_CHANGE, stemDelta: 190 }).suspect).toBe(true);
  });
});
