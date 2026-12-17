// Cycle-safe glyph layout & UFO v3 kerning lookup engine (Phase 3).
//
// - Resolves `.glif` contours and `<component>` references recursively with a
//   visited cycle detector, max recursion depth 8, and a max expanded contour cap.
// - Looks up kerning with standard UFO v3 precedence:
//     1. exact glyph-glyph
//     2. glyph-group (public.kern2.*)
//     3. group-glyph (public.kern1.*)
//     4. group-group
// - Lays out NFC strings into runs (font units, y-up) and exposes hit boxes for
//   glyph metrics (LSB/RSB) and inter-glyph pair kerning.

import { findPresetByChar, glyphNameForChar } from '../data/unicode-presets';
import type { FontComponent, FontContour, FontPoint, UfoGlyph } from './types';

export const MAX_COMPONENT_DEPTH = 8;
export const MAX_EXPANDED_CONTOURS = 256;
export const KERN1_PREFIX = 'public.kern1.';
export const KERN2_PREFIX = 'public.kern2.';

export type KerningMap = Record<string, Record<string, number>>;
export type GroupsMap = Record<string, string[]>;
export type GlyphMap = Record<string, UfoGlyph> | Map<string, UfoGlyph>;

export type KerningSource = 'exact' | 'glyph-group' | 'group-glyph' | 'group-group' | 'none';

export interface KerningMatch {
  value: number;
  source: KerningSource;
  leftKey?: string;
  rightKey?: string;
}

export interface OutlineBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function isKern1GroupName(name: string): boolean {
  return name.startsWith(KERN1_PREFIX) && name.length > KERN1_PREFIX.length;
}

export function isKern2GroupName(name: string): boolean {
  return name.startsWith(KERN2_PREFIX) && name.length > KERN2_PREFIX.length;
}

export function sideOfKernGroup(name: string): 1 | 2 | null {
  if (isKern1GroupName(name)) return 1;
  if (isKern2GroupName(name)) return 2;
  return null;
}

/** Builds glyph -> kerning group indexes. A glyph joins the first sorted group per side. */
export interface GroupIndex {
  kern1: Map<string, string>;
  kern2: Map<string, string>;
}

export function buildGroupIndex(groups: GroupsMap | undefined): GroupIndex {
  const kern1 = new Map<string, string>();
  const kern2 = new Map<string, string>();
  if (!groups) return { kern1, kern2 };
  for (const groupName of Object.keys(groups).sort()) {
    const side = sideOfKernGroup(groupName);
    if (side === null) continue;
    const target = side === 1 ? kern1 : kern2;
    for (const glyphName of groups[groupName] ?? []) {
      if (!target.has(glyphName)) target.set(glyphName, groupName);
    }
  }
  return { kern1, kern2 };
}

