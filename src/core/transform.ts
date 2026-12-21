// Reshapes outlines for a new style: vertical strokes (stem), horizontal strokes (stroke), serifs and
// slant. Point counts and order never change, so the result stays compatible with its source.
// Works from the outlines alone, with no knowledge of any particular font.

import type { FontContour, FontPoint, UfoGlyph } from './types';

export interface Zones {
  unitsPerEm: number;
  xHeight: number;
  capHeight: number;
  ascender: number;
  descender: number;
}

export interface Measures {
  stem: number;
  stroke: number;
  serif: { length: number; thickness: number } | null;
}

export interface Transform {
  /** Units added to the width of vertical strokes. */
  stemDelta: number;
  /** Thickness of horizontal strokes before and after. Equal values leave them alone. */
  strokeFrom: number;
  strokeTo: number;
  /** Units added to how far serifs stick out, and to their height. */
  serifLength: number;
  serifThickness: number;
  /** Keep serifs at their own size (plus the changes above) instead of following the strokes. */
  serifs: boolean;
  /** Italic angle in degrees, leaning right. */
  slant: number;
  /** Current stem width. When given, hairlines follow the stroke change instead of the stem change. */
  stemFrom?: number;
}

export const NO_CHANGE: Transform = {
  stemDelta: 0,
  strokeFrom: 0,
  strokeTo: 0,
  serifLength: 0,
  serifThickness: 0,
  serifs: false,
  slant: 0,
};

interface Serif {
  contour: number;
  /** End of the stem side, where the serif leaves the stem. */
  shoulder: number;
  tips: number[];
  /** +1 when the serif sticks out to the right, -1 to the left. */
  out: number;
  /** Sideways run of the stem side per unit of height; 0 for an upright stem. */
  lean: number;
  zone: number;
  length: number;
  thickness: number;
}

/** The hooked end of a horizontal stroke (E, L, T, Z). */
interface Beak {
  contour: number;
  /** Where the flat inner edge of the stroke stops. */
  shoulder: number;
  /** The hook, standing proud of the stroke. */
  tips: number[];
  /** The corner on the outer edge of the stroke. */
  corner: number;
  /** +1 when the hook points up, -1 down. */
  out: number;
  length: number;
  depth: number;
}

const zoneList = (z: Zones) => [z.descender, 0, z.xHeight, z.capHeight, z.ascender];

/** Signed area of the control polygon: positive when counter-clockwise. */
function area(points: readonly FontPoint[]): number {
  let sum = 0;
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length]!;
    sum += p.x * q.y - q.x * p.y;
  });
  return sum / 2;
}

function contains(polygon: readonly FontPoint[], at: FontPoint): boolean {
  let inside = false;
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length]!;
    if (a.y > at.y !== b.y > at.y && at.x < a.x + ((at.y - a.y) / (b.y - a.y)) * (b.x - a.x)) inside = !inside;
  });
  return inside;
}

/** +1 when the right-hand side of travel is outside the ink, whatever the stored winding is. */
function outwardSigns(contours: readonly FontContour[]): number[] {
  return contours.map((contour, i) => {
    const probe = contour.points[0];
    if (!probe) return 1;
    const depth = contours.filter((other, j) => j !== i && contains(other.points, probe)).length;
    return area(contour.points) > 0 === (depth % 2 === 0) ? 1 : -1;
  });
}

const same = (a: FontPoint, b: FontPoint) => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5;

/** The nearest point in one direction that is not on top of this one. */
function neighbour(points: readonly FontPoint[], from: number, step: 1 | -1): FontPoint | null {
  for (let k = 1; k < points.length; k++) {
    const other = points[(((from + step * k) % points.length) + points.length) % points.length]!;
    if (!same(other, points[from]!)) return other;
  }
  return null;
}

