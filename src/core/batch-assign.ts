// Batch assignment: sort top-level Illustrator selection units (PathItem / CompoundPathItem /
// GroupItem) row-by-row, left-to-right, and map them to a typed character sequence.
// Geometry arrives from host/bridge.jsx through a temp JSON response file, so large
// 134-glyph selections never pass through CEP evalScript string transport.

import {
  findPresetByChar,
  getPresetByGlyphName,
  glyphNameForChar,
  isCombiningMarkChar,
  type UnicodePresetEntry,
} from '../data/unicode-presets';
import { transformGlyphUnit, type GuideMetrics } from './coord-transform';
import { withDefaultAnchors } from './diacritic-composer';
import type { AiGlyphUnit, UfoGlyph } from './types';

export interface UnitBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
}

export interface BatchAssignment {
  char: string;
  codepoint: number;
  glyphName: string;
  /** Index within the sorted (row-major) unit list. */
  unitIndex: number;
  /** Index within the original Illustrator selection array. */
  originalIndex: number;
  preset?: UnicodePresetEntry;
  unit: AiGlyphUnit;
}

export interface BatchMapResult {
  assignments: BatchAssignment[];
  sortedUnits: AiGlyphUnit[];
  unmatchedUnits: AiGlyphUnit[];
  unmatchedChars: string[];
  warnings: string[];
}

export interface DirectGlyphOptions {
  glyphName?: string;
  unicode?: number;
  zeroWidth?: boolean;
  /** Auto-place default anchors when the imported glyph has none (default true). */
  autoAnchors?: boolean;
  /** Per-unit metrics override (used by auto-fit to scale artwork into the guide frame). */
  resolveMetrics?: (unit: AiGlyphUnit) => GuideMetrics;
}

export interface BatchBuildResult extends BatchMapResult {
  glyphs: UfoGlyph[];
}

/** Axis-aligned bounds of a unit's on-curve anchor points in Illustrator document coordinates. */
export function computeUnitBounds(unit: AiGlyphUnit): UnitBounds | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let seen = false;
  for (const contour of unit.contours ?? []) {
    for (const point of contour.points ?? []) {
      const [x, y] = point.a;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      seen = true;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (!seen) return null;
  const width = maxX - minX;
  const height = maxY - minY;
  return {
    minX,
    minY,
    maxX,
    maxY,
    width,
    height,
    centerX: (minX + maxX) / 2,
    centerY: (minY + maxY) / 2,
  };
}

interface IndexedUnit {
  unit: AiGlyphUnit;
  originalIndex: number;
  bounds: UnitBounds;
}

interface Row {
  minY: number;
  maxY: number;
  height: number;
  centerY: number;
  items: IndexedUnit[];
}

/**
 * Sorts selection units top-to-bottom by row and left-to-right within each row.
 * Rows are detected by vertical bounding-box overlap (or center proximity for
 * short/descender glyphs). Units without finite anchors keep their relative order at the end.
 */
export function sortSelectionUnits(units: readonly AiGlyphUnit[]): AiGlyphUnit[] {
  const valid: IndexedUnit[] = [];
  const invalid: AiGlyphUnit[] = [];
  units.forEach((unit, originalIndex) => {
    const bounds = computeUnitBounds(unit);
    if (bounds) valid.push({ unit, originalIndex, bounds });
    else invalid.push(unit);
  });

  if (valid.length === 0) return [...invalid];

  const rows = layoutRows(valid);
  const sorted: AiGlyphUnit[] = [];
  for (const row of rows) {
    row.items.sort((a, b) => {
      if (a.bounds.minX !== b.bounds.minX) return a.bounds.minX - b.bounds.minX;
      if (a.bounds.centerY !== b.bounds.centerY) return b.bounds.centerY - a.bounds.centerY;
      return a.originalIndex - b.originalIndex;
    });
    for (const item of row.items) sorted.push(item.unit);
  }
  return [...sorted, ...invalid];
}

function layoutRows(valid: IndexedUnit[]): Row[] {
  const heights = valid.map((item) => item.bounds.height).sort((a, b) => a - b);
  const medianHeight = heights[Math.floor(heights.length / 2)] || 1;
  const tolerance = Math.max(1, medianHeight * 0.5);

  // Seed row order top-to-bottom (Illustrator y is up).
  valid.sort((a, b) => b.bounds.centerY - a.bounds.centerY || a.originalIndex - b.originalIndex);

  const rows: Row[] = [];
  for (const item of valid) {
    let bestRow: Row | null = null;
    let bestDistance = Infinity;
    for (const row of rows) {
      const overlap = Math.min(item.bounds.maxY, row.maxY) - Math.max(item.bounds.minY, row.minY);
      const minHeight = Math.max(1, Math.min(item.bounds.height || 1, row.height || 1));
      const sameRow = overlap >= minHeight * 0.5 || Math.abs(item.bounds.centerY - row.centerY) <= tolerance;
      if (!sameRow) continue;
      const distance = Math.abs(item.bounds.centerY - row.centerY);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestRow = row;
      }
    }
    if (!bestRow) {
      rows.push({
        minY: item.bounds.minY,
        maxY: item.bounds.maxY,
        height: item.bounds.height,
        centerY: item.bounds.centerY,
        items: [item],
      });
    } else {
      bestRow.items.push(item);
      bestRow.minY = Math.min(bestRow.minY, item.bounds.minY);
      bestRow.maxY = Math.max(bestRow.maxY, item.bounds.maxY);
      bestRow.height = bestRow.maxY - bestRow.minY;
      const sum = bestRow.items.reduce((acc, member) => acc + member.bounds.centerY, 0);
      bestRow.centerY = sum / bestRow.items.length;
    }
  }

  rows.sort((a, b) => b.centerY - a.centerY);
  return rows;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0 ? 0 : sorted[Math.floor(sorted.length / 2)];
}

