// Automatic sidebearings for letters. One number (the gap beside a straight stem) drives
// all of them: round and diagonal sides get a fraction of it. Accented letters are spaced
// by the letter body, so á gets the same gaps as a.

import { getPresetByGlyphName } from '../data/unicode-presets';
import { flattenGlyphContours } from './diacritic-composer';
import type { FontContour, UfoGlyph } from './types';

type Glyphs = Record<string, UfoGlyph>;

const FACTOR = { straight: 1, round: 0.65, diagonal: 0.25, other: 0.6 };
type Side = keyof typeof FACTOR;

const LEFT: [Side, string][] = [
  ['straight', 'BDEFHIKLMNPRUbhiklmnpru'],
  ['round', 'CGOQcdeoq'],
  ['diagonal', 'AVWXYvwxy'],
];
const RIGHT: [Side, string][] = [
  ['straight', 'HIMNUadhilmnqu'],
  ['round', 'DObceop'],
  ['diagonal', 'AKLTVWXYFPkrvwxy'],
];

const sideOf = (table: [Side, string][], letter: string): Side =>
  table.find(([, letters]) => letters.includes(letter))?.[0] ?? 'other';

/** The plain letter a glyph is built on, or null for anything that is not a letter. */
function letterOf(name: string): string | null {
  if (/^[A-Za-z]$/.test(name)) return name;
  const base = getPresetByGlyphName(name)?.recipe?.base;
  if (base && /^[A-Za-z]$/.test(base)) return base;
  return /^[ou]horn$/i.test(name) ? name[0] : null;
}

function extent(contours: readonly FontContour[]) {
  const xs = contours.flatMap((c) => c.points.map((p) => p.x));
  const ys = contours.flatMap((c) => c.points.map((p) => p.y));
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

/** The outline without the marks above and below the letter. */
function bodyOf(glyph: UfoGlyph, glyphs: Glyphs): FontContour[] {
  const contours = flattenGlyphContours(glyph, glyphs);
  if (/^[A-Za-z]$/.test(glyph.name)) return contours;
  const letter = letterOf(glyph.name);
  const reference = glyphs[letter && letter === letter.toUpperCase() ? 'A' : 'a'];
  if (!reference) return contours;
  const line = extent(flattenGlyphContours(reference, glyphs));
  return contours.filter((contour) => {
    const b = extent([contour]);
    return b.minY < line.maxY - 10 && b.maxY > line.minY + 10;
  });
}

/** The straight-side gap the font already uses, taken from "n" (or "H"). */
export function suggestStemGap(glyphs: Glyphs): number {
  const sample = glyphs.n ?? glyphs.H;
  if (!sample) return 60;
  const b = extent(flattenGlyphContours(sample, glyphs));
  const gap = Math.round((b.minX + (sample.advanceWidth - b.maxX)) / 2);
  return Number.isFinite(gap) && gap > 0 ? gap : 60;
}

/** Returns only the glyphs whose position or width changes. */
export function autoSpace(glyphs: Glyphs, stemGap: number): UfoGlyph[] {
  const depth = (name: string, seen = 0): number => {
    const parts = glyphs[name]?.components ?? [];
    return parts.length === 0 || seen > 8 ? 0 : 1 + Math.max(...parts.map((c) => depth(c.base, seen + 1)));
  };
  const shifts: Record<string, number> = {};
  const out: UfoGlyph[] = [];
  // Letters that other glyphs are built from go first, so their shift is known.
  for (const name of Object.keys(glyphs).sort((a, b) => depth(a) - depth(b))) {
    const glyph = glyphs[name];
    const letter = letterOf(name);
    if (!letter) continue;
    const body = bodyOf(glyph, glyphs);
    if (body.length === 0) continue;
    const b = extent(body);
    const shift = Math.round(stemGap * FACTOR[sideOf(LEFT, letter)] - b.minX);
    const advanceWidth = Math.round(b.maxX + shift + stemGap * FACTOR[sideOf(RIGHT, letter)]);
    shifts[name] = shift;
    const components = glyph.components?.map((c) => ({ ...c, xOffset: (c.xOffset ?? 0) + shift - (shifts[c.base] ?? 0) }));
    const moved = components?.some((c, i) => c.xOffset !== (glyph.components?.[i].xOffset ?? 0));
    if (shift === 0 && advanceWidth === glyph.advanceWidth && !moved) continue;
    out.push({
      ...glyph,
      advanceWidth,
      contours: glyph.contours.map((c) => ({ ...c, points: c.points.map((p) => ({ ...p, x: p.x + shift })) })),
      ...(components ? { components } : {}),
      ...(glyph.anchors ? { anchors: glyph.anchors.map((a) => ({ ...a, x: a.x + shift })) } : {}),
    });
  }
  return out;
}
