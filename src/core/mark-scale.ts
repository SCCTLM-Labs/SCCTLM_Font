// Resizes and moves the accents on capital letters only. Lowercase letters and the loose mark glyphs,
// which both cases share, stay as they are.

import { VIETNAMESE_PRESETS } from '../data/unicode-presets';
import { COMPONENT_DELTAS_KEY, flattenGlyphContours, getComponentDeltas } from './diacritic-composer';
import type { FontComponent, FontContour, UfoGlyph } from './types';

type Glyphs = Record<string, UfoGlyph>;

interface Point {
  x: number;
  y: number;
}

const round = (value: number): number => Math.round(value * 100) / 100;

function box(contours: readonly FontContour[]) {
  const points = contours.flatMap((contour) => contour.points);
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

function scaleComponent(component: FontComponent, k: number, pivot: Point, move: Point): FontComponent {
  const [a, b, c, d, e, f] = component.transform ?? [
    component.xScale ?? 1,
    component.xyScale ?? 0,
    component.yxScale ?? 0,
    component.yScale ?? 1,
    0,
    0,
  ];
  const x = e! + (component.xOffset ?? 0);
  const y = f! + (component.yOffset ?? 0);
  const out: FontComponent = {
    base: component.base,
    xScale: round(a! * k),
    yScale: round(d! * k),
    xOffset: round(pivot.x + k * (x - pivot.x) + move.x),
    yOffset: round(pivot.y + k * (y - pivot.y) + move.y),
  };
  if (b) out.xyScale = round(b * k);
  if (c) out.yxScale = round(c * k);
  return out;
}

export interface MarkAdjust {
  /** Size relative to the current one; 1 keeps it. */
  scale: number;
  /** Move in font units; up and right are positive. */
  dx: number;
  dy: number;
  /** Whether the move also applies to the dot below. Its size always follows `scale`. */
  moveDot: boolean;
  /** Whether the tones on Ơ and Ư letters are adjusted too. The horn itself never is. */
  hornLetters?: boolean;
}

export interface MarkScaleResult {
  updated: UfoGlyph[];
  /** Capitals where no accent could be told apart from the letter. */
  skipped: string[];
}

/**
 * Scales and moves every accent above (and the dot below) capital Vietnamese letters.
 * When scaling, each accent keeps the point where it meets the letter.
 */
export function adjustUpperMarks(glyphs: Glyphs, adjust: MarkAdjust): MarkScaleResult {
  const { scale, dx, dy, moveDot } = adjust;
  const updated: UfoGlyph[] = [];
  const skipped: string[] = [];
  if (![scale, dx, dy].every(Number.isFinite) || scale <= 0 || (scale === 1 && dx === 0 && dy === 0)) {
    return { updated, skipped };
  }

  for (const { glyphName, recipe } of VIETNAMESE_PRESETS) {
    const glyph = glyphs[glyphName];
    if (!glyph || !recipe || recipe.base[0] !== recipe.base[0]!.toUpperCase()) continue;
    // Horn and bar are part of the letter itself.
    if (recipe.marks.every((mark) => mark === 'horncomb' || mark.includes('stroke'))) continue;
    const base = glyphs[recipe.base];
    if (!base) {
      skipped.push(glyphName);
      continue;
    }
    const letter = box(flattenGlyphContours(base, glyphs));
    const height = letter.maxY - letter.minY;
    const horn = recipe.marks.includes('horncomb');
    // Ơ and Ư are left alone unless asked: their horn is welded to the letter.
    if (horn && !adjust.hornLetters) continue;
    // A mark sticks out above the letter and starts high up, so one moved down onto the letter is
    // still found. A horn drawn as its own shape looks the same, but hangs off the right side.
    const above = (contours: readonly FontContour[]) => {
      const b = box(contours);
      if (b.maxY <= letter.maxY + 10 || b.minY <= letter.minY + height * 0.6) return false;
      const rightSide = (b.minX + b.maxX) / 2 > letter.maxX - (letter.maxX - letter.minX) * 0.25;
      return !(horn && rightSide && b.minY < letter.maxY - 10);
    };
    const below = (contours: readonly FontContour[]) => {
      if (!recipe.marks.includes('dotbelowcomb')) return false;
      const b = box(contours);
      return b.minY < letter.minY - 10 && b.maxY < letter.minY + height * 0.4;
    };
    const full = flattenGlyphContours(glyph, glyphs);
    // The mark nearest to the letter (the hat, under a tone) sets the point that stays put, so
    // "Â" and "Ấ" keep their circumflex in exactly the same place.
    const top = full.filter((c) => above([c])).sort((a, b) => box([a]).minY - box([b]).minY)[0];
    const dot = full.filter((c) => below([c]));
    if (!top && dot.length === 0) {
      skipped.push(glyphName);
      continue;
    }
    const topPivot = top ? { x: (box([top]).minX + box([top]).maxX) / 2, y: box([top]).minY } : null;
    const dotPivot = dot.length > 0 ? { x: (box(dot).minX + box(dot).maxX) / 2, y: box(dot).maxY } : null;
    const still = { x: 0, y: 0 };
    const shift = { x: dx, y: dy };
    const planFor = (contours: readonly FontContour[]): { pivot: Point; move: Point; top: boolean } | null => {
      if (above(contours) && topPivot) return { pivot: topPivot, move: shift, top: true };
      if (below(contours) && dotPivot) return { pivot: dotPivot, move: moveDot ? shift : still, top: false };
      return null;
    };

    let changed = false;
    const contours = glyph.contours.map((contour) => {
      const plan = planFor([contour]);
      if (!plan || (scale === 1 && plan.move === still)) return contour;
      changed = true;
      const { pivot, move } = plan;
      return {
        ...contour,
        points: contour.points.map((p) => ({
          ...p,
          x: round(pivot.x + scale * (p.x - pivot.x) + move.x),
          y: round(pivot.y + scale * (p.y - pivot.y) + move.y),
        })),
      };
    });
    // Remembered like a manual nudge, so composing the letters again keeps the move. Only the
    // first mark above is noted: a tone stacked on it follows.
    const deltas = getComponentDeltas(glyph);
    let noted = false;
    let topNoted = false;
    const components = glyph.components?.map((component) => {
      if (!component.base.includes('comb') || component.base === 'horncomb') return component;
      const drawn = flattenGlyphContours({ name: '', advanceWidth: 0, contours: [], components: [component] }, glyphs);
      const plan = drawn.length > 0 ? planFor(drawn) : null;
      if (!plan || (scale === 1 && plan.move === still)) return component;
      changed = true;
      if (plan.move !== still && (dx !== 0 || dy !== 0) && !(plan.top && topNoted)) {
        const old = deltas[component.base] ?? still;
        deltas[component.base] = { x: round(old.x + dx), y: round(old.y + dy) };
        noted = true;
        if (plan.top) topNoted = true;
      }
      return scaleComponent(component, scale, plan.pivot, plan.move);
    });
    if (changed) {
      updated.push({
        ...glyph,
        contours,
        ...(components ? { components } : {}),
        ...(noted ? { lib: { ...glyph.lib, [COMPONENT_DELTAS_KEY]: deltas } } : {}),
      });
    }
  }
  return { updated, skipped };
}
