// Dual-mode diacritics & composition engine.
// Mode A: direct contours stored in the .glif (imported from Illustrator or decomposed).
// Mode B: components + anchors (`base.anchor - mark._anchor + <lib> delta`).
// Manual per-glyph nudges live in each glyph's <lib> under `com.scctlm.componentDeltas`
// keyed by mark glyph name: { markName: { x, y } }.

import {
  BASE_ANCHOR_NAMES,
  COMBINING_MARK_SPECS,
  VIETNAMESE_BASE_GLYPHS,
  VIETNAMESE_PRESETS,
  getCombiningMarkSpec,
  getVietnamesePreset,
  type GlyphRecipe,
  type UnicodePresetEntry,
} from '../data/unicode-presets';
import type { FontAnchor, FontComponent, FontContour, FontPoint, UfoGlyph } from './types';

export const COMPONENT_DELTAS_KEY = 'com.scctlm.componentDeltas';

export interface ComponentDelta {
  x: number;
  y: number;
}

export type ComponentDeltas = Record<string, ComponentDelta>;

export type GlyphStatus = 'empty' | 'direct' | 'component' | 'overridden';

type GlyphMap = Record<string, UfoGlyph> | Map<string, UfoGlyph>;

interface EffectiveMark {
  glyphName: string;
  delta: ComponentDelta;
}

export interface VietnameseGenerationResult {
  glyphs: UfoGlyph[];
  generatedNames: string[];
  preservedDirect: string[];
  skipped: Array<{ glyphName: string; reason: string }>;
  warnings: string[];
}

/** Affine matrix [a, b, c, d, e, f]: x' = a*x + c*y + e, y' = b*x + d*y + f. */
type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

const ATTACHMENT_PAIRS: ReadonlyArray<{ markAnchor: string; baseAnchor: string }> = [
  { markAnchor: '_horn', baseAnchor: 'horn' },
  { markAnchor: '_bottom', baseAnchor: 'bottom' },
  { markAnchor: '_ogonek', baseAnchor: 'ogonek' },
  { markAnchor: '_stroke', baseAnchor: 'stroke' },
  { markAnchor: '_top', baseAnchor: 'top' },
];

const TOP_MARK_GLYPHS: Record<string, true> = {
  gravecomb: true,
  acutecomb: true,
  hookabovecomb: true,
  tildecomb: true,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function toGlyphMap(source: GlyphMap): Map<string, UfoGlyph> {
  if (source instanceof Map) return new Map(source);
  const map = new Map<string, UfoGlyph>();
  for (const [name, glyph] of Object.entries(source)) map.set(name, glyph);
  return map;
}

export function isDirectGlyph(glyph: UfoGlyph | null | undefined): boolean {
  if (!glyph) return false;
  const hasContours = (glyph.contours?.length ?? 0) > 0;
  const hasComponents = (glyph.components?.length ?? 0) > 0;
  return hasContours && !hasComponents;
}

export function isComposedGlyph(glyph: UfoGlyph | null | undefined): boolean {
  return !!glyph && (glyph.components?.length ?? 0) > 0;
}

/** Reads validated per-component deltas from a glyph's <lib>. Invalid entries are ignored. */
export function getComponentDeltas(glyph: UfoGlyph | null | undefined): ComponentDeltas {
  const out: ComponentDeltas = {};
  if (!glyph?.lib) return out;
  const raw = glyph.lib[COMPONENT_DELTAS_KEY];
  if (!isRecord(raw)) return out;
  for (const [name, value] of Object.entries(raw)) {
    if (!name) continue;
    let x: unknown;
    let y: unknown;
    if (isRecord(value)) {
      x = value.x;
      y = value.y;
    } else if (Array.isArray(value) && value.length === 2) {
      x = value[0];
      y = value[1];
    }
    if (typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)) {
      out[name] = { x: round2(x), y: round2(y) };
    }
  }
  return out;
}

