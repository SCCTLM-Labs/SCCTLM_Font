// Font specimen artboard layout builder for Illustrator's draw bridge.
//
// Produces a self-contained vector layout (1920x1080 pt, y-down artboard local
// coordinates) using the panel's ACTUAL current glyphs: components are flattened
// and kerning comes from glyph-layout.ts. The bridge forwards these shapes to
// host/bridge-draw.jsx (`drawDemoArtboard`) so the specimen renders even before
// the font is installed on the operating system.

import { flattenGlyphContours } from './diacritic-composer';
import { layoutText, type GroupsMap, type KerningMap } from './glyph-layout';
import type { FontContour, FontInfo, FontPoint, UfoGlyph } from './types';

export const DEMO_ARTBOARD_NAME = 'SCCTLM_Demo_Specimen';
export const DEMO_LAYER_NAME = 'SCCTLM_Demo_Specimen';
export const DEMO_ARTBOARD_WIDTH = 1920;
export const DEMO_ARTBOARD_HEIGHT = 1080;
export const DEMO_DEFAULT_HEADLINE = 'Tiếng Việt có dấu — Ă Â Đ Ê Ô Ơ Ư';
export const DEMO_PUNCTUATION_SPECIMEN = '.,!?;:-–—()[]{}"\'/@#&+%*=_';
export const DEMO_VIETNAMESE_ROW_1 = 'Ắ Ằ Ẳ Ẵ Ặ Ế Ề Ể Ễ Ệ Ớ Ờ Ở Ỡ Ợ Ứ Ừ Ử Ữ Ự';
export const DEMO_VIETNAMESE_ROW_2 = 'À Á Ả Ã Ạ Đ Ă Â Ê Ô Ơ Ư ă â ê ô ơ ư đ';

// Safety caps mirrored by host/bridge-draw.jsx (which uses slightly higher
// hard limits so a layout within these bounds always draws cleanly).
export const DEMO_MAX_SHAPES = 3000;
export const DEMO_MAX_CONTOURS = 12000;
export const DEMO_MAX_POINTS = 60000;

export type DemoColor = [number, number, number];

export interface DemoShape {
  name: string;
  contours: FontContour[];
  filled: boolean;
  stroked?: boolean;
  strokeWidth?: number;
  color?: DemoColor;
}

export interface DemoArtboardInput {
  glyphs: Record<string, UfoGlyph>;
  kerning?: KerningMap;
  groups?: GroupsMap;
  fontInfo?: Partial<FontInfo>;
  headline?: string;
  unitsPerEm?: number;
  ascender?: number;
  descender?: number;
  xHeight?: number;
  capHeight?: number;
}

export interface DemoArtboardStats {
  glyphCount: number;
  kerningPairCount: number;
  shapeCount: number;
  contourCount: number;
  pointCount: number;
  missingGlyphCount: number;
}

export interface DemoArtboardLayout {
  artboard: { name: string; width: number; height: number };
  shapes: DemoShape[];
  stats: DemoArtboardStats;
  warnings: string[];
  specimen: { familyName: string; styleName: string; headline: string };
}

export interface DemoArtboardPayload {
  width: number;
  height: number;
  shapes: DemoShape[];
}

const BG_COLOR: DemoColor = [14, 17, 22];
const PANEL_COLOR: DemoColor = [21, 26, 34];
const RULE_COLOR: DemoColor = [38, 46, 58];
const TEXT_COLOR: DemoColor = [242, 244, 247];
const SOFT_COLOR: DemoColor = [200, 208, 220];
const MUTED_COLOR: DemoColor = [138, 148, 164];
const ACCENT_COLOR: DemoColor = [253, 183, 22];

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function positiveOr(value: unknown, fallback: number): number {
  const n = finiteOr(value, fallback);
  return n > 0 ? n : fallback;
}

