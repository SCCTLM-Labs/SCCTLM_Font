import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ScopedFs } from '../src/bridge/node-fs';
import {
  COMPONENT_DELTAS_KEY,
  composeVietnameseGlyph,
  decomposeGlyph,
  flattenGlyphContours,
  generateVietnameseGlyphs,
  generateVietnameseInStore,
  getComponentDeltas,
  getGlyphStatus,
  replaceWithDirectOutline,
  updateGlyphComponentDelta,
} from '../src/core/diacritic-composer';
import { UfoStore } from '../src/core/ufo-store';
import type { FontAnchor, FontContour, FontInfo, UfoGlyph } from '../src/core/types';
import {
  COMBINING_MARK_PRESETS,
  COMBINING_MARK_SPECS,
  VIETNAMESE_PRESETS,
  getPresetByGlyphName,
  getVietnamesePreset,
} from '../src/data/unicode-presets';
import { cleanupDir, makeTempDir, nodeRawFs, pathModule } from './helpers/node-fs';

const fontInfo: FontInfo = {
  familyName: 'SCCTLM Test',
  styleName: 'Regular',
  unitsPerEm: 1000,
  ascender: 800,
  descender: -200,
  xHeight: 500,
  capHeight: 700,
  versionMajor: 1,
  versionMinor: 0,
};

function boxContour(minX: number, minY: number, maxX: number, maxY: number): FontContour {
  return {
    points: [
      { x: minX, y: minY, type: 'line' },
      { x: maxX, y: minY, type: 'line' },
      { x: maxX, y: maxY, type: 'line' },
      { x: minX, y: maxY, type: 'line' },
    ],
  };
}

function markGlyph(name: string, unicode: number | undefined, anchors: FontAnchor[]): UfoGlyph {
  const glyph: UfoGlyph = {
    name,
    advanceWidth: 0,
    contours: [boxContour(-40, 0, 40, 80)],
    anchors,
  };
  if (unicode !== undefined) glyph.unicodes = [unicode];
  return glyph;
}

function baseGlyphs(): Record<string, UfoGlyph> {
  return {
    a: {
      name: 'a',
      advanceWidth: 500,
      unicodes: [0x61],
      contours: [boxContour(20, 0, 480, 500)],
      anchors: [
        { name: 'top', x: 250, y: 500 },
        { name: 'bottom', x: 250, y: 0 },
      ],
    },
    e: {
      name: 'e',
      advanceWidth: 480,
      unicodes: [0x65],
      contours: [boxContour(20, 0, 460, 480)],
      anchors: [
        { name: 'top', x: 240, y: 480 },
        { name: 'bottom', x: 240, y: 0 },
      ],
    },
    o: {
      name: 'o',
      advanceWidth: 520,
      unicodes: [0x6f],
      contours: [boxContour(20, 0, 500, 460)],
      anchors: [
        { name: 'top', x: 260, y: 460 },
        { name: 'bottom', x: 260, y: 0 },
        { name: 'horn', x: 480, y: 360 },
      ],
    },
    u: {
      name: 'u',
      advanceWidth: 500,
      unicodes: [0x75],
      contours: [boxContour(20, 0, 480, 480)],
      anchors: [
        { name: 'top', x: 250, y: 480 },
        { name: 'bottom', x: 250, y: 0 },
        { name: 'horn', x: 470, y: 350 },
      ],
    },
    circumflexcomb: markGlyph('circumflexcomb', 0x0302, [
      { name: '_top', x: 10, y: 20 },
      { name: 'top', x: 100, y: 200 },
    ]),
    brevecomb: markGlyph('brevecomb', 0x0306, [
      { name: '_top', x: 5, y: 10 },
      { name: 'top', x: 95, y: 180 },
    ]),
    acutecomb: markGlyph('acutecomb', 0x0301, [{ name: '_top', x: 12, y: 8 }]),
    gravecomb: markGlyph('gravecomb', 0x0300, [{ name: '_top', x: 14, y: 9 }]),
    hookabovecomb: markGlyph('hookabovecomb', 0x0309, [{ name: '_top', x: 7, y: 11 }]),
    tildecomb: markGlyph('tildecomb', 0x0303, [{ name: '_top', x: 9, y: 9 }]),
    dotbelowcomb: markGlyph('dotbelowcomb', 0x0323, [{ name: '_bottom', x: 20, y: 100 }]),
    horncomb: markGlyph('horncomb', 0x031B, [{ name: '_horn', x: 15, y: 30 }]),
  };
}

