// Realtime variable-font interpolator for Canvas preview (60fps).
//
// Supports linear (1 axis) and bilinear (2 axes) interpolation across masters
// for outlines (on-curve + off-curve points), anchors, advance widths,
// sidebearings, glyph <lib> `com.scctlm.componentDeltas`, and kerning.

import { COMPONENT_DELTAS_KEY, getComponentDeltas } from './diacritic-composer';
import type { DesignAxis } from './designspace-store';
import { glyphSidebearings, type GroupsMap, type KerningMap } from './glyph-layout';
import type {
  FontAnchor,
  FontComponent,
  FontContour,
  FontPoint,
  UfoGlyph,
} from './types';

export interface VarMaster {
  name: string;
  /** User-space location keyed by axis tag (axis name accepted as fallback). */
  location: Record<string, number>;
  glyphs: Record<string, UfoGlyph> | Map<string, UfoGlyph>;
  groups?: GroupsMap;
  kerning?: KerningMap;
}

export interface InterpolationWeight {
  master: string;
  weight: number;
}

export interface InterpolatedFontState {
  location: Record<string, number>;
  weights: InterpolationWeight[];
  glyphs: Record<string, UfoGlyph>;
  kerning: KerningMap;
  groups: GroupsMap;
}

export interface InterpolatedSidebearings {
  advanceWidth: number;
  lsb: number;
  rsb: number;
}

const AXIS_EPS = 1e-7;
const WEIGHT_EPS = 1e-12;

function toGlyphMap(source: Record<string, UfoGlyph> | Map<string, UfoGlyph>): Map<string, UfoGlyph> {
  if (source instanceof Map) return source;
  const map = new Map<string, UfoGlyph>();
  for (const [name, glyph] of Object.entries(source)) map.set(name, glyph);
  return map;
}

function cloneJson<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => cloneJson(item)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = cloneJson(item);
  return out as T;
}

function cloneContour(contour: FontContour): FontContour {
  const points: FontPoint[] = contour.points.map((point) => {
    const next: FontPoint = { x: point.x, y: point.y };
    if (point.type !== undefined) next.type = point.type;
    if (point.smooth === true) next.smooth = true;
    return next;
  });
  const out: FontContour = { points };
  if (contour.identifier !== undefined) out.identifier = contour.identifier;
  return out;
}

function cloneGlyph(glyph: UfoGlyph): UfoGlyph {
  const out: UfoGlyph = {
    name: glyph.name,
    advanceWidth: glyph.advanceWidth,
    contours: (glyph.contours ?? []).map(cloneContour),
  };
  if (glyph.unicodes) out.unicodes = [...glyph.unicodes];
  if (glyph.components) out.components = glyph.components.map((component) => ({ ...component }));
  if (glyph.anchors) out.anchors = glyph.anchors.map((anchor) => ({ ...anchor }));
  if (glyph.lib) out.lib = cloneJson(glyph.lib);
  return out;
}

function cloneGroups(groups: GroupsMap | undefined): GroupsMap {
  const out: GroupsMap = {};
  for (const [name, members] of Object.entries(groups ?? {})) out[name] = [...members];
  return out;
}

function readAxisValue(axis: DesignAxis, location: Record<string, number>): number {
  const value = location[axis.tag] ?? location[axis.name];
  return typeof value === 'number' && Number.isFinite(value) ? value : axis.default;
}

function uniqueSorted(values: number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const out: number[] = [];
  for (const value of sorted) {
    if (out.length === 0 || Math.abs(out[out.length - 1] - value) > AXIS_EPS) out.push(value);
  }
  return out;
}

function findBracket(sorted: number[], target: number): { lo: number; hi: number; t: number } {
  if (sorted.length === 0) return { lo: 0, hi: 0, t: 0 };
  if (sorted.length === 1) return { lo: sorted[0], hi: sorted[0], t: 0 };
  if (target <= sorted[0]) return { lo: sorted[0], hi: sorted[0], t: 0 };
  if (target >= sorted[sorted.length - 1]) {
    return { lo: sorted[sorted.length - 1], hi: sorted[sorted.length - 1], t: 0 };
  }
  for (let i = 0; i < sorted.length - 1; i++) {
    const lo = sorted[i];
    const hi = sorted[i + 1];
    if (target >= lo - AXIS_EPS && target <= hi + AXIS_EPS) {
      const t = hi === lo ? 0 : (target - lo) / (hi - lo);
      return { lo, hi, t: Math.max(0, Math.min(1, t)) };
    }
  }
  return { lo: sorted[0], hi: sorted[0], t: 0 };
}