function withDeltasInLib(lib: Record<string, unknown> | undefined, deltas: ComponentDeltas): Record<string, unknown> | undefined {
  const next: Record<string, unknown> = lib ? { ...lib } : {};
  const clean: Record<string, ComponentDelta> = {};
  for (const [name, delta] of Object.entries(deltas)) {
    if (!Number.isFinite(delta.x) || !Number.isFinite(delta.y)) continue;
    if (delta.x === 0 && delta.y === 0) continue;
    clean[name] = { x: round2(delta.x), y: round2(delta.y) };
  }
  if (Object.keys(clean).length > 0) next[COMPONENT_DELTAS_KEY] = clean;
  else delete next[COMPONENT_DELTAS_KEY];
  return Object.keys(next).length > 0 ? next : undefined;
}

export function getGlyphStatus(glyph: UfoGlyph | null | undefined): GlyphStatus {
  if (!glyph) return 'empty';
  const hasComponents = (glyph.components?.length ?? 0) > 0;
  if (hasComponents) {
    return Object.keys(getComponentDeltas(glyph)).length > 0 ? 'overridden' : 'component';
  }
  const hasContours = (glyph.contours?.length ?? 0) > 0;
  return hasContours ? 'direct' : 'empty';
}

export function findAnchor(anchors: readonly FontAnchor[] | undefined, name: string): FontAnchor | null {
  if (!anchors) return null;
  for (const anchor of anchors) {
    if (anchor.name === name && Number.isFinite(anchor.x) && Number.isFinite(anchor.y)) return anchor;
  }
  return null;
}

export function setAnchor(anchors: readonly FontAnchor[] | undefined, next: FontAnchor): FontAnchor[] {
  const out = (anchors ?? []).filter((a) => a.name !== next.name).map((a) => ({ ...a }));
  out.push({ name: next.name, x: round2(next.x), y: round2(next.y) });
  return out;
}

export function removeAnchor(anchors: readonly FontAnchor[] | undefined, name: string): FontAnchor[] {
  return (anchors ?? []).filter((a) => a.name !== name).map((a) => ({ ...a }));
}

function resolveEffectiveMarks(recipe: GlyphRecipe, glyphs: Map<string, UfoGlyph>, deltas: ComponentDeltas): EffectiveMark[] {
  const effective: EffectiveMark[] = [];
  const marks = recipe.marks;
  for (let i = 0; i < marks.length; i++) {
    const name = marks[i];
    const spec = getCombiningMarkSpec(name);
    const nextName = marks[i + 1];
    const nextSpec = nextName ? getCombiningMarkSpec(nextName) : undefined;
    const canStack =
      spec !== undefined &&
      spec.stackable === true &&
      spec.compound !== true &&
      nextName !== undefined &&
      nextSpec !== undefined &&
      TOP_MARK_GLYPHS[nextName] === true;
    if (canStack && nextName) {
      const compoundName = `${name}_${nextName}`;
      const compoundGlyph = glyphs.get(compoundName);
      if (compoundGlyph && findAnchor(compoundGlyph.anchors, '_top')) {
        const direct = deltas[compoundName];
        let delta = direct ? { ...direct } : { x: 0, y: 0 };
        if (!direct) {
          const d1 = deltas[name];
          const d2 = deltas[nextName];
          if (d1) {
            delta.x += d1.x;
            delta.y += d1.y;
          }
          if (d2) {
            delta.x += d2.x;
            delta.y += d2.y;
          }
        }
        effective.push({ glyphName: compoundName, delta: { x: round2(delta.x), y: round2(delta.y) } });
        i++;
        continue;
      }
    }
    const delta = deltas[name] ?? { x: 0, y: 0 };
    effective.push({ glyphName: name, delta: { x: round2(delta.x), y: round2(delta.y) } });
  }
  return effective;
}