/** Serifs: short feet that flare out from the end of a long side, onto a line letters rest on or reach. */
export function findSerifs(contours: readonly FontContour[], zones: Zones): Serif[] {  const signs = outwardSigns(contours);
  const found: Serif[] = [];
  // The drawing's own top and bottom count too: fonts often differ from their stated x-height.
  const ys = contours.flatMap((contour) => contour.points.map((p) => p.y));
  const levels = [...zoneList(zones), Math.min(...ys), Math.max(...ys)];
  const reach = zones.unitsPerEm * 0.15;
  const band = zones.xHeight * 0.28;
  contours.forEach((contour, c) => {
    const points = contour.points;
    const n = points.length;
    const wrap = (i: number) => ((i % n) + n) % n;
    const at = (i: number) => points[wrap(i)]!;
    for (let i = 0; i < n; i++) {
      const a = at(i);
      const b = at(i + 1);
      if (b.type !== 'line') continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      // Upright stems may be short; slanted ones (A, V) must be longer, or corner cuts would count.
      // Stems may lean (A, V).
      if (Math.abs(dx) > Math.abs(dy) * 0.9 || Math.abs(dy) < zones.xHeight * 0.2) continue;
      const out = Math.sign(signs[c]! * dy);
      const lean = dx / dy;
      // Walk away from the stem at both ends of this side.
      for (const [end, step] of [
        [i, -1],
        [i + 1, 1],
      ] as const) {
        const shoulder = at(end);
        const near = levels
          .filter((level) => Math.abs(shoulder.y - level) <= band && Math.abs(shoulder.y - level) > 3)
          .sort((x, y) => Math.abs(shoulder.y - x) - Math.abs(shoulder.y - y));
        for (const zone of near) {
          const tips: number[] = [];
          let length = 0;
          let touches = false;
          for (let k = 1; k <= 4 && k < n; k++) {
            const tip = at(end + step * k);
            // Some drawings have a second point almost on top of the shoulder.
            if (Math.hypot(tip.x - shoulder.x, tip.y - shoulder.y) <= 3) {
              tips.push(wrap(end + step * k));
              continue;
            }
            const sticks = (tip.x - shoulder.x - lean * (tip.y - shoulder.y)) * out;
            if (sticks <= 2 || sticks > reach || Math.abs(tip.y - zone) > band) break;
            tips.push(wrap(end + step * k));
            length = Math.max(length, sticks);
            if (Math.abs(tip.y - zone) <= 3) touches = true;
          }
          if (touches) {
            found.push({ contour: c, shoulder: wrap(end), tips, out, lean, zone, length, thickness: Math.abs(shoulder.y - zone) });
            break;
          }
        }
      }
    }
  });
  return found;
}

/** Flat stroke edge, then a hook standing out of it, then back to the line the stroke lies on. */
export function findBeaks(contours: readonly FontContour[], zones: Zones): Beak[] {
  const signs = outwardSigns(contours);
  const found: Beak[] = [];
  const reach = zones.unitsPerEm * 0.2;
  const ys = contours.flatMap((contour) => contour.points.map((p) => p.y));
  const levels = [...zoneList(zones), Math.min(...ys), Math.max(...ys)];
  contours.forEach((contour, c) => {
    const points = contour.points;
    const n = points.length;
    const wrap = (i: number) => ((i % n) + n) % n;
    const at = (i: number) => points[wrap(i)]!;
    for (let i = 0; i < n; i++) {
      const a = at(i);
      const b = at(i + 1);
      const dx = b.x - a.x;
      if (b.type !== 'line' || Math.abs(dx) < zones.xHeight * 0.2 || Math.abs(b.y - a.y) > 2) continue;
      // +1 when outside the ink is above this edge.
      const out = -Math.sign(signs[c]! * dx);
      for (const [end, step] of [
        [i, -1],
        [i + 1, 1],
      ] as const) {
        const shoulder = at(end);
        const tips: number[] = [];
        let length = 0;
        for (let k = 1; k <= 3 && k < n; k++) {
          const tip = at(end + step * k);
          const rise = (tip.y - shoulder.y) * out;
          if (Math.abs(tip.x - shoulder.x) > reach || rise > reach) break;
          if (rise > 2) {
            tips.push(wrap(end + step * k));
            length = Math.max(length, rise);
            continue;
          }
          // Back on the outer edge of the stroke, which must lie on an alignment line.
          const onLine = rise < -3 && -rise <= zones.xHeight * 0.28 && levels.some((level) => Math.abs(tip.y - level) <= 3);
          if (onLine && length > 8) {
            found.push({ contour: c, shoulder: wrap(end), tips, corner: wrap(end + step * k), out, length, depth: Math.abs(tip.x - shoulder.x) });
          }
          break;
        }
      }
    }
  });
  return found;
}