function fullGlyphsMap(): Record<string, UfoGlyph> {
  const map: Record<string, UfoGlyph> = {};
  for (const letter of ['a', 'e', 'i', 'o', 'u', 'y', 'd', 'A', 'E', 'I', 'O', 'U', 'Y', 'D']) {
    const anchors: FontAnchor[] = [
      { name: 'top', x: 250, y: 500 },
      { name: 'bottom', x: 250, y: 0 },
    ];
    if (letter === 'o' || letter === 'O' || letter === 'u' || letter === 'U') {
      anchors.push({ name: 'horn', x: 480, y: 400 });
    }
    if (letter === 'd' || letter === 'D') anchors.push({ name: 'stroke', x: 250, y: 350 });
    map[letter] = {
      name: letter,
      advanceWidth: 500,
      unicodes: [letter.codePointAt(0)!],
      contours: [boxContour(20, 0, 480, 500)],
      anchors,
    };
  }
  const defaultAnchorByKind: Record<string, FontAnchor> = {
    _top: { name: '_top', x: 10, y: 20 },
    top: { name: 'top', x: 100, y: 200 },
    _bottom: { name: '_bottom', x: 20, y: 100 },
    _horn: { name: '_horn', x: 15, y: 30 },
    _stroke: { name: '_stroke', x: 0, y: 0 },
  };
  for (const spec of COMBINING_MARK_SPECS) {
    if (spec.compound) continue;
    const anchors = spec.anchors.map((name) => ({ ...(defaultAnchorByKind[name] ?? { name, x: 0, y: 0 }) }));
    map[spec.glyphName] = markGlyph(spec.glyphName, spec.codepoints[0], anchors);
  }
  return map;
}

function componentOffset(glyph: UfoGlyph, base: string): { x: number; y: number } {
  const component = glyph.components?.find((c) => c.base === base);
  if (!component) throw new Error(`Missing component ${base}`);
  return { x: component.xOffset ?? 0, y: component.yOffset ?? 0 };
}

