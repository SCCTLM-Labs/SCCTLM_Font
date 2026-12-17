import { describe, expect, it } from 'vitest';
import type { DesignAxis } from '../src/core/designspace-store';
import { VariableInterpolator, type VarMaster } from '../src/core/var-interpolator';
import type { UfoGlyph } from '../src/core/types';

const WGHT: DesignAxis = { tag: 'wght', name: 'Weight', min: 100, default: 400, max: 900 };
const WDTH: DesignAxis = { tag: 'wdth', name: 'Width', min: 75, default: 100, max: 125 };

function makeGlyph(
  name: string,
  advanceWidth: number,
  pointOffset: number,
  options: Partial<UfoGlyph> = {},
): UfoGlyph {
  const d = pointOffset;
  return {
    name,
    advanceWidth,
    contours: [
      {
        points: [
          { x: d, y: d, type: 'line' },
          { x: 100 + d, y: d, type: 'line' },
          { x: 100 + d, y: 100 + d, type: 'line' },
          { x: d, y: 100 + d, type: 'line' },
        ],
      },
      {
        points: [
          { x: 20 + d, y: 200, type: 'curve', smooth: true },
          { x: 40 + d, y: 240 },
          { x: 70 + d, y: 260 },
          { x: 90 + d, y: 300, type: 'curve', smooth: true },
          { x: 70 + d, y: 320 },
          { x: 30 + d, y: 320 },
        ],
      },
    ],
    ...options,
  };
}

function twoMasterInterpolator(): VariableInterpolator {
  const light: VarMaster = {
    name: 'Light',
    location: { wght: 300 },
    glyphs: {
      A: makeGlyph('A', 500, 0, {
        anchors: [{ name: 'top', x: 100, y: 200 }],
        lib: {
          'com.scctlm.componentDeltas': {
            acutecomb: { x: 0, y: 0 },
            gravecomb: { x: 2, y: 4 },
          },
          'com.scctlm.custom': 'keep',
        },
      }),
      onlyLight: makeGlyph('onlyLight', 400, 5),
    },
    groups: { 'public.kern1.A': ['A'], 'public.kern2.V': ['V'] },
    kerning: {
      A: { V: -20 },
      'public.kern1.A': { 'public.kern2.V': -40 },
    },
  };
  const bold: VarMaster = {
    name: 'Bold',
    location: { wght: 700 },
    glyphs: {
      A: makeGlyph('A', 700, 40, {
        anchors: [{ name: 'top', x: 300, y: 400 }],
        lib: {
          'com.scctlm.componentDeltas': {
            acutecomb: { x: 10, y: 20 },
            gravecomb: { x: 6, y: 12 },
          },
        },
      }),
    },
    groups: { 'public.kern1.A': ['A'], 'public.kern2.V': ['V'] },
    kerning: {
      A: { V: -100 },
      'public.kern1.A': { 'public.kern2.V': -120 },
    },
  };
  return new VariableInterpolator([WGHT], [light, bold]);
}

describe('VariableInterpolator linear interpolation', () => {
  it('interpolates outlines (on-curve and off-curve), anchors, advance width and componentDeltas', () => {
    const interp = twoMasterInterpolator();
    const glyphs = interp.interpolateGlyphs({ wght: 400 });
    const a = glyphs.A;
    expect(a).toBeDefined();
    // t = (400 - 300) / (700 - 300) = 0.25
    expect(a.advanceWidth).toBeCloseTo(550, 9);
    expect(a.contours[0].points[0]).toMatchObject({ x: 10, y: 10, type: 'line' });
    expect(a.contours[0].points[1]).toMatchObject({ x: 110, y: 10, type: 'line' });
    expect(a.contours[1].points[0]).toMatchObject({ x: 30, y: 200, type: 'curve', smooth: true });
    // Off-curve control point (no type) also interpolates.
    expect(a.contours[1].points[1]).toMatchObject({ x: 50, y: 240 });
    expect(a.contours[1].points[1].type).toBeUndefined();
    expect(a.anchors?.[0]).toMatchObject({ name: 'top' });
    expect(a.anchors?.[0].x).toBeCloseTo(150, 9);
    expect(a.anchors?.[0].y).toBeCloseTo(250, 9);
    const deltas = (a.lib?.['com.scctlm.componentDeltas'] ?? {}) as Record<string, { x: number; y: number }>;
    expect(deltas.acutecomb.x).toBeCloseTo(2.5, 9);
    expect(deltas.acutecomb.y).toBeCloseTo(5, 9);
    expect(deltas.gravecomb.x).toBeCloseTo(3, 9);
    expect(deltas.gravecomb.y).toBeCloseTo(6, 9);
    expect(a.lib?.['com.scctlm.custom']).toBe('keep');
    // Glyph present in only one weighted master falls back to that master.
    expect(glyphs.onlyLight).toBeDefined();
    expect(glyphs.onlyLight.advanceWidth).toBe(400);
  });

  it('interpolates kerning pairs and preserves master groups for lookups', () => {
    const interp = twoMasterInterpolator();
    const kerning = interp.interpolateKerning({ wght: 400 });
    expect(kerning.A.V).toBeCloseTo(-40, 9);
    expect(kerning['public.kern1.A']['public.kern2.V']).toBeCloseTo(-60, 9);
    const groups = interp.interpolateGroups({ wght: 400 });
    expect(groups['public.kern1.A']).toEqual(['A']);
    expect(groups['public.kern2.V']).toEqual(['V']);
    // Returned groups are a clone, not the live master object.
    groups['public.kern1.A'].push('X');
    expect(interp.interpolateGroups()['public.kern1.A']).toEqual(['A']);
  });

  it('snaps to exact master locations and clamps outside the master range', () => {
    const interp = twoMasterInterpolator();
    const lightWeights = interp.computeWeights({ wght: 300 });
    expect(lightWeights).toEqual([{ master: 'Light', weight: 1 }]);
    const boldWeights = interp.computeWeights({ wght: 700 });
    expect(boldWeights).toEqual([{ master: 'Bold', weight: 1 }]);
    const below = interp.computeWeights({ wght: 100 });
    expect(below).toEqual([{ master: 'Light', weight: 1 }]);
    const above = interp.computeWeights({ wght: 900 });
    expect(above).toEqual([{ master: 'Bold', weight: 1 }]);
  });

  it('computes interpolated sidebearings and advance widths', () => {
    const interp = twoMasterInterpolator();
    const sb = interp.interpolateSidebearings('A', { wght: 500 });
    expect(sb).not.toBeNull();
    // t = 0.5: advance 500→700 = 600, outline offset 0→40 = 20.
    expect(sb!.advanceWidth).toBeCloseTo(600, 9);
    expect(sb!.lsb).toBeCloseTo(20, 9);
    expect(sb!.rsb).toBeCloseTo(600 - 120, 9);
  });

  it('returns full state with weights, location and glyphs', () => {
    const interp = twoMasterInterpolator();
    const state = interp.interpolateState({ wght: 500 });
    expect(state.location).toEqual({ wght: 500 });
    expect(state.weights).toEqual([
      { master: 'Light', weight: 0.5 },
      { master: 'Bold', weight: 0.5 },
    ]);
    expect(state.glyphs.A.advanceWidth).toBeCloseTo(600, 9);
    expect(state.kerning.A.V).toBeCloseTo(-60, 9);
  });
});