/** Widths of the ink crossed by a straight line: horizontal at y, or vertical at x. */
function spans(contours: readonly FontContour[], at: number, vertical: boolean): [number, number][] {
  const hits: number[] = [];
  for (const { points } of contours) {
    points.forEach((p, i) => {
      const q = points[(i + 1) % points.length]!;
      const [pa, pb] = vertical ? [p.x, q.x] : [p.y, q.y];
      const [va, vb] = vertical ? [p.y, q.y] : [p.x, q.x];
      if (pa > at !== pb > at) hits.push(va + ((at - pa) / (pb - pa)) * (vb - va));
    });
  }
  hits.sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < hits.length; i += 2) out.push([hits[i]!, hits[i + 1]!]);
  return out;
}

/** Reads the current stem, stroke and serif sizes from letters that have straight sides. */
export function measure(glyphs: Record<string, UfoGlyph>, zones: Zones): Measures {
  const drawn = (name: string) => (glyphs[name]?.contours.length ? glyphs[name]!.contours : null);
  const tall = drawn('H') ?? drawn('I') ?? drawn('n') ?? drawn('l');
  const height = drawn('H') || drawn('I') ? zones.capHeight : zones.xHeight;
  const first = tall ? spans(tall, height * 0.3, false)[0] : undefined;
  const stem = first ? Math.round(first[1] - first[0]) : Math.round(zones.unitsPerEm * 0.08);

  let stroke = 0;
  for (const name of ['H', 'E', 'e', 't']) {
    const contours = drawn(name);
    if (!contours) continue;
    const xs = contours.flatMap((c) => c.points.map((p) => p.x));
    const middle = (Math.min(...xs) + Math.max(...xs)) / 2 + 0.3;
    const widths = spans(contours, middle, true)
      .map(([lo, hi]) => Math.round(hi - lo))
      .filter((w) => w > 0 && w < zones.capHeight * 0.45);
    if (widths.length) {
      stroke = Math.min(...widths);
      break;
    }
  }

  const serifs = tall ? findSerifs(tall, zones) : [];
  const serif = serifs.length
    ? { length: Math.round(serifs[0]!.length), thickness: Math.round(serifs[0]!.thickness) }
    : null;
  return { stem, stroke: stroke || Math.round(stem * 0.6), serif };
}

/** Ink thickness straight in from the middle of one side. */
function depthAt(contours: readonly FontContour[], a: FontPoint, b: FontPoint, x: number, y: number): number {
  const at = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  let nearest = Infinity;
  for (const { points } of contours) {
    points.forEach((p, i) => {
      const q = points[(i + 1) % points.length]!;
      const det = x * (q.y - p.y) - y * (q.x - p.x);
      if (Math.abs(det) < 1e-9) return;
      // Cast against the outward normal (x, y), i.e. into the ink.
      const distance = ((at.x - p.x) * (q.y - p.y) - (at.y - p.y) * (q.x - p.x)) / det;
      const along = (x * (at.y - p.y) - y * (at.x - p.x)) / det;
      if (distance > 1 && distance < nearest && along >= 0 && along <= 1) nearest = distance;
    });
  }
  return nearest;
}

/** 1 for a side of a thick stroke, 0 for a side of a hairline. */
function weightOf(depth: number, stem: number, stroke: number): number {
  const full = stem * 0.6;
  if (full <= stroke) return 1;
  return Math.min(1, Math.max(0, (depth - stroke) / (full - stroke)));
}

/** Moves every point so each side of the outline shifts by dx (vertical sides) or dy (flat sides). */
function offset(
  contour: FontContour,
  sign: number,
  dx: number,
  dy: number,
  weigh: (a: FontPoint, b: FontPoint, x: number, y: number) => number,
): FontPoint[] {
  const limit = 3 * Math.max(Math.abs(dx), Math.abs(dy), 1);
  return contour.points.map((p, i, points) => {
    const prev = neighbour(points, i, -1);
    const next = neighbour(points, i, 1);
    if (!prev || !next) return { ...p };
    const side = (a: FontPoint, b: FontPoint) => {
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      const x = (sign * (b.y - a.y)) / length;
      const y = (-sign * (b.x - a.x)) / length;
      // How far this side moves along its own normal.
      const w = weigh(a, b, x, y);
      return { x, y, d: x * x * (w * dx + (1 - w) * dy) + y * y * dy };
    };
    const one = side(prev, p);
    const two = side(p, next);
    const det = one.x * two.y - one.y * two.x;
    let vx: number;
    let vy: number;
    if (Math.abs(det) < 0.1) {
      vx = (one.x * one.d + two.x * two.d) / 2;
      vy = (one.y * one.d + two.y * two.d) / 2;
    } else {
      vx = (one.d * two.y - two.d * one.y) / det;
      vy = (one.x * two.d - two.x * one.d) / det;
    }
    const size = Math.hypot(vx, vy);
    if (size > limit) {
      vx *= limit / size;
      vy *= limit / size;
    }
    return { ...p, x: p.x + vx, y: p.y + vy };
  });
}