export class VariableInterpolator {
  private readonly axes: DesignAxis[];
  private readonly masters: VarMaster[];
  private readonly masterLocations: Array<Record<string, number>>;
  private readonly masterGlyphMaps: Array<Map<string, UfoGlyph>>;
  private readonly glyphNames: string[];

  constructor(axes: readonly DesignAxis[], masters: readonly VarMaster[]) {
    this.axes = axes.map((axis) => ({ ...axis }));
    this.masters = masters.map((master) => ({ ...master }));
    this.masterLocations = masters.map((master) => {
      const location: Record<string, number> = {};
      for (const axis of this.axes) location[axis.tag] = readAxisValue(axis, master.location);
      return location;
    });
    this.masterGlyphMaps = masters.map((master) => toGlyphMap(master.glyphs));
    const names = new Set<string>();
    for (const map of this.masterGlyphMaps) for (const name of map.keys()) names.add(name);
    this.glyphNames = [...names].sort();
  }

  getGlyphNames(): string[] {
    return [...this.glyphNames];
  }

  /** Normalizes a user location to include every declared axis tag. */
  normalizeLocation(location: Record<string, number>): Record<string, number> {
    const normalized: Record<string, number> = {};
    for (const axis of this.axes) {
      const raw = readAxisValue(axis, location);
      normalized[axis.tag] = Math.max(axis.min, Math.min(axis.max, raw));
    }
    return normalized;
  }

  /** Computes interpolation weights for a location (linear 1-axis / bilinear 2-axis). */
  computeWeights(location: Record<string, number>): InterpolationWeight[] {
    const count = this.masters.length;
    if (count === 0) return [];
    if (count === 1) return [{ master: this.masters[0].name, weight: 1 }];
    const target = this.normalizeLocation(location);

    const activeAxes = this.axes.filter((axis) => {
      const values = this.masterLocations.map((loc) => loc[axis.tag]);
      for (let i = 1; i < values.length; i++) {
        if (Math.abs(values[i] - values[0]) > AXIS_EPS) return true;
      }
      return false;
    });

    if (activeAxes.length === 0) {
      return [{ master: this.masters[0].name, weight: 1 }];
    }

    // Snap to an exact master location when the cursor sits on a master.
    for (let i = 0; i < count; i++) {
      const matches = activeAxes.every(
        (axis) => Math.abs(this.masterLocations[i][axis.tag] - target[axis.tag]) <= AXIS_EPS,
      );
      if (matches) return [{ master: this.masters[i].name, weight: 1 }];
    }

    const weights = new Array<number>(count).fill(0);
    if (activeAxes.length === 1) {
      const axis = activeAxes[0];
      const positions = uniqueSorted(this.masterLocations.map((loc) => loc[axis.tag]));
      const { lo, hi, t } = findBracket(positions, target[axis.tag]);
      if (Math.abs(hi - lo) <= AXIS_EPS) {
        const index = this.masterLocations.findIndex((loc) => Math.abs(loc[axis.tag] - lo) <= AXIS_EPS);
        if (index >= 0) weights[index] = 1;
      } else {
        const loIndex = this.masterLocations.findIndex((loc) => Math.abs(loc[axis.tag] - lo) <= AXIS_EPS);
        const hiIndex = this.masterLocations.findIndex((loc) => Math.abs(loc[axis.tag] - hi) <= AXIS_EPS);
        if (loIndex >= 0) weights[loIndex] += 1 - t;
        if (hiIndex >= 0) weights[hiIndex] += t;
      }
      return this.weightList(weights);
    }

    if (activeAxes.length === 2) {
      const [axisX, axisY] = activeAxes;
      const xs = uniqueSorted(this.masterLocations.map((loc) => loc[axisX.tag]));
      const ys = uniqueSorted(this.masterLocations.map((loc) => loc[axisY.tag]));
      const bx = findBracket(xs, target[axisX.tag]);
      const by = findBracket(ys, target[axisY.tag]);
      const findMaster = (x: number, y: number): number =>
        this.masterLocations.findIndex(
          (loc) =>
            Math.abs(loc[axisX.tag] - x) <= AXIS_EPS && Math.abs(loc[axisY.tag] - y) <= AXIS_EPS,
        );
      const ll = findMaster(bx.lo, by.lo);
      const hl = findMaster(bx.hi, by.lo);
      const lh = findMaster(bx.lo, by.hi);
      const hh = findMaster(bx.hi, by.hi);
      if (ll >= 0 && hl >= 0 && lh >= 0 && hh >= 0) {
        weights[ll] += (1 - bx.t) * (1 - by.t);
        weights[hl] += bx.t * (1 - by.t);
        weights[lh] += (1 - bx.t) * by.t;
        weights[hh] += bx.t * by.t;
        return this.weightList(weights);
      }
    }

    // Missing grid corner(s) or >2 active axes: normalized inverse-distance fallback.
    let total = 0;
    const distances: number[] = [];
    for (let i = 0; i < count; i++) {
      let distance = 0;
      for (const axis of activeAxes) {
        const span = Math.max(axis.max - axis.min, 1e-9);
        const delta = (this.masterLocations[i][axis.tag] - target[axis.tag]) / span;
        distance += delta * delta;
      }
      if (distance <= 1e-12) {
        weights[i] = 1;
        return [{ master: this.masters[i].name, weight: 1 }];
      }
      distances.push(distance);
      total += 1 / distance;
    }
    if (total <= 0) return [{ master: this.masters[0].name, weight: 1 }];
    for (let i = 0; i < count; i++) weights[i] = 1 / distances[i] / total;
    return this.weightList(weights);
  }

