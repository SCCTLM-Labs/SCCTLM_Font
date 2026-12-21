import { describe, expect, it } from 'vitest';
import { artboardMetrics, GLYPH_ARTBOARD_LAYOUT, readArtboardGlyph, readSpaceGlyph, sameOutline, type ArtboardRead } from '../src/core/artboard-layout';
import type { AiGlyphUnit } from '../src/core/types';

const L = GLYPH_ARTBOARD_LAYOUT;

function board(left: number, top: number, unit: AiGlyphUnit | null, advanceX: number | null): ArtboardRead {
  return { name: 'A', rect: [left, top, left + L.width, top - L.height], advanceX, unit };
}

function rect(x: number, y: number, w: number, h: number): AiGlyphUnit {
  const pt = (px: number, py: number) => ({ a: [px, py] as [number, number], l: [px, py] as [number, number], r: [px, py] as [number, number] });
  return { kind: 'group', name: 'A', contours: [{ closed: true, points: [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)] }] };
}

describe('glyph artboard layout', () => {
  it('reads artwork back in font units relative to the artboard guides', () => {
    // Artboard far away in the document; glyph drawn at origin+50, on the baseline, 700 tall.
    const left = 5000;
    const top = -3000;
    const originX = left + L.originX;
    const baselineY = top - L.height + L.baseline;
    const s = L.scale;
    const b = board(left, top, rect(originX + 50 * s, baselineY, 400 * s, 700 * s), originX + 520 * s);
    const result = readArtboardGlyph(b)!;
    const xs = result.contours.flatMap((c) => c.points.map((p) => p.x));
    const ys = result.contours.flatMap((c) => c.points.map((p) => p.y));
    expect(Math.min(...xs)).toBe(50);
    expect(Math.max(...xs)).toBe(450);
    expect(Math.min(...ys)).toBe(0);
    expect(Math.max(...ys)).toBe(700);
    expect(result.advanceWidth).toBe(520);
  });

  it('falls back to an automatic advance when there is no advance guide', () => {
    const b = board(0, 0, rect(L.originX, L.baseline - L.height, 400 * L.scale, 700 * L.scale), null);
    expect(artboardMetrics(b).advanceWidth).toBeNull();
    expect(readArtboardGlyph(b)!.advanceWidth).toBe(450);
  });

  it('returns null for an empty artboard', () => {
    expect(readArtboardGlyph(board(0, 0, null, null))).toBeNull();
  });

  it('takes the space width from the advance guide of an empty artboard', () => {
    const b = board(0, 0, null, L.originX + 250 * L.scale);
    expect(readSpaceGlyph(b, 0x20)).toEqual({ name: 'space', unicodes: [0x20], advanceWidth: 250, contours: [] });
    expect(readSpaceGlyph(b, 0x41)).toBeNull();
    expect(readSpaceGlyph(board(0, 0, null, null), 0x20)).toBeNull();
  });

  it('sameOutline tolerates 1 unit of rounding noise only', () => {
    const mk = (x: number) => [{ points: [{ x, y: 0, type: 'line' as const }, { x: 10, y: 10, type: 'line' as const }] }];
    expect(sameOutline(mk(0), mk(1))).toBe(true);
    expect(sameOutline(mk(0), mk(3))).toBe(false);
  });
});
