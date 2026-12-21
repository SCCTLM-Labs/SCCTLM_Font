// Kern groups for accented letters, group-aware editing and starting values for loose pairs.

import { getPresetByGlyphName } from '../data/unicode-presets';
import { flattenGlyphContours } from './diacritic-composer';
import { lookupKerning, type GroupsMap, type KerningMap } from './glyph-layout';
import type { FontContour, UfoGlyph } from './types';

type Glyphs = Record<string, UfoGlyph>;
type Side = 1 | 2;

const prefix = (side: Side) => `public.kern${side}.`;

function groupOf(groups: GroupsMap, side: Side, name: string): string | null {
  return (
    Object.keys(groups)
      .sort()
      .find((group) => group.startsWith(prefix(side)) && groups[group].includes(name)) ?? null
  );
}

/** The letter a glyph kerns like on one side. A horn changes the right side only (side 1). */
function familyOf(name: string, side: Side): string | null {
  const recipe = getPresetByGlyphName(name)?.recipe;
  if (!recipe) return /^([A-Za-z]|[ou]horn)$/i.test(name) ? (side === 2 ? name.replace(/horn$/i, '') : name) : null;
  if (recipe.marks.includes('strokecomb')) return null;
  const base = recipe.base === 'dotlessi' ? 'i' : recipe.base.replace(/horn$/i, '');
  const horned = recipe.marks.includes('horncomb') || /horn$/i.test(recipe.base);
  return side === 1 && horned ? `${base}horn` : base;
}

/**
 * Groups every accented letter with its plain letter and moves the plain pair to the
 * group, so "A V" also applies to "Á V". Existing groups are extended, never emptied.
 */
export function autoKernGroups(
  glyphNames: readonly string[],
  groups: GroupsMap,
  kernings: readonly KerningMap[],
): { groups: GroupsMap; kernings: KerningMap[]; added: number } {
  const next: GroupsMap = Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, [...v]]));
  // Plain letter -> the group that now stands for it, per side.
  const leads: Record<Side, Map<string, string>> = { 1: new Map(), 2: new Map() };
  let added = 0;
  for (const side of [1, 2] as const) {
    const families = new Map<string, string[]>();
    for (const name of glyphNames) {
      const family = familyOf(name, side);
      if (family) families.set(family, [...(families.get(family) ?? []), name]);
    }
    for (const [family, members] of families) {
      if (members.length < 2 || !members.includes(family)) continue;
      const group = groupOf(next, side, family) ?? `${prefix(side)}${family}`;
      const fresh = members.filter((name) => !groupOf(next, side, name));
      if (fresh.length === 0) continue;
      next[group] = [...(next[group] ?? []), ...fresh];
      leads[side].set(family, group);
      added += fresh.length;
    }
  }
  const moved = kernings.map((kerning) => {
    const out: KerningMap = {};
    const entries = Object.entries(kerning).flatMap(([l, rights]) =>
      Object.entries(rights).map(([r, value]) => ({ l, r, value, nl: leads[1].get(l) ?? l, nr: leads[2].get(r) ?? r })),
    );
    // Entries that stay put first, so a moved pair never overwrites one the user set on a group.
    entries.sort((a, b) => Number(a.nl !== a.l || a.nr !== a.r) - Number(b.nl !== b.l || b.nr !== b.r));
    for (const e of entries) {
      if (out[e.nl]?.[e.nr] === undefined) (out[e.nl] ??= {})[e.nr] = e.value;
      else (out[e.l] ??= {})[e.r] = e.value;
    }
    return out;
  });
  return { groups: next, kernings: moved, added };
}

/** Where dragging a pair should write: the entry in force, else the group pair. */
export function kernTarget(left: string, right: string, kerning: KerningMap, groups: GroupsMap): [string, string] {
  const match = lookupKerning(left, right, kerning, groups);
  if (match.source !== 'none' && match.leftKey && match.rightKey) return [match.leftKey, match.rightKey];
  return [groupOf(groups, 1, left) ?? left, groupOf(groups, 2, right) ?? right];
}

const PAIRS = (
  'AV AW AT AY VA WA TA YA LT LV LW LY FA PA ' +
  'To Ta Te Tu Tr Ty Yo Ya Ye Vo Va Ve Wo Wa We Fo Fa Av Aw Ay ' +
  'rv ry T. T, V. V, W. W, Y. Y, F. F, P. P, r. r, v. v, y. y,'
).split(' ');

const PUNCTUATION: Record<string, string> = { '.': 'period', ',': 'comma' };
const BANDS = 48;

