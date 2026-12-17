import { describe, expect, it } from 'vitest';
import {
  MAX_COMPONENT_DEPTH,
  glyphSidebearings,
  layoutText,
  lookupKerning,
  resolveGlyphContours,
  type GroupsMap,
  type KerningMap,
} from '../src/core/glyph-layout';
import type { UfoGlyph } from '../src/core/types';

function rectGlyph(name: string, advance: number, xMin: number, xMax: number, unicode?: number): UfoGlyph {
  return {
    name,
    advanceWidth: advance,
    ...(unicode !== undefined ? { unicodes: [unicode] } : {}),
    contours: [
      {
        points: [
          { x: xMin, y: 0, type: 'line' },
          { x: xMax, y: 0, type: 'line' },
          { x: xMax, y: 700, type: 'line' },
          { x: xMin, y: 700, type: 'line' },
        ],
      },
    ],
  };
}

describe('UFO v3 kerning lookup precedence', () => {
  const groups: GroupsMap = {
    'public.kern1.A': ['A', 'V'],
    'public.kern2.a': ['a', 'á', 'ấ'],
  };

  it('resolves exact > glyph-group > group-glyph > group-group', () => {
    const all: KerningMap = {
      A: { a: -50, 'public.kern2.a': -40 },
      'public.kern1.A': { a: -30, 'public.kern2.a': -20 },
    };
    const exact = lookupKerning('A', 'a', all, groups);
    expect(exact).toMatchObject({ value: -50, source: 'exact', leftKey: 'A', rightKey: 'a' });

    const glyphGroup = lookupKerning('A', 'á', all, groups);
    expect(glyphGroup).toMatchObject({ value: -40, source: 'glyph-group', leftKey: 'A', rightKey: 'public.kern2.a' });

    const groupGlyph = lookupKerning('V', 'a', all, groups);
    expect(groupGlyph).toMatchObject({ value: -30, source: 'group-glyph', leftKey: 'public.kern1.A', rightKey: 'a' });

    const groupGroup = lookupKerning('V', 'á', all, groups);
    expect(groupGroup).toMatchObject({ value: -20, source: 'group-group', leftKey: 'public.kern1.A', rightKey: 'public.kern2.a' });

    expect(lookupKerning('X', 'b', all, groups)).toMatchObject({ value: 0, source: 'none' });
  });

  it('treats an exact 0 entry as an override of group kerning', () => {
    const kerning: KerningMap = {
      V: { 'public.kern2.a': -60, ấ: 0 },
    };
    expect(lookupKerning('V', 'ấ', kerning, groups)).toMatchObject({ value: 0, source: 'exact' });
    expect(lookupKerning('V', 'á', kerning, groups)).toMatchObject({ value: -60, source: 'glyph-group' });
  });

  it('resolves V + ấ exception over V + public.kern2.a group', () => {
    const kerning: KerningMap = {
      V: { 'public.kern2.a': -60, ấ: -45 },
      'public.kern1.A': { 'public.kern2.a': -30 },
    };
    expect(lookupKerning('V', 'ấ', kerning, groups)).toMatchObject({ value: -45, source: 'exact' });
    expect(lookupKerning('V', 'á', kerning, groups)).toMatchObject({ value: -60, source: 'glyph-group' });
    expect(lookupKerning('V', 'a', kerning, groups)).toMatchObject({ value: -60, source: 'glyph-group' });
  });

  it('ignores groups without UFO v3 prefixes', () => {
    const badGroups: GroupsMap = { 'kern1.A': ['A'], 'kern2.a': ['a'] };
    const kerning: KerningMap = { 'kern1.A': { 'kern2.a': -50 } };
    expect(lookupKerning('A', 'a', kerning, badGroups)).toMatchObject({ value: 0, source: 'none' });
  });
});

describe('cycle-safe component resolution', () => {
  it('stops on cyclic component graphs (A -> B -> A) with a warning', () => {
    const glyphs: Record<string, UfoGlyph> = {
      A: {
        name: 'A',
        advanceWidth: 600,
        contours: rectGlyph('A', 600, 0, 600).contours,
        components: [{ base: 'B', xOffset: 10 }],
      },
      B: {
        name: 'B',
        advanceWidth: 600,
        contours: rectGlyph('B', 600, 0, 500).contours,
        components: [{ base: 'A' }],
      },
    };
    const resolved = resolveGlyphContours(glyphs.A, glyphs);
    expect(resolved.contours.length).toBe(2);
    expect(resolved.warnings.some((w) => /cycle/i.test(w))).toBe(true);
    expect(resolved.truncated).toBe(false);

    // Self-reference also fails safely.
    const self: UfoGlyph = { name: 'self', advanceWidth: 100, contours: [], components: [{ base: 'self' }] };
    const selfResolved = resolveGlyphContours(self, { self });
    expect(selfResolved.contours).toEqual([]);
    expect(selfResolved.warnings.some((w) => /cycle/i.test(w))).toBe(true);
  });

  it('stops deep component nesting beyond max depth 8 without crashing', () => {
    const glyphs: Record<string, UfoGlyph> = {};
    for (let i = 0; i <= 12; i++) {
      glyphs[`g${i}`] = {
        name: `g${i}`,
        advanceWidth: 100,
        contours: rectGlyph(`g${i}`, 100, i, i + 10).contours,
        ...(i < 12 ? { components: [{ base: `g${i + 1}`, yOffset: 10 }] } : {}),
      };
    }
    const resolved = resolveGlyphContours(glyphs.g0, glyphs);
    expect(MAX_COMPONENT_DEPTH).toBe(8);
    // Root depth 0 plus 8 nested component levels (g1..g8) are kept; g9+ is skipped.
    expect(resolved.contours.length).toBe(9);
    expect(resolved.warnings.some((w) => /depth/i.test(w))).toBe(true);
  });

  it('caps expanded contours to prevent component bombs', () => {
    const bombContours = Array.from({ length: 40 }, (_, i) => ({
      points: [
        { x: i, y: 0, type: 'line' as const },
        { x: i + 1, y: 0, type: 'line' as const },
        { x: i + 1, y: 10, type: 'line' as const },
      ],
    }));
    const glyphs: Record<string, UfoGlyph> = {
      base: { name: 'base', advanceWidth: 100, contours: bombContours },
      bomb: {
        name: 'bomb',
        advanceWidth: 100,
        contours: [],
        components: Array.from({ length: 10 }, () => ({ base: 'base' })),
      },
    };
    const resolved = resolveGlyphContours(glyphs.bomb, glyphs, { maxContours: 25 });
    expect(resolved.contours.length).toBe(25);
    expect(resolved.truncated).toBe(true);
    expect(resolved.warnings.some((w) => /limit/i.test(w))).toBe(true);
  });

  it('reports missing component references without throwing', () => {
    const glyph: UfoGlyph = {
      name: 'orphan',
      advanceWidth: 300,
      contours: rectGlyph('orphan', 300, 0, 300).contours,
      components: [{ base: 'missingGlyph' }],
    };
    const resolved = resolveGlyphContours(glyph, { orphan: glyph });
    expect(resolved.contours.length).toBe(1);
    expect(resolved.warnings.some((w) => /missing component/i.test(w))).toBe(true);
  });
});

