// Kerning, groups, metrics & proofing store (Phase 3).
//
// - Unified undo/redo history for kerning, group membership, proofing strings,
//   sidebearing/advance edits and base -> composed metric propagation.
// - Enforces UFO v3 kerning group prefixes (`public.kern1.` left, `public.kern2.` right).
// - Atomic UFO v3 plist round-trip helpers for kerning.plist / groups.plist / lib.plist
//   (serialization is delegated to ufo-store.ts -> ScopedFs.writeTextAtomic).

import {
  KERN1_PREFIX,
  KERN2_PREFIX,
  buildGroupIndex,
  glyphSidebearings,
  isKern1GroupName,
  isKern2GroupName,
  lookupKerning,
  sideOfKernGroup,
  type GroupsMap,
  type KerningMap,
  type KerningMatch,
} from './glyph-layout';
import { parsePlist, serializePlist, type PlistValue } from './plist';
import {
  PROOFING_STRINGS_LIB_KEY,
  parseSavedProofingStrings,
  withSavedProofingStrings,
} from '../data/proofing-presets';
import type { FontAnchor, FontComponent, FontContour, UfoGlyph } from './types';

export const METRIC_LOCK_KEY = 'com.scctlm.metricLock';

export type MetricField = 'lsb' | 'rsb' | 'width';

export class KerningStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KerningStoreError';
  }
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function asPlistDict(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new KerningStoreError(`${label} must be a dict`);
  }
  return value as Record<string, unknown>;
}

export function isMetricLocked(glyph: UfoGlyph | null | undefined): boolean {
  return glyph?.lib?.[METRIC_LOCK_KEY] === true;
}

function setMetricLockFlag(glyph: UfoGlyph, locked: boolean): UfoGlyph {
  const lib: Record<string, unknown> = glyph.lib ? { ...glyph.lib } : {};
  if (locked) lib[METRIC_LOCK_KEY] = true;
  else delete lib[METRIC_LOCK_KEY];
  const next: UfoGlyph = { ...glyph };
  if (Object.keys(lib).length > 0) next.lib = lib;
  else delete next.lib;
  return next;
}

// ---------------------------------------------------------------------------
// Plist validation & serialization
// ---------------------------------------------------------------------------

export function validateKernGroupName(groupName: string, label = 'group'): 1 | 2 {
  if (typeof groupName !== 'string' || groupName.length === 0) {
    throw new KerningStoreError(`${label} name must be a non-empty string`);
  }
  const side = sideOfKernGroup(groupName);
  if (side === null) {
    throw new KerningStoreError(
      `${label} "${groupName}" must start with "${KERN1_PREFIX}" (left) or "${KERN2_PREFIX}" (right)`,
    );
  }
  return side;
}

export function parseGroupsPlistValue(raw: PlistValue, label = 'groups.plist'): GroupsMap {
  const dict = asPlistDict(raw, `${label}: root`);
  const groups: GroupsMap = {};
  for (const groupName of Object.keys(dict).sort()) {
    validateKernGroupName(groupName, `${label} group`);
    const value = dict[groupName];
    if (!Array.isArray(value)) throw new KerningStoreError(`${label}: group "${groupName}" must be an array`);
    const members: string[] = [];
    const seen = new Set<string>();
    for (const member of value) {
      if (typeof member !== 'string' || member.length === 0) {
        throw new KerningStoreError(`${label}: group "${groupName}" contains an invalid glyph name`);
      }
      if (seen.has(member)) continue;
      seen.add(member);
      members.push(member);
    }
    groups[groupName] = members;
  }
  return groups;
}

export function parseGroupsPlist(xml: string, label = 'groups.plist'): GroupsMap {
  return parseGroupsPlistValue(parsePlist(xml, label), label);
}

