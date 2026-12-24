// Says in plain words whether one glyph can interpolate between the masters, and where it cannot.

import {
  analyzeContours,
  checkCompatibility,
  matchContourOrder,
  type ContourInfo,
  type MasterFontData,
} from './compatibility-checker';
import { balancePoints } from './redundant-points';
import type { FontContour } from './types';

export interface GlyphMatch {
  matched: boolean;
  /** Empty when matched. */
  details: string[];
}

/**
 * Puts freshly read contours back in the order the glyph already had. Illustrator lists paths by
 * stacking order, which would otherwise undo the order the masters share. Contours are paired by
 * place and size; when their number changed there is nothing to pair with and the new order stays.
 */
export function keepContourOrder(previous: readonly FontContour[], next: FontContour[]): FontContour[] {
  if (previous.length !== next.length || next.length < 2) return next;
  const mapping = matchContourOrder(analyzeContours(previous), analyzeContours(next));
  return mapping ? mapping.map((index) => next[index]!) : next;
}

/** "phía trên bên trái" for a contour's place inside its glyph. */
function placeOf(info: ContourInfo, all: readonly ContourInfo[]): string {
  if (all.length < 2) return '';
  const minX = Math.min(...all.map((c) => c.bbox.minX));
  const maxX = Math.max(...all.map((c) => c.bbox.maxX));
  const minY = Math.min(...all.map((c) => c.bbox.minY));
  const maxY = Math.max(...all.map((c) => c.bbox.maxY));
  const third = (value: number, lo: number, hi: number) =>
    hi - lo < 1 ? 1 : Math.min(2, Math.max(0, Math.floor(((value - lo) / (hi - lo)) * 3)));
  const vertical = ['phía dưới', '', 'phía trên'][third(info.center[1], minY, maxY)]!;
  const side = ['bên trái', '', 'bên phải'][third(info.center[0], minX, maxX)]!;
  const words = [vertical, side].filter(Boolean).join(' ') || 'ở giữa';
  return ` (${info.depth % 2 === 1 ? 'lỗ trong, ' : ''}${words})`;
}

/** Number of on-curve points and how many of the segments are curves. */
function shapeOf(info: ContourInfo): { points: number; curves: number } {
  const anchors = info.parsed?.anchors ?? [];
  return { points: anchors.length, curves: anchors.filter((a) => a.incoming.length > 0).length };
}

export function matchGlyph(glyphName: string, masters: readonly MasterFontData[]): GlyphMatch {
  const only = masters.map((master) => {
    const map = master.glyphs instanceof Map ? master.glyphs : new Map(Object.entries(master.glyphs));
    const glyph = map.get(glyphName);
    return { name: master.name, glyphs: glyph ? { [glyphName]: glyph } : {} };
  });
  const result = checkCompatibility(only).glyphs[glyphName];
  if (!result || result.compatible) return { matched: true, details: [] };

  const kinds = new Set(result.issues.map((issue) => issue.kind));
  const details: string[] = [];
  const lacking = only.filter((master) => !master.glyphs[glyphName]).map((master) => master.name);
  if (lacking.length > 0) return { matched: false, details: [`Chưa có ở master ${lacking.join(', ')}.`] };

  const each = only.map((master) => ({ name: master.name, glyph: master.glyphs[glyphName]! }));
  if (kinds.has('mixedComponentOutline')) {
    details.push('Master này ghép từ chữ khác, master kia là nét vẽ trực tiếp: bấm "Tách" ở tab Master.');
  }
  if (kinds.has('componentParity')) details.push('Các master ghép từ những phần khác nhau.');
  if (kinds.has('anchorParity')) details.push('Tên điểm neo (anchor) giữa các master khác nhau.');
  if (kinds.has('contourCount')) {
    details.push(`Số nét khác nhau: ${each.map((m) => `${m.name} ${m.glyph.contours.length}`).join(', ')}.`);
  }

  if (kinds.has('pointCount') || kinds.has('segmentType') || kinds.has('startPoint')) {
    const first = each[0]!;
    const base = analyzeContours(first.glyph.contours);
    for (const other of each.slice(1)) {
      const infos = analyzeContours(other.glyph.contours);
      const mapping = matchContourOrder(base, infos);
      if (!mapping) continue;
      base.forEach((info, index) => {
        const target = infos[mapping[index]!];
        if (!target) return;
        const a = shapeOf(info);
        const b = shapeOf(target);
        const where = `Nét ${index + 1}${placeOf(info, base)}`;
        const [x, y] = balancePoints(first.glyph.contours[index]!, other.glyph.contours[mapping[index]!]!);
        if (a.points !== b.points && x.points.length === y.points.length) {
          const [name, extra] = a.points > b.points ? [first.name, a.points - b.points] : [other.name, b.points - a.points];
          details.push(`${where}: ${name} có ${extra} điểm thừa nằm giữa cạnh thẳng, bấm Auto-Fix.`);
        } else if (a.points !== b.points) {
          details.push(`${where}: ${first.name} ${a.points} điểm, ${other.name} ${b.points} điểm.`);
        } else if (a.curves !== b.curves) {
          details.push(`${where}: ${first.name} ${a.curves} đoạn cong, ${other.name} ${b.curves} đoạn cong.`);
        }
      });
    }
  }
  if (kinds.has('startPoint')) details.push('Điểm bắt đầu của nét lệch nhau: bấm Auto-Fix.');
  if (kinds.has('contourOrder')) details.push('Thứ tự nét khác nhau: bấm Auto-Fix.');
  if (kinds.has('winding')) details.push('Chiều nét bị ngược: bấm Auto-Fix.');
  if (details.length === 0) details.push('Thứ tự đoạn thẳng và đoạn cong không giống nhau.');
  return { matched: false, details: [...new Set(details)] };
}

/** One sentence for the status bar after glyphs were read. */
export function matchSummary(names: readonly string[], masters: readonly MasterFontData[]): string {
  if (masters.length < 2 || names.length === 0) return '';
  const bad = names
    .map((name) => ({ name, match: matchGlyph(name, masters) }))
    .filter((entry) => !entry.match.matched);
  if (bad.length === 0) {
    const listed = names.length > 4 ? `${names.length} chữ vừa sửa` : names.join(', ');
    return ` Variable: ${listed} đã khớp ✓.`;
  }
  const shown = bad.slice(0, 3).map((entry) => `${entry.name}: ${entry.match.details[0]}`);
  const rest = bad.length > 3 ? ` Và ${bad.length - 3} chữ khác.` : '';
  return ` Variable CHƯA khớp ✗ ${shown.join(' ')}${rest}`;
}
