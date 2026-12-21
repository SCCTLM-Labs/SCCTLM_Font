import { useMemo } from 'react';
import type { UfoGlyph } from '../core/types';
import { contourBounds, contoursToPathData } from './path-data';

export function OutlinePreview({ glyph }: { glyph: UfoGlyph | null }) {
  const view = useMemo(() => {
    if (!glyph) return null;
    const contours = glyph.contours;
    const bounds = contourBounds(contours) ?? { minX: 0, minY: 0, maxX: glyph.advanceWidth || 500, maxY: 700 };
    // Keep origin/baseline/advance in frame only when the outline is near them; otherwise fit the
    // outline alone so far-away or tiny artwork is still visible.
    const span = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY, 1);
    const near =
      bounds.minX > -span * 2 &&
      bounds.maxX < Math.max(glyph.advanceWidth, 0) + span * 2 &&
      bounds.minY > -span * 2 &&
      bounds.maxY < span * 4;
    const minX = near ? Math.min(bounds.minX, 0) : bounds.minX;
    const maxX = near ? Math.max(bounds.maxX, glyph.advanceWidth, 1) : Math.max(bounds.maxX, bounds.minX + 1);
    const minY = near ? Math.min(bounds.minY, 0) : bounds.minY;
    const maxY = near ? Math.max(bounds.maxY, 1) : Math.max(bounds.maxY, bounds.minY + 1);
    const padX = Math.max(40, (maxX - minX) * 0.08);
    const padY = Math.max(40, (maxY - minY) * 0.08);
    return {
      d: contoursToPathData(contours),
      viewBox: `${minX - padX} ${-(maxY + padY)} ${maxX - minX + padX * 2} ${maxY - minY + padY * 2}`,
      minX: minX - padX,
      maxX: maxX + padX,
      minY: minY - padY,
      maxY: maxY + padY,
      near,
      pointCount: contours.reduce((sum, c) => sum + c.points.length, 0),
    };
  }, [glyph]);

  if (!glyph || !view) {
    return (
      <div className="sc-empty" style={{ minHeight: 180 }}>
        Chưa có nét chọn để xem trước.
      </div>
    );
  }

  return (
    <div className="sc-stack sc-stack-md">
      <svg
        className="outline-stage"
        viewBox={view.viewBox}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={`Xem trước outline cho ${glyph.name}`}
      >
        <g transform="scale(1,-1)">
          {view.near && (
            <>
              <line x1={view.minX} x2={view.maxX} y1={0} y2={0} stroke="#4a4a4a" strokeWidth={2} strokeDasharray="10 8" />
              <line
                x1={glyph.advanceWidth}
                x2={glyph.advanceWidth}
                y1={view.minY}
                y2={view.maxY}
                stroke="#378ef0"
                strokeWidth={2}
                strokeDasharray="8 8"
              />
              <line x1={0} x2={0} y1={view.minY} y2={view.maxY} stroke="#4a4a4a" strokeWidth={2} />
            </>
          )}
          <path d={view.d} fill="#f2f2f2" fillRule="evenodd" />
        </g>
      </svg>
      <div className="outline-meta">
        <span>advance {Math.round(glyph.advanceWidth)}</span>
        <span>
          {glyph.contours.length} đường bao, {view.pointCount} điểm
        </span>
      </div>
    </div>
  );
}