  private weightList(raw: number[]): InterpolationWeight[] {
    const total = raw.reduce((sum, value) => sum + value, 0);
    if (total <= 0) return [];
    const out: InterpolationWeight[] = [];
    for (let i = 0; i < raw.length; i++) {
      const weight = raw[i] / total;
      if (weight > WEIGHT_EPS) out.push({ master: this.masters[i].name, weight });
    }
    return out;
  }

  private resolveWeights(location: Record<string, number>): Array<{ index: number; weight: number }> {
    const list = this.computeWeights(location);
    const byName = new Map(this.masters.map((master, index) => [master.name, index]));
    const resolved: Array<{ index: number; weight: number }> = [];
    for (const item of list) {
      const index = byName.get(item.master);
      if (index !== undefined) resolved.push({ index, weight: item.weight });
    }
    return resolved;
  }

  private interpolateOutline(
    name: string,
    weighted: Array<{ index: number; weight: number }>,
  ): UfoGlyph | null {
    const entries: Array<{ glyph: UfoGlyph; weight: number }> = [];
    for (const item of weighted) {
      const glyph = this.masterGlyphMaps[item.index].get(name);
      if (glyph) entries.push({ glyph, weight: item.weight });
    }
    if (entries.length === 0) return null;
    if (entries.length === 1) return cloneGlyph(entries[0].glyph);
    const reference = entries[0].glyph;

    // Verify structural compatibility; fall back to the highest-weight master
    // when the masters cannot be point-interpolated safely.
    let compatible = true;
    for (const entry of entries.slice(1)) {
      const glyph = entry.glyph;
      const a = reference.contours ?? [];
      const b = glyph.contours ?? [];
      if (a.length !== b.length) {
        compatible = false;
        break;
      }
      for (let c = 0; c < a.length && compatible; c++) {
        const ap = a[c].points;
        const bp = b[c].points;
        if (ap.length !== bp.length) {
          compatible = false;
          break;
        }
        for (let p = 0; p < ap.length; p++) {
          if (ap[p].type !== bp[p].type) {
            compatible = false;
            break;
          }
        }
      }
      if (!compatible) break;
      if ((reference.components?.length ?? 0) !== (glyph.components?.length ?? 0)) {
        compatible = false;
        break;
      }
    }
    if (!compatible) {
      let best = entries[0];
      for (const entry of entries) if (entry.weight > best.weight) best = entry;
      return cloneGlyph(best.glyph);
    }

    const totalWeight = entries.reduce((sum, entry) => sum + entry.weight, 0) || 1;
    const normalized = entries.map((entry) => ({ glyph: entry.glyph, weight: entry.weight / totalWeight }));

    const contours: FontContour[] = (reference.contours ?? []).map((contour, ci) => {
      const points: FontPoint[] = contour.points.map((point, pi) => {
        let x = 0;
        let y = 0;
        for (const entry of normalized) {
          const masterPoint = entry.glyph.contours[ci].points[pi];
          x += masterPoint.x * entry.weight;
          y += masterPoint.y * entry.weight;
        }
        const out: FontPoint = { x, y };
        if (point.type !== undefined) out.type = point.type;
        if (point.smooth === true) out.smooth = true;
        return out;
      });
      const out: FontContour = { points };
      if (contour.identifier !== undefined) out.identifier = contour.identifier;
      return out;
    });

    let advanceWidth = 0;
    for (const entry of normalized) advanceWidth += entry.glyph.advanceWidth * entry.weight;

    const glyph: UfoGlyph = { name, advanceWidth, contours };
    if (reference.unicodes) glyph.unicodes = [...reference.unicodes];

    // Anchors interpolate by name.
    const anchors: FontAnchor[] = [];
    const referenceAnchors = reference.anchors ?? [];
    for (const anchor of referenceAnchors) {
      let x = 0;
      let y = 0;
      let weightSum = 0;
      for (const entry of normalized) {
        const match = (entry.glyph.anchors ?? []).find((candidate) => candidate.name === anchor.name);
        if (!match) continue;
        x += match.x * entry.weight;
        y += match.y * entry.weight;
        weightSum += entry.weight;
      }
      if (weightSum > 0) {
        anchors.push({ name: anchor.name, x: x / weightSum, y: y / weightSum });
      } else {
        anchors.push({ ...anchor });
      }
    }
    if (anchors.length > 0) glyph.anchors = anchors;

    // Components interpolate base names from the reference and transform fields.
    if (reference.components && reference.components.length > 0) {
      const components: FontComponent[] = reference.components.map((refComponent, index) => {
        const out: FontComponent = { base: refComponent.base };
        const numericKeys = ['xOffset', 'yOffset', 'xScale', 'yScale', 'xyScale', 'yxScale'] as const;
        const defaults: Record<(typeof numericKeys)[number], number> = {
          xOffset: 0,
          yOffset: 0,
          xScale: 1,
          yScale: 1,
          xyScale: 0,
          yxScale: 0,
        };
        for (const key of numericKeys) {
          const anyPresent = normalized.some((entry) => {
            const comp = entry.glyph.components?.[index];
            return comp !== undefined && comp[key] !== undefined;
          });
          if (!anyPresent) continue;
          let value = 0;
          for (const entry of normalized) {
            const comp = entry.glyph.components?.[index];
            value += (comp?.[key] ?? defaults[key]) * entry.weight;
          }
          out[key] = value;
        }
        const anyTransform = normalized.some((entry) => entry.glyph.components?.[index]?.transform !== undefined);
        if (anyTransform) {
          const identity: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];
          const transform = [0, 0, 0, 0, 0, 0];
          for (const entry of normalized) {
            const source = entry.glyph.components?.[index]?.transform ?? identity;
            for (let i = 0; i < 6; i++) transform[i] += source[i] * entry.weight;
          }
          out.transform = transform as [number, number, number, number, number, number];
        }
        return out;
      });
      glyph.components = components;
    }

