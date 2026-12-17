import { useMemo } from 'react';
import type { UfoGlyph } from '../core/types';
import { contourBounds, contoursToPathData } from './path-data';

export function OutlinePreview({ glyph }: { glyph: UfoGlyph | null }) {
  const view = useMemo(() => {
    if (!glyph) return null;
    const contours = glyph.contours;
    const bounds = contourBounds(contours) ?? { minX: 0, minY: 0, maxX: glyph.advanceWidth || 500, maxY: 700 };
    const minX = Math.min(bounds.minX, 0);
    const maxX = Math.max(bounds.maxX, glyph.advanceWidth, 1);
    const minY = Math.min(bounds.minY, 0);
    const maxY = Math.max(bounds.maxY, 1);
    const padX = Math.max(40, (maxX - minX) * 0.08);
    const padY = Math.max(40, (maxY - minY) * 0.08);
    return {
      d: contoursToPathData(contours),
      viewBox: `${minX - padX} ${-(maxY + padY)} ${maxX - minX + padX * 2} ${maxY - minY + padY * 2}`,
      minX: minX - padX,
      maxX: maxX + padX,
      minY: minY - padY,
      maxY: maxY + padY,
      pointCount: contours.reduce((sum, c) => sum + c.points.length, 0),
    };
  }, [glyph]);

  if (!glyph || !view) {
    return (
      <div className="flex h-56 items-center justify-center rounded-md border border-dashed border-neutral-600 text-xs text-neutral-400">
        Import a selected outline to preview it.
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <svg
        className="h-56 w-full rounded-md border border-neutral-700 bg-neutral-900"
        viewBox={view.viewBox}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={`Outline preview for ${glyph.name}`}
      >
        <g transform="scale(1,-1)">
          <line x1={view.minX} x2={view.maxX} y1={0} y2={0} stroke="#3f3f46" strokeWidth={2} strokeDasharray="10 8" />
          <line
            x1={glyph.advanceWidth}
            x2={glyph.advanceWidth}
            y1={view.minY}
            y2={view.maxY}
            stroke="#0ea5e9"
            strokeWidth={2}
            strokeDasharray="8 8"
          />
          <line x1={0} x2={0} y1={view.minY} y2={view.maxY} stroke="#3f3f46" strokeWidth={2} />
          <path d={view.d} fill="#f5f5f5" fillRule="evenodd" />
        </g>
      </svg>
      <div className="flex justify-between text-[11px] text-neutral-400">
        <span>advance {Math.round(glyph.advanceWidth)}</span>
        <span>{glyph.contours.length} contour(s), {view.pointCount} points</span>
      </div>
    </div>
  );
}