/**
 * The offset makes flat sides overshoot the baseline and cap height. This picks the offset and the
 * vertical squeeze that put them back, so that horizontal strokes end up exactly the wanted size.
 */
function verticalFit(glyph: UfoGlyph, zones: Zones, t: Transform): { dy: number; map(y: number): number } {
  const delta = t.strokeTo - t.strokeFrom;
  if (delta === 0) return { dy: 0, map: (y) => y };
  const tolerance = zones.unitsPerEm * 0.016;
  const ys = glyph.contours.flatMap((c) => c.points.map((p) => p.y));
  const used = zoneList(zones).filter((level) => ys.some((y) => Math.abs(y - level) <= tolerance));
  const bottom = Math.min(...ys);
  const top = Math.max(...ys);
  if (top - bottom > zones.xHeight * 0.6) {
    for (const extreme of [bottom, top]) {
      const flat = glyph.contours.some(({ points }) =>
        points.some((p, i) => p.y === extreme && points[(i + 1) % points.length]!.y === extreme),
      );
      if (flat) used.push(extreme);
    }
  }
  const low = used.length ? Math.min(...used) : null;
  const high = used.length ? Math.max(...used) : null;
  if (low === null || high === null) return { dy: delta / 2, map: (y) => y };
  const height = high - low;
  if (height <= 0) {
    // Only one line to hold: the lowest side of the glyph rests on it.
    const rests = Math.min(...ys) >= low - tolerance;
    const shift = rests ? delta / 2 : -delta / 2;
    return { dy: delta / 2, map: (y) => y + shift };
  }
  const wanted = Math.min(t.strokeTo, height * 0.6);
  const dy = (height * (wanted - t.strokeFrom)) / (2 * (height - wanted));
  return {
    dy,
    map: (y) => {
      if (y <= low - dy) return y + dy;
      if (y >= high + dy) return y - dy;
      return low + ((y - (low - dy)) * height) / (height + 2 * dy);
    },
  };
}