    // <lib> values from the reference plus interpolated componentDeltas.
    const lib: Record<string, unknown> = reference.lib ? cloneJson(reference.lib) : {};
    const deltaMap = new Map<string, { x: number; y: number; seen: boolean }>();
    for (const entry of normalized) {
      const deltas = getComponentDeltas(entry.glyph);
      for (const [markName, delta] of Object.entries(deltas)) {
        const current = deltaMap.get(markName) ?? { x: 0, y: 0, seen: false };
        current.x += delta.x * entry.weight;
        current.y += delta.y * entry.weight;
        current.seen = true;
        deltaMap.set(markName, current);
      }
    }
    if (deltaMap.size > 0) {
      const computed: Record<string, { x: number; y: number }> = {};
      for (const markName of [...deltaMap.keys()].sort()) {
        const delta = deltaMap.get(markName)!;
        if (delta.seen && (Math.abs(delta.x) > 1e-9 || Math.abs(delta.y) > 1e-9)) {
          computed[markName] = { x: delta.x, y: delta.y };
        }
      }
      if (Object.keys(computed).length > 0) lib[COMPONENT_DELTAS_KEY] = computed;
      else delete lib[COMPONENT_DELTAS_KEY];
    }
    if (Object.keys(lib).length > 0) glyph.lib = lib;

