// Multi-master point-compatibility inspector and Undo-backed safe Auto-Fixer.
//
// Checks every glyph across masters for:
//  1. contour count
//  2. point count per contour (on-curve and total points)
//  3. segment types (line vs cubic curve / control counts)
//  4. contour order
//  5. winding direction (CFF convention: CCW outer, CW inner counter)
//  6. start-point alignment (only across segment-type-compatible rotations)
//  7. anchor and component structural parity, including mixed component/outline
//     detection with a one-click "Decompose in all masters" helper
//  8. groups.plist kerning group parity with a harmonization helper
//
// The Auto-Fixer captures a full pre-flight snapshot before every mutation so
// Undo/Redo restores both in-memory state and persisted .glif / groups.plist.

import { balancePoints } from './redundant-points';
import { decomposeGlyph } from './diacritic-composer';
import type { GroupsMap } from './glyph-layout';
import type { FontContour, FontPoint, GlifPointType, UfoGlyph } from './types';

export type CompatibilityIssueKind =
  | 'missingGlyph'
  | 'contourCount'
  | 'pointCount'
  | 'segmentType'
  | 'contourOrder'
  | 'winding'
  | 'startPoint'
  | 'anchorParity'
  | 'componentParity'
  | 'mixedComponentOutline';

export interface CompatibilityIssue {
  kind: CompatibilityIssueKind;
  glyphName: string;
  message: string;
  fixable?: 'auto' | 'decompose' | 'promoteLines' | 'manual';
}

export interface GlyphFixability {
  autoFix: boolean;
  decompose: boolean;
  promoteLines: boolean;
}

export interface GlyphCompatibilityResult {
  glyphName: string;
  compatible: boolean;
  issues: CompatibilityIssue[];
  fixable: GlyphFixability;
}

export interface GroupParityIssue {
  groupName: string;
  membersByMaster: Record<string, string[]>;
  message: string;
}

export interface CompatibilityReport {
  ok: boolean;
  masterNames: string[];
  checkedGlyphs: number;
  glyphs: Record<string, GlyphCompatibilityResult>;
  incompatibleGlyphs: string[];
  groupIssues: GroupParityIssue[];
  groupsCompatible: boolean;
}

export interface MasterFontData {
  name: string;
  glyphs: Record<string, UfoGlyph> | Map<string, UfoGlyph>;
  groups?: GroupsMap;
}

export interface MasterWorkspaceMaster {
  name: string;
  glyphs: Record<string, UfoGlyph>;
  groups?: GroupsMap;
}

export interface MasterWorkspaceState {
  masters: MasterWorkspaceMaster[];
}

export interface FixerPersistChanges {
  masters: Array<{ name: string; glyphs?: UfoGlyph[]; groups?: GroupsMap }>;
}

export interface CompatibilityFixerAdapter {
  getState(): MasterWorkspaceState;
  setState(next: MasterWorkspaceState): void;
  persist?(changes: FixerPersistChanges): void | Promise<void>;
}

export interface CompatibilityFixResult {
  changed: boolean;
  changedGlyphs: string[];
  changedGroups: boolean;
  snapshotCaptured: boolean;
}

export interface AutoFixOptions {
  glyphNames?: readonly string[];
  promoteLines?: boolean;
  harmonizeGroups?: boolean;
}

export interface ContourBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface ContourInfo {
  index: number;
  parsed: ParsedContour | null;
  area: number;
  absArea: number;
  bbox: ContourBBox;
  center: [number, number];
  depth: number;
  pointCount: number;
  anchorCount: number;
  signature: string;
}

export interface ParsedAnchor {
  x: number;
  y: number;
  type: GlifPointType;
  smooth?: boolean;
  incoming: FontPoint[];
}

export interface ParsedContour {
  anchors: ParsedAnchor[];
  rawPointCount: number;
}

const GEOM_EPS = 1e-6;
const DEPTH_PENALTY = 1e12;

// ---------------------------------------------------------------------------
// Contour parsing, rotation, reversal and serialization
// ---------------------------------------------------------------------------

function toGlyphMap(source: Record<string, UfoGlyph> | Map<string, UfoGlyph>): Map<string, UfoGlyph> {
  if (source instanceof Map) return source;
  const map = new Map<string, UfoGlyph>();
  for (const [name, glyph] of Object.entries(source)) map.set(name, glyph);
  return map;
}

function clonePoint(point: FontPoint): FontPoint {
  const out: FontPoint = { x: point.x, y: point.y };
  if (point.type !== undefined) out.type = point.type;
  if (point.smooth === true) out.smooth = true;
  return out;
}

function cloneContour(contour: FontContour): FontContour {
  const out: FontContour = { points: contour.points.map(clonePoint) };
  if (contour.identifier !== undefined) out.identifier = contour.identifier;
  return out;
}

/** Parses GLIF-order points into on-curve anchors with their incoming controls. */
export function parseContour(contour: FontContour | undefined | null): ParsedContour | null {
  const raw = contour?.points;
  if (!raw || raw.length === 0) return null;
  let start = raw.findIndex((p) => p.type !== undefined);
  if (start < 0) return null;
  let ordered = raw;
  if (start > 0) ordered = [...raw.slice(start), ...raw.slice(0, start)];
  const first = ordered[0];
  const anchors: ParsedAnchor[] = [
    {
      x: first.x,
      y: first.y,
      type: first.type as GlifPointType,
      ...(first.smooth === true ? { smooth: true } : {}),
      incoming: [],
    },
  ];
  let pending: FontPoint[] = [];
  for (let i = 1; i < ordered.length; i++) {
    const p = ordered[i];
    if (p.type === undefined) {
      pending.push(clonePoint(p));
      continue;
    }
    anchors.push({
      x: p.x,
      y: p.y,
      type: p.type,
      ...(p.smooth === true ? { smooth: true } : {}),
      incoming: pending,
    });
    pending = [];
  }
  anchors[0].incoming = pending;
  return { anchors, rawPointCount: ordered.length };
}

function anchorToPoint(anchor: ParsedAnchor): FontPoint {
  const out: FontPoint = { x: anchor.x, y: anchor.y, type: anchor.type };
  if (anchor.smooth === true) out.smooth = true;
  return out;
}