interface ComposeAttempt {
  components: FontComponent[] | null;
  baseAdvanceWidth: number;
  reason?: string;
}

function tryComposeComponents(
  recipe: GlyphRecipe,
  glyphs: Map<string, UfoGlyph>,
  deltas: ComponentDeltas,
  scales: ReadonlyMap<string, readonly [number, number]> = new Map(),
): ComposeAttempt {
  const baseGlyph = glyphs.get(recipe.base);
  if (!baseGlyph) return { components: null, baseAdvanceWidth: 0, reason: `missing base glyph "${recipe.base}"` };

  const components: FontComponent[] = [{ base: recipe.base }];
  let stackTop: { x: number; y: number } | null = null;

  for (const mark of resolveEffectiveMarks(recipe, glyphs, deltas)) {
    const markGlyph = glyphs.get(mark.glyphName);
    if (!markGlyph) {
      return { components: null, baseAdvanceWidth: baseGlyph.advanceWidth, reason: `missing mark glyph "${mark.glyphName}"` };
    }
    const pair = ATTACHMENT_PAIRS.find((candidate) => findAnchor(markGlyph.anchors, candidate.markAnchor) !== null);
    if (!pair) {
      return {
        components: null,
        baseAdvanceWidth: baseGlyph.advanceWidth,
        reason: `mark "${mark.glyphName}" has no _top/_bottom/_horn/_ogonek/_stroke anchor`,
      };
    }
    const markAnchor = findAnchor(markGlyph.anchors, pair.markAnchor)!;
    let target: { x: number; y: number } | null;
    if (pair.markAnchor === '_top') {
      if (stackTop) {
        target = stackTop;
      } else {
        const baseTop = findAnchor(baseGlyph.anchors, 'top');
        if (!baseTop) {
          return {
            components: null,
            baseAdvanceWidth: baseGlyph.advanceWidth,
            reason: `base "${recipe.base}" missing anchor "top" for mark "${mark.glyphName}"`,
          };
        }
        target = baseTop;
      }
    } else {
      const baseAnchor = findAnchor(baseGlyph.anchors, pair.baseAnchor);
      if (!baseAnchor) {
        return {
          components: null,
          baseAdvanceWidth: baseGlyph.advanceWidth,
          reason: `base "${recipe.base}" missing anchor "${pair.baseAnchor}" for mark "${mark.glyphName}"`,
        };
      }
      target = baseAnchor;
    }

    const [sx, sy] = scales.get(mark.glyphName) ?? [1, 1];
    const offsetX = round2(target.x - sx * markAnchor.x + mark.delta.x);
    const offsetY = round2(target.y - sy * markAnchor.y + mark.delta.y);
    const scaled = sx !== 1 || sy !== 1 ? { xScale: sx, yScale: sy } : {};
    components.push({ base: mark.glyphName, ...scaled, xOffset: offsetX, yOffset: offsetY });

    if (pair.markAnchor === '_top') {
      const stackAnchor = findAnchor(markGlyph.anchors, 'top');
      if (stackAnchor) {
        stackTop = { x: round2(offsetX + sx * stackAnchor.x), y: round2(offsetY + sy * stackAnchor.y) };
      }
    }
  }

  return { components, baseAdvanceWidth: baseGlyph.advanceWidth };
}

export interface ComposeGlyphResult {
  glyph: UfoGlyph | null;
  reason?: string;
}

/**
 * Composes one precomposed glyph from its recipe using anchors and preserves any
 * existing <lib> com.scctlm.componentDeltas overrides.
 */