describe('VariableInterpolator bilinear interpolation', () => {
  function gridInterpolator(): VariableInterpolator {
    const specs: Array<{ name: string; wght: number; wdth: number; width: number; offset: number; kern: number }> = [
      { name: 'Regular', wght: 400, wdth: 100, width: 500, offset: 0, kern: -10 },
      { name: 'Bold', wght: 800, wdth: 100, width: 700, offset: 20, kern: -30 },
      { name: 'WideRegular', wght: 400, wdth: 125, width: 600, offset: 10, kern: -50 },
      { name: 'WideBold', wght: 800, wdth: 125, width: 900, offset: 40, kern: -90 },
    ];
    const masters: VarMaster[] = specs.map((spec) => ({
      name: spec.name,
      location: { wght: spec.wght, wdth: spec.wdth },
      glyphs: {
        A: makeGlyph('A', spec.width, spec.offset),
      },
      kerning: { A: { V: spec.kern } },
      groups: { 'public.kern1.A': ['A'] },
    }));
    return new VariableInterpolator([WGHT, WDTH], masters);
  }

  it('interpolates all four masters with bilinear weights', () => {
    const interp = gridInterpolator();
    const location = { wght: 600, wdth: 112.5 };
    const weights = interp.computeWeights(location);
    expect(weights).toHaveLength(4);
    for (const item of weights) expect(item.weight).toBeCloseTo(0.25, 9);
    expect(new Set(weights.map((item) => item.master))).toEqual(
      new Set(['Regular', 'Bold', 'WideRegular', 'WideBold']),
    );
    const state = interp.interpolateState(location);
    // 0.25 * (500 + 700 + 600 + 900) = 675
    expect(state.glyphs.A.advanceWidth).toBeCloseTo(675, 9);
    // 0.25 * (0 + 20 + 10 + 40) = 17.5
    expect(state.glyphs.A.contours[0].points[0].x).toBeCloseTo(17.5, 9);
    expect(state.kerning.A.V).toBeCloseTo(0.25 * (-10 - 30 - 50 - 90), 9);
  });

  it('handles corners, edges and arbitrary bilinear positions', () => {
    const interp = gridInterpolator();
    expect(interp.computeWeights({ wght: 800, wdth: 125 })).toEqual([
      { master: 'WideBold', weight: 1 },
    ]);
    const edge = interp.interpolateState({ wght: 600, wdth: 100 });
    expect(edge.glyphs.A.advanceWidth).toBeCloseTo(600, 9);
    expect(edge.weights.map((item) => item.master).sort()).toEqual(['Bold', 'Regular']);
    const quarter = interp.interpolateState({ wght: 500, wdth: 118.75 });
    // tx = 0.25, ty = 0.75
    const tx = 0.25;
    const ty = 0.75;
    const expected =
      (1 - tx) * (1 - ty) * 500 +
      tx * (1 - ty) * 700 +
      (1 - tx) * ty * 600 +
      tx * ty * 900;
    expect(quarter.glyphs.A.advanceWidth).toBeCloseTo(expected, 9);
  });
});