function lookupEntry(kerning: KerningMap, leftKey: string, rightKey: string): number | undefined {
  const row = kerning[leftKey];
  if (!row || !Object.prototype.hasOwnProperty.call(row, rightKey)) return undefined;
  const value = row[rightKey];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function lookupKerningWithIndex(
  leftGlyph: string,
  rightGlyph: string,
  kerning: KerningMap | undefined,
  index: GroupIndex,
): KerningMatch {
  const map = kerning ?? {};
  const exact = lookupEntry(map, leftGlyph, rightGlyph);
  if (exact !== undefined) {
    return { value: exact, source: 'exact', leftKey: leftGlyph, rightKey: rightGlyph };
  }
  const leftGroup = index.kern1.get(leftGlyph);
  const rightGroup = index.kern2.get(rightGlyph);
  if (rightGroup) {
    const value = lookupEntry(map, leftGlyph, rightGroup);
    if (value !== undefined) {
      return { value, source: 'glyph-group', leftKey: leftGlyph, rightKey: rightGroup };
    }
  }
  if (leftGroup) {
    const value = lookupEntry(map, leftGroup, rightGlyph);
    if (value !== undefined) {
      return { value, source: 'group-glyph', leftKey: leftGroup, rightKey: rightGlyph };
    }
  }
  if (leftGroup && rightGroup) {
    const value = lookupEntry(map, leftGroup, rightGroup);
    if (value !== undefined) {
      return { value, source: 'group-group', leftKey: leftGroup, rightKey: rightGroup };
    }
  }
  return { value: 0, source: 'none' };
}

export function lookupKerning(
  leftGlyph: string,
  rightGlyph: string,
  kerning: KerningMap | undefined,
  groups: GroupsMap | undefined,
): KerningMatch {
  return lookupKerningWithIndex(leftGlyph, rightGlyph, kerning, buildGroupIndex(groups));
}

// ---------------------------------------------------------------------------
// Component resolution
// ---------------------------------------------------------------------------

type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function componentMatrix(component: FontComponent): Matrix {
  if (component.transform && component.transform.length === 6) {
    const [a, b, c, d, e, f] = component.transform;
    return [a, b, c, d, e + (component.xOffset ?? 0), f + (component.yOffset ?? 0)];
  }
  const xScale = component.xScale ?? 1;
  const yScale = component.yScale ?? 1;
  const xyScale = component.xyScale ?? 0;
  const yxScale = component.yxScale ?? 0;
  return [xScale, xyScale, yxScale, yScale, component.xOffset ?? 0, component.yOffset ?? 0];
}

function multiply(parent: Matrix, child: Matrix): Matrix {
  const [pa, pb, pc, pd, pe, pf] = parent;
  const [ca, cb, cc, cd, ce, cf] = child;
  return [
    pa * ca + pc * cb,
    pb * ca + pd * cb,
    pa * cc + pc * cd,
    pb * cc + pd * cd,
    pa * ce + pc * cf + pe,
    pb * ce + pd * cf + pf,
  ];
}

function transformPoint(point: FontPoint, m: Matrix): FontPoint {
  const x = round2(m[0] * point.x + m[2] * point.y + m[4]);
  const y = round2(m[1] * point.x + m[3] * point.y + m[5]);
  const out: FontPoint = { x, y };
  if (point.type !== undefined) out.type = point.type;
  if (point.smooth === true) out.smooth = true;
  return out;
}

function toGlyphMap(glyphs: GlyphMap): Map<string, UfoGlyph> {
  if (glyphs instanceof Map) return glyphs;
  return new Map(Object.entries(glyphs));
}

export interface ResolveOutlineOptions {
  maxDepth?: number;
  maxContours?: number;
}

export interface ResolvedOutline {
  contours: FontContour[];
  warnings: string[];
  truncated: boolean;
}

/**
 * Resolves a glyph's own contours plus recursively expanded components into font
 * coordinates. Cycles, missing components, nesting deeper than maxDepth (8) and
 * outlines exceeding maxContours (256) are skipped with warnings; never throws.
 */
export function resolveGlyphContours(
  glyph: UfoGlyph,
  glyphs: GlyphMap,
  options: ResolveOutlineOptions = {},
): ResolvedOutline {
  const map = toGlyphMap(glyphs);
  const maxDepth = options.maxDepth ?? MAX_COMPONENT_DEPTH;
  const maxContours = options.maxContours ?? MAX_EXPANDED_CONTOURS;
  const contours: FontContour[] = [];
  const warnings: string[] = [];
  const active = new Set<string>([glyph.name]);
  let truncated = false;

  const walk = (current: UfoGlyph, matrix: Matrix, depth: number): void => {
    if (truncated) return;
    for (const contour of current.contours ?? []) {
      if (contours.length >= maxContours) {
        truncated = true;
        warnings.push(`Expanded contour limit (${maxContours}) reached at "${current.name}"; remaining contours skipped.`);
        return;
      }
      const points = (contour.points ?? []).map((point) => transformPoint(point, matrix));
      const next: FontContour = { points };
      if (contour.identifier !== undefined) next.identifier = contour.identifier;
      contours.push(next);
    }
    for (const component of current.components ?? []) {
      if (truncated) return;
      const base = map.get(component.base);
      if (!base) {
        warnings.push(`Glyph "${current.name}" references missing component "${component.base}".`);
        continue;
      }
      if (depth + 1 > maxDepth) {
        warnings.push(`Component nesting exceeds max depth ${maxDepth} at "${base.name}"; skipped.`);
        continue;
      }
      if (active.has(base.name)) {
        warnings.push(`Component cycle detected at "${base.name}" (from "${current.name}"); skipped.`);
        continue;
      }
      active.add(base.name);
      walk(base, multiply(matrix, componentMatrix(component)), depth + 1);
      active.delete(base.name);
    }
  };

  walk(glyph, IDENTITY, 0);
  return { contours, warnings, truncated };
}

export function outlineBounds(contours: readonly FontContour[] | undefined): OutlineBounds | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let seen = false;
  for (const contour of contours ?? []) {
    for (const point of contour.points ?? []) {
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
      seen = true;
      if (point.x < minX) minX = point.x;
      if (point.y < minY) minY = point.y;
      if (point.x > maxX) maxX = point.x;
      if (point.y > maxY) maxY = point.y;
    }
  }
  return seen ? { minX, minY, maxX, maxY } : null;
}

