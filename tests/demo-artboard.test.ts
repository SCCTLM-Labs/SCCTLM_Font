import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ScopedFs, type RawFs } from '../src/bridge/node-fs';
import { UfoStore } from '../src/core/ufo-store';
import {
  DEMO_ARTBOARD_HEIGHT,
  DEMO_ARTBOARD_NAME,
  DEMO_ARTBOARD_WIDTH,
  DEMO_DEFAULT_HEADLINE,
  DEMO_MAX_POINTS,
  buildDemoArtboardLayout,
  toDemoArtboardPayload,
} from '../src/core/demo-artboard';
import type { UfoGlyph } from '../src/core/types';

function rectGlyph(
  name: string,
  advance: number,
  unicode: number,
  xMin = 20,
  xMax = 580,
  yMax = 700,
): UfoGlyph {
  return {
    name,
    advanceWidth: advance,
    unicodes: [unicode],
    contours: [
      {
        points: [
          { x: xMin, y: 0, type: 'line' },
          { x: xMax, y: 0, type: 'line' },
          { x: xMax, y: yMax, type: 'line' },
          { x: xMin, y: yMax, type: 'line' },
        ],
      },
    ],
  };
}

function shapeBoundsX(points: Array<{ x: number }>): { minX: number; maxX: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
  }
  return { minX, maxX };
}