export function composeVietnameseGlyph(
  entry: UnicodePresetEntry,
  glyphs: GlyphMap,
  existing?: UfoGlyph | null,
): ComposeGlyphResult {
  if (!entry.recipe) return { glyph: null, reason: `preset "${entry.glyphName}" has no composition recipe` };
  const map = toGlyphMap(glyphs);
  const deltas = existing ? getComponentDeltas(existing) : {};
  const scales = new Map(
    (existing?.components ?? []).map((c) => [c.base, [c.xScale ?? 1, c.yScale ?? 1] as const]),
  );
  scales.delete(entry.recipe.base);
  const attempt = tryComposeComponents(entry.recipe, map, deltas, scales);
  if (!attempt.components) return { glyph: null, reason: attempt.reason ?? 'composition failed' };

  const lib = withDeltasInLib(existing?.lib, deltas);
  const glyph: UfoGlyph = {
    name: entry.glyphName,
    advanceWidth: attempt.baseAdvanceWidth,
    unicodes: entry.codepoints.length > 0 ? [...entry.codepoints] : existing?.unicodes ? [...existing.unicodes] : undefined,
    contours: [],
    components: attempt.components,
  };
  if (existing?.anchors && existing.anchors.length > 0) {
    glyph.anchors = existing.anchors.map((anchor) => ({ ...anchor }));
  }
  if (lib) glyph.lib = lib;
  return { glyph };
}

export interface VietnameseGenerationOptions {
  /** Replace direct (Mode A) glyphs too. Defaults to false so custom vectors are preserved. */
  overwriteDirect?: boolean;
}

/** Generates all possible Vietnamese precomposed glyphs in memory (no store writes). */
export function generateVietnameseGlyphs(
  source: GlyphMap,
  options: VietnameseGenerationOptions = {},
): VietnameseGenerationResult {
  const map = toGlyphMap(source);
  const glyphs: UfoGlyph[] = [];
  const generatedNames: string[] = [];
  const preservedDirect: string[] = [];
  const skipped: Array<{ glyphName: string; reason: string }> = [];
  const warnings: string[] = [];

  for (const entry of VIETNAMESE_PRESETS) {
    const existing = map.get(entry.glyphName);
    // Own contours (direct, or accent + linked base) are hand-drawn work: keep them.
    if (existing && existing.contours?.length && !options.overwriteDirect) {
      preservedDirect.push(entry.glyphName);
      continue;
    }
    const composed = composeVietnameseGlyph(entry, map, existing);
    if (!composed.glyph) {
      const reason = composed.reason ?? 'composition failed';
      skipped.push({ glyphName: entry.glyphName, reason });
      warnings.push(`${entry.glyphName}: ${reason}`);
      continue;
    }
    glyphs.push(composed.glyph);
    generatedNames.push(entry.glyphName);
  }

  return { glyphs, generatedNames, preservedDirect, skipped, warnings };
}

/** Loads store glyphs, composes all available Vietnamese glyphs, and writes them atomically. */
export async function generateVietnameseInStore(
  store: {
    loadAllGlyphs(): Promise<UfoGlyph[]>;
    saveGlyphs(glyphs: UfoGlyph[]): Promise<unknown>;
  },
  options: VietnameseGenerationOptions = {},
): Promise<VietnameseGenerationResult & { savedNames: string[] }> {
  const existing = await store.loadAllGlyphs();
  const map = new Map<string, UfoGlyph>();
  for (const glyph of existing) map.set(glyph.name, glyph);
  const result = generateVietnameseGlyphs(map, options);
  if (result.glyphs.length > 0) await store.saveGlyphs(result.glyphs);
  return { ...result, savedNames: [...result.generatedNames] };
}