/** Outline as line segments. */
function segments(contours: readonly FontContour[]): [number, number, number, number][] {
  const out: [number, number, number, number][] = [];
  for (const { points } of contours) {
    const start = points.findIndex((p) => p.type);
    if (start < 0) continue;
    const ring = [...points.slice(start), ...points.slice(0, start + 1)];
    let from = ring[0];
    let controls: { x: number; y: number }[] = [];
    for (const point of ring.slice(1)) {
      if (!point.type) {
        controls.push(point);
        continue;
      }
      const steps = controls.length ? 12 : 1;
      let previous: { x: number; y: number } = from;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        let hull: { x: number; y: number }[] = [from, ...controls, point];
        while (hull.length > 1) {
          hull = hull.slice(1).map((b, k) => ({ x: hull[k].x + (b.x - hull[k].x) * t, y: hull[k].y + (b.y - hull[k].y) * t }));
        }
        out.push([previous.x, previous.y, hull[0].x, hull[0].y]);
        previous = hull[0];
      }
      from = point;
      controls = [];
    }
  }
  return out;
}

/** White space between two glyphs at each height that has ink on both sides (else Infinity). */
function gaps(left: UfoGlyph, right: UfoGlyph, glyphs: Glyphs, bottom: number, top: number): number[] {
  const a = segments(flattenGlyphContours(left, glyphs));
  const b = segments(flattenGlyphContours(right, glyphs));
  const crossings = (list: typeof a, y: number) =>
    list
      .filter(([, y1, , y2]) => y1 !== y2 && y >= Math.min(y1, y2) && y < Math.max(y1, y2))
      .map(([x1, y1, x2, y2]) => x1 + ((y - y1) / (y2 - y1)) * (x2 - x1));
  return Array.from({ length: BANDS }, (_, i) => {
    const y = bottom + ((i + 0.5) / BANDS) * (top - bottom);
    const xa = crossings(a, y);
    const xb = crossings(b, y);
    return xa.length && xb.length ? left.advanceWidth - Math.max(...xa) + Math.min(...xb) : Infinity;
  });
}

export interface KernSuggestion {
  left: string;
  right: string;
  value: number;
}

/**
 * Negative values for pairs that have no kerning yet and look looser than "HH" / "nn".
 * A starting point only: judge the result by eye.
 */
export function suggestKerning(glyphs: Glyphs, kerning: KerningMap, groups: GroupsMap): KernSuggestion[] {
  const height = (name: string) => {
    const glyph = glyphs[name];
    if (!glyph) return 0;
    return Math.max(0, ...segments(flattenGlyphContours(glyph, glyphs)).map((s) => s[3]));
  };
  const cap = height('H');
  const x = height('x') || height('n');
  if (!cap || !x) return [];
  const average = (list: number[], limit: number) => list.reduce((sum, g) => sum + Math.min(g, limit), 0) / list.length;
  const reference = (name: string, top: number) => {
    const glyph = glyphs[name];
    if (!glyph) return null;
    const found = gaps(glyph, glyph, glyphs, 0, top).filter(Number.isFinite);
    return found.length ? found.reduce((sum, g) => sum + g, 0) / found.length : null;
  };
  const upperGap = reference('H', cap) ?? reference('n', x);
  const lowerGap = reference('n', x) ?? upperGap;
  if (upperGap === null || lowerGap === null) return [];

  const out: KernSuggestion[] = [];
  for (const pair of PAIRS) {
    const [l, r] = [...pair].map((char) => PUNCTUATION[char] ?? char);
    const left = glyphs[l];
    const right = glyphs[r];
    if (!left || !right || lookupKerning(l, r, kerning, groups).source !== 'none') continue;
    const upper = (name: string) => /^[A-Z]$/.test(name);
    const target = upper(l) && upper(r) ? upperGap : upper(l) ? (upperGap + lowerGap) / 2 : lowerGap;
    const top = upper(l) || upper(r) ? cap : x;
    const all = gaps(left, right, glyphs, -0.25 * cap, 1.3 * cap);
    const zone = gaps(left, right, glyphs, 0, top);
    // Open space deeper than this does not make a pair look any looser.
    const depth = target + 0.4 * x;
    // Half of the excess: a diagonal or overhang should still look a little open.
    let value = Math.round((target - average(zone, depth)) / 2);
    // Keep at least half the normal gap everywhere, and never pull more than a quarter of a letter.
    value = Math.max(value, Math.round(target / 2 - Math.min(...all)), -Math.round(Math.min(left.advanceWidth, right.advanceWidth) / 4));
    if (value <= -10) {
      out.push({ left: groupOf(groups, 1, l) ?? l, right: groupOf(groups, 2, r) ?? r, value });
    }
  }
  return out;
}