/** Rebuilds GLIF-order points from a parsed contour. */
export function serializeParsedContour(parsed: ParsedContour, identifier?: string): FontContour {
  const points: FontPoint[] = [];
  if (parsed.anchors.length === 0) return { points };
  points.push(anchorToPoint(parsed.anchors[0]));
  for (let i = 1; i < parsed.anchors.length; i++) {
    for (const control of parsed.anchors[i].incoming) points.push(clonePoint({ ...control, type: undefined }));
    points.push(anchorToPoint(parsed.anchors[i]));
  }
  for (const control of parsed.anchors[0].incoming) points.push(clonePoint({ ...control, type: undefined }));
  const out: FontContour = { points };
  if (identifier !== undefined) out.identifier = identifier;
  return out;
}

function cloneParsedAnchor(anchor: ParsedAnchor): ParsedAnchor {
  return {
    x: anchor.x,
    y: anchor.y,
    type: anchor.type,
    ...(anchor.smooth === true ? { smooth: true } : {}),
    incoming: anchor.incoming.map(clonePoint),
  };
}

export function rotateParsedContour(parsed: ParsedContour, startIndex: number): ParsedContour {
  const n = parsed.anchors.length;
  if (n === 0) return { anchors: [], rawPointCount: parsed.rawPointCount };
  const k = ((startIndex % n) + n) % n;
  const anchors: ParsedAnchor[] = [];
  for (let j = 0; j < n; j++) anchors.push(cloneParsedAnchor(parsed.anchors[(k + j) % n]));
  return { anchors, rawPointCount: parsed.rawPointCount };
}