/** Updates/removes a per-glyph delta and refreshes component offsets from anchors when possible. */
export function updateGlyphComponentDelta(
  glyph: UfoGlyph,
  glyphs: GlyphMap,
  componentName: string,
  delta: ComponentDelta,
): UfoGlyph {
  if (!Number.isFinite(delta.x) || !Number.isFinite(delta.y)) {
    throw new RangeError(`Non-finite component delta for "${componentName}"`);
  }
  const oldDeltas = getComponentDeltas(glyph);
  const oldDelta = oldDeltas[componentName] ?? { x: 0, y: 0 };
  const newDeltas: ComponentDeltas = { ...oldDeltas };
  if (delta.x === 0 && delta.y === 0) delete newDeltas[componentName];
  else newDeltas[componentName] = { x: round2(delta.x), y: round2(delta.y) };

  const lib = withDeltasInLib(glyph.lib, newDeltas);
  let updated: UfoGlyph = { ...glyph, lib };
  if (lib === undefined) delete updated.lib;

  // Prefer a full anchor recomposition so base anchor moves cascade correctly.
  const preset = getVietnamesePreset(glyph.name);
  if (preset && isComposedGlyph(glyph) && !glyph.contours?.length) {
    const recomposed = composeVietnameseGlyph(preset, glyphs, updated);
    if (recomposed.glyph) return recomposed.glyph;
  }

  if (glyph.components && glyph.components.length > 0) {
    const diffX = round2((newDeltas[componentName]?.x ?? 0) - oldDelta.x);
    const diffY = round2((newDeltas[componentName]?.y ?? 0) - oldDelta.y);
    let changed = false;
    const components = glyph.components.map((component) => {
      if (!changed && component.base === componentName) {
        changed = true;
        return {
          ...component,
          xOffset: round2((component.xOffset ?? 0) + diffX),
          yOffset: round2((component.yOffset ?? 0) + diffY),
        };
      }
      return { ...component };
    });
    if (changed) updated = { ...updated, components };
  }
  return updated;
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

/**
 * Flattens a glyph's own contours plus all nested components into font coordinates.
 * Cycles and missing references are skipped (with optional warnings).
 */
export function flattenGlyphContours(
  glyph: UfoGlyph,
  glyphs: GlyphMap,
  warnings?: string[],
): FontContour[] {
  const map = toGlyphMap(glyphs);
  const out: FontContour[] = [];
  const active = new Set<string>();
  const MAX_DEPTH = 32;

  const walk = (current: UfoGlyph, matrix: Matrix, depth: number): void => {
    if (depth > MAX_DEPTH) {
      warnings?.push(`Component nesting exceeds ${MAX_DEPTH} levels at "${current.name}"; skipped.`);
      return;
    }
    for (const contour of current.contours ?? []) {
      const points = contour.points.map((point) => transformPoint(point, matrix));
      const next: FontContour = { points };
      if (contour.identifier !== undefined) next.identifier = contour.identifier;
      out.push(next);
    }
    for (const component of current.components ?? []) {
      const base = map.get(component.base);
      if (!base) {
        warnings?.push(`Glyph "${current.name}" references missing component "${component.base}".`);
        continue;
      }
      if (active.has(base.name)) {
        warnings?.push(`Component cycle detected at "${base.name}".`);
        continue;
      }
      active.add(base.name);
      walk(base, multiply(matrix, componentMatrix(component)), depth + 1);
      active.delete(base.name);
    }
  };

  active.add(glyph.name);
  walk(glyph, IDENTITY, 0);
  return out;
}

/** Converts an individual composed glyph to Mode A direct contours without touching others. */
export function decomposeGlyph(glyph: UfoGlyph, glyphs: GlyphMap): UfoGlyph {
  const contours = flattenGlyphContours(glyph, glyphs);
  const lib: Record<string, unknown> = glyph.lib ? { ...glyph.lib } : {};
  delete lib[COMPONENT_DELTAS_KEY];
  const next: UfoGlyph = {
    name: glyph.name,
    advanceWidth: glyph.advanceWidth,
    contours,
  };
  if (glyph.unicodes && glyph.unicodes.length > 0) next.unicodes = [...glyph.unicodes];
  if (glyph.anchors && glyph.anchors.length > 0) next.anchors = glyph.anchors.map((a) => ({ ...a }));
  if (Object.keys(lib).length > 0) next.lib = lib;
  return next;
}

/** Replaces a glyph's outline with direct AI vectors (Mode A), clearing component deltas. */
export function replaceWithDirectOutline(glyph: UfoGlyph, contours: FontContour[], advanceWidth: number): UfoGlyph {
  const lib: Record<string, unknown> = glyph.lib ? { ...glyph.lib } : {};
  delete lib[COMPONENT_DELTAS_KEY];
  const next: UfoGlyph = {
    name: glyph.name,
    advanceWidth,
    contours,
  };
  if (glyph.unicodes && glyph.unicodes.length > 0) next.unicodes = [...glyph.unicodes];
  if (glyph.anchors && glyph.anchors.length > 0) next.anchors = glyph.anchors.map((a) => ({ ...a }));
  if (Object.keys(lib).length > 0) next.lib = lib;
  return next;
}

function glyphBounds(contours: readonly FontContour[] | undefined): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let seen = false;
  for (const contour of contours ?? []) {
    for (const point of contour.points) {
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

/** Suggests a sensible initial position for a named anchor. */
export function suggestAnchorPosition(glyph: UfoGlyph, anchorName: string): { x: number; y: number } {
  const bounds = glyphBounds(glyph.contours);
  if (!bounds) return { x: round2(glyph.advanceWidth / 2 || 0), y: 0 };
  const { minX, minY, maxX, maxY } = bounds;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const h = maxY - minY;
  switch (anchorName) {
    case 'top':
      return { x: round2(cx), y: round2(maxY) };
    case 'bottom':
      return { x: round2(cx), y: round2(minY) };
    case 'horn':
      return { x: round2(maxX), y: round2(minY + h * 0.66) };
    case 'ogonek':
      return { x: round2(maxX), y: round2(minY) };
    case 'stroke':
      return { x: round2(cx), y: round2(minY + h * 0.55) };
    case '_top':
      return { x: round2(cx), y: round2(minY) };
    case '_bottom':
      return { x: round2(cx), y: round2(maxY) };
    case '_horn':
      return { x: round2(minX), y: round2(minY + h * 0.4) };
    case '_ogonek':
      return { x: round2(minX), y: round2(maxY) };
    case '_stroke':
      return { x: round2(minX), y: round2(cy) };
    default:
      return { x: round2(cx), y: round2(cy) };
  }
}

function isBaseAsciiLetter(name: string): boolean {
  return /^[A-Za-z]$/.test(name);
}

/** Builds default anchors for base glyphs and combining marks when a glyph has none. */
export function defaultAnchorsForGlyph(glyph: UfoGlyph): FontAnchor[] {
  const markSpec = getCombiningMarkSpec(glyph.name);
  const names: string[] = [];
  if (markSpec) {
    names.push(...markSpec.anchors);
  } else if (VIETNAMESE_BASE_GLYPHS.includes(glyph.name) || isBaseAsciiLetter(glyph.name)) {
    names.push('top', 'bottom');
    if (glyph.name === 'o' || glyph.name === 'O' || glyph.name === 'u' || glyph.name === 'U') names.push('horn');
    if (glyph.name === 'd' || glyph.name === 'D') names.push('stroke');
  }
  return names.map((name) => {
    const pos = suggestAnchorPosition(glyph, name);
    return { name, x: pos.x, y: pos.y };
  });
}

export function withDefaultAnchors(glyph: UfoGlyph): UfoGlyph {
  if (glyph.anchors && glyph.anchors.length > 0) return glyph;
  const anchors = defaultAnchorsForGlyph(glyph);
  if (anchors.length === 0) return glyph;
  return { ...glyph, anchors };
}

/** All supported anchor names for UI pickers. */
export const ALL_ANCHOR_NAMES: readonly string[] = [...BASE_ANCHOR_NAMES, ...COMBINING_MARK_SPECS.flatMap((s) => s.anchors)].filter(
  (name, index, list) => list.indexOf(name) === index,
);