    return glyph;
  }

  /** Interpolates a single glyph at ``location``. */
  interpolateGlyph(name: string, location: Record<string, number>): UfoGlyph | null {
    const weighted = this.resolveWeights(location);
    return this.interpolateOutline(name, weighted);
  }

  /** Interpolates every glyph known to any master at ``location``. */
  interpolateGlyphs(location: Record<string, number>): Record<string, UfoGlyph> {
    const weighted = this.resolveWeights(location);
    const glyphs: Record<string, UfoGlyph> = {};
    for (const name of this.glyphNames) {
      const glyph = this.interpolateOutline(name, weighted);
      if (glyph) glyphs[name] = glyph;
    }
    return glyphs;
  }

  /** Interpolates kerning pairs across the active master weights. */
  interpolateKerning(location: Record<string, number>): KerningMap {
    const weighted = this.resolveWeights(location);
    const pairValues = new Map<string, Map<string, number>>();
    const seenPairs = new Set<string>();
    for (const item of weighted) {
      const kerning = this.masters[item.index].kerning ?? {};
      for (const [left, row] of Object.entries(kerning)) {
        for (const [right, value] of Object.entries(row)) {
          const key = `${left}\u0000${right}`;
          seenPairs.add(key);
          let targetRow = pairValues.get(left);
          if (!targetRow) {
            targetRow = new Map<string, number>();
            pairValues.set(left, targetRow);
          }
          targetRow.set(right, (targetRow.get(right) ?? 0) + value * item.weight);
        }
      }
    }
    const result: KerningMap = {};
    for (const key of seenPairs) {
      const split = key.indexOf('\u0000');
      const left = key.slice(0, split);
      const right = key.slice(split + 1);
      const value = pairValues.get(left)?.get(right);
      if (value === undefined || !Number.isFinite(value)) continue;
      if (!result[left]) result[left] = {};
      result[left][right] = value;
    }
    return result;
  }

  /** Returns the kerning groups used for preview lookups (first master's groups). */
  interpolateGroups(_location?: Record<string, number>): GroupsMap {
    return cloneGroups(this.masters[0]?.groups);
  }

  /** Interpolates sidebearings from the interpolated outline and advance width. */
  interpolateSidebearings(
    glyphName: string,
    location: Record<string, number>,
  ): InterpolatedSidebearings | null {
    const glyphs = this.interpolateGlyphs(location);
    const glyph = glyphs[glyphName];
    if (!glyph) return null;
    const bounds = glyphSidebearings(glyph, glyphs);
    return { advanceWidth: glyph.advanceWidth, lsb: bounds.lsb, rsb: bounds.rsb };
  }

  /** Full interpolated preview state (glyphs, kerning, groups, weights). */
  interpolateState(location: Record<string, number>): InterpolatedFontState {
    const normalizedLocation = this.normalizeLocation(location);
    const weights = this.computeWeights(location);
    return {
      location: normalizedLocation,
      weights,
      glyphs: this.interpolateGlyphs(location),
      kerning: this.interpolateKerning(location),
      groups: this.interpolateGroups(location),
    };
  }
}