/** Reverses contour direction while keeping the original start anchor. */
export function reverseParsedContour(parsed: ParsedContour): ParsedContour {
  const n = parsed.anchors.length;
  if (n <= 1) return { anchors: parsed.anchors.map(cloneParsedAnchor), rawPointCount: parsed.rawPointCount };
  const incomingByOld: FontPoint[][] = new Array(n);
  const typeByOld: GlifPointType[] = new Array(n);
  for (let i = 0; i < n; i++) {
    // Old segment ending at i (from i-1 to i) becomes the reversed segment
    // ending at i-1 (from i to i-1) with controls in reverse order.
    const dest = (i - 1 + n) % n;
    incomingByOld[dest] = [...parsed.anchors[i].incoming].reverse().map(clonePoint);
    typeByOld[dest] = parsed.anchors[i].type;
  }
  const order: number[] = [0];
  for (let i = n - 1; i >= 1; i--) order.push(i);
  const anchors: ParsedAnchor[] = order.map((oldIndex) => {
    const old = parsed.anchors[oldIndex];
    return {
      x: old.x,
      y: old.y,
      type: typeByOld[oldIndex],
      ...(old.smooth === true ? { smooth: true } : {}),
      incoming: incomingByOld[oldIndex].map(clonePoint),
    };
  });
  return { anchors, rawPointCount: parsed.rawPointCount };
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

function bezierPoint(
  p0: [number, number],
  controls: Array<[number, number]>,
  p1: [number, number],
  t: number,
): [number, number] {
  if (controls.length >= 2) {
    const c1 = controls[0];
    const c2 = controls[controls.length - 1];
    const mt = 1 - t;
    const a = mt * mt * mt;
    const b = 3 * mt * mt * t;
    const c = 3 * mt * t * t;
    const d = t * t * t;
    return [
      a * p0[0] + b * c1[0] + c * c2[0] + d * p1[0],
      a * p0[1] + b * c1[1] + c * c2[1] + d * p1[1],
    ];
  }
  if (controls.length === 1) {
    const c = controls[0];
    const mt = 1 - t;
    const a = mt * mt;
    const b = 2 * mt * t;
    const d = t * t;
    return [a * p0[0] + b * c[0] + d * p1[0], a * p0[1] + b * c[1] + d * p1[1]];
  }
  return [p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t];
}

function contourPolygon(parsed: ParsedContour): Array<[number, number]> {
  const n = parsed.anchors.length;
  if (n === 0) return [];
  const polygon: Array<[number, number]> = [[parsed.anchors[0].x, parsed.anchors[0].y]];
  const appendSegment = (fromIdx: number, toIdx: number): void => {
    const from = parsed.anchors[fromIdx];
    const to = parsed.anchors[toIdx];
    const controls: Array<[number, number]> = to.incoming.map((p) => [p.x, p.y]);
    const steps = controls.length >= 2 ? 8 : controls.length === 1 ? 6 : 1;
    const p0: [number, number] = [from.x, from.y];
    const p1: [number, number] = [to.x, to.y];
    for (let step = 1; step <= steps; step++) {
      const point = bezierPoint(p0, controls, p1, step / steps);
      const last = polygon[polygon.length - 1];
      if (Math.abs(point[0] - last[0]) < 1e-9 && Math.abs(point[1] - last[1]) < 1e-9) continue;
      polygon.push(point);
    }
  };
  for (let i = 1; i < n; i++) appendSegment(i - 1, i);
  appendSegment(n - 1, 0);
  return polygon;
}

/** Signed area of a parsed contour in squared font units (CCW positive). */
export function contourSignedArea(parsed: ParsedContour | null): number {
  if (!parsed) return 0;
  const polygon = contourPolygon(parsed);
  if (polygon.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum / 2;
}

function contourBBox(parsed: ParsedContour | null): ContourBBox {
  if (!parsed || parsed.anchors.length === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const anchor of parsed.anchors) {
    const pts = [anchorToPoint(anchor), ...anchor.incoming];
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  return { minX, minY, maxX, maxY };
}

function pointInPolygon(point: [number, number], polygon: Array<[number, number]>): boolean {
  let inside = false;
  const [x, y] = point;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i][0];
    const yi = polygon[i][1];
    const xj = polygon[j][0];
    const yj = polygon[j][1];
    const intersects = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function contourContains(outer: ParsedContour, outerBBox: ContourBBox, inner: ParsedContour, innerBBox: ContourBBox): boolean {
  if (outer.anchors.length === 0 || inner.anchors.length === 0) return false;
  if (
    innerBBox.minX < outerBBox.minX - 1 ||
    innerBBox.maxX > outerBBox.maxX + 1 ||
    innerBBox.minY < outerBBox.minY - 1 ||
    innerBBox.maxY > outerBBox.maxY + 1
  ) {
    return false;
  }
  const polygon = contourPolygon(outer);
  if (polygon.length < 3) return false;
  const first = inner.anchors[0];
  return pointInPolygon([first.x, first.y], polygon);
}

/** Computes geometry, signed area, bounding box and containment depth for contours. */
export function analyzeContours(contours: readonly FontContour[] | undefined): ContourInfo[] {
  const list = contours ?? [];
  const infos: ContourInfo[] = [];
  for (let index = 0; index < list.length; index++) {
    const parsed = parseContour(list[index]);
    const area = contourSignedArea(parsed);
    const bbox = contourBBox(parsed);
    const center: [number, number] = [(bbox.minX + bbox.maxX) / 2, (bbox.minY + bbox.maxY) / 2];
    const signature = parsed
      ? parsed.anchors.map((a) => `${a.type}:${a.incoming.length}`).join('|')
      : '';
    infos.push({
      index,
      parsed,
      area,
      absArea: Math.abs(area),
      bbox,
      center,
      depth: 0,
      pointCount: parsed?.rawPointCount ?? 0,
      anchorCount: parsed?.anchors.length ?? 0,
      signature,
    });
  }
  for (let i = 0; i < infos.length; i++) {
    const inner = infos[i];
    if (!inner.parsed) continue;
    let depth = 0;
    for (let j = 0; j < infos.length; j++) {
      if (i === j) continue;
      const outer = infos[j];
      if (!outer.parsed) continue;
      if (outer.absArea < inner.absArea - GEOM_EPS) continue;
      if (contourContains(outer.parsed, outer.bbox, inner.parsed, inner.bbox)) depth += 1;
    }
    inner.depth = depth;
  }
  return infos;
}

function contourOrderByHierarchy(infos: readonly ContourInfo[]): number[] {
  return infos
    .slice()
    .sort((a, b) => (a.depth !== b.depth ? a.depth - b.depth : a.index - b.index))
    .map((info) => info.index);
}

// ---------------------------------------------------------------------------
// Contour matching and topology comparison
// ---------------------------------------------------------------------------

function contourMatchCost(ref: ContourInfo, target: ContourInfo): number {
  const depthCost = Math.abs(ref.depth - target.depth) * DEPTH_PENALTY;
  const dx = ref.center[0] - target.center[0];
  const dy = ref.center[1] - target.center[1];
  const centerDist = Math.sqrt(dx * dx + dy * dy);
  const refW = ref.bbox.maxX - ref.bbox.minX;
  const refH = ref.bbox.maxY - ref.bbox.minY;
  const tgtW = target.bbox.maxX - target.bbox.minX;
  const tgtH = target.bbox.maxY - target.bbox.minY;
  const sizeDiff = Math.abs(refW - tgtW) + Math.abs(refH - tgtH);
  const relArea = Math.abs(ref.absArea - target.absArea) / Math.max(ref.absArea, target.absArea, 1);
  const pointPenalty = Math.abs(ref.pointCount - target.pointCount) * 2;
  const anchorPenalty = Math.abs(ref.anchorCount - target.anchorCount) * 50;
  return depthCost + centerDist + sizeDiff + relArea * 500 + pointPenalty + anchorPenalty;
}

function permutations(n: number): number[][] {
  const result: number[][] = [];
  const current: number[] = [];
  const used = new Array<boolean>(n).fill(false);
  const walk = (): void => {
    if (current.length === n) {
      result.push([...current]);
      return;
    }
    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      used[i] = true;
      current.push(i);
      walk();
      current.pop();
      used[i] = false;
    }
  };
  walk();
  return result;
}

/**
 * Finds the minimum-cost one-to-one mapping from reference contours to target
 * contours using containment depth first and bounding-box proximity second.
 * Returns an array where `mapping[refIndex] = targetIndex`.
 */
export function matchContourOrder(reference: readonly ContourInfo[], target: readonly ContourInfo[]): number[] | null {
  const n = reference.length;
  if (n !== target.length) return null;
  if (n === 0) return [];
  const cost: number[][] = reference.map((ref) => target.map((tgt) => contourMatchCost(ref, tgt)));
  if (n <= 6) {
    let best: number[] = reference.map((_, i) => i);
    let bestCost = Infinity;
    for (const perm of permutations(n)) {
      let total = 0;
      for (let i = 0; i < n; i++) total += cost[i][perm[i]];
      if (total < bestCost) {
        bestCost = total;
        best = perm;
      }
    }
    return best;
  }
  // Greedy fallback for unusually complex glyphs.
  const pairs: Array<{ ref: number; target: number; cost: number }> = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) pairs.push({ ref: i, target: j, cost: cost[i][j] });
  }
  pairs.sort((a, b) => a.cost - b.cost);
  const mapping = new Array<number>(n).fill(-1);
  const usedTarget = new Set<number>();
  for (const pair of pairs) {
    if (mapping[pair.ref] !== -1 || usedTarget.has(pair.target)) continue;
    mapping[pair.ref] = pair.target;
    usedTarget.add(pair.target);
  }
  return mapping;
}

function anchorSignature(a: ParsedAnchor): string {
  return `${a.type}:${a.incoming.length}`;
}

function compatibleRotations(reference: ParsedContour, target: ParsedContour): number[] {
  const n = reference.anchors.length;
  if (n !== target.anchors.length || n === 0) return [];
  const refSig = reference.anchors.map(anchorSignature);
  const tgtSig = target.anchors.map(anchorSignature);
  const rotations: number[] = [];
  for (let k = 0; k < n; k++) {
    let ok = true;
    for (let j = 0; j < n; j++) {
      if (tgtSig[(k + j) % n] !== refSig[j]) {
        ok = false;
        break;
      }
    }
    if (ok) rotations.push(k);
  }
  return rotations;
}

function rawPointsForRotation(target: ParsedContour, rotation: number): FontPoint[] {
  return serializeParsedContour(rotateParsedContour(target, rotation)).points;
}