/**
 * Reads the Unicode code point from an Illustrator object name: `uni1EA0`, `u1F600`,
 * a single character (`A`), or a known preset glyph name (`Aacute`). Returns null if unknown.
 */
export function codepointFromObjectName(rawName: string | undefined): number | null {
  const name = (rawName ?? '').trim();
  if (!name) return null;
  const uni = /^uni([0-9A-Fa-f]{4})$/.exec(name) ?? /^u([0-9A-Fa-f]{4,6})$/.exec(name);
  if (uni) return parseInt(uni[1], 16);
  const chars = Array.from(name);
  if (chars.length === 1) return chars[0].codePointAt(0)!;
  const preset = getPresetByGlyphName(name);
  if (preset && preset.codepoints.length > 0) return preset.codepoints[0];
  return null;
}

export interface NamedBuildResult {
  glyphs: UfoGlyph[];
  warnings: string[];
  skipped: string[];
  /** Font units per Illustrator point that was applied (0 when none). */
  scale: number;
}

/**
 * Builds direct glyphs for every selected unit using the Illustrator object NAME to decide the
 * character (e.g. `uni1EF4`). Artwork is placed using the guide frame from `metrics`, scaled so
 * that capital letters reach cap height, with the baseline taken per row (median bottom edge).
 */