export interface GlyphSidebearings {
  advance: number;
  lsb: number;
  rsb: number;
  bounds: OutlineBounds | null;
}

/** Computes LSB/RSB from resolved outline bounds and the glyph advance width. */
export function glyphSidebearings(
  glyph: UfoGlyph | null | undefined,
  glyphs: GlyphMap,
  options: ResolveOutlineOptions = {},
): GlyphSidebearings {
  if (!glyph) return { advance: 0, lsb: 0, rsb: 0, bounds: null };
  const advance = Number.isFinite(glyph.advanceWidth) ? glyph.advanceWidth : 0;
  const resolved = resolveGlyphContours(glyph, glyphs, options);
  const bounds = outlineBounds(resolved.contours);
  const lsb = bounds ? round2(bounds.minX) : 0;
  const rsb = bounds ? round2(advance - bounds.maxX) : round2(advance);
  return { advance, lsb, rsb, bounds };
}

// ---------------------------------------------------------------------------
// Text layout
// ---------------------------------------------------------------------------

export interface LayoutOptions {
  unitsPerEm?: number;
  fontSize?: number;
  /** Extra letter spacing in font units, added between adjacent glyphs. */
  tracking?: number;
  /** Line-height multiplier (informational for the renderer). */
  lineHeight?: number;
  ascender?: number;
  descender?: number;
  /** Wrap lines to this width in font units. Undefined disables wrapping. */
  wrapWidth?: number;
  maxDepth?: number;
  maxContours?: number;
}

export interface GlyphRun {
  /** Index within the line. */
  index: number;
  char: string;
  glyphName: string;
  glyph: UfoGlyph | null;
  /** Pen x before the glyph, in font units relative to the line start. */
  x: number;
  advance: number;
  lsb: number;
  rsb: number;
  bounds: OutlineBounds | null;
  /** Kerning applied after this glyph (0 on the last run of a line). */
  kernAfter: number;
  kernSource: KerningSource;
  kernLeftKey?: string;
  kernRightKey?: string;
}

export interface GlyphHitBox {
  glyphName: string;
  runIndex: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  lsbHandleX: number;
  rsbHandleX: number;
  advance: number;
  lsb: number;
  rsb: number;
}

export interface PairHitBox {
  left: string;
  right: string;
  leftRunIndex: number;
  rightRunIndex: number;
  /** x of the visual gap center, in font units relative to the line start. */
  x: number;
  kern: number;
  source: KerningSource;
  leftKey?: string;
  rightKey?: string;
}

export interface LayoutLine {
  text: string;
  runs: GlyphRun[];
  width: number;
  glyphHits: GlyphHitBox[];
  pairHits: PairHitBox[];
}

export interface LayoutResult {
  text: string;
  unitsPerEm: number;
  fontSize: number;
  scale: number;
  tracking: number;
  lineHeight: number;
  ascender: number;
  descender: number;
  lines: LayoutLine[];
  warnings: string[];
}

interface RawRun {
  char: string;
  glyphName: string;
  glyph: UfoGlyph | null;
  advance: number;
  lsb: number;
  rsb: number;
  bounds: OutlineBounds | null;
  kernAfter: number;
  kernSource: KerningSource;
  kernLeftKey?: string;
  kernRightKey?: string;
}

function resolveCharGlyph(
  char: string,
  glyphs: Record<string, UfoGlyph>,
  unicodeMap: Map<number, UfoGlyph>,
): { glyphName: string; glyph: UfoGlyph | null } {
  const cp = char.codePointAt(0);
  if (cp !== undefined) {
    const byUnicode = unicodeMap.get(cp);
    if (byUnicode) return { glyphName: byUnicode.name, glyph: byUnicode };
  }
  const preset = findPresetByChar(char);
  const glyphName = preset ? preset.glyphName : glyphNameForChar(char);
  return { glyphName, glyph: glyphs[glyphName] ?? null };
}