function rotationCost(referenceRaw: readonly FontPoint[], candidateRaw: readonly FontPoint[]): number {
  const n = Math.min(referenceRaw.length, candidateRaw.length);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const dx = referenceRaw[i].x - candidateRaw[i].x;
    const dy = referenceRaw[i].y - candidateRaw[i].y;
    total += dx * dx + dy * dy;
  }
  return total;
}

function promotedSignature(parsed: ParsedContour): string[] {
  return parsed.anchors.map((a) => {
    if (a.type === 'line' || (a.type === undefined && a.incoming.length === 0)) return 'curve:2';
    return anchorSignature(a);
  });
}

function canMatchAfterPromotion(reference: ParsedContour, target: ParsedContour): boolean {
  const n = reference.anchors.length;
  if (n !== target.anchors.length || n === 0) return false;
  const refSig = promotedSignature(reference);
  const tgtSig = promotedSignature(target);
  for (let k = 0; k < n; k++) {
    let ok = true;
    for (let j = 0; j < n; j++) {
      if (tgtSig[(k + j) % n] !== refSig[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

function hasLineDifference(reference: ParsedContour, target: ParsedContour): boolean {
  for (const anchor of [...reference.anchors, ...target.anchors]) {
    if (anchor.type === 'line' || anchor.incoming.length === 0) return true;
  }
  return false;
}

interface PairAnalysis {
  pointCount: boolean;
  segmentType: boolean;
  startPoint: boolean;
  promoteLines: boolean;
}

function analyzeMatchedContourPair(refParsed: ParsedContour | null, tgtParsed: ParsedContour | null): PairAnalysis {
  const result: PairAnalysis = { pointCount: false, segmentType: false, startPoint: false, promoteLines: false };
  if (!refParsed || !tgtParsed) return result;
  const refAnchors = refParsed.anchors.length;
  const tgtAnchors = tgtParsed.anchors.length;
  if (refAnchors !== tgtAnchors) {
    result.pointCount = true;
    if (canMatchAfterPromotion(refParsed, tgtParsed)) result.promoteLines = true;
    return result;
  }
  if (refParsed.rawPointCount !== tgtParsed.rawPointCount) result.pointCount = true;
  if (refAnchors === 0) return result;
  const rotations = compatibleRotations(refParsed, tgtParsed);
  if (rotations.length === 0) {
    result.segmentType = true;
    if (hasLineDifference(refParsed, tgtParsed) && canMatchAfterPromotion(refParsed, tgtParsed)) {
      result.promoteLines = true;
    }
    return result;
  }
  if (!rotations.includes(0)) {
    result.startPoint = true;
    return result;
  }
  // Start indices are structurally compatible, but may still be geometrically
  // misaligned when all anchors share the same segment type (e.g. squares/ovals
  // where every point is a line or every point is a curve).
  const refRaw = serializeParsedContour(refParsed).points;
  const current = rotationCost(refRaw, rawPointsForRotation(tgtParsed, 0));
  let bestRotation = 0;
  let best = current;
  for (const k of rotations) {
    if (k === 0) continue;
    const cost = rotationCost(refRaw, rawPointsForRotation(tgtParsed, k));
    if (cost < best - 1e-9) {
      best = cost;
      bestRotation = k;
    }
  }
  if (bestRotation !== 0 && current > 1e-6 && best < current * 0.8) {
    result.startPoint = true;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Compatibility reporting
// ---------------------------------------------------------------------------

function anchorNameSet(glyph: UfoGlyph): string[] {
  const names = new Set<string>();
  for (const anchor of glyph.anchors ?? []) names.add(anchor.name);
  return [...names].sort();
}

function componentBases(glyph: UfoGlyph): string[] {
  return (glyph.components ?? []).map((component) => component.base);
}

function setsEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sortedMembers(members: readonly string[] | undefined): string[] {
  return [...new Set(members ?? [])].sort();
}

export function computeGroupParityIssues(masters: readonly MasterFontData[]): GroupParityIssue[] {
  if (masters.length < 2) return [];
  const groupNames = new Set<string>();
  for (const master of masters) {
    for (const name of Object.keys(master.groups ?? {})) groupNames.add(name);
  }
  const issues: GroupParityIssue[] = [];
  for (const groupName of [...groupNames].sort()) {
    const membersByMaster: Record<string, string[]> = {};
    for (const master of masters) {
      const members = (master.groups ?? {})[groupName];
      membersByMaster[master.name] = members ? sortedMembers(members) : [];
    }
    const reference = membersByMaster[masters[0].name] ?? [];
    const missingInAny = masters.some((master) => !Object.prototype.hasOwnProperty.call(master.groups ?? {}, groupName));
    const differs = masters.some((master) => !setsEqual(membersByMaster[master.name] ?? [], reference));
    if (missingInAny || differs) {
      issues.push({
        groupName,
        membersByMaster,
        message: `Kerning group "${groupName}" differs across masters.`,
      });
    }
  }
  return issues;
}

interface GlyphCheckResult {
  result: GlyphCompatibilityResult;
}

function analyzeGlyph(glyphName: string, masterGlyphs: Array<{ name: string; glyph: UfoGlyph | undefined }>): GlyphCheckResult {
  const issues = new Map<CompatibilityIssueKind, CompatibilityIssue>();
  let autoFix = false;
  let decompose = false;
  let promoteLines = false;

  const addIssue = (kind: CompatibilityIssueKind, message: string, fixable: CompatibilityIssue['fixable'] = 'manual'): void => {
    if (!issues.has(kind)) {
      issues.set(kind, { kind, glyphName, message, fixable });
    }
    if (fixable === 'auto') autoFix = true;
    if (fixable === 'decompose') decompose = true;
    if (kind === 'segmentType' || kind === 'pointCount') {
      // promoteLines flag is enabled later only when structure allows it.
    }
  };

  const missing = masterGlyphs.filter((entry) => !entry.glyph);
  if (missing.length > 0) {
    addIssue(
      'missingGlyph',
      `Glyph "${glyphName}" is missing in master(s): ${missing.map((m) => m.name).join(', ')}.`,
      'manual',
    );
    return {
      result: {
        glyphName,
        compatible: false,
        issues: [...issues.values()],
        fixable: { autoFix: false, decompose: false, promoteLines: false },
      },
    };
  }

  const present = masterGlyphs.map((entry) => ({ name: entry.name, glyph: entry.glyph as UfoGlyph }));
  const reference = present[0];

  // Anchors parity (structural names only).
  const refAnchors = anchorNameSet(reference.glyph);
  for (const entry of present.slice(1)) {
    if (!setsEqual(anchorNameSet(entry.glyph), refAnchors)) {
      addIssue(
        'anchorParity',
        `Anchor names differ between "${reference.name}" and "${entry.name}" for glyph "${glyphName}".`,
        'manual',
      );
      break;
    }
  }

  // Component / decomposed-outline parity.
  const componentPresent = present.filter((entry) => (entry.glyph.components ?? []).length > 0);
  const directOutline = present.filter(
    (entry) => (entry.glyph.components ?? []).length === 0 && (entry.glyph.contours ?? []).length > 0,
  );
  const mixed = componentPresent.length > 0 && directOutline.length > 0;
  if (mixed) {
    const withComponents = componentPresent.map((entry) => entry.name).join(', ');
    const direct = directOutline.map((entry) => entry.name).join(', ');
    addIssue(
      'mixedComponentOutline',
      `Glyph "${glyphName}" mixes components (${withComponents}) and decomposed outlines (${direct}).`,
      'decompose',
    );
    decompose = true;
  } else if (componentPresent.length === present.length) {
    const refBases = componentBases(reference.glyph);
    for (const entry of present.slice(1)) {
      if (!setsEqual(componentBases(entry.glyph).slice().sort(), refBases.slice().sort())) {
        addIssue(
          'componentParity',
          `Component structure differs between "${reference.name}" and "${entry.name}" for glyph "${glyphName}".`,
          'manual',
        );
        break;
      }
    }
  }

  const compareOutlines = !mixed;
  if (compareOutlines) {
    const refContours = reference.glyph.contours ?? [];
    const contourCounts = present.map((entry) => (entry.glyph.contours ?? []).length);
    if (contourCounts.some((count) => count !== refContours.length)) {
      addIssue(
        'contourCount',
        `Contour count differs across masters for glyph "${glyphName}" (${present
          .map((entry, i) => `${entry.name}: ${contourCounts[i]}`)
          .join(', ')}).`,
        'manual',
      );
    } else if (contourCounts.length > 0 && refContours.length > 0) {
      const refInfos = analyzeContours(refContours);
      let contourOrderMismatch = false;
      let windingMismatch = false;
      let pointCountMismatch = false;
      // Stays true while every extra point is one Auto-Fix can drop without changing the shape.
      let onlyStrayPoints = true;
      let segmentTypeMismatch = false;
      let startPointMismatch = false;

      const checkPreferredWinding = (info: ContourInfo): boolean => {
        if (!info.parsed || Math.abs(info.area) < GEOM_EPS) return true;
        const expected = info.depth % 2 === 0 ? 1 : -1;
        return Math.sign(info.area) === expected;
      };
      for (const info of refInfos) {
        if (!checkPreferredWinding(info)) windingMismatch = true;
      }

      for (const entry of present.slice(1)) {
        const targetContours = entry.glyph.contours ?? [];
        const targetInfos = analyzeContours(targetContours);
        const mapping = matchContourOrder(refInfos, targetInfos);
        if (!mapping) continue;
        for (let refIndex = 0; refIndex < refInfos.length; refIndex++) {
          const targetIndex = mapping[refIndex];
          if (targetIndex !== refIndex) contourOrderMismatch = true;
          const refInfo = refInfos[refIndex];
          const targetInfo = targetInfos[targetIndex];
          if (!targetInfo) continue;
          if (!checkPreferredWinding(targetInfo)) windingMismatch = true;
          if (
            refInfo.parsed &&
            targetInfo.parsed &&
            Math.abs(refInfo.area) >= GEOM_EPS &&
            Math.abs(targetInfo.area) >= GEOM_EPS &&
            Math.sign(refInfo.area) !== Math.sign(targetInfo.area)
          ) {
            windingMismatch = true;
          }
          const pair = analyzeMatchedContourPair(refInfo.parsed, targetInfo.parsed);
          if (pair.pointCount) {
            pointCountMismatch = true;
            const [first, other] = balancePoints(refContours[refIndex], targetContours[targetIndex]);
            if (first.points.length !== other.points.length) onlyStrayPoints = false;
          }
          if (pair.segmentType) segmentTypeMismatch = true;
          if (pair.startPoint) startPointMismatch = true;
          if (pair.promoteLines) promoteLines = true;
        }
      }

      if (contourOrderMismatch) {
        addIssue('contourOrder', `Contour order differs across masters for glyph "${glyphName}".`, 'auto');
      }
      if (windingMismatch) {
        addIssue(
          'winding',
          `Winding direction differs or violates CFF orientation (CCW outer / CW inner) for glyph "${glyphName}".`,
          'auto',
        );
      }
      if (pointCountMismatch) {
        addIssue(
          'pointCount',
          `Point count per contour differs across masters for glyph "${glyphName}".`,
          onlyStrayPoints ? 'auto' : promoteLines ? 'promoteLines' : 'manual',
        );
      }
      if (segmentTypeMismatch) {
        addIssue('segmentType', `Segment types (line vs curve) differ across masters for glyph "${glyphName}".`, promoteLines ? 'promoteLines' : 'manual');
      }
      if (startPointMismatch) {
        addIssue('startPoint', `Start point is misaligned across masters for glyph "${glyphName}".`, 'auto');
      }
    }
  }

  const issueList = [...issues.values()];
  return {
    result: {
      glyphName,
      compatible: issueList.length === 0,
      issues: issueList,
      fixable: { autoFix, decompose, promoteLines },
    },
  };
}

/** Runs the full topology, component/anchor and groups.plist compatibility check. */
export function checkCompatibility(masters: readonly MasterFontData[]): CompatibilityReport {
  const glyphMaps = masters.map((master) => toGlyphMap(master.glyphs));
  const allNames = new Set<string>();
  for (const map of glyphMaps) for (const name of map.keys()) allNames.add(name);
  const glyphNames = [...allNames].sort();
  const glyphs: Record<string, GlyphCompatibilityResult> = {};
  const incompatibleGlyphs: string[] = [];
  for (const glyphName of glyphNames) {
    const entries = masters.map((master, index) => ({
      name: master.name,
      glyph: glyphMaps[index].get(glyphName),
    }));
    const { result } = analyzeGlyph(glyphName, entries);
    glyphs[glyphName] = result;
    if (!result.compatible) incompatibleGlyphs.push(glyphName);
  }
  const groupIssues = computeGroupParityIssues(masters);
  const groupsCompatible = groupIssues.length === 0;
  return {
    ok: incompatibleGlyphs.length === 0 && groupsCompatible,
    masterNames: masters.map((master) => master.name),
    checkedGlyphs: glyphNames.length,
    glyphs,
    incompatibleGlyphs,
    groupIssues,
    groupsCompatible,
  };
}

// ---------------------------------------------------------------------------
// Deep cloning and workspace state helpers
// ---------------------------------------------------------------------------

function cloneJson<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => cloneJson(item)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    out[key] = cloneJson(item);
  }
  return out as T;
}

export function cloneGlyph(glyph: UfoGlyph): UfoGlyph {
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

export function cloneWorkspaceState(state: MasterWorkspaceState): MasterWorkspaceState {
  return {
    masters: state.masters.map((master) => {
      const glyphs: Record<string, UfoGlyph> = {};
      for (const [name, glyph] of Object.entries(master.glyphs)) glyphs[name] = cloneGlyph(glyph);
      const copy: MasterWorkspaceMaster = {
        name: master.name,
        glyphs,
      };
      if (master.groups) {
        const groups: GroupsMap = {};
        for (const [groupName, members] of Object.entries(master.groups)) groups[groupName] = [...members];
        copy.groups = groups;
      }
      return copy;
    }),
  };
}

function workspaceGlyphMap(master: MasterWorkspaceMaster): Record<string, UfoGlyph> {
  return master.glyphs;
}

function glyphsEqual(a: UfoGlyph | undefined, b: UfoGlyph | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

export function diffWorkspaceChanges(before: MasterWorkspaceState, after: MasterWorkspaceState): FixerPersistChanges {
  const changes: FixerPersistChanges = { masters: [] };
  const beforeByName = new Map(before.masters.map((master) => [master.name, master]));
  for (const afterMaster of after.masters) {
    const beforeMaster = beforeByName.get(afterMaster.name);
    const changedGlyphs: UfoGlyph[] = [];
    const names = new Set([
      ...Object.keys(afterMaster.glyphs),
      ...Object.keys(beforeMaster?.glyphs ?? {}),
    ]);
    for (const name of names) {
      const next = afterMaster.glyphs[name];
      const prev = beforeMaster?.glyphs[name];
      if (next && !glyphsEqual(prev, next)) changedGlyphs.push(cloneGlyph(next));
    }
    const groupsChanged = JSON.stringify(afterMaster.groups ?? {}) !== JSON.stringify(beforeMaster?.groups ?? {});
    if (changedGlyphs.length > 0 || groupsChanged) {
      const change: FixerPersistChanges['masters'][number] = { name: afterMaster.name };
      if (changedGlyphs.length > 0) change.glyphs = changedGlyphs;
      if (groupsChanged) change.groups = cloneJson(afterMaster.groups ?? {});
      changes.masters.push(change);
    }
  }
  return changes;
}

// ---------------------------------------------------------------------------
// Pure transformation helpers
// ---------------------------------------------------------------------------

function normalizeContourWinding(contours: readonly FontContour[]): { contours: FontContour[]; infos: ContourInfo[] } {
  const infos = analyzeContours(contours);
  const result: FontContour[] = contours.map(cloneContour);
  for (const info of infos) {
    if (!info.parsed || Math.abs(info.area) < GEOM_EPS) continue;
    const expected = info.depth % 2 === 0 ? 1 : -1;
    if (Math.sign(info.area) !== expected) {
      const reversed = reverseParsedContour(info.parsed);
      result[info.index] = serializeParsedContour(reversed, contours[info.index]?.identifier);
    }
  }
  return { contours: result, infos };
}

function promoteLinesInContours(contours: readonly FontContour[]): { contours: FontContour[]; changed: boolean } {
  let changed = false;
  const result: FontContour[] = contours.map((contour) => {
    const parsed = parseContour(contour);
    if (!parsed || parsed.anchors.length === 0) return cloneContour(contour);
    let localChanged = false;
    const n = parsed.anchors.length;
    for (let i = 0; i < n; i++) {
      const anchor = parsed.anchors[i];
      if (anchor.type !== 'line' || anchor.incoming.length > 0) continue;
      const prev = parsed.anchors[(i - 1 + n) % n];
      const dx = anchor.x - prev.x;
      const dy = anchor.y - prev.y;
      const c1: FontPoint = { x: prev.x + dx / 3, y: prev.y + dy / 3 };
      const c2: FontPoint = { x: prev.x + (2 * dx) / 3, y: prev.y + (2 * dy) / 3 };
      anchor.type = 'curve';
      anchor.incoming = [c1, c2];
      localChanged = true;
    }
    if (!localChanged) return cloneContour(contour);
    changed = true;
    return serializeParsedContour(parsed, contour.identifier);
  });
  return { contours: result, changed };
}

function isMixedComponentGlyph(glyphs: Array<UfoGlyph | undefined>): boolean {
  const hasComponents = glyphs.some((glyph) => (glyph?.components ?? []).length > 0);
  const hasDirect = glyphs.some(
    (glyph) => (glyph?.components ?? []).length === 0 && (glyph?.contours ?? []).length > 0,
  );
  return hasComponents && hasDirect;
}

function fixGlyphAcrossMasters(
  masters: MasterWorkspaceMaster[],
  glyphName: string,
  options: { promoteLines?: boolean } = {},
): boolean {
  const glyphs = masters.map((master) => master.glyphs[glyphName]);
  if (glyphs.some((glyph) => !glyph)) return false;
  if (isMixedComponentGlyph(glyphs)) return false;
  const contourCount = glyphs[0]!.contours?.length ?? 0;
  if (glyphs.some((glyph) => (glyph!.contours?.length ?? 0) !== contourCount)) return false;

  // Optionally promote every line segment in every master first.
  for (let m = 0; m < masters.length; m++) {
    const glyph = masters[m].glyphs[glyphName];
    if (!glyph) return false;
    if (options.promoteLines) {
      const promoted = promoteLinesInContours(glyph.contours ?? []);
      if (promoted.changed) {
        masters[m].glyphs[glyphName] = { ...glyph, contours: promoted.contours };
      } else if (JSON.stringify(glyph.contours ?? []) !== JSON.stringify(promoted.contours)) {
        masters[m].glyphs[glyphName] = { ...glyph, contours: promoted.contours };
      }
    }
  }

  // 1) Normalize winding for every master (CFF CCW outer / CW inner).
  const normalized: Array<{ contours: FontContour[]; infos: ContourInfo[] }> = [];
  for (let m = 0; m < masters.length; m++) {
    const glyph = masters[m].glyphs[glyphName]!;
    normalized.push(normalizeContourWinding(glyph.contours ?? []));
  }

  // Drop stray points on straight edges where only one master has them.
  for (let m = 1; m < normalized.length; m++) {
    const mapping = matchContourOrder(normalized[0].infos, normalized[m].infos);
    if (!mapping) return false;
    mapping.forEach((target, slot) => {
      const [first, other] = balancePoints(normalized[0].contours[slot], normalized[m].contours[target]);
      normalized[0].contours[slot] = first;
      normalized[m].contours[target] = other;
    });
  }
  for (const item of normalized) item.infos = analyzeContours(item.contours);

  // 2) Use the first master's containment hierarchy as the ordering template.
  const baseIndex = 0;
  const baseInfos = normalized[baseIndex].infos;
  const baseOrder = contourOrderByHierarchy(baseInfos);
  const baseOrderedContours = baseOrder.map((idx) => normalized[baseIndex].contours[idx]);
  const baseInfosOrdered = baseOrder.map((idx) => {
    const info = baseInfos[idx];
    const parsed = parseContour(baseOrderedContours[baseOrder.indexOf(idx)]);
    return { ...info, parsed };
  });

  for (let m = 0; m < masters.length; m++) {
    const glyph = masters[m].glyphs[glyphName]!;
    const current = normalized[m];
    let orderedContours: FontContour[];
    if (m === baseIndex) {
      orderedContours = baseOrderedContours.map(cloneContour);
    } else {
      const mapping = matchContourOrder(baseInfosOrdered, current.infos);
      if (!mapping) return false;
      orderedContours = mapping.map((targetIdx) => cloneContour(current.contours[targetIdx]));
    }

    // 3) Align start points only across segment-type-compatible rotations.
    if (m !== baseIndex) {
      for (let slot = 0; slot < orderedContours.length; slot++) {
        const baseParsed = parseContour(baseOrderedContours[slot]);
        const targetParsed = parseContour(orderedContours[slot]);
        if (!baseParsed || !targetParsed) continue;
        const rotations = compatibleRotations(baseParsed, targetParsed);
        if (rotations.length === 0) continue;
        const baseRaw = serializeParsedContour(baseParsed).points;
        let bestRotation = 0;
        let bestCost = rotationCost(baseRaw, rawPointsForRotation(targetParsed, 0));
        for (const k of rotations) {
          if (k === 0) continue;
          const cost = rotationCost(baseRaw, rawPointsForRotation(targetParsed, k));
          if (cost < bestCost - 1e-9) {
            bestCost = cost;
            bestRotation = k;
          }
        }
        if (bestRotation !== 0) {
          const rotated = rotateParsedContour(targetParsed, bestRotation);
          orderedContours[slot] = serializeParsedContour(rotated, orderedContours[slot].identifier);
        }
      }
    }

    masters[m].glyphs[glyphName] = { ...glyph, contours: orderedContours };
  }
  return true;
}

/** Pure Auto-Fix: winding normalization, containment-aware contour order, start-point alignment. */
export function autoFixWorkspaceState(
  state: MasterWorkspaceState,
  options: AutoFixOptions = {},
): MasterWorkspaceState {
  const next = cloneWorkspaceState(state);
  const names = new Set<string>();
  for (const master of next.masters) for (const name of Object.keys(master.glyphs)) names.add(name);
  const targets = options.glyphNames ? [...options.glyphNames] : [...names].sort();
  for (const glyphName of targets) {
    fixGlyphAcrossMasters(next.masters, glyphName, { promoteLines: options.promoteLines === true });
  }
  if (options.harmonizeGroups) {
    const canonical = computeCanonicalGroups(next.masters);
    for (const master of next.masters) {
      const groups: GroupsMap = {};
      for (const [name, members] of Object.entries(canonical)) groups[name] = [...members];
      master.groups = groups;
    }
  }
  return next;
}

/** Pure line-to-cubic promotion across all masters for one glyph (1/3–2/3 handles). */
export function promoteLinesWorkspaceState(
  state: MasterWorkspaceState,
  glyphName: string,
): MasterWorkspaceState {
  const next = cloneWorkspaceState(state);
  for (const master of next.masters) {
    const glyph = master.glyphs[glyphName];
    if (!glyph) continue;
    const promoted = promoteLinesInContours(glyph.contours ?? []);
    if (promoted.changed) {
      master.glyphs[glyphName] = { ...glyph, contours: promoted.contours };
    }
  }
  return next;
}

/** Pure "Decompose in all masters" for one glyph. */
export function decomposeWorkspaceState(
  state: MasterWorkspaceState,
  glyphName: string,
): MasterWorkspaceState {
  const next = cloneWorkspaceState(state);
  for (let m = 0; m < next.masters.length; m++) {
    const master = next.masters[m];
    const glyph = master.glyphs[glyphName];
    if (!glyph || !glyph.components || glyph.components.length === 0) continue;
    const decomposed = decomposeGlyph(glyph, workspaceGlyphMap(master));
    master.glyphs[glyphName] = decomposed;
  }
  return next;
}

/** Canonical kerning groups: union of group names and members across masters. */
export function computeCanonicalGroups(masters: readonly MasterWorkspaceMaster[]): GroupsMap {
  const union: Record<string, Set<string>> = {};
  for (const master of masters) {
    for (const [groupName, members] of Object.entries(master.groups ?? {})) {
      if (!union[groupName]) union[groupName] = new Set<string>();
      for (const member of members) union[groupName].add(member);
    }
  }
  const canonical: GroupsMap = {};
  for (const groupName of Object.keys(union).sort()) {
    canonical[groupName] = [...union[groupName]].sort();
  }
  return canonical;
}

/** Pure groups.plist harmonization across masters. */
export function harmonizeGroupsWorkspaceState(state: MasterWorkspaceState): MasterWorkspaceState {
  const next = cloneWorkspaceState(state);
  const canonical = computeCanonicalGroups(next.masters);
  for (const master of next.masters) {
    const groups: GroupsMap = {};
    for (const [name, members] of Object.entries(canonical)) groups[name] = [...members];
    master.groups = groups;
  }
  return next;
}

// ---------------------------------------------------------------------------
// Undo-backed Fixer
// ---------------------------------------------------------------------------

export class CompatibilityFixer {
  private readonly adapter: CompatibilityFixerAdapter;
  private undoStack: MasterWorkspaceState[] = [];
  private redoStack: MasterWorkspaceState[] = [];

  constructor(adapter: CompatibilityFixerAdapter) {
    this.adapter = adapter;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  private async commit(next: MasterWorkspaceState, changedGlyphs: string[], changedGroups: boolean, before: MasterWorkspaceState): Promise<CompatibilityFixResult> {
    const changed = changedGlyphs.length > 0 || changedGroups;
    if (!changed) {
      return { changed: false, changedGlyphs: [], changedGroups: false, snapshotCaptured: false };
    }
    // Capture the pre-flight snapshot and diff before mutating any .glif / groups.plist.
    const snapshot = cloneWorkspaceState(before);
    const changes = diffWorkspaceChanges(snapshot, next);
    this.undoStack.push(snapshot);
    this.redoStack = [];
    this.adapter.setState(next);
    if (changes.masters.length > 0) await this.adapter.persist?.(changes);
    return { changed: true, changedGlyphs, changedGroups, snapshotCaptured: true };
  }

  private async restore(target: MasterWorkspaceState): Promise<boolean> {
    const snapshot = cloneWorkspaceState(this.adapter.getState());
    const changes = diffWorkspaceChanges(snapshot, target);
    this.adapter.setState(target);
    if (changes.masters.length > 0) await this.adapter.persist?.(changes);
    return true;
  }

  async applyAutoFix(options: AutoFixOptions = {}): Promise<CompatibilityFixResult> {
    const before = this.adapter.getState();
    const after = autoFixWorkspaceState(before, options);
    const changes = diffWorkspaceChanges(before, after);
    const changedGlyphs: string[] = [];
    const names = new Set<string>();
    for (const master of changes.masters) for (const glyph of master.glyphs ?? []) names.add(glyph.name);
    for (const name of [...names].sort()) changedGlyphs.push(name);
    const changedGroups = changes.masters.some((master) => master.groups !== undefined);
    return this.commit(after, changedGlyphs, changedGroups, before);
  }

  async decomposeInAllMasters(glyphName: string): Promise<CompatibilityFixResult> {
    const before = this.adapter.getState();
    const after = decomposeWorkspaceState(before, glyphName);
    const changes = diffWorkspaceChanges(before, after);
    const changed = changes.masters.some((master) => (master.glyphs ?? []).length > 0);
    return this.commit(after, changed ? [glyphName] : [], false, before);
  }

  async promoteLinesToCubic(glyphName: string): Promise<CompatibilityFixResult> {
    const before = this.adapter.getState();
    const after = promoteLinesWorkspaceState(before, glyphName);
    const changes = diffWorkspaceChanges(before, after);
    const changed = changes.masters.some((master) => (master.glyphs ?? []).length > 0);
    return this.commit(after, changed ? [glyphName] : [], false, before);
  }

  async harmonizeGroups(): Promise<CompatibilityFixResult> {
    const before = this.adapter.getState();
    const after = harmonizeGroupsWorkspaceState(before);
    const changes = diffWorkspaceChanges(before, after);
    const changed = changes.masters.some((master) => master.groups !== undefined);
    return this.commit(after, [], changed, before);
  }

  /** Restores the last pre-flight snapshot and persists the restored state. */
  async undo(): Promise<boolean> {
    const previous = this.undoStack.pop();
    if (!previous) return false;
    const current = this.adapter.getState();
    this.redoStack.push(cloneWorkspaceState(current));
    return this.restore(previous);
  }

  async redo(): Promise<boolean> {
    const next = this.redoStack.pop();
    if (!next) return false;
    const current = this.adapter.getState();
    this.undoStack.push(cloneWorkspaceState(current));
    return this.restore(next);
  }
}

// ---------------------------------------------------------------------------
// Highlight payload helper for the Illustrator temp-file JSON bridge
// ---------------------------------------------------------------------------

export interface MismatchHighlightContour {
  contourIndex: number;
  points: Array<{ x: number; y: number }>;
}

export interface MismatchHighlightPayload {
  glyphName: string;
  issues: CompatibilityIssueKind[];
  contours: MismatchHighlightContour[];
}

/** Builds a plain JSON-safe mismatch highlight payload from the active master glyph. */
export function buildMismatchHighlightPayload(
  glyphName: string,
  glyph: UfoGlyph | undefined,
  result: GlyphCompatibilityResult | undefined,
): MismatchHighlightPayload {
  const contours: MismatchHighlightContour[] = [];
  for (let index = 0; index < (glyph?.contours ?? []).length; index++) {
    const contour = glyph!.contours[index];
    contours.push({
      contourIndex: index,
      points: contour.points.map((p) => ({ x: p.x, y: p.y })),
    });
  }
  return {
    glyphName,
    issues: (result?.issues ?? []).map((issue) => issue.kind),
    contours,
  };
}
