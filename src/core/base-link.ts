// Links hand-drawn accented glyphs to their base letter: the copy of the base inside
// "á" becomes a component of "a", the accent stays as the glyph's own contours.
// Editing "a" then updates every linked glyph.

import { VIETNAMESE_PRESETS } from '../data/unicode-presets';
import { flattenGlyphContours } from './diacritic-composer';
import type { FontContour, UfoGlyph } from './types';

type Glyphs = Record<string, UfoGlyph>;

/** Font units; the same letter pasted twice in Illustrator can differ by a little rounding. */
const TOLERANCE = 5;

function bounds(contour: FontContour) {
  const xs = contour.points.map((p) => p.x);
  const ys = contour.points.map((p) => p.y);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

/**
 * Every point of `a` shifted by (dx, dy) lies on `b`'s point polygon. That tolerates a doubled
 * closing point or an extra point left on a straight edge, which do not change the shape.
 */
function covers(a: FontContour, b: FontContour, dx: number, dy: number): boolean {
  return a.points.every((p) =>
    b.points.some((from, i) => {
      const to = b.points[(i + 1) % b.points.length];
      const ex = to.x - from.x;
      const ey = to.y - from.y;
      const t = Math.max(0, Math.min(1, ((p.x + dx - from.x) * ex + (p.y + dy - from.y) * ey) / (ex * ex + ey * ey || 1)));
      return Math.hypot(p.x + dx - from.x - t * ex, p.y + dy - from.y - t * ey) <= TOLERANCE;
    }),
  );
}

/** Finds `base` inside `outline` at one common offset; returns the offset and the other contours. */
export function findBaseInOutline(
  outline: readonly FontContour[],
  base: readonly FontContour[],
): { dx: number; dy: number; rest: FontContour[] } | null {
  if (base.length === 0 || outline.length <= base.length) return null;
  // Align on the biggest contour (the letter's outer shape), not on a counter.
  const area = (contour: FontContour) => {
    const b = bounds(contour);
    return (b.maxX - b.minX) * (b.maxY - b.minY);
  };
  const main = base.reduce((best, contour) => (area(contour) > area(best) ? contour : best));
  const anchor = bounds(main);
  for (const candidate of [...outline].sort((x, y) => area(y) - area(x))) {
    const target = bounds(candidate);
    const dx = Math.round(target.minX - anchor.minX);
    const dy = Math.round(target.minY - anchor.minY);
    const used = new Set<FontContour>();
    const all = base.every((part) => {
      const found = outline.find(
        (other) => !used.has(other) && covers(part, other, dx, dy) && covers(other, part, -dx, -dy),
      );
      if (found) used.add(found);
      return Boolean(found);
    });
    if (all) return { dx, dy, rest: outline.filter((contour) => !used.has(contour)) };
  }
  return null;
}

/** Plain letter first ("a"), then less accented forms ("ohorn" for letters whose horn is welded on). */
function baseCandidates(glyphName: string): string[] {
  const preset = VIETNAMESE_PRESETS.find((entry) => entry.glyphName === glyphName);
  const recipe = preset?.recipe;
  if (!recipe) return [];
  const partial = VIETNAMESE_PRESETS.filter(
    (other) =>
      other.glyphName !== glyphName &&
      other.recipe?.base === recipe.base &&
      other.recipe.marks.length < recipe.marks.length &&
      other.recipe.marks.every((mark) => recipe.marks.includes(mark)),
  )
    .sort((a, b) => (a.recipe?.marks.length ?? 0) - (b.recipe?.marks.length ?? 0))
    .map((entry) => entry.glyphName);
  const plain = recipe.base === 'i' ? ['dotlessi', 'i'] : [recipe.base];
  return [...plain, ...partial];
}

export interface LinkResult {
  /** Changed glyphs, one map per master, in the order given. */
  changed: Glyphs[];
  linked: string[];
  /** Accented glyphs that still carry their own copy of the letter. */
  skipped: string[];
}

/**
 * Links a glyph only when the same base is found in every master that has it,
 * so the masters keep the same structure and stay interpolatable.
 */
export function linkToBases(masters: readonly Glyphs[], only?: ReadonlySet<string>): LinkResult {
  const changed: Glyphs[] = masters.map(() => ({}));
  const linked: string[] = [];
  const skipped: string[] = [];
  for (const { glyphName } of VIETNAMESE_PRESETS) {
    if (only && !only.has(glyphName)) continue;
    const holders = masters.map((glyphs) => glyphs[glyphName]);
    if (!holders.some((glyph) => glyph)) continue;
    if (holders.every((glyph) => !glyph || glyph.components?.length)) continue;
    const match = baseCandidates(glyphName)
      .map((baseName) => {
        const parts = masters.map((glyphs, index) => {
          const glyph = holders[index];
          if (!glyph) return undefined;
          const base = glyphs[baseName];
          if (!base || glyph.components?.length) return null;
          return findBaseInOutline(glyph.contours, flattenGlyphContours(base, glyphs));
        });
        return parts.some((part) => part === null) ? null : { baseName, parts };
      })
      .find((result) => result !== null);
    if (!match) {
      skipped.push(glyphName);
      continue;
    }
    match.parts.forEach((part, index) => {
      const glyph = holders[index];
      if (!glyph || !part) return;
      changed[index][glyphName] = {
        ...glyph,
        contours: part.rest,
        components: [{ base: match.baseName, xOffset: part.dx, yOffset: part.dy }],
      };
    });
    linked.push(glyphName);
  }
  return { changed, linked, skipped };
}

/** A linked glyph keeps following its base's width when the two widths were equal. */
export function followBaseWidths(before: Glyphs, updates: readonly UfoGlyph[]): UfoGlyph[] {
  const out: Glyphs = {};
  for (const update of updates) out[update.name] = update;
  const queue = [...updates];
  for (let next = queue.shift(); next; next = queue.shift()) {
    const old = before[next.name];
    if (!old || old.advanceWidth === next.advanceWidth) continue;
    for (const glyph of Object.values(before)) {
      const current = out[glyph.name] ?? glyph;
      if (current.components?.[0]?.base !== next.name || current.advanceWidth !== old.advanceWidth) continue;
      const moved = { ...current, advanceWidth: next.advanceWidth };
      out[moved.name] = moved;
      queue.push(moved);
    }
  }
  return Object.values(out);
}

/** True for a glyph made of a linked base plus hand-drawn accent contours. */
export function isLinkedGlyph(glyph: UfoGlyph | undefined): boolean {
  return Boolean(glyph?.components?.length && glyph.contours.length);
}

/**
 * Takes only the accent from a linked glyph's artboard: for each accent contour, the closest
 * one drawn there. The letter on that artboard may be an older copy, so it is ignored.
 */
export function accentsFromArtboard(accents: readonly FontContour[], drawn: readonly FontContour[]): FontContour[] {
  const free = [...drawn];
  return accents.map((accent) => {
    const a = bounds(accent);
    let best = -1;
    let bestScore = Infinity;
    free.forEach((contour, index) => {
      const b = bounds(contour);
      const score =
        Math.abs(a.minX + a.maxX - b.minX - b.maxX) / 2 +
        Math.abs(a.minY + a.maxY - b.minY - b.maxY) / 2 +
        Math.abs(a.maxX - a.minX - (b.maxX - b.minX)) +
        Math.abs(a.maxY - a.minY - (b.maxY - b.minY));
      if (score < bestScore) {
        best = index;
        bestScore = score;
      }
    });
    return best < 0 ? accent : free.splice(best, 1)[0];
  });
}

/** Letters that accented glyphs are built on: a plain letter, dotless i, or ơ / ư. */
export function isBaseLetter(glyphName: string): boolean {
  return /^([A-Za-z]|dotlessi|[OoUu]horn)$/.test(glyphName);
}

/**
 * Run before an edited base letter is stored: accented glyphs that still hold their own copy of
 * the OLD letter are linked to it, so they follow the new shape. `masters` must still have the
 * old letters.
 */
export function linkDependents(masters: readonly Glyphs[], bases: ReadonlySet<string>): LinkResult {
  const targets = VIETNAMESE_PRESETS.filter((entry) => baseCandidates(entry.glyphName).some((name) => bases.has(name)));
  return linkToBases(masters, new Set(targets.map((entry) => entry.glyphName)));
}

/** Every glyph that shows one of `names` through a component, directly or through another one. */
export function dependentsOf(glyphs: Glyphs, names: ReadonlySet<string>): string[] {
  const uses = (glyph: UfoGlyph, depth: number): boolean =>
    depth < 8 &&
    (glyph.components ?? []).some((c) => names.has(c.base) || Boolean(glyphs[c.base] && uses(glyphs[c.base]!, depth + 1)));
  return Object.values(glyphs)
    .filter((glyph) => !names.has(glyph.name) && uses(glyph, 0))
    .map((glyph) => glyph.name);
}