describe('demo artboard specimen layout builder', () => {
  const baseGlyphs: Record<string, UfoGlyph> = {
    A: rectGlyph('A', 600, 0x41, 20, 580),
    V: rectGlyph('V', 600, 0x56, 40, 560),
    space: { name: 'space', advanceWidth: 280, unicodes: [0x20], contours: [] },
  };

  it('lays out an actual-glyph specimen with real kerning and consistent point accounting', () => {
    const layout = buildDemoArtboardLayout({
      glyphs: baseGlyphs,
      kerning: { A: { V: -100 } },
      groups: {},
      fontInfo: { familyName: 'Test Sans', styleName: 'Regular', unitsPerEm: 1000 },
      headline: 'AV',
    });

    expect(layout.artboard).toEqual({
      name: DEMO_ARTBOARD_NAME,
      width: DEMO_ARTBOARD_WIDTH,
      height: DEMO_ARTBOARD_HEIGHT,
    });
    expect(layout.specimen).toMatchObject({
      familyName: 'Test Sans',
      styleName: 'Regular',
      headline: 'AV',
    });
    expect(layout.stats.glyphCount).toBe(3);
    expect(layout.stats.kerningPairCount).toBe(1);
    expect(layout.stats.shapeCount).toBe(layout.shapes.length);
    expect(layout.shapes.some((shape) => shape.name.startsWith('hero: missing'))).toBe(false);

    let contours = 0;
    let points = 0;
    for (const shape of layout.shapes) {
      contours += shape.contours.length;
      for (const contour of shape.contours) {
        points += contour.points.length;
        for (const pt of contour.points) {
          expect(Number.isFinite(pt.x)).toBe(true);
          expect(Number.isFinite(pt.y)).toBe(true);
        }
      }
    }
    expect(layout.stats.contourCount).toBe(contours);
    expect(layout.stats.pointCount).toBe(points);

    // Background is always a full 1920x1080 filled rectangle.
    expect(layout.shapes[0].name).toBe('background');
    expect(layout.shapes[0].filled).toBe(true);
    expect(layout.shapes[0].contours[0].points).toEqual([
      { x: 0, y: 0, type: 'line' },
      { x: 1920, y: 0, type: 'line' },
      { x: 1920, y: 1080, type: 'line' },
      { x: 0, y: 1080, type: 'line' },
    ]);

    const heroShapes = layout.shapes.filter((shape) => shape.name.startsWith('hero: '));
    expect(heroShapes.map((shape) => shape.name)).toEqual(['hero: A', 'hero: V']);
    const aBounds = shapeBoundsX(heroShapes[0].contours[0].points);
    const vBounds = shapeBoundsX(heroShapes[1].contours[0].points);
    const scale = 96 / 1000;
    // A starts at margin 96 + lsb 20 * scale; V origin is 96 + (600 - 100) * scale.
    expect(aBounds.minX).toBeCloseTo(96 + 20 * scale, 2);
    expect(aBounds.maxX).toBeCloseTo(96 + 580 * scale, 2);
    expect(vBounds.minX).toBeCloseTo(96 + (600 - 100) * scale + 40 * scale, 2);
    // Hero baseline 310 with 700-unit caps above it (y-down artboard coordinates).
    const yValues = heroShapes[0].contours[0].points.map((p) => p.y);
    expect(Math.max(...yValues)).toBeCloseTo(310, 2);
    expect(Math.min(...yValues)).toBeCloseTo(310 - 700 * scale, 2);

    const unkerned = buildDemoArtboardLayout({
      glyphs: baseGlyphs,
      kerning: {},
      fontInfo: { familyName: 'Test Sans', styleName: 'Regular', unitsPerEm: 1000 },
      headline: 'AV',
    });
    const unkernedShapes = unkerned.shapes.filter((shape) => shape.name.startsWith('hero: '));
    const unkernedV = shapeBoundsX(unkernedShapes[1].contours[0].points);
    expect(unkernedV.minX - vBounds.minX).toBeCloseTo(100 * scale, 2);

    const payload = toDemoArtboardPayload(layout);
    expect(payload).toEqual({
      width: DEMO_ARTBOARD_WIDTH,
      height: DEMO_ARTBOARD_HEIGHT,
      shapes: layout.shapes,
    });
  });

  it('flattens component glyphs and supports decomposed input via NFC resolution', () => {
    const glyphs: Record<string, UfoGlyph> = {
      A: rectGlyph('A', 600, 0x41, 20, 580),
      acutecomb: {
        name: 'acutecomb',
        advanceWidth: 0,
        unicodes: [0x301],
        contours: [
          {
            points: [
              { x: 0, y: 740, type: 'line' },
              { x: 60, y: 740, type: 'line' },
              { x: 60, y: 790, type: 'line' },
              { x: 0, y: 790, type: 'line' },
            ],
          },
        ],
      },
      Aacute: {
        name: 'Aacute',
        advanceWidth: 600,
        unicodes: [0xc1],
        contours: [],
        components: [
          { base: 'A' },
          { base: 'acutecomb', xOffset: 20, yOffset: 0 },
        ],
      },
    };

    const layout = buildDemoArtboardLayout({
      glyphs,
      fontInfo: { familyName: 'Test Sans', styleName: 'Regular', unitsPerEm: 1000 },
      headline: 'A\u0301',
    });
    expect(layout.shapes.some((shape) => shape.name.startsWith('hero: missing'))).toBe(false);
    const hero = layout.shapes.find((shape) => shape.name === 'hero: Aacute');
    expect(hero).toBeDefined();
    // Base A contour + accent component contour are flattened into real outlines.
    expect(hero!.contours).toHaveLength(2);
    expect(hero!.contours.reduce((sum, contour) => sum + contour.points.length, 0)).toBe(8);
    expect(hero!.filled).toBe(true);
    expect(hero!.color).toEqual([242, 244, 247]);
  });

  it('renders missing characters as stroked placeholders with warnings', () => {
    const layout = buildDemoArtboardLayout({
      glyphs: { A: baseGlyphs.A },
      headline: 'A\u2603',
      fontInfo: { familyName: 'Test Sans', styleName: 'Regular', unitsPerEm: 1000 },
    });
    const missing = layout.shapes.find((shape) => shape.name.startsWith('hero: missing '));
    expect(missing).toBeDefined();
    expect(missing!.filled).toBe(false);
    expect(missing!.stroked).toBe(true);
    expect(missing!.strokeWidth).toBeGreaterThan(0);
    expect(layout.stats.missingGlyphCount).toBeGreaterThanOrEqual(1);
    expect(layout.warnings.some((warning) => /missing glyph/i.test(warning))).toBe(true);
  });

  it('defaults to the Vietnamese showcase headline and bounds huge outlines safely', () => {
    const hugePoints = Array.from({ length: DEMO_MAX_POINTS + 5 }, (_, index) => ({
      x: index % 500,
      y: index % 700,
      type: 'line' as const,
    }));
    const glyphs: Record<string, UfoGlyph> = {
      snowman: {
        name: 'snowman',
        advanceWidth: 500,
        unicodes: [0x2603],
        contours: [{ points: hugePoints }],
      },
    };
    const layout = buildDemoArtboardLayout({
      glyphs,
      headline: '\u2603',
      fontInfo: { familyName: 'Test Sans', styleName: 'Regular', unitsPerEm: 1000 },
    });
    expect(layout.specimen.headline).toBe('\u2603');
    expect(layout.shapes.some((shape) => shape.name === 'hero: snowman')).toBe(false);
    expect(layout.stats.pointCount).toBeLessThanOrEqual(DEMO_MAX_POINTS);
    expect(layout.warnings.some((warning) => /truncated/i.test(warning))).toBe(true);

    const defaults = buildDemoArtboardLayout({
      glyphs: {},
      fontInfo: { familyName: 'Empty', styleName: 'Regular', unitsPerEm: 1000 },
    });
    expect(defaults.specimen.headline).toBe(DEMO_DEFAULT_HEADLINE);
    expect(defaults.stats.glyphCount).toBe(0);
    expect(defaults.stats.shapeCount).toBe(defaults.shapes.length);
    expect(defaults.stats.missingGlyphCount).toBeGreaterThan(0);
    expect(defaults.warnings.some((warning) => /missing glyph/i.test(warning))).toBe(true);
  });

  it('renders the bundled SCCTLM_TayViet_Demo fixture with zero missing glyphs under point budget', async () => {
    const demoDir = path.resolve(__dirname, '..', 'fixtures', 'SCCTLM_TayViet_Demo.scctlm');
    const rawFs: RawFs = {
      readFile: (p) => fs.promises.readFile(p, 'utf-8'),
      writeFile: (p, d) => fs.promises.writeFile(p, d, 'utf-8'),
      rename: (a, b) => fs.promises.rename(a, b),
      mkdirp: async (p) => {
        await fs.promises.mkdir(p, { recursive: true });
      },
      unlink: (p) => fs.promises.unlink(p),
      readdir: async (p) =>
        (await fs.promises.readdir(p, { withFileTypes: true })).map((e) => ({
          name: e.name,
          isFile: e.isFile(),
          isDirectory: e.isDirectory(),
        })),
      stat: async (p) => {
        try {
          const s = await fs.promises.stat(p);
          return { isDirectory: s.isDirectory(), isFile: s.isFile() };
        } catch {
          return null;
        }
      },
      realpath: (p) => fs.promises.realpath(p),
    };
    const store = await UfoStore.open(new ScopedFs(rawFs, demoDir, path));
    const doc = await store.toDocument();
    const glyphs: Record<string, UfoGlyph> = {};
    for (const g of doc.glyphs) glyphs[g.name] = g;
    const layout = buildDemoArtboardLayout({
      glyphs,
      kerning: await store.loadKerning(),
      groups: await store.loadGroups(),
      fontInfo: doc.info,
    });

    expect(doc.info.familyName).toBe('SCCTLM TayViet Demo');
    expect(layout.stats.glyphCount).toBeGreaterThanOrEqual(234);
    expect(layout.stats.missingGlyphCount).toBe(0);
    expect(layout.stats.pointCount).toBeLessThan(DEMO_MAX_POINTS);
    expect(layout.warnings).toEqual([]);
  });
});