describe('Vietnamese Unicode presets (134 NFC)', () => {
  it('contains exactly 134 unique precomposed NFC codepoints (67 upper + 67 lower)', () => {
    expect(VIETNAMESE_PRESETS).toHaveLength(134);
    const upper = VIETNAMESE_PRESETS.filter((entry) => entry.char === entry.char.toUpperCase() && entry.char !== entry.char.toLowerCase());
    const lower = VIETNAMESE_PRESETS.filter((entry) => entry.char === entry.char.toLowerCase() && entry.char !== entry.char.toUpperCase());
    expect(upper).toHaveLength(67);
    expect(lower).toHaveLength(67);

    const names = new Set<string>();
    const cps = new Set<number>();
    const chars = new Set<string>();
    for (const entry of VIETNAMESE_PRESETS) {
      expect(entry.category).toBe('vietnamese');
      expect(entry.codepoints).toHaveLength(1);
      expect(entry.char.length).toBe(1);
      expect(entry.char.codePointAt(0)).toBe(entry.codepoints[0]);
      expect(entry.char.normalize('NFC')).toBe(entry.char);
      expect(entry.recipe).toBeDefined();
      names.add(entry.glyphName);
      cps.add(entry.codepoints[0]);
      chars.add(entry.char);
    }
    expect(names.size).toBe(134);
    expect(cps.size).toBe(134);
    expect(chars.size).toBe(134);

    // Independent construction of the full Vietnamese precomposed NFC set.
    const tones = ['\u0300', '\u0301', '\u0309', '\u0303', '\u0323'];
    const expected = new Set<string>();
    for (const letter of 'aăâeêioôơuưyAĂÂEÊIOÔƠUƯY') {
      for (const tone of tones) expected.add((letter + tone).normalize('NFC'));
    }
    for (const ch of 'ĐĂÂÊÔƠƯđăâêôơư') expected.add(ch);
    expect(expected.size).toBe(134);
    expect([...chars].sort()).toEqual([...expected].sort());
  });

  it('maps exact codepoints for key Vietnamese glyphs', () => {
    const expected: Record<string, number> = {
      Agrave: 0x00c0,
      Acircumflexacute: 0x1ea4,
      abrevegrave: 0x1eb1,
      ecircumflexdotbelow: 0x1ec7,
      ocircumflexhookabove: 0x1ed5,
      uhorntilde: 0x1eef,
      Dcroat: 0x0110,
      dcroat: 0x0111,
      Ohorn: 0x01a0,
      uhorn: 0x01b0,
      Uhorn: 0x01af,
    };
    for (const [glyphName, cp] of Object.entries(expected)) {
      const preset = getVietnamesePreset(glyphName);
      expect(preset, glyphName).toBeDefined();
      expect(preset!.codepoints).toEqual([cp]);
      expect(preset!.char.codePointAt(0)).toBe(cp);
    }
    expect(getPresetByGlyphName('Acircumflexacute')?.char).toBe('Ấ');
    expect(getPresetByGlyphName('uhorntilde')?.char).toBe('ữ');
  });

  it('reconstructs each precomposed character from its decomposition recipe', () => {
    for (const entry of VIETNAMESE_PRESETS) {
      const recipe = entry.recipe!;
      const marks = recipe.marks;
      if (marks.includes('strokecomb')) {
        expect(entry.glyphName === 'Dcroat' || entry.glyphName === 'dcroat').toBe(true);
        expect(entry.char).toBe(entry.glyphName === 'Dcroat' ? 'Đ' : 'đ');
        continue;
      }
      let nfd = recipe.base;
      for (const markName of marks) {
        const spec = COMBINING_MARK_SPECS.find((s) => s.glyphName === markName);
        expect(spec, markName).toBeDefined();
        expect(spec!.codepoints).toHaveLength(1);
        nfd += String.fromCodePoint(spec!.codepoints[0]);
      }
      expect(nfd.normalize('NFC'), entry.glyphName).toBe(entry.char);
    }
  });

  it('defines zero-width Mn combining marks and dual-anchor stacking marks', () => {
    const required: Record<string, number> = {
      gravecomb: 0x0300,
      acutecomb: 0x0301,
      circumflexcomb: 0x0302,
      tildecomb: 0x0303,
      brevecomb: 0x0306,
      hookabovecomb: 0x0309,
      dotbelowcomb: 0x0323,
      horncomb: 0x031b,
    };
    for (const [name, cp] of Object.entries(required)) {
      const spec = COMBINING_MARK_SPECS.find((s) => s.glyphName === name);
      expect(spec, name).toBeDefined();
      expect(spec!.unicodeMn).toBe(true);
      expect(spec!.codepoints).toEqual([cp]);
      expect(spec!.anchors.length).toBeGreaterThan(0);
      const preset = COMBINING_MARK_PRESETS.find((p) => p.glyphName === name);
      expect(preset, name).toBeDefined();
      expect(preset!.zeroWidth).toBe(true);
      expect(preset!.category).toBe('dau');
    }
    for (const name of ['circumflexcomb', 'brevecomb']) {
      const spec = COMBINING_MARK_SPECS.find((s) => s.glyphName === name)!;
      expect(spec.anchors).toEqual(['_top', 'top']);
      expect(spec.stackable).toBe(true);
    }
    expect(COMBINING_MARK_SPECS.find((s) => s.glyphName === 'dotbelowcomb')!.anchors).toEqual(['_bottom']);
    expect(COMBINING_MARK_SPECS.find((s) => s.glyphName === 'horncomb')!.anchors).toEqual(['_horn']);
    expect(COMBINING_MARK_SPECS.find((s) => s.glyphName === 'circumflexcomb_acutecomb')?.compoundOf).toEqual([
      'circumflexcomb',
      'acutecomb',
    ]);
  });
});