describe('NFC text layout, metrics and hit-test bounds', () => {
  const glyphs: Record<string, UfoGlyph> = {
    A: rectGlyph('A', 600, 20, 580, 0x41),
    V: rectGlyph('V', 620, 10, 600, 0x56),
    a: rectGlyph('a', 500, 40, 460, 0x61),
    aacute: rectGlyph('aacute', 520, 60, 480, 0xe1),
  };

  it('normalizes decomposed input to NFC glyphs and computes LSB/RSB', () => {
    const result = layoutText('a\u0301', glyphs, {}, {}, { unitsPerEm: 1000, fontSize: 50 });
    expect(result.text).toBe('á');
    expect(result.lines).toHaveLength(1);
    const run = result.lines[0].runs[0];
    expect(run.glyphName).toBe('aacute');
    expect(run.char).toBe('á');
    expect(run.lsb).toBe(60);
    expect(run.rsb).toBe(40);
    expect(run.advance).toBe(520);
    expect(result.scale).toBe(0.05);
  });

  it('applies kerning and tracking and exposes glyph and pair hit boxes', () => {
    const kerning: KerningMap = { A: { V: -50 } };
    const result = layoutText('AVa', glyphs, kerning, {}, { tracking: 10 });
    const line = result.lines[0];
    expect(line.runs.map((r) => r.x)).toEqual([0, 560, 1190]);
    expect(line.width).toBe(1690);
    expect(line.pairHits).toHaveLength(2);
    expect(line.pairHits[0]).toMatchObject({ left: 'A', right: 'V', kern: -50, source: 'exact', x: 580 });
    expect(line.pairHits[1]).toMatchObject({ left: 'V', right: 'a', kern: 0, source: 'none' });

    const hitA = line.glyphHits[0];
    expect(hitA).toMatchObject({ glyphName: 'A', xMin: 0, xMax: 600, lsbHandleX: 0, rsbHandleX: 600, lsb: 20, rsb: 20 });
    expect(hitA.yMin).toBe(0);
    expect(hitA.yMax).toBe(700);
  });

  it('uses group kerning during layout and reports its source', () => {
    const groups: GroupsMap = {
      'public.kern1.A': ['A'],
      'public.kern2.a': ['a'],
    };
    const kerning: KerningMap = { 'public.kern1.A': { 'public.kern2.a': -80 } };
    const result = layoutText('Aa', glyphs, kerning, groups);
    const line = result.lines[0];
    expect(line.pairHits[0]).toMatchObject({ left: 'A', right: 'a', kern: -80, source: 'group-group' });
    expect(line.runs[1].x).toBe(600 - 80);
  });

  it('wraps lines at wrapWidth without applying kerning across line breaks', () => {
    const kerning: KerningMap = { A: { V: -50 } };
    const result = layoutText('AV AV', glyphs, kerning, {}, { wrapWidth: 1500 });
    expect(result.lines.length).toBe(2);
    expect(result.lines[0].runs.map((r) => r.glyphName)).toEqual(['A', 'V']);
    expect(result.lines[1].runs.map((r) => r.glyphName)).toEqual(['A', 'V']);
    expect(result.lines[1].runs[0].x).toBe(0);
    expect(result.lines[1].pairHits[0].kern).toBe(-50);
  });

  it('keeps missing glyphs safe and reports warnings', () => {
    const result = layoutText('A\u20ac', glyphs);
    expect(result.lines[0].runs).toHaveLength(2);
    expect(result.lines[0].runs[1].glyph).toBeNull();
    expect(result.lines[0].runs[1].advance).toBe(0);
    expect(result.warnings.some((w) => /Missing glyph/.test(w))).toBe(true);
  });

  it('computes sidebearings for component glyphs through the resolver', () => {
    const composed: UfoGlyph = {
      name: 'composed',
      advanceWidth: 400,
      contours: [],
      components: [{ base: 'a', xOffset: 20 }],
    };
    const metrics = glyphSidebearings(composed, { ...glyphs, composed });
    // a outline spans 40..460; offset 20 => 60..480 => LSB 60, RSB 400 - 480 = -80.
    expect(metrics.lsb).toBe(60);
    expect(metrics.rsb).toBe(-80);
  });
});