export function transformGlyph(
  glyph: UfoGlyph,
  zones: Zones,
  t: Transform,
  glyphs: Record<string, UfoGlyph> = {},
): { glyph: UfoGlyph; suspect: boolean } {
  const dx = t.stemDelta / 2;
  const fit = verticalFit(glyph, zones, t);
  const signs = outwardSigns(glyph.contours);
  const moving = dx !== 0 || fit.dy !== 0;
  // A mark (no width) keeps its origin; a letter keeps both side bearings.
  const shift = glyph.advanceWidth > 0 ? dx : 0;
  const lean = Math.tan((t.slant * Math.PI) / 180);
  const slantX = (x: number, y: number) => x + lean * (y - zones.xHeight / 2);

  const weigh = (a: FontPoint, b: FontPoint, x: number, y: number) =>
    t.stemFrom ? weightOf(depthAt(glyph.contours, a, b, x, y), t.stemFrom, t.strokeFrom) : 1;
  const contours = glyph.contours.map((contour, c) => ({
    ...contour,
    points: (moving ? offset(contour, signs[c]!, dx, fit.dy, weigh) : contour.points.map((p) => ({ ...p }))).map((p) => ({
      ...p,
      x: p.x + shift,
      y: fit.map(p.y),
    })),
  }));

  if (t.serifs) {
    for (const serif of findSerifs(glyph.contours, zones)) {
      const before = glyph.contours[serif.contour]!.points;
      const after = contours[serif.contour]!.points;
      const thickness = Math.max(4, serif.thickness + t.serifThickness);
      const length = Math.max(0, serif.length + t.serifLength);
      const stemEnd = before[serif.shoulder]!;
      const moved = after[serif.shoulder]!;
      // Where the line the serif rests on has ended up.
      const foot = serif.tips.find((index) => Math.abs(before[index]!.y - serif.zone) <= 3)!;
      const zone = after[foot]!.y;
      const y = zone + Math.sign(stemEnd.y - serif.zone) * thickness;
      moved.x += serif.lean * (y - moved.y);
      moved.y = y;
      for (const index of serif.tips) {
        const was = before[index]!;
        const sticks = (was.x - stemEnd.x - serif.lean * (was.y - stemEnd.y)) * serif.out;
        const tip = after[index]!;
        tip.y = zone + ((was.y - serif.zone) * thickness) / serif.thickness;
        tip.x = moved.x + serif.lean * (tip.y - moved.y) + (serif.out * sticks * length) / serif.length;
      }
    }
    // Beaks: "length" is how far the hook stands out, "thickness" how deep it is along the stroke.
    for (const beak of findBeaks(glyph.contours, zones)) {
      const before = glyph.contours[beak.contour]!.points;
      const after = contours[beak.contour]!.points;
      const was = before[beak.shoulder]!;
      const moved = after[beak.shoulder]!;
      const length = Math.max(0, beak.length + t.serifLength) / beak.length;
      const depth = beak.depth > 0 ? Math.max(4, beak.depth + t.serifThickness) / beak.depth : 1;
      for (const index of [...beak.tips, beak.corner]) {
        after[index]!.x = moved.x + (before[index]!.x - was.x) * depth;
        if (index !== beak.corner) after[index]!.y = moved.y + (before[index]!.y - was.y) * length;
      }
    }
  }

  // A counter that collapses or turns inside out needs a look.
  const suspect = moving && glyph.contours.some((contour, c) => {
    const was = area(contour.points);
    const now = area(contours[c]!.points);
    return Math.abs(was) > 100 && (Math.sign(was) !== Math.sign(now) || Math.abs(now) < Math.abs(was) * 0.15);
  });

  for (const contour of contours) {
    for (const p of contour.points) {
      p.x = Math.round(slantX(p.x, p.y));
      p.y = Math.round(p.y);
    }
  }

  const out: UfoGlyph = {
    ...glyph,
    advanceWidth: glyph.advanceWidth > 0 ? Math.max(0, Math.round(glyph.advanceWidth + 2 * dx)) : glyph.advanceWidth,
    contours,
  };
  if (glyph.anchors) {
    out.anchors = glyph.anchors.map((anchor) => {
      const y = fit.map(anchor.y);
      return { ...anchor, x: Math.round(slantX(anchor.x + shift, y)), y: Math.round(y) };
    });
  }
  if (glyph.components) {
    out.components = glyph.components.map((part) => {
      // A mark keeps its own origin, so inside a widened letter it has to move over with it.
      const extra = glyphs[part.base]?.advanceWidth === 0 ? shift : 0;
      if (part.transform) {
        const [a, b, c, d, x, y] = part.transform;
        return { ...part, transform: [a, b, c, d, Math.round(x + extra + lean * y), y] };
      }
      return { ...part, xOffset: Math.round((part.xOffset ?? 0) + extra + lean * (part.yOffset ?? 0)) };
    });
  }
  return { glyph: out, suspect };
}

/** What the user asked for, as changes to whatever each master measures. */
export interface TransformRequest {
  stemDelta: number;
  strokeDelta: number;
  serifs: boolean;
  serifLength: number;
  serifThickness: number;
  slant: number;
  /** Thickens slanted stems so they keep their weight. */
  compensate: boolean;
  scope: 'all' | 'set' | 'glyph';
}

export function planTransform(request: TransformRequest, found: Measures): Transform {
  const thinning = request.compensate ? found.stem * (1 / Math.cos((request.slant * Math.PI) / 180) - 1) : 0;
  return {
    stemDelta: request.stemDelta + thinning,
    stemFrom: found.stem,
    strokeFrom: found.stroke,
    strokeTo: Math.max(1, found.stroke + request.strokeDelta),
    serifLength: request.serifLength,
    serifThickness: request.serifThickness,
    serifs: request.serifs,
    slant: request.slant,
  };
}

export function italicStyleName(style: string): string {
  if (/italic/i.test(style)) return style;
  return /^regular$/i.test(style.trim()) ? 'Italic' : `${style} Italic`;
}

export function transformGlyphs(
  glyphs: Record<string, UfoGlyph>,
  zones: Zones,
  t: Transform,
  only?: ReadonlySet<string>,
): { glyphs: Record<string, UfoGlyph>; suspects: string[] } {
  const out: Record<string, UfoGlyph> = {};
  const suspects: string[] = [];
  for (const [name, glyph] of Object.entries(glyphs)) {
    if (only && !only.has(name)) {
      out[name] = JSON.parse(JSON.stringify(glyph)) as UfoGlyph;
      continue;
    }
    const result = transformGlyph(glyph, zones, t, glyphs);
    out[name] = result.glyph;
    if (result.suspect) suspects.push(name);
  }
  return { glyphs: out, suspects };
}