describe('diacritic-composer anchor math and stacking', () => {
  it('composes ấ, ằ, ệ, ổ, ữ with base/mark anchors and dual-anchor stacking', () => {
    const glyphs = baseGlyphs();

    const aCircumflexAcute = composeVietnameseGlyph(getVietnamesePreset('acircumflexacute')!, glyphs).glyph!;
    expect(aCircumflexAcute.advanceWidth).toBe(500);
    expect(aCircumflexAcute.unicodes).toEqual([0x1ea5]);
    expect(aCircumflexAcute.contours).toEqual([]);
    expect(aCircumflexAcute.components?.map((c) => c.base)).toEqual(['a', 'circumflexcomb', 'acutecomb']);
    expect(componentOffset(aCircumflexAcute, 'circumflexcomb')).toEqual({ x: 240, y: 480 });
    // acutecomb stacks on circumflexcomb's `top` anchor, not base `top`.
    expect(componentOffset(aCircumflexAcute, 'acutecomb')).toEqual({ x: 328, y: 672 });
    expect(componentOffset(aCircumflexAcute, 'acutecomb')).not.toEqual({ x: 250 - 12, y: 500 - 8 });

    const aBreveGrave = composeVietnameseGlyph(getVietnamesePreset('abrevegrave')!, glyphs).glyph!;
    expect(aBreveGrave.components?.map((c) => c.base)).toEqual(['a', 'brevecomb', 'gravecomb']);
    expect(componentOffset(aBreveGrave, 'brevecomb')).toEqual({ x: 245, y: 490 });
    expect(componentOffset(aBreveGrave, 'gravecomb')).toEqual({ x: 326, y: 661 });

    const eCircumflexDotbelow = composeVietnameseGlyph(getVietnamesePreset('ecircumflexdotbelow')!, glyphs).glyph!;
    expect(eCircumflexDotbelow.components?.map((c) => c.base)).toEqual(['e', 'dotbelowcomb', 'circumflexcomb']);
    expect(componentOffset(eCircumflexDotbelow, 'dotbelowcomb')).toEqual({ x: 220, y: -100 });
    expect(componentOffset(eCircumflexDotbelow, 'circumflexcomb')).toEqual({ x: 230, y: 460 });

    const oCircumflexHookAbove = composeVietnameseGlyph(getVietnamesePreset('ocircumflexhookabove')!, glyphs).glyph!;
    expect(oCircumflexHookAbove.components?.map((c) => c.base)).toEqual(['o', 'circumflexcomb', 'hookabovecomb']);
    expect(componentOffset(oCircumflexHookAbove, 'circumflexcomb')).toEqual({ x: 250, y: 440 });
    expect(componentOffset(oCircumflexHookAbove, 'hookabovecomb')).toEqual({ x: 343, y: 629 });

    const uHornTilde = composeVietnameseGlyph(getVietnamesePreset('uhorntilde')!, glyphs).glyph!;
    expect(uHornTilde.components?.map((c) => c.base)).toEqual(['u', 'horncomb', 'tildecomb']);
    expect(componentOffset(uHornTilde, 'horncomb')).toEqual({ x: 455, y: 320 });
    // horn does not carry `top`; tilde still attaches to the base `top` anchor.
    expect(componentOffset(uHornTilde, 'tildecomb')).toEqual({ x: 241, y: 471 });
  });

  it('prefers an explicit compound mark when present and falls back to dual anchors otherwise', () => {
    const glyphs = baseGlyphs();
    glyphs.circumflexcomb_acutecomb = markGlyph('circumflexcomb_acutecomb', undefined, [
      { name: '_top', x: 30, y: 25 },
      { name: 'top', x: 120, y: 260 },
    ]);
    const composed = composeVietnameseGlyph(getVietnamesePreset('acircumflexacute')!, glyphs).glyph!;
    expect(composed.components?.map((c) => c.base)).toEqual(['a', 'circumflexcomb_acutecomb']);
    expect(componentOffset(composed, 'circumflexcomb_acutecomb')).toEqual({ x: 220, y: 475 });

    delete glyphs.circumflexcomb_acutecomb;
    const fallback = composeVietnameseGlyph(getVietnamesePreset('acircumflexacute')!, glyphs).glyph!;
    expect(fallback.components?.map((c) => c.base)).toEqual(['a', 'circumflexcomb', 'acutecomb']);
    expect(componentOffset(fallback, 'acutecomb')).toEqual({ x: 328, y: 672 });
  });

  it('reports missing base, mark or anchor failures instead of emitting bad components', () => {
    const glyphs = baseGlyphs();
    delete glyphs.acutecomb;
    const missingMark = composeVietnameseGlyph(getVietnamesePreset('acircumflexacute')!, glyphs);
    expect(missingMark.glyph).toBeNull();
    expect(missingMark.reason).toContain('acutecomb');

    const noTop = baseGlyphs();
    noTop.a.anchors = noTop.a.anchors?.filter((anchor) => anchor.name !== 'top');
    const missingAnchor = composeVietnameseGlyph(getVietnamesePreset('acircumflexacute')!, noTop);
    expect(missingAnchor.glyph).toBeNull();
    expect(missingAnchor.reason).toContain('top');
  });
});