export function buildDirectGlyphsFromNames(
  units: readonly AiGlyphUnit[],
  metrics: GuideMetrics,
  options: DirectGlyphOptions = {},
): NamedBuildResult {
  const warnings: string[] = [];
  const skipped: string[] = [];
  const indexed: IndexedUnit[] = [];
  units.forEach((unit, originalIndex) => {
    const bounds = computeUnitBounds(unit);
    if (bounds) indexed.push({ unit, originalIndex, bounds });
  });
  if (indexed.length === 0) return { glyphs: [], warnings: ['Không có nét nào để nhập.'], skipped, scale: 0 };

  const codeOf = new Map<AiGlyphUnit, number>();
  for (const item of indexed) {
    const cp = codepointFromObjectName(item.unit.name);
    if (cp === null) skipped.push(item.unit.name || '(không tên)');
    else codeOf.set(item.unit, cp);
  }

  const upm = metrics.unitsPerEm;
  const capTarget = metrics.capHeight && metrics.capHeight > 0 ? metrics.capHeight : upm * 0.7;
  const xTarget = metrics.xHeight && metrics.xHeight > 0 ? metrics.xHeight : upm * 0.5;
  const capHeights = indexed.filter((i) => { const c = codeOf.get(i.unit); return c !== undefined && c >= 0x41 && c <= 0x5a; }).map((i) => i.bounds.height);
  const lowerHeights = indexed.filter((i) => { const c = codeOf.get(i.unit); return c !== undefined && 'acemnorsuvwxz'.includes(String.fromCharCode(c)); }).map((i) => i.bounds.height);
  let scale: number;
  if (capHeights.length > 0) scale = capTarget / median(capHeights);
  else if (lowerHeights.length > 0) scale = xTarget / median(lowerHeights);
  else scale = capTarget / median(indexed.map((i) => i.bounds.height));
  if (!Number.isFinite(scale) || scale <= 0) scale = metrics.scale;

  const rowBaseline = new Map<AiGlyphUnit, number>();
  for (const row of layoutRows(indexed)) {
    const baseline = median(row.items.map((i) => i.bounds.minY));
    for (const item of row.items) rowBaseline.set(item.unit, baseline);
  }

  const lsb = upm * 0.05;
  const resolveMetrics = (unit: AiGlyphUnit): GuideMetrics => {
    const box = computeUnitBounds(unit);
    return {
      ...metrics,
      scale,
      aiEmSize: upm / scale,
      baselineY: rowBaseline.get(unit) ?? box?.minY ?? metrics.baselineY,
      originX: (box?.minX ?? 0) - lsb / scale,
      advanceWidth: null,
    };
  };

  const glyphs: UfoGlyph[] = [];
  const seen = new Set<string>();
  for (const item of indexed) {
    const cp = codeOf.get(item.unit);
    if (cp === undefined) continue;
    const built = buildDirectGlyphFromUnit(item.unit, String.fromCodePoint(cp), metrics, {
      ...options,
      resolveMetrics,
    });
    if (seen.has(built.glyph.name)) {
      warnings.push(`Trùng glyph "${built.glyph.name}" (${item.unit.name}); giữ cái đầu tiên.`);
      continue;
    }
    seen.add(built.glyph.name);
    for (const w of built.warnings) warnings.push(w);
    glyphs.push(built.glyph);
  }
  return { glyphs, warnings: [...new Set(warnings)], skipped, scale };
}

/** Splits a typed sequence into Unicode scalar characters, ignoring line breaks and tabs. */
export function sequenceCharacters(sequence: string): string[] {
  return Array.from(sequence).filter((ch) => ch !== '\n' && ch !== '\r' && ch !== '\t');
}

/** Maps sorted selection units to sequence characters and reports count mismatches. */
export function mapSelectionToSequence(units: readonly AiGlyphUnit[], sequence: string): BatchMapResult {
  const sortedUnits = sortSelectionUnits(units);
  const chars = sequenceCharacters(sequence);
  const warnings: string[] = [];
  const originalIndexOf = new Map<AiGlyphUnit, number>();
  units.forEach((unit, index) => {
    if (!originalIndexOf.has(unit)) originalIndexOf.set(unit, index);
  });

  if (sortedUnits.length === 0) warnings.push('No importable selection units were found.');
  if (chars.length === 0) warnings.push('The character sequence is empty.');

  const count = Math.min(sortedUnits.length, chars.length);
  const assignments: BatchAssignment[] = [];
  for (let i = 0; i < count; i++) {
    const char = chars[i];
    const codepoint = char.codePointAt(0)!;
    const preset = findPresetByChar(char) ?? findPresetByChar(char.normalize('NFC'));
    const glyphName = preset?.glyphName ?? glyphNameForChar(char);
    const assignment: BatchAssignment = {
      char,
      codepoint,
      glyphName,
      unitIndex: i,
      originalIndex: originalIndexOf.get(sortedUnits[i]) ?? i,
      unit: sortedUnits[i],
    };
    if (preset) assignment.preset = preset;
    assignments.push(assignment);
  }

  if (sortedUnits.length > chars.length) {
    warnings.push(
      `${sortedUnits.length - chars.length} selected item(s) were not assigned because the sequence has only ${chars.length} character(s).`,
    );
  }
  if (chars.length > sortedUnits.length) {
    warnings.push(
      `${chars.length - sortedUnits.length} character(s) in the sequence had no selected item (${sortedUnits.length} unit(s) selected).`,
    );
  }

  return {
    assignments,
    sortedUnits,
    unmatchedUnits: sortedUnits.slice(count),
    unmatchedChars: chars.slice(count),
    warnings,
  };
}