export function serializeGroupsPlist(groups: GroupsMap): string {
  const out: { [key: string]: PlistValue } = {};
  for (const groupName of Object.keys(groups ?? {}).sort()) {
    validateKernGroupName(groupName, 'groups.plist group');
    const members = groups[groupName];
    if (!Array.isArray(members)) throw new KerningStoreError(`groups.plist: group "${groupName}" must be an array`);
    const clean: string[] = [];
    const seen = new Set<string>();
    for (const member of members) {
      if (typeof member !== 'string' || member.length === 0) {
        throw new KerningStoreError(`groups.plist: group "${groupName}" contains an invalid glyph name`);
      }
      if (seen.has(member)) continue;
      seen.add(member);
      clean.push(member);
    }
    out[groupName] = clean;
  }
  return serializePlist(out);
}

function validateKerningKeySide(key: string, side: 1 | 2, label: string): void {
  if (typeof key !== 'string' || key.length === 0) throw new KerningStoreError(`${label}: key must be a non-empty string`);
  if (!key.startsWith('public.kern')) return;
  if (side === 1 ? !isKern1GroupName(key) : !isKern2GroupName(key)) {
    throw new KerningStoreError(
      `${label}: "${key}" must use ${side === 1 ? KERN1_PREFIX : KERN2_PREFIX} prefix for the ${side === 1 ? 'left' : 'right'} side`,
    );
  }
}

export function validateKerningMap(kerning: KerningMap, groups?: GroupsMap, label = 'kerning.plist'): void {
  const dict = asPlistDict(kerning, `${label}: root`);
  for (const left of Object.keys(dict)) {
    validateKerningKeySide(left, 1, label);
    if (groups && left.startsWith('public.kern') && !Object.prototype.hasOwnProperty.call(groups, left)) {
      throw new KerningStoreError(`${label}: left group "${left}" is not defined in groups.plist`);
    }
    const row = asPlistDict(dict[left], `${label}: row for "${left}"`);
    for (const right of Object.keys(row)) {
      validateKerningKeySide(right, 2, label);
      if (groups && right.startsWith('public.kern') && !Object.prototype.hasOwnProperty.call(groups, right)) {
        throw new KerningStoreError(`${label}: right group "${right}" is not defined in groups.plist`);
      }
      const value = row[right];
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new KerningStoreError(`${label}: kerning value for "${left}" / "${right}" must be a finite number`);
      }
    }
  }
}

export function parseKerningPlistValue(raw: PlistValue, label = 'kerning.plist'): KerningMap {
  const dict = asPlistDict(raw, `${label}: root`);
  const kerning: KerningMap = {};
  for (const left of Object.keys(dict).sort()) {
    validateKerningKeySide(left, 1, label);
    const rowRaw = asPlistDict(dict[left], `${label}: row for "${left}"`);
    const row: Record<string, number> = {};
    for (const right of Object.keys(rowRaw).sort()) {
      validateKerningKeySide(right, 2, label);
      const value = rowRaw[right];
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new KerningStoreError(`${label}: kerning value for "${left}" / "${right}" must be a finite number`);
      }
      row[right] = value;
    }
    if (Object.keys(row).length > 0) kerning[left] = row;
  }
  return kerning;
}

export function parseKerningPlist(xml: string, label = 'kerning.plist'): KerningMap {
  return parseKerningPlistValue(parsePlist(xml, label), label);
}

export function serializeKerningPlist(kerning: KerningMap, groups?: GroupsMap): string {
  validateKerningMap(kerning, groups, 'kerning.plist');
  const out: { [key: string]: PlistValue } = {};
  for (const left of Object.keys(kerning ?? {}).sort()) {
    const row = kerning[left];
    const rightKeys = Object.keys(row).sort();
    if (rightKeys.length === 0) continue;
    const rowOut: { [key: string]: PlistValue } = {};
    for (const right of rightKeys) rowOut[right] = row[right];
    out[left] = rowOut;
  }
  return serializePlist(out);
}

// ---------------------------------------------------------------------------
// Immutable state helpers
// ---------------------------------------------------------------------------