describe('Vietnamese generation, deltas, status and Mode A conversion', () => {
  it('generates all 134 component glyphs when bases and marks are present', () => {
    const glyphs = fullGlyphsMap();
    const result = generateVietnameseGlyphs(glyphs);
    expect(result.glyphs).toHaveLength(134);
    expect(result.generatedNames).toHaveLength(134);
    expect(result.skipped).toEqual([]);
    expect(result.preservedDirect).toEqual([]);
    expect(new Set(result.generatedNames).size).toBe(134);
    for (const glyph of result.glyphs) {
      const preset = getVietnamesePreset(glyph.name)!;
      expect(glyph.unicodes).toEqual(preset.codepoints);
      expect(glyph.contours).toEqual([]);
      expect((glyph.components?.length ?? 0)).toBeGreaterThanOrEqual(2);
      expect(glyph.advanceWidth).toBe(500);
    }
  });

  it('preserves direct Mode A glyphs unless overwriteDirect is requested', () => {
    const glyphs = fullGlyphsMap();
    const direct: UfoGlyph = {
      name: 'acircumflexacute',
      advanceWidth: 520,
      unicodes: [0x1ea5],
      contours: [boxContour(0, 0, 520, 800)],
    };
    glyphs.acircumflexacute = direct;

    const result = generateVietnameseGlyphs(glyphs);
    expect(result.generatedNames).not.toContain('acircumflexacute');
    expect(result.preservedDirect).toContain('acircumflexacute');
    expect(result.glyphs.find((g) => g.name === 'acircumflexacute')).toBeUndefined();
    expect(glyphs.acircumflexacute).toBe(direct);

    const overwritten = generateVietnameseGlyphs(glyphs, { overwriteDirect: true });
    expect(overwritten.generatedNames).toContain('acircumflexacute');
    expect(overwritten.preservedDirect).toEqual([]);
  });

  it('keeps <lib> com.scctlm.componentDeltas across idempotent regeneration after a base anchor move', () => {
    const glyphs = baseGlyphs();
    const first = generateVietnameseGlyphs(glyphs);
    const generatedMap: Record<string, UfoGlyph> = { ...glyphs };
    for (const glyph of first.glyphs) generatedMap[glyph.name] = glyph;

    const original = generatedMap.acircumflexacute;
    expect(getGlyphStatus(original)).toBe('component');
    expect(getComponentDeltas(original)).toEqual({});

    const nudged = updateGlyphComponentDelta(original, generatedMap, 'acutecomb', { x: 5, y: -3 });
    expect(getGlyphStatus(nudged)).toBe('overridden');
    expect(getComponentDeltas(nudged)).toEqual({ acutecomb: { x: 5, y: -3 } });
    expect(nudged.lib?.[COMPONENT_DELTAS_KEY]).toEqual({ acutecomb: { x: 5, y: -3 } });
    expect(componentOffset(nudged, 'acutecomb')).toEqual({ x: 333, y: 669 });
    generatedMap.acircumflexacute = nudged;

    // Designer moves the base `a` top anchor and regenerates.
    const movedBase: UfoGlyph = {
      ...generatedMap.a,
      anchors: [
        { name: 'top', x: 260, y: 520 },
        { name: 'bottom', x: 250, y: 0 },
      ],
    };
    generatedMap.a = movedBase;

    const second = generateVietnameseGlyphs(generatedMap);
    const secondMap: Record<string, UfoGlyph> = { ...generatedMap };
    for (const glyph of second.glyphs) secondMap[glyph.name] = glyph;
    const regenerated = secondMap.acircumflexacute;

    expect(componentOffset(regenerated, 'circumflexcomb')).toEqual({ x: 250, y: 500 });
    expect(componentOffset(regenerated, 'acutecomb')).toEqual({ x: 343, y: 689 });
    expect(getComponentDeltas(regenerated)).toEqual({ acutecomb: { x: 5, y: -3 } });
    expect(getGlyphStatus(regenerated)).toBe('overridden');

    // Regenerating again without changes is byte-for-byte stable in memory.
    const third = generateVietnameseGlyphs(secondMap);
    const thirdGlyph = third.glyphs.find((g) => g.name === 'acircumflexacute')!;
    expect(thirdGlyph).toEqual(regenerated);
  });

  it('tracks empty, direct, component and overridden statuses', () => {
    expect(getGlyphStatus(null)).toBe('empty');
    expect(getGlyphStatus({ name: 'g', advanceWidth: 0, contours: [] })).toBe('empty');
    expect(getGlyphStatus({ name: 'g', advanceWidth: 500, contours: [boxContour(0, 0, 500, 700)] })).toBe('direct');
    const composed: UfoGlyph = {
      name: 'acircumflexacute',
      advanceWidth: 500,
      contours: [],
      components: [{ base: 'a' }, { base: 'acutecomb', xOffset: 10, yOffset: 20 }],
    };
    expect(getGlyphStatus(composed)).toBe('component');
    const overridden: UfoGlyph = {
      ...composed,
      lib: { [COMPONENT_DELTAS_KEY]: { acutecomb: { x: 1, y: 2 } } },
    };
    expect(getGlyphStatus(overridden)).toBe('overridden');
  });

  it('decomposes one composed glyph to Mode A without touching other glyphs', () => {
    const glyphs = baseGlyphs();
    const composed = composeVietnameseGlyph(getVietnamesePreset('acircumflexacute')!, glyphs).glyph!;
    const nudged = updateGlyphComponentDelta(composed, glyphs, 'acutecomb', { x: 5, y: -3 });
    const other = composeVietnameseGlyph(getVietnamesePreset('abrevegrave')!, glyphs).glyph!;
    const map: Record<string, UfoGlyph> = { ...glyphs, acircumflexacute: nudged, abrevegrave: other };

    const warnings: string[] = [];
    const flattened = flattenGlyphContours(nudged, map, warnings);
    expect(warnings).toEqual([]);
    expect(flattened).toHaveLength(3);
    expect(flattened[0].points[0]).toMatchObject({ x: 20, y: 0 });

    const decomposed = decomposeGlyph(nudged, map);
    expect(decomposed.name).toBe('acircumflexacute');
    expect(decomposed.components).toBeUndefined();
    expect(decomposed.contours).toHaveLength(3);
    expect(decomposed.advanceWidth).toBe(500);
    expect(decomposed.unicodes).toEqual([0x1ea5]);
    expect(decomposed.lib?.[COMPONENT_DELTAS_KEY]).toBeUndefined();
    expect(getGlyphStatus(decomposed)).toBe('direct');
    // Map references remain untouched (other auto-generated glyphs untouched).
    expect(map.abrevegrave).toBe(other);
    expect(map.acircumflexacute).toBe(nudged);
    expect(other.components?.map((c) => c.base)).toEqual(['a', 'brevecomb', 'gravecomb']);

    const replaced = replaceWithDirectOutline(nudged, [boxContour(0, 0, 100, 100)], 600);
    expect(replaced.components).toBeUndefined();
    expect(replaced.advanceWidth).toBe(600);
    expect(replaced.lib?.[COMPONENT_DELTAS_KEY]).toBeUndefined();
    expect(getGlyphStatus(replaced)).toBe('direct');
  });
});