function buildUnicodeMap(glyphs: Record<string, UfoGlyph>): Map<number, UfoGlyph> {
  const map = new Map<number, UfoGlyph>();
  for (const glyphName of Object.keys(glyphs).sort()) {
    const glyph = glyphs[glyphName];
    for (const cp of glyph.unicodes ?? []) {
      if (!map.has(cp)) map.set(cp, glyph);
    }
  }
  return map;
}


function wrapRawRuns(runs: readonly RawRun[], wrapWidth: number, tracking: number): Array<{ start: number; end: number }> {
  const segments: Array<{ start: number; end: number }> = [];
  let start = 0;
  while (start < runs.length) {
    let lastSpace = -1;
    let end = runs.length;
    let next = runs.length;
    let width = 0;
    for (let i = start; i < runs.length; i++) {
      const run = runs[i];
      if (i > start) width += runs[i - 1].kernAfter + tracking;
      width += run.advance;
      if (width > wrapWidth && i > start) {
        if (lastSpace > start) {
          end = lastSpace;
          next = lastSpace + 1;
        } else {
          end = i;
          next = i;
        }
        break;
      }
      if (run.char === ' ' && i > start) lastSpace = i;
    }
    if (end === start) {
      end = start + 1;
      next = start + 1;
    }
    segments.push({ start, end });
    start = next;
  }
  return segments;
}

function layoutLineFromRaw(runs: readonly RawRun[], tracking: number, ascender: number, descender: number): LayoutLine {
  const glyphRuns: GlyphRun[] = [];
  let pen = 0;
  for (let i = 0; i < runs.length; i++) {
    const raw = runs[i];
    const isLast = i === runs.length - 1;
    const run: GlyphRun = {
      index: i,
      char: raw.char,
      glyphName: raw.glyphName,
      glyph: raw.glyph,
      x: round2(pen),
      advance: raw.advance,
      lsb: raw.lsb,
      rsb: raw.rsb,
      bounds: raw.bounds,
      kernAfter: isLast ? 0 : raw.kernAfter,
      kernSource: isLast ? 'none' : raw.kernSource,
    };
    if (!isLast) {
      if (raw.kernLeftKey !== undefined) run.kernLeftKey = raw.kernLeftKey;
      if (raw.kernRightKey !== undefined) run.kernRightKey = raw.kernRightKey;
    }
    glyphRuns.push(run);
    pen += raw.advance;
    if (!isLast) pen += raw.kernAfter + tracking;
  }

  const glyphHits: GlyphHitBox[] = glyphRuns.map((run) => ({
    glyphName: run.glyphName,
    runIndex: run.index,
    xMin: run.x,
    xMax: round2(run.x + run.advance),
    yMin: run.bounds ? run.bounds.minY : descender,
    yMax: run.bounds ? run.bounds.maxY : ascender,
    lsbHandleX: run.x,
    rsbHandleX: round2(run.x + run.advance),
    advance: run.advance,
    lsb: run.lsb,
    rsb: run.rsb,
  }));

  const pairHits: PairHitBox[] = [];
  for (let i = 0; i < glyphRuns.length - 1; i++) {
    const left = glyphRuns[i];
    const right = glyphRuns[i + 1];
    const hit: PairHitBox = {
      left: left.glyphName,
      right: right.glyphName,
      leftRunIndex: left.index,
      rightRunIndex: right.index,
      x: round2((left.x + left.advance + right.x) / 2),
      kern: left.kernAfter,
      source: left.kernSource,
    };
    if (left.kernLeftKey !== undefined) hit.leftKey = left.kernLeftKey;
    if (left.kernRightKey !== undefined) hit.rightKey = left.kernRightKey;
    pairHits.push(hit);
  }

  return {
    text: glyphRuns.map((run) => run.char).join(''),
    runs: glyphRuns,
    width: round2(pen),
    glyphHits,
    pairHits,
  };
}

/**
 * Lays out an NFC-normalized string into lines of glyph runs in font units.
 * Kerning uses UFO v3 precedence (exact > glyph-group > group-glyph > group-group).
 */