export interface KerningState {
  glyphs: Record<string, UfoGlyph>;
  kerning: KerningMap;
  groups: GroupsMap;
  proofingStrings: string[];
}

export interface KerningUfoAdapter {
  loadAllGlyphs(): Promise<UfoGlyph[]>;
  saveGlyphs(glyphs: UfoGlyph[]): Promise<unknown>;
  loadKerning(): Promise<KerningMap>;
  saveKerning(kerning: KerningMap): Promise<void>;
  loadGroups(): Promise<GroupsMap>;
  saveGroups(groups: GroupsMap): Promise<void>;
  loadLib(): Promise<Record<string, unknown>>;
  saveLib(lib: Record<string, unknown>): Promise<void>;
}

export interface PairKernTarget {
  left: string;
  right: string;
}

function cloneGroups(groups: GroupsMap): GroupsMap {
  const out: GroupsMap = {};
  for (const [name, members] of Object.entries(groups)) out[name] = [...members];
  return out;
}

function cloneKerning(kerning: KerningMap): KerningMap {
  const out: KerningMap = {};
  for (const [left, row] of Object.entries(kerning)) out[left] = { ...row };
  return out;
}

function groupsEqual(a: GroupsMap, b: GroupsMap): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    const av = a[key];
    const bv = b[key];
    if (!bv || av.length !== bv.length) return false;
    for (let i = 0; i < av.length; i++) if (av[i] !== bv[i]) return false;
  }
  return true;
}

function kerningEqual(a: KerningMap, b: KerningMap): boolean {
  const aLefts = Object.keys(a);
  const bLefts = Object.keys(b);
  if (aLefts.length !== bLefts.length) return false;
  for (const left of aLefts) {
    const ar = a[left];
    const br = b[left];
    if (!br) return false;
    const aRights = Object.keys(ar);
    if (aRights.length !== Object.keys(br).length) return false;
    for (const right of aRights) {
      if (!Object.prototype.hasOwnProperty.call(br, right) || br[right] !== ar[right]) return false;
    }
  }
  return true;
}

function setKerningEntry(kerning: KerningMap, left: string, right: string, value: number | null): KerningMap {
  const next = cloneKerning(kerning);
  if (value === null) {
    const row = next[left];
    if (!row) return kerning;
    delete row[right];
    if (Object.keys(row).length === 0) delete next[left];
    return next;
  }
  const row = next[left] ? { ...next[left] } : {};
  row[right] = value;
  next[left] = row;
  return next;
}

function pruneKerningForGroups(kerning: KerningMap, removedGroups: ReadonlySet<string>): KerningMap {
  if (removedGroups.size === 0) return kerning;
  let changed = false;
  const next: KerningMap = {};
  for (const [left, row] of Object.entries(kerning)) {
    if (removedGroups.has(left)) {
      changed = true;
      continue;
    }
    const nextRow: Record<string, number> = {};
    let rowChanged = false;
    for (const [right, value] of Object.entries(row)) {
      if (removedGroups.has(right)) {
        rowChanged = true;
        changed = true;
        continue;
      }
      nextRow[right] = value;
    }
    if (rowChanged && Object.keys(nextRow).length === 0) continue;
    next[left] = rowChanged ? nextRow : row;
  }
  return changed ? next : kerning;
}

function cloneGlyphWithShift(glyph: UfoGlyph, deltaX: number, newAdvance: number): UfoGlyph {
  const contours: FontContour[] = (glyph.contours ?? []).map((contour) => ({
    ...(contour.identifier !== undefined ? { identifier: contour.identifier } : {}),
    points: contour.points.map((point) => {
      const next = { ...point, x: round2(point.x + deltaX) };
      return next;
    }),
  }));
  const next: UfoGlyph = {
    ...glyph,
    advanceWidth: round2(newAdvance),
    contours,
  };
  if (glyph.components && glyph.components.length > 0) {
    next.components = glyph.components.map((component) => ({
      ...component,
      ...(deltaX !== 0 ? { xOffset: round2((component.xOffset ?? 0) + deltaX) } : {}),
    }));
  }
  if (glyph.anchors && glyph.anchors.length > 0) {
    next.anchors = glyph.anchors.map((anchor) => ({
      ...anchor,
      x: round2(anchor.x + deltaX),
    }));
  }
  return next;
}

