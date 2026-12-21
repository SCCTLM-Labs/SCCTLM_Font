// Copies one accent (e.g. the circumflex drawn on "â") to every other letter that uses it.

import { VIETNAMESE_PRESETS } from '../data/unicode-presets';
import { sameOutline } from './artboard-layout';
import { flattenGlyphContours } from './diacritic-composer';
import type { FontContour, UfoGlyph } from './types';

type Glyphs = Record<string, UfoGlyph>;

/** Marks that sit on the letter itself; the other top mark (the tone) is stacked above them. */
const HAT_MARKS = ['circumflexcomb', 'brevecomb'];
const BELOW_MARK = 'dotbelowcomb';

function box(contours: readonly FontContour[]) {
  const points = contours.flatMap((contour) => contour.points);
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

/** The single mark a glyph carries, if it can be used as the source of a sync. */
export function syncableMark(glyphName: string): string | null {
  const marks = VIETNAMESE_PRESETS.find((entry) => entry.glyphName === glyphName)?.recipe?.marks;
  return marks?.length === 1 && marks[0] !== 'horncomb' ? marks[0] : null;
}

export interface MarkSyncResult {
  updated: UfoGlyph[];
  /** Letters that use the mark but where it could not be told apart from the letter. */
  skipped: string[];
  error?: string;
}

export function syncMark(glyphs: Glyphs, sourceName: string): MarkSyncResult {
  const fail = (error: string): MarkSyncResult => ({ updated: [], skipped: [], error });
  const mark = syncableMark(sourceName);
  const source = glyphs[sourceName];
  if (!mark || !source) return fail('Chọn chữ chỉ có một dấu (ví dụ â, ă, á) làm mẫu.');
  const upper = sourceName[0] === sourceName[0].toUpperCase();
  const reference = glyphs[upper ? 'A' : 'a'];
  if (!reference) return fail(`Thiếu chữ "${upper ? 'A' : 'a'}" để xác định phần thân chữ.`);
  const letter = box(flattenGlyphContours(reference, glyphs));
  const below = mark === BELOW_MARK;
  const isMark = (contour: FontContour): boolean => {
    const b = box([contour]);
    return below ? b.maxY <= letter.minY + 10 : b.minY >= letter.maxY - 10;
  };
  const drawn = flattenGlyphContours(source, glyphs).filter(isMark);
  if (drawn.length === 0) return fail(`Không tách được dấu khỏi thân chữ "${sourceName}".`);
  const from = box(drawn);

  const updated: UfoGlyph[] = [];
  const skipped: string[] = [];
  for (const { glyphName, recipe } of VIETNAMESE_PRESETS) {
    const target = glyphs[glyphName];
    if (!recipe?.marks.includes(mark) || glyphName === sourceName || !target) continue;
    if ((glyphName[0] === glyphName[0].toUpperCase()) !== upper) continue;
    // Does the letter also carry another mark on the same side?
    const stacked = !below && recipe.marks.some((other) => other !== mark && other !== 'horncomb' && other !== BELOW_MARK);
    const centerY = (contour: FontContour) => box([contour]).minY + box([contour]).maxY;
    const candidates = target.contours.filter(isMark).sort((a, b) => centerY(a) - centerY(b));
    if (candidates.length < drawn.length + (stacked ? 1 : 0)) {
      skipped.push(glyphName);
      continue;
    }
    const old = !stacked
      ? candidates
      : HAT_MARKS.includes(mark)
        ? candidates.slice(0, drawn.length)
        : candidates.slice(-drawn.length);
    const to = box(old);
    const dx = Math.round((to.minX + to.maxX - from.minX - from.maxX) / 2);
    const dy = Math.round(below ? to.maxY - from.maxY : to.minY - from.minY);
    const moved = drawn.map((contour) => ({
      ...contour,
      points: contour.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })),
    }));
    if (sameOutline(old, moved)) continue;
    const at = target.contours.findIndex((contour) => old.includes(contour));
    const contours = target.contours.filter((contour) => !old.includes(contour));
    contours.splice(at, 0, ...moved);
    updated.push({ ...target, contours });
  }
  return { updated, skipped };
}