describe('UFO store round-trip for composed Vietnamese glyphs', () => {
  let dir: string;
  let fs: ScopedFs;

  beforeEach(() => {
    dir = makeTempDir();
    fs = new ScopedFs(nodeRawFs, dir, pathModule);
  });

  afterEach(() => {
    cleanupDir(dir);
  });

  it('writes components, anchors and lib deltas atomically and reloads them intact', async () => {
    const store = await UfoStore.create(fs, fontInfo, Object.values(fullGlyphsMap()));
    const result = await generateVietnameseInStore(store);
    expect(result.savedNames).toHaveLength(134);

    const reopened = await UfoStore.open(new ScopedFs(nodeRawFs, dir, pathModule));
    const composed = await reopened.loadGlyph('acircumflexacute');
    expect(composed).not.toBeNull();
    expect(composed!.unicodes).toEqual([0x1ea5]);
    expect(composed!.contours).toEqual([]);
    expect(composed!.components?.map((c) => c.base)).toEqual(['a', 'circumflexcomb', 'acutecomb']);
    expect(componentOffset(composed!, 'acutecomb')).toEqual({ x: 330, y: 660 });

    const baseA = await reopened.loadGlyph('a');
    expect(baseA?.anchors).toEqual([
      { name: 'top', x: 250, y: 500 },
      { name: 'bottom', x: 250, y: 0 },
    ]);

    const glifXml = readFileSync(join(dir, 'glyphs', 'acircumflexacute.glif'), 'utf8');
    expect(glifXml).toContain('<component base="a"');
    expect(glifXml).toContain('<component base="circumflexcomb" xOffset="240" yOffset="480"/>');
    expect(glifXml).toContain('<component base="acutecomb" xOffset="330" yOffset="660"/>');
    const baseXml = readFileSync(join(dir, 'glyphs', 'a.glif'), 'utf8');
    expect(baseXml).toContain('<anchor name="top" x="250" y="500"/>');

    // Nudge acute on ấ only, save, then move base `a` anchor and regenerate.
    const nudged = updateGlyphComponentDelta(composed!, await loadMap(reopened), 'acutecomb', { x: 5, y: -3 });
    await reopened.saveGlyph(nudged);
    const movedA: UfoGlyph = {
      ...baseA!,
      anchors: [
        { name: 'top', x: 260, y: 520 },
        { name: 'bottom', x: 250, y: 0 },
      ],
    };
    await reopened.saveGlyph(movedA);

    const regenerated = await generateVietnameseInStore(reopened);
    expect(regenerated.savedNames).toContain('acircumflexacute');
    const reloadedAgain = await UfoStore.open(new ScopedFs(nodeRawFs, dir, pathModule));
    const finalGlyph = await reloadedAgain.loadGlyph('acircumflexacute');
    expect(finalGlyph!.components?.map((c) => c.base)).toEqual(['a', 'circumflexcomb', 'acutecomb']);
    expect(componentOffset(finalGlyph!, 'circumflexcomb')).toEqual({ x: 250, y: 500 });
    expect(componentOffset(finalGlyph!, 'acutecomb')).toEqual({ x: 345, y: 677 });
    expect(getComponentDeltas(finalGlyph!)).toEqual({ acutecomb: { x: 5, y: -3 } });

    const deltaXml = readFileSync(join(dir, 'glyphs', 'acircumflexacute.glif'), 'utf8');
    expect(deltaXml).toContain('<key>com.scctlm.componentDeltas</key>');
    expect(deltaXml).toContain('<key>acutecomb</key>');
    expect(deltaXml).toContain('<key>x</key>');
    expect(deltaXml).toContain('<integer>5</integer>');
    expect(deltaXml).toContain('<integer>-3</integer>');
  });

  it('opens the generated workspace with ufoLib2 when available', async () => {
    const python = process.platform === 'win32' ? 'python' : 'python3';
    const probe = spawnSync(python, ['-c', 'import ufoLib2'], { encoding: 'utf8' });
    if (probe.status !== 0) return;

    const store = await UfoStore.create(fs, fontInfo, Object.values(fullGlyphsMap()));
    await generateVietnameseInStore(store);

    const script = [
      'import sys',
      'from ufoLib2 import Font',
      'font = Font.open(sys.argv[1])',
      "glyph = font['acircumflexacute']",
      'names = [component.baseGlyph for component in glyph.components]',
      "assert names == ['a', 'circumflexcomb', 'acutecomb'], names",
      'assert glyph.width == 500, glyph.width',
      "assert font['a'].anchors['top'].x == 250",
      "assert len(font['acircumflexacute'].components) == 3",
    ].join('\n');
    const res = spawnSync(python, ['-c', script, dir], { encoding: 'utf8' });
    expect(res.status, res.stderr).toBe(0);
  });
});

async function loadMap(store: UfoStore): Promise<Record<string, UfoGlyph>> {
  const map: Record<string, UfoGlyph> = {};
  for (const glyph of await store.loadAllGlyphs()) map[glyph.name] = glyph;
  return map;
}

describe('unicode-presets coverage', () => {
  it('exposes categories, ASCII presets and combining mark zero-width entries', () => {
    expect(COMBINING_MARK_PRESETS.every((entry) => entry.zeroWidth === true)).toBe(true);
    expect(getPresetByGlyphName('A')).toMatchObject({ char: 'A', codepoints: [0x41] });
    expect(getPresetByGlyphName('a')).toMatchObject({ char: 'a', codepoints: [0x61] });
    expect(getPresetByGlyphName('nine')).toMatchObject({ char: '9', codepoints: [0x39] });
    expect(getPresetByGlyphName('exclam')).toMatchObject({ char: '!', codepoints: [0x21] });
    expect(getPresetByGlyphName('A')).toBeDefined();
    expect(VIETNAMESE_PRESETS.every((entry) => entry.recipe !== undefined)).toBe(true);
  });
});