export function layoutText(
  text: string,
  glyphs: Record<string, UfoGlyph>,
  kerning: KerningMap | undefined = {},
  groups: GroupsMap | undefined = {},
  options: LayoutOptions = {},
): LayoutResult {
  const unitsPerEm = options.unitsPerEm && options.unitsPerEm > 0 ? options.unitsPerEm : 1000;
  const fontSize = options.fontSize && options.fontSize > 0 ? options.fontSize : 48;
  const scale = fontSize / unitsPerEm;
  const tracking = Number.isFinite(options.tracking) ? options.tracking! : 0;
  const lineHeight = options.lineHeight && options.lineHeight > 0 ? options.lineHeight : 1.4;
  const ascender = options.ascender ?? unitsPerEm * 0.8;
  const descender = options.descender ?? -unitsPerEm * 0.2;
  const wrapWidth = options.wrapWidth !== undefined && options.wrapWidth > 0 ? options.wrapWidth : undefined;
  const maxDepth = options.maxDepth ?? MAX_COMPONENT_DEPTH;
  const maxContours = options.maxContours ?? MAX_EXPANDED_CONTOURS;

  const normalized = (text ?? '').normalize('NFC');
  const unicodeMap = buildUnicodeMap(glyphs);
  const groupIndex = buildGroupIndex(groups);
  const kerningMap = kerning ?? {};
  const warnings: string[] = [];
  const warningSet = new Set<string>();
  const warn = (message: string): void => {
    if (warningSet.has(message)) return;
    warningSet.add(message);
    warnings.push(message);
  };

  const outlineMemo = new Map<string, { bounds: OutlineBounds | null; lsb: number; rsb: number }>();
  const measureGlyph = (glyphName: string, glyph: UfoGlyph | null): { bounds: OutlineBounds | null; lsb: number; rsb: number } => {
    const cached = outlineMemo.get(glyphName);
    if (cached) return cached;
    let entry: { bounds: OutlineBounds | null; lsb: number; rsb: number };
    if (!glyph) {
      warn(`Missing glyph "${glyphName}" in proofing text.`);
      entry = { bounds: null, lsb: 0, rsb: 0 };
    } else {
      const resolved = resolveGlyphContours(glyph, glyphs, { maxDepth, maxContours });
      for (const warning of resolved.warnings) warn(warning);
      const bounds = outlineBounds(resolved.contours);
      const advance = Number.isFinite(glyph.advanceWidth) ? glyph.advanceWidth : 0;
      entry = {
        bounds,
        lsb: bounds ? round2(bounds.minX) : 0,
        rsb: bounds ? round2(advance - bounds.maxX) : round2(advance),
      };
    }
    outlineMemo.set(glyphName, entry);
    return entry;
  };

  const paragraphs = normalized.split('\n');
  const lines: LayoutLine[] = [];

  for (const paragraph of paragraphs) {
    const chars = Array.from(paragraph);
    const rawRuns: RawRun[] = [];
    for (const char of chars) {
      const { glyphName, glyph } = resolveCharGlyph(char, glyphs, unicodeMap);
      const metrics = measureGlyph(glyphName, glyph);
      const advance = glyph && Number.isFinite(glyph.advanceWidth) ? glyph.advanceWidth : 0;
      rawRuns.push({
        char,
        glyphName,
        glyph,
        advance,
        lsb: metrics.lsb,
        rsb: metrics.rsb,
        bounds: metrics.bounds,
        kernAfter: 0,
        kernSource: 'none',
      });
    }

    for (let i = 0; i < rawRuns.length - 1; i++) {
      const match = lookupKerningWithIndex(rawRuns[i].glyphName, rawRuns[i + 1].glyphName, kerningMap, groupIndex);
      rawRuns[i].kernAfter = match.value;
      rawRuns[i].kernSource = match.source;
      if (match.leftKey !== undefined) rawRuns[i].kernLeftKey = match.leftKey;
      if (match.rightKey !== undefined) rawRuns[i].kernRightKey = match.rightKey;
    }

    if (rawRuns.length === 0) {
      lines.push({ text: '', runs: [], width: 0, glyphHits: [], pairHits: [] });
      continue;
    }

    const segments = wrapWidth !== undefined ? wrapRawRuns(rawRuns, wrapWidth, tracking) : [{ start: 0, end: rawRuns.length }];
    for (const segment of segments) {
      lines.push(layoutLineFromRaw(rawRuns.slice(segment.start, segment.end), tracking, ascender, descender));
    }
  }

  return {
    text: normalized,
    unitsPerEm,
    fontSize,
    scale,
    tracking,
    lineHeight,
    ascender,
    descender,
    lines,
    warnings,
  };
}