function buildGlyphFromUnit(
  unit: AiGlyphUnit,
  char: string,
  metrics: GuideMetrics,
  metadata: { glyphName: string; unicode?: number; zeroWidth: boolean },
  options: DirectGlyphOptions,
): { glyph: UfoGlyph; warnings: string[] } {
  const result = transformGlyphUnit(unit, options.resolveMetrics ? options.resolveMetrics(unit) : metrics);
  const glyph: UfoGlyph = {
    name: metadata.glyphName,
    advanceWidth: metadata.zeroWidth ? 0 : result.advanceWidth,
    contours: result.contours,
  };
  if (metadata.unicode !== undefined && Number.isInteger(metadata.unicode)) glyph.unicodes = [metadata.unicode];
  else if (char.length > 0) {
    const cp = char.codePointAt(0);
    if (cp !== undefined) glyph.unicodes = [cp];
  }
  return {
    glyph: options.autoAnchors === false ? glyph : withDefaultAnchors(glyph),
    warnings: result.warnings,
  };
}

/** Builds a direct (Mode A) glyph from one Illustrator selection unit and a preset cell. */
export function buildDirectGlyphFromPreset(
  unit: AiGlyphUnit,
  entry: UnicodePresetEntry,
  metrics: GuideMetrics,
  options: DirectGlyphOptions = {},
): { glyph: UfoGlyph; warnings: string[] } {
  const cp = entry.codepoints.length > 0 ? entry.codepoints[0] : options.unicode;
  return buildGlyphFromUnit(
    unit,
    entry.char,
    metrics,
    {
      glyphName: options.glyphName ?? entry.glyphName,
      unicode: cp,
      zeroWidth: options.zeroWidth ?? entry.zeroWidth === true,
    },
    options,
  );
}

/** Builds a direct (Mode A) glyph from one selection unit and a character (known or custom). */
export function buildDirectGlyphFromUnit(
  unit: AiGlyphUnit,
  char: string,
  metrics: GuideMetrics,
  options: DirectGlyphOptions = {},
): { glyph: UfoGlyph; warnings: string[] } {
  const preset = findPresetByChar(char) ?? findPresetByChar(char.normalize('NFC'));
  const codepoint = options.unicode ?? (char.length > 0 ? char.codePointAt(0) : undefined);
  return buildGlyphFromUnit(
    unit,
    char,
    metrics,
    {
      glyphName: options.glyphName ?? preset?.glyphName ?? glyphNameForChar(char),
      unicode: codepoint,
      zeroWidth: options.zeroWidth ?? (preset?.zeroWidth === true || isCombiningMarkChar(char)),
    },
    options,
  );
}

/** Builds direct glyphs for a whole batch selection mapped to a typed sequence. */
export function buildDirectGlyphsFromUnits(
  units: readonly AiGlyphUnit[],
  sequence: string,
  metrics: GuideMetrics,
  options: DirectGlyphOptions = {},
): BatchBuildResult {
  const mapping = mapSelectionToSequence(units, sequence);
  const warnings = [...mapping.warnings];
  const glyphs: UfoGlyph[] = [];
  const seenNames = new Set<string>();
  for (const assignment of mapping.assignments) {
    const built = buildDirectGlyphFromUnit(assignment.unit, assignment.char, metrics, options);
    for (const warning of built.warnings) warnings.push(warning);
    if (seenNames.has(built.glyph.name)) {
      warnings.push(`Duplicate glyph name "${built.glyph.name}" in sequence; keeping the first assignment.`);
      continue;
    }
    seenNames.add(built.glyph.name);
    glyphs.push(built.glyph);
  }
  return { ...mapping, glyphs, warnings };
}