function cloneGlyphComponents(glyph: UfoGlyph, components: FontComponent[], anchors?: FontAnchor[]): UfoGlyph {
  const next: UfoGlyph = { ...glyph, components };
  if (anchors) next.anchors = anchors;
  return next;
}

function componentsEqual(a: readonly FontComponent[] | undefined, b: readonly FontComponent[]): boolean {
  const left = a ?? [];
  if (left.length !== b.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i].base !== b[i].base) return false;
    if ((left[i].xOffset ?? 0) !== (b[i].xOffset ?? 0)) return false;
    if ((left[i].yOffset ?? 0) !== (b[i].yOffset ?? 0)) return false;
  }
  return true;
}

function anchorsEqual(a: readonly FontAnchor[] | undefined, b: readonly FontAnchor[]): boolean {
  const left = a ?? [];
  if (left.length !== b.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i].name !== b[i].name || left[i].x !== b[i].x || left[i].y !== b[i].y) return false;
  }
  return true;
}

function validatePairKeys(left: string, right: string, groups: GroupsMap): void {
  if (typeof left !== 'string' || left.length === 0) throw new KerningStoreError('Left pair key must be a non-empty string');
  if (typeof right !== 'string' || right.length === 0) throw new KerningStoreError('Right pair key must be a non-empty string');
  validateKerningKeySide(left, 1, 'Kerning pair');
  validateKerningKeySide(right, 2, 'Kerning pair');
  if (left.startsWith('public.kern') && !Object.prototype.hasOwnProperty.call(groups, left)) {
    throw new KerningStoreError(`Left kerning group "${left}" does not exist`);
  }
  if (right.startsWith('public.kern') && !Object.prototype.hasOwnProperty.call(groups, right)) {
    throw new KerningStoreError(`Right kerning group "${right}" does not exist`);
  }
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export class KerningStore {
  private state: KerningState;
  private undoStack: KerningState[] = [];
  private redoStack: KerningState[] = [];
  private listeners = new Set<() => void>();
  private batchDepth = 0;
  private batchBase: KerningState | null = null;
  private dirtyGlyphs = new Set<string>();

  constructor(initial: Partial<KerningState> = {}) {
    this.state = {
      glyphs: { ...(initial.glyphs ?? {}) },
      kerning: cloneKerning(initial.kerning ?? {}),
      groups: cloneGroups(initial.groups ?? {}),
      proofingStrings: [...(initial.proofingStrings ?? [])],
    };
  }

  getState(): KerningState {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }

  private recordDirtyDiff(before: KerningState, after: KerningState): void {
    const names = new Set([...Object.keys(before.glyphs), ...Object.keys(after.glyphs)]);
    for (const name of names) {
      if (before.glyphs[name] !== after.glyphs[name]) this.dirtyGlyphs.add(name);
    }
  }

  private commit(next: KerningState, dirty?: Iterable<string>): boolean {
    if (next === this.state) return false;
    if (dirty) {
      for (const name of dirty) this.dirtyGlyphs.add(name);
    }
    const previous = this.state;
    if (this.batchDepth > 0) {
      if (this.batchBase === null) this.batchBase = previous;
      this.state = next;
      this.notify();
      return true;
    }
    this.undoStack.push(previous);
    this.redoStack = [];
    this.state = next;
    this.notify();
    return true;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  isBatching(): boolean {
    return this.batchDepth > 0;
  }

  undo(): boolean {
    if (this.batchDepth > 0) return false;
    const previous = this.undoStack.pop();
    if (!previous) return false;
    this.redoStack.push(this.state);
    this.recordDirtyDiff(previous, this.state);
    this.state = previous;
    this.notify();
    return true;
  }

  redo(): boolean {
    if (this.batchDepth > 0) return false;
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(this.state);
    this.recordDirtyDiff(this.state, next);
    this.state = next;
    this.notify();
    return true;
  }

  /** Groups consecutive edits (e.g. pointer drag) into one undo step. */
  beginBatch(): void {
    if (this.batchDepth === 0) this.batchBase = null;
    this.batchDepth += 1;
  }

  endBatch(): boolean {
    if (this.batchDepth === 0) return false;
    this.batchDepth -= 1;
    if (this.batchDepth > 0) return false;
    const base = this.batchBase;
    this.batchBase = null;
    if (base && base !== this.state) {
      this.undoStack.push(base);
      this.redoStack = [];
      this.notify();
      return true;
    }
    return false;
  }

  cancelBatch(): void {
    if (this.batchDepth === 0) return;
    const base = this.batchBase;
    this.batchDepth = 0;
    this.batchBase = null;
    if (base && base !== this.state) {
      this.state = base;
      this.notify();
    }
  }

  consumeDirtyGlyphs(): string[] {
    const names = [...this.dirtyGlyphs];
    this.dirtyGlyphs.clear();
    return names;
  }

  /** Merges glyphs from external operations (import/generate/anchor edits) without dropping history. */
  replaceGlyphs(glyphs: Record<string, UfoGlyph>): void {
    const patch = (snapshot: KerningState): KerningState => ({
      ...snapshot,
      // Snapshot glyphs win for existing names so undo keeps prior metric states.
      glyphs: { ...glyphs, ...snapshot.glyphs },
    });
    this.undoStack = this.undoStack.map(patch);
    this.redoStack = this.redoStack.map(patch);
    this.state = { ...this.state, glyphs };
    this.batchDepth = 0;
    this.batchBase = null;
    this.dirtyGlyphs.clear();
    this.notify();
  }

  /** Replaces the whole state (workspace load) and clears history. */
  resetState(state: Partial<KerningState>): void {
    this.state = {
      glyphs: { ...(state.glyphs ?? {}) },
      kerning: cloneKerning(state.kerning ?? {}),
      groups: cloneGroups(state.groups ?? {}),
      proofingStrings: [...(state.proofingStrings ?? [])],
    };
    this.undoStack = [];
    this.redoStack = [];
    this.batchDepth = 0;
    this.batchBase = null;
    this.dirtyGlyphs.clear();
    this.notify();
  }

  // --- Kerning -----------------------------------------------------------

  lookup(left: string, right: string): KerningMatch {
    return lookupKerning(left, right, this.state.kerning, this.state.groups);
  }

  /**
   * Writes an exact pair or group-pair kerning value. Writing a glyph-glyph pair
   * creates an exact exception even when a group pair also exists.
   */
  setPairKern(left: string, right: string, value: number): boolean {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new KerningStoreError(`Kerning value for "${left}"/"${right}" must be a finite number`);
    }
    validatePairKeys(left, right, this.state.groups);
    const rounded = round2(value);
    const existing = this.state.kerning[left]?.[right];
    if (existing !== undefined && existing === rounded) return false;
    const nextKerning = setKerningEntry(this.state.kerning, left, right, rounded);
    return this.commit({ ...this.state, kerning: nextKerning });
  }

  /** Adjusts the active pair value (group value becomes the base when no exception exists). */
  adjustPairKern(left: string, right: string, delta: number): number {
    if (typeof delta !== 'number' || !Number.isFinite(delta)) {
      throw new KerningStoreError('Kerning delta must be a finite number');
    }
    const current = this.lookup(left, right).value;
    const next = round2(current + delta);
    this.setPairKern(left, right, next);
    return next;
  }

  /** Removes an exact pair entry so the pair falls back to its group kerning. */
  removePairKern(left: string, right: string): boolean {
    const existing = this.state.kerning[left]?.[right];
    if (existing === undefined) return false;
    const nextKerning = setKerningEntry(this.state.kerning, left, right, null);
    return this.commit({ ...this.state, kerning: nextKerning });
  }

  // --- Groups ------------------------------------------------------------

  groupForGlyph(side: 1 | 2, glyphName: string): string | null {
    const prefix = side === 1 ? KERN1_PREFIX : KERN2_PREFIX;
    for (const groupName of Object.keys(this.state.groups).sort()) {
      if (!groupName.startsWith(prefix)) continue;
      if (this.state.groups[groupName].includes(glyphName)) return groupName;
    }
    return null;
  }

  setGroup(groupName: string, glyphs: readonly string[]): boolean {
    const side = validateKernGroupName(groupName);
    const clean: string[] = [];
    const seen = new Set<string>();
    for (const glyphName of glyphs) {
      if (typeof glyphName !== 'string' || glyphName.length === 0) {
        throw new KerningStoreError('Group members must be non-empty glyph names');
      }
      if (seen.has(glyphName)) continue;
      seen.add(glyphName);
      clean.push(glyphName);
    }

    const nextGroups = cloneGroups(this.state.groups);
    const removedGroups = new Set<string>();
    // A glyph can belong to only one kerning group per side.
    for (const other of Object.keys(nextGroups)) {
      if (other === groupName || sideOfKernGroup(other) !== side) continue;
      const remaining = nextGroups[other].filter((member) => !seen.has(member));
      if (remaining.length === 0) {
        delete nextGroups[other];
        removedGroups.add(other);
      } else if (remaining.length !== nextGroups[other].length) {
        nextGroups[other] = remaining;
      }
    }
    if (clean.length === 0) {
      if (nextGroups[groupName] === undefined) return false;
      delete nextGroups[groupName];
      removedGroups.add(groupName);
    } else {
      nextGroups[groupName] = clean;
    }
    const nextKerning = pruneKerningForGroups(this.state.kerning, removedGroups);
    if (groupsEqual(this.state.groups, nextGroups) && kerningEqual(this.state.kerning, nextKerning)) return false;
    return this.commit({ ...this.state, groups: nextGroups, kerning: nextKerning });
  }

  deleteGroup(groupName: string): boolean {
    validateKernGroupName(groupName);
    if (!Object.prototype.hasOwnProperty.call(this.state.groups, groupName)) return false;
    const nextGroups = cloneGroups(this.state.groups);
    delete nextGroups[groupName];
    const nextKerning = pruneKerningForGroups(this.state.kerning, new Set([groupName]));
    return this.commit({ ...this.state, groups: nextGroups, kerning: nextKerning });
  }

  /** Assigns a glyph to a kerning group on one side, or removes it with `null`. */
  assignGlyphToGroup(side: 1 | 2, glyphName: string, groupName: string | null): boolean {
    if (typeof glyphName !== 'string' || glyphName.length === 0) {
      throw new KerningStoreError('Glyph name must be a non-empty string');
    }
    if (groupName !== null) {
      const groupSide = validateKernGroupName(groupName);
      if (groupSide !== side) {
        throw new KerningStoreError(`Group "${groupName}" is a kern${groupSide} group, not kern${side}`);
      }
    }
    const nextGroups = cloneGroups(this.state.groups);
    const removedGroups = new Set<string>();
    let changed = false;
    for (const other of Object.keys(nextGroups)) {
      if (sideOfKernGroup(other) !== side) continue;
      const members = nextGroups[other];
      if (!members.includes(glyphName)) continue;
      if (other === groupName) continue;
      const remaining = members.filter((member) => member !== glyphName);
      changed = true;
      if (remaining.length === 0) {
        delete nextGroups[other];
        removedGroups.add(other);
      } else {
        nextGroups[other] = remaining;
      }
    }
    if (groupName !== null) {
      const target = nextGroups[groupName] ? [...nextGroups[groupName]] : [];
      if (!target.includes(glyphName)) {
        target.push(glyphName);
        nextGroups[groupName] = target;
        changed = true;
      }
    }
    if (!changed) return false;
    const nextKerning = pruneKerningForGroups(this.state.kerning, removedGroups);
    return this.commit({ ...this.state, groups: nextGroups, kerning: nextKerning });
  }

  // --- Metrics & propagation --------------------------------------------

  setMetricLock(glyphName: string, locked: boolean): boolean {
    const glyph = this.state.glyphs[glyphName];
    if (!glyph) return false;
    if (isMetricLocked(glyph) === locked) return false;
    const updated = setMetricLockFlag(glyph, locked);
    return this.commit({ ...this.state, glyphs: { ...this.state.glyphs, [glyphName]: updated } }, [glyphName]);
  }

  /**
   * Edits LSB, RSB or advance width of one glyph and propagates the change to
   * dependent `<component>` glyphs (skipping locked glyphs and cycles).
   */
  setMetric(glyphName: string, field: MetricField, value: number): boolean {
    if (field !== 'lsb' && field !== 'rsb' && field !== 'width') {
      throw new KerningStoreError(`Unknown metric field "${String(field)}"`);
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new KerningStoreError(`Metric value for "${glyphName}" must be a finite number`);
    }
    const glyph = this.state.glyphs[glyphName];
    if (!glyph) return false;
    if (field === 'width' && value < 0) throw new KerningStoreError('Advance width cannot be negative');

    const metrics = glyphSidebearings(glyph, this.state.glyphs);
    let deltaX = 0;
    let newAdvance = metrics.advance;
    if (field === 'lsb') {
      deltaX = round2(value - metrics.lsb);
      if (deltaX === 0) return false;
      newAdvance = round2(metrics.advance + deltaX);
    } else if (field === 'rsb') {
      const deltaAdvance = round2(value - metrics.rsb);
      if (deltaAdvance === 0) return false;
      newAdvance = round2(metrics.advance + deltaAdvance);
    } else {
      newAdvance = round2(value);
      if (newAdvance === round2(metrics.advance)) return false;
    }
    if (newAdvance < 0) throw new KerningStoreError('Advance width cannot be negative');

    const nextGlyphs: Record<string, UfoGlyph> = { ...this.state.glyphs };
    const dirty = new Set<string>([glyphName]);
    nextGlyphs[glyphName] = cloneGlyphWithShift(glyph, deltaX, newAdvance);

    // Reverse component dependency map (base -> dependent glyphs).
    const dependents = new Map<string, string[]>();
    for (const name of Object.keys(nextGlyphs)) {
      const candidate = nextGlyphs[name];
      for (const component of candidate.components ?? []) {
        const list = dependents.get(component.base);
        if (list) list.push(name);
        else dependents.set(component.base, [name]);
      }
    }

    const queue: Array<{ name: string; deltaX: number }> = [{ name: glyphName, deltaX }];
    const visited = new Set<string>([glyphName]);
    while (queue.length > 0) {
      const current = queue.shift()!;
      const currentAdvance = nextGlyphs[current.name].advanceWidth;
      for (const depName of dependents.get(current.name) ?? []) {
        if (visited.has(depName)) continue;
        visited.add(depName);
        const depGlyph = nextGlyphs[depName];
        if (isMetricLocked(depGlyph)) continue;
        const comps = depGlyph.components ?? [];
        if (comps.length === 0) continue;
        const isBaseComponent = comps[0].base === current.name;

        let nextComponents = comps;
        let nextAnchors = depGlyph.anchors;
        let componentsChanged = false;
        let anchorsChanged = false;
        if (current.deltaX !== 0 && isBaseComponent) {
          const mapped = comps.map((component) => {
            if (component.base === current.name) return { ...component };
            return { ...component, xOffset: round2((component.xOffset ?? 0) + current.deltaX) };
          });
          if (!componentsEqual(comps, mapped)) {
            nextComponents = mapped;
            componentsChanged = true;
          }
          if (depGlyph.anchors && depGlyph.anchors.length > 0) {
            const shifted = depGlyph.anchors.map((anchor) => ({ ...anchor, x: round2(anchor.x + current.deltaX) }));
            if (!anchorsEqual(depGlyph.anchors, shifted)) {
              nextAnchors = shifted;
              anchorsChanged = true;
            }
          }
        }

        let nextAdvance = depGlyph.advanceWidth;
        let advanceChanged = false;
        if (isBaseComponent) {
          const baseOffset = comps[0].xOffset ?? 0;
          nextAdvance = round2(baseOffset + currentAdvance);
          advanceChanged = nextAdvance !== round2(depGlyph.advanceWidth);
        }

        if (!componentsChanged && !advanceChanged && !anchorsChanged) continue;

        let updated: UfoGlyph;
        if (componentsChanged || anchorsChanged) {
          updated = cloneGlyphComponents(depGlyph, nextComponents, anchorsChanged ? nextAnchors : undefined);
          if (advanceChanged) updated = { ...updated, advanceWidth: nextAdvance };
        } else {
          updated = { ...depGlyph, advanceWidth: nextAdvance };
        }
        nextGlyphs[depName] = updated;
        dirty.add(depName);
        if (advanceChanged || (current.deltaX !== 0 && isBaseComponent)) {
          queue.push({ name: depName, deltaX: isBaseComponent ? current.deltaX : 0 });
        }
      }
    }

    return this.commit({ ...this.state, glyphs: nextGlyphs }, dirty);
  }

  // --- Proofing strings --------------------------------------------------

  addProofingString(text: string): boolean {
    const trimmed = text.trim();
    if (!trimmed) return false;
    if (this.state.proofingStrings.includes(trimmed)) return false;
    return this.commit({ ...this.state, proofingStrings: [...this.state.proofingStrings, trimmed] });
  }

  removeProofingString(text: string): boolean {
    const trimmed = text.trim();
    if (!this.state.proofingStrings.includes(trimmed)) return false;
    return this.commit({
      ...this.state,
      proofingStrings: this.state.proofingStrings.filter((item) => item !== trimmed),
    });
  }

  // --- UFO persistence ---------------------------------------------------

  async loadFromUfo(ufo: KerningUfoAdapter): Promise<void> {
    const glyphList = await ufo.loadAllGlyphs();
    const glyphs: Record<string, UfoGlyph> = {};
    for (const glyph of glyphList) glyphs[glyph.name] = glyph;
    const kerning = await ufo.loadKerning();
    const groups = await ufo.loadGroups();
    const lib = await ufo.loadLib();
    this.resetState({
      glyphs,
      kerning,
      groups,
      proofingStrings: parseSavedProofingStrings(lib),
    });
  }

  async saveToUfo(ufo: KerningUfoAdapter): Promise<void> {
    validateKerningMap(this.state.kerning, this.state.groups, 'kerning.plist');
    await ufo.saveGroups(this.state.groups);
    await ufo.saveKerning(this.state.kerning);
    const existingLib = await ufo.loadLib();
    const nextLib = withSavedProofingStrings(existingLib, this.state.proofingStrings) ?? {};
    await ufo.saveLib(nextLib);
    const dirty = [...this.dirtyGlyphs].filter((name) => this.state.glyphs[name]);
    if (dirty.length > 0) {
      await ufo.saveGlyphs(dirty.map((name) => this.state.glyphs[name]));
    }
    this.dirtyGlyphs.clear();
  }
}

/** Convenience: builds a group index for UI/inspector use. */
export function kerningGroupIndex(groups: GroupsMap) {
  return buildGroupIndex(groups);
}

export { PROOFING_STRINGS_LIB_KEY };