function countKerningPairs(kerning: KerningMap | undefined): number {
  if (!kerning) return 0;
  let count = 0;
  for (const rights of Object.values(kerning)) {
    if (rights && typeof rights === 'object') count += Object.keys(rights).length;
  }
  return count;
}

function rectContour(x: number, y: number, width: number, height: number): FontContour {
  return {
    points: [
      { x: round2(x), y: round2(y), type: 'line' },
      { x: round2(x + width), y: round2(y), type: 'line' },
      { x: round2(x + width), y: round2(y + height), type: 'line' },
      { x: round2(x), y: round2(y + height), type: 'line' },
    ],
  };
}

interface TextStyle {
  fontSize: number;
  color: DemoColor;
  maxWidth?: number;
  maxLines?: number;
  align?: 'left' | 'right';
  lineHeight?: number;
  tracking?: number;
}

interface DrawTextResult {
  width: number;
  lines: number;
}

/**
 * Builds the complete specimen artboard layout from the current font.
 * Never throws on missing/broken glyphs: missing characters render as stroked
 * placeholder boxes and flattening issues are reported in `warnings`.
 */
export function buildDemoArtboardLayout(input: DemoArtboardInput): DemoArtboardLayout {
  const glyphs = input.glyphs ?? {};
  const kerning = input.kerning ?? {};
  const groups = input.groups ?? {};
  const unitsPerEm = positiveOr(input.unitsPerEm ?? input.fontInfo?.unitsPerEm, 1000);
  const ascender = finiteOr(input.ascender ?? input.fontInfo?.ascender, unitsPerEm * 0.8);
  const descender = finiteOr(input.descender ?? input.fontInfo?.descender, -unitsPerEm * 0.2);
  const familyName = (input.fontInfo?.familyName || 'SCCTLM Font').trim() || 'SCCTLM Font';
  const styleName = (input.fontInfo?.styleName || 'Regular').trim() || 'Regular';
  const glyphCount = Object.keys(glyphs).length;
  const kerningPairCount = countKerningPairs(kerning);
  const headline = (input.headline ?? '').trim() || DEMO_DEFAULT_HEADLINE;

  const width = DEMO_ARTBOARD_WIDTH;
  const height = DEMO_ARTBOARD_HEIGHT;
  const marginX = 96;
  const contentWidth = width - marginX * 2;
  const rightX = width - marginX;

  const shapes: DemoShape[] = [];
  const warnings: string[] = [];
  const warningSet = new Set<string>();
  const warn = (message: string): void => {
    if (!message || warningSet.has(message)) return;
    warningSet.add(message);
    warnings.push(message);
  };

  let contourCount = 0;
  let pointCount = 0;
  let missingGlyphCount = 0;
  let truncated = false;

  const pushShape = (shape: DemoShape): boolean => {
    if (shapes.length >= DEMO_MAX_SHAPES) {
      truncated = true;
      return false;
    }
    if (shape.contours.length === 0) return false;
    let points = 0;
    for (const contour of shape.contours) points += contour.points.length;
    if (
      contourCount + shape.contours.length > DEMO_MAX_CONTOURS ||
      pointCount + points > DEMO_MAX_POINTS
    ) {
      truncated = true;
      return false;
    }
    contourCount += shape.contours.length;
    pointCount += points;
    shapes.push(shape);
    return true;
  };

  const addRect = (name: string, x: number, y: number, w: number, h: number, color: DemoColor): void => {
    pushShape({
      name,
      contours: [rectContour(x, y, w, h)],
      filled: true,
      stroked: false,
      color,
    });
  };

  const layoutFor = (text: string, style: TextStyle) => {
    const scale = style.fontSize / unitsPerEm;
    const wrapWidth =
      style.maxWidth !== undefined && style.maxWidth > 0 ? style.maxWidth / scale : undefined;
    return {
      scale,
      layout: layoutText(text, glyphs, kerning, groups, {
        unitsPerEm,
        fontSize: style.fontSize,
        ascender,
        descender,
        ...(wrapWidth !== undefined ? { wrapWidth } : {}),
        tracking: style.tracking ?? 0,
        lineHeight: style.lineHeight ?? 1.12,
      }),
    };
  };

  const measureText = (text: string, style: TextStyle): number => {
    const { scale, layout } = layoutFor(text, { ...style, maxWidth: undefined, maxLines: undefined });
    let widest = 0;
    for (const line of layout.lines) widest = Math.max(widest, line.width * scale);
    return widest;
  };

  const drawText = (
    key: string,
    text: string,
    x: number,
    baselineY: number,
    style: TextStyle,
  ): DrawTextResult => {
    const { scale, layout } = layoutFor(text, style);
    for (const layoutWarning of layout.warnings) warn(layoutWarning);
    const maxLines = style.maxLines ?? 64;
    const lines = layout.lines.slice(0, maxLines);
    if (layout.lines.length > maxLines) {
      warn(`Specimen "${key}" exceeded ${maxLines} line(s) and was truncated.`);
    }
    const lineHeightPx = style.fontSize * (style.lineHeight ?? 1.12);
    let widest = 0;
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const line = lines[lineIndex];
      if (line.runs.length === 0) continue;
      const lineWidth = line.width * scale;
      widest = Math.max(widest, lineWidth);
      const startX = style.align === 'right' ? x - lineWidth : x;
      const baseline = baselineY + lineIndex * lineHeightPx;
      for (const run of line.runs) {
        if (run.char === ' ' && !run.glyph) continue;
        const runX = startX + run.x * scale;
        if (!run.glyph) {
          missingGlyphCount += 1;
          const boxW = Math.max(8, 0.45 * style.fontSize);
          const boxH = Math.max(10, 0.72 * style.fontSize);
          const bx = runX;
          const by = baseline - boxH;
          pushShape({
            name: `${key}: missing ${run.glyphName}`,
            contours: [rectContour(bx, by, boxW, boxH)],
            filled: false,
            stroked: true,
            strokeWidth: 1.5,
            color: MUTED_COLOR,
          });
          continue;
        }
        const flattenWarnings: string[] = [];
        const contours = flattenGlyphContours(run.glyph, glyphs, flattenWarnings);
        for (const flattenWarning of flattenWarnings) warn(flattenWarning);
        if (contours.length === 0) continue;
        const placed: FontContour[] = contours.map((contour) => ({
          points: contour.points.map((point: FontPoint) => {
            const placedPoint: FontPoint = {
              x: round2(runX + point.x * scale),
              y: round2(baseline - point.y * scale),
            };
            if (point.type !== undefined) placedPoint.type = point.type;
            if (point.smooth === true) placedPoint.smooth = true;
            return placedPoint;
          }),
        }));
        pushShape({
          name: `${key}: ${run.glyphName}`,
          contours: placed,
          filled: true,
          stroked: false,
          color: style.color,
        });
      }
    }
    return { width: widest, lines: lines.length };
  };

  // --- Background + header ------------------------------------------------
  addRect('background', 0, 0, width, height, BG_COLOR);
  addRect('header: accent bar', marginX, 58, 64, 6, ACCENT_COLOR);

  const badgeText = `${glyphCount} GLYPHS / ${kerningPairCount} KERN PAIRS`;
  const badgeTextWidth = measureText(badgeText, { fontSize: 20, color: MUTED_COLOR });
  const badgeWidth = Math.max(200, Math.ceil(badgeTextWidth + 44));
  const badgeHeight = 44;
  const badgeX = rightX - badgeWidth;
  const badgeY = 86;
  addRect('header: badge panel', badgeX, badgeY, badgeWidth, badgeHeight, PANEL_COLOR);
  addRect('header: badge accent', badgeX, badgeY, 4, badgeHeight, ACCENT_COLOR);
  drawText('header-badge', badgeText, rightX - 18, badgeY + 29, {
    fontSize: 20,
    color: SOFT_COLOR,
    align: 'right',
  });

  const titleText = `${familyName} — ${styleName}`;
  const titleMaxWidth = Math.max(360, badgeX - 24 - marginX);
  drawText('header', titleText, marginX, 132, {
    fontSize: 42,
    color: TEXT_COLOR,
    maxWidth: titleMaxWidth,
    maxLines: 1,
  });
  addRect('rule: header', marginX, 168, contentWidth, 2, RULE_COLOR);

  // --- Hero headline ------------------------------------------------------
  drawText('hero', headline, marginX, 310, {
    fontSize: 96,
    color: TEXT_COLOR,
    maxWidth: contentWidth,
    maxLines: 2,
    lineHeight: 1.12,
  });
  addRect('rule: hero', marginX, 462, contentWidth, 2, RULE_COLOR);

  // --- Character set specimen --------------------------------------------
  drawText('charset-label', 'CHARACTER SET', marginX, 502, {
    fontSize: 15,
    color: ACCENT_COLOR,
    tracking: 140,
  });
  drawText('charset-upper', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', marginX, 568, {
    fontSize: 42,
    color: TEXT_COLOR,
  });
  drawText('charset-lower', 'abcdefghijklmnopqrstuvwxyz', marginX, 638, {
    fontSize: 42,
    color: TEXT_COLOR,
  });
  const digits = drawText('charset-digits', '0123456789', marginX, 708, {
    fontSize: 42,
    color: TEXT_COLOR,
  });
  drawText('charset-punctuation', DEMO_PUNCTUATION_SPECIMEN, marginX + digits.width + 36, 708, {
    fontSize: 26,
    color: SOFT_COLOR,
  });
  drawText('charset-vietnamese-1', DEMO_VIETNAMESE_ROW_1, marginX, 804, {
    fontSize: 42,
    color: TEXT_COLOR,
    maxWidth: contentWidth,
    maxLines: 1,
  });
  drawText('charset-vietnamese-2', DEMO_VIETNAMESE_ROW_2, marginX, 870, {
    fontSize: 42,
    color: SOFT_COLOR,
    maxWidth: contentWidth,
    maxLines: 1,
  });
  addRect('rule: charset', marginX, 910, contentWidth, 2, RULE_COLOR);

  // --- Kerning & waterfall preview ---------------------------------------
  drawText('waterfall-label', 'KERNING & WATERFALL', marginX, 942, {
    fontSize: 14,
    color: ACCENT_COLOR,
    tracking: 140,
  });
  drawText('waterfall-36', 'AV To Va Vấ — HHOOHH nnnonn', marginX, 988, {
    fontSize: 36,
    color: TEXT_COLOR,
  });
  drawText('waterfall-24', 'Tiếng Việt có dấu — HHOOHH nnnonn AV To Va Vấ', marginX, 1032, {
    fontSize: 24,
    color: SOFT_COLOR,
  });
  drawText('waterfall-18', 'AV To Va Vấ — HHOOHH nnnonn / 0123456789', marginX, 1065, {
    fontSize: 18,
    color: MUTED_COLOR,
  });

  if (truncated) {
    warn('Demo artboard was truncated at the outline safety cap.');
  }

  return {
    artboard: { name: DEMO_ARTBOARD_NAME, width, height },
    shapes,
    stats: {
      glyphCount,
      kerningPairCount,
      shapeCount: shapes.length,
      contourCount,
      pointCount,
      missingGlyphCount,
    },
    warnings,
    specimen: { familyName, styleName, headline },
  };
}

/** Payload subset sent through the temp-file IPC bridge (no fonts/strings to eval). */
export function toDemoArtboardPayload(layout: DemoArtboardLayout): DemoArtboardPayload {
  return {
    width: layout.artboard.width,
    height: layout.artboard.height,
    shapes: layout.shapes,
  };
}
