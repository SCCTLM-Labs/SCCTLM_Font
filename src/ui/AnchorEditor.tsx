import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { BASE_ANCHOR_NAMES, getCombiningMarkSpec } from '../data/unicode-presets';
import {
  ALL_ANCHOR_NAMES,
  findAnchor,
  flattenGlyphContours,
  getComponentDeltas,
  getGlyphStatus,
  removeAnchor,
  setAnchor,
  suggestAnchorPosition,
  updateGlyphComponentDelta,
} from '../core/diacritic-composer';
import type { ComponentDelta, GlyphStatus } from '../core/diacritic-composer';
import type { FontAnchor, UfoGlyph } from '../core/types';
import { contourBounds, contoursToPathData } from './path-data';

export interface AnchorEditorProps {
  glyph: UfoGlyph | null;
  glyphs: Record<string, UfoGlyph>;
  busy?: boolean;
  onSaveGlyph(glyph: UfoGlyph): void;
}

const STATUS_DOT: Record<GlyphStatus, string> = {
  empty: 'dot empty',
  direct: 'dot direct',
  component: 'dot component',
  overridden: 'dot overridden',
};
const STATUS_LABEL: Record<GlyphStatus, string> = {
  empty: 'Trống',
  direct: 'Trực tiếp',
  component: 'Thành phần',
  overridden: 'Ghi đè',
};

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function defaultAnchorName(glyph: UfoGlyph | null): string {
  if (!glyph) return 'top';
  const spec = getCombiningMarkSpec(glyph.name);
  if (spec && spec.anchors.length > 0) return spec.anchors[0];
  return 'top';
}

interface DragState {
  name: string;
  pointerId: number;
}

export function AnchorEditor({ glyph, glyphs, busy = false, onSaveGlyph }: AnchorEditorProps) {
  const [anchors, setAnchors] = useState<FontAnchor[]>(() => (glyph?.anchors ?? []).map((a) => ({ ...a })));
  const [selectedAnchor, setSelectedAnchor] = useState<string | null>(null);
  const [newAnchorName, setNewAnchorName] = useState<string>(() => defaultAnchorName(glyph));
  const [draggingName, setDraggingName] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const anchorsRef = useRef<FontAnchor[]>(anchors);
  anchorsRef.current = anchors;
  const dragRef = useRef<DragState | null>(null);

  const glyphKey = glyph ? glyph.name : '';
  const glyphAnchors = glyph?.anchors;

  useEffect(() => {
    const next = (glyphAnchors ?? []).map((a) => ({ ...a }));
    setAnchors(next);
    setSelectedAnchor((previous) => (previous && next.some((a) => a.name === previous) ? previous : null));
  }, [glyphKey, glyphAnchors]);

  useEffect(() => {
    setNewAnchorName(defaultAnchorName(glyph));
    setSelectedAnchor(null);
  }, [glyphKey]);

  const view = useMemo(() => {
    if (!glyph) return null;
    const contours = flattenGlyphContours(glyph, glyphs);
    const bounds = contourBounds(contours) ?? contourBounds(glyph.contours);
    const base = bounds ?? { minX: 0, minY: -100, maxX: Math.max(glyph.advanceWidth, 500), maxY: 800 };
    const minX = Math.min(base.minX, 0);
    const maxX = Math.max(base.maxX, glyph.advanceWidth, 1);
    const minY = Math.min(base.minY, -50);
    const maxY = Math.max(base.maxY, 1);
    const padX = Math.max((maxX - minX) * 0.12, 40);
    const padY = Math.max((maxY - minY) * 0.15, 40);
    const vbX = minX - padX;
    const vbY = -(maxY + padY);
    const vbW = maxX - minX + padX * 2;
    const vbH = maxY - minY + padY * 2;
    let d = '';
    try {
      d = contoursToPathData(contours);
    } catch {
      d = '';
    }
    return {
      d,
      vbX,
      vbY,
      vbW,
      vbH,
      viewBox: `${formatNumber(vbX)} ${formatNumber(vbY)} ${formatNumber(vbW)} ${formatNumber(vbH)}`,
      markerRadius: Math.max(Math.max(vbW, vbH) * 0.012, 6),
      strokeWidth: Math.max(Math.max(vbW, vbH) * 0.004, 1.5),
    };
  }, [glyph, glyphs]);

  const status = getGlyphStatus(glyph);
  const components = glyph?.components ?? [];
  const deltas = useMemo(() => getComponentDeltas(glyph), [glyph]);

  const clientToFont = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const svg = svgRef.current;
    if (!svg || !view) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const scale = Math.min(rect.width / view.vbW, rect.height / view.vbH);
    if (!Number.isFinite(scale) || scale <= 0) return null;
    const offsetX = (rect.width - view.vbW * scale) / 2;
    const offsetY = (rect.height - view.vbH * scale) / 2;
    const vx = view.vbX + (clientX - rect.left - offsetX) / scale;
    const vy = view.vbY + (clientY - rect.top - offsetY) / scale;
    return { x: round2(vx), y: round2(-vy) };
  };

  const commitAnchors = (nextAnchors: FontAnchor[]) => {
    if (!glyph) return;
    onSaveGlyph({ ...glyph, anchors: nextAnchors.map((a) => ({ name: a.name, x: round2(a.x), y: round2(a.y) })) });
  };

  const handleAnchorPointerDown = (e: ReactPointerEvent<SVGCircleElement>, name: string) => {
    if (busy) return;
    e.preventDefault();
    e.stopPropagation();
    dragRef.current = { name, pointerId: e.pointerId };
    setSelectedAnchor(name);
    setDraggingName(name);
    try {
      svgRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // Pointer capture may fail in some embedded webviews; drag still works inside the svg.
    }
  };

  const moveDraggedAnchor = (e: ReactPointerEvent<SVGSVGElement>, commit: boolean) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const pos = clientToFont(e.clientX, e.clientY);
    if (!pos) return;
    const next = anchorsRef.current.map((anchor) =>
      anchor.name === drag.name ? { ...anchor, x: pos.x, y: pos.y } : { ...anchor },
    );
    anchorsRef.current = next;
    setAnchors(next);
    if (commit) {
      dragRef.current = null;
      setDraggingName(null);
      try {
        svgRef.current?.releasePointerCapture(e.pointerId);
      } catch {
        // Capture was not held.
      }
      commitAnchors(next);
    }
  };

  const handleDoubleClick = (e: ReactMouseEvent<SVGSVGElement>) => {
    if (!glyph || busy) return;
    const name = newAnchorName.trim();
    if (!name) return;
    const pos = clientToFont(e.clientX, e.clientY);
    if (!pos) return;
    const next = setAnchor(anchorsRef.current, { name, x: pos.x, y: pos.y });
    anchorsRef.current = next;
    setAnchors(next);
    setSelectedAnchor(name);
    commitAnchors(next);
  };

  const handleAddAnchor = () => {
    if (!glyph || busy) return;
    const name = newAnchorName.trim();
    if (!name) return;
    const pos = suggestAnchorPosition(glyph, name);
    const next = setAnchor(anchorsRef.current, { name, x: pos.x, y: pos.y });
    anchorsRef.current = next;
    setAnchors(next);
    setSelectedAnchor(name);
    commitAnchors(next);
  };

  const handleDeleteAnchor = () => {
    if (!glyph || busy || !selectedAnchor) return;
    const next = removeAnchor(anchorsRef.current, selectedAnchor);
    anchorsRef.current = next;
    setAnchors(next);
    setSelectedAnchor(null);
    commitAnchors(next);
  };

  const handleDeltaChange = (componentName: string, delta: ComponentDelta) => {
    if (!glyph || busy) return;
    onSaveGlyph(updateGlyphComponentDelta(glyph, glyphs, componentName, delta));
  };

  if (!glyph) {
    return (
      <section className="sc-card">
        <div className="sc-card-head">
          <h2 className="sc-card-title">Anchor &amp; dấu phụ</h2>
        </div>
        <div className="sc-empty">Chọn một ô glyph có nét vẽ để chỉnh anchor hoặc độ lệch dấu.</div>
      </section>
    );
  }

  const isMarkGlyph = getCombiningMarkSpec(glyph.name) !== undefined || glyph.name.endsWith('comb');
  const anchorOptions = isMarkGlyph ? ALL_ANCHOR_NAMES : BASE_ANCHOR_NAMES;
  const selectedAnchorData = selectedAnchor ? findAnchor(anchors, selectedAnchor) : null;
  const diacriticComponents = components.slice(1);
  const isComposed = components.length > 0;

  return (
    <section className="sc-card">
      <div className="sc-card-head">
        <h2 className="sc-card-title">Anchor &amp; dấu phụ</h2>
        <span className="badge badge-muted">
          <span className={STATUS_DOT[status]} />
          {glyph.name} · {STATUS_LABEL[status]}
        </span>
      </div>

      <div className="sc-stack">
      {view && (
        <svg
          ref={svgRef}
          viewBox={view.viewBox}
          preserveAspectRatio="xMidYMid meet"
          className="anchor-stage"
          onPointerMove={(e) => moveDraggedAnchor(e, false)}
          onPointerUp={(e) => moveDraggedAnchor(e, true)}
          onPointerCancel={(e) => moveDraggedAnchor(e, true)}
          onDoubleClick={handleDoubleClick}
        >
          <line x1={view.vbX} x2={view.vbX + view.vbW} y1={0} y2={0} stroke="#4a4a4a" strokeWidth={view.strokeWidth} strokeDasharray="10 8" />
          <line
            x1={glyph.advanceWidth}
            x2={glyph.advanceWidth}
            y1={-(view.vbY + view.vbH)}
            y2={-view.vbY}
            stroke="#378EF0"
            strokeWidth={view.strokeWidth}
            strokeDasharray="8 8"
          />
          <line x1={0} x2={0} y1={-(view.vbY + view.vbH)} y2={-view.vbY} stroke="#4a4a4a" strokeWidth={view.strokeWidth} />
          <g transform="scale(1,-1)">
            {view.d && <path d={view.d} fill="#dcdcdc" fillOpacity={0.8} fillRule="evenodd" />}
          </g>
          {anchors.map((anchor) => {
            const active = selectedAnchor === anchor.name;
            const dragging = draggingName === anchor.name;
            const cx = anchor.x;
            const cy = -anchor.y;
            return (
              <g key={anchor.name}>
                <circle
                  cx={cx}
                  cy={cy}
                  r={view.markerRadius}
                  fill={active ? '#378EF0' : '#FDB716'}
                  fillOpacity={dragging ? 1 : 0.88}
                  stroke="#171717"
                  strokeWidth={view.strokeWidth * 0.6}
                  style={{ cursor: busy ? 'default' : 'grab' }}
                  onPointerDown={(e) => handleAnchorPointerDown(e, anchor.name)}
                />
                <text
                  x={cx + view.markerRadius * 1.2}
                  y={cy - view.markerRadius * 0.6}
                  fontSize={view.markerRadius * 1.45}
                  fill={active ? '#9cc8ff' : '#ffe1a0'}
                  style={{ userSelect: 'none' }}
                >
                  {anchor.name}
                </text>
              </g>
            );
          })}
        </svg>
      )}

      <div className="anchor-toolbar">
        <select
          value={newAnchorName}
          onChange={(e) => setNewAnchorName(e.target.value)}
          aria-label="Tên anchor"
          className="sc-select"
        >
          {anchorOptions.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <button type="button" onClick={handleAddAnchor} disabled={busy} className="btn btn-blue btn-sm">
          Thêm anchor
        </button>
        <button
          type="button"
          onClick={handleDeleteAnchor}
          disabled={busy || !selectedAnchor}
          className="btn btn-sm"
        >
          Xóa anchor
        </button>
        <span className="anchor-hint">Nhấp đúp canvas để đặt · kéo để di chuyển</span>
      </div>

      {selectedAnchorData && (
        <div className="sc-row sc-row-tight">
          <span className="anchor-readout">
            <span className="text-amber">{selectedAnchorData.name}</span>
            <span className="muted">x</span> {formatNumber(selectedAnchorData.x)}
            <span className="muted">y</span> {formatNumber(selectedAnchorData.y)}
          </span>
        </div>
      )}

      {anchors.length === 0 && (
        <p className="mm-note">
          Chưa có anchor. Glyph gốc dùng top/bottom/horn/stroke; dấu dùng _top/_bottom/_horn/_stroke (và top trên dấu xếp chồng).
        </p>
      )}

      {isComposed && (
        <div className="sc-subcard sc-stack sc-stack-md">
          <div className="sc-section-label">Dịch dấu theo glyph</div>
          {diacriticComponents.length === 0 ? (
            <p className="mm-note">Chỉ có thành phần gốc.</p>
          ) : (
            diacriticComponents.map((component, index) => {
              const delta = deltas[component.base] ?? { x: 0, y: 0 };
              const key = `${component.base}-${index}`;
              return (
                <div key={key} className="delta-card">
                  <div className="delta-head">
                    <span className="delta-name">{component.base}</span>
                    <span className="muted tabular">
                      lệch {formatNumber(component.xOffset ?? 0)}, {formatNumber(component.yOffset ?? 0)}
                    </span>
                  </div>
                  <div className="sc-row sc-row-tight">
                    <label className="field">
                      <span className="field-label">dx</span>
                      <input
                        type="number"
                        step={1}
                        value={delta.x}
                        disabled={busy}
                        onChange={(e) => {
                          const value = Number(e.target.value);
                          if (Number.isFinite(value)) handleDeltaChange(component.base, { x: value, y: delta.y });
                        }}
                        className="sc-input sc-number"
                        style={{ width: 56, height: 22 }}
                      />
                    </label>
                    <label className="field">
                      <span className="field-label">dy</span>
                      <input
                        type="number"
                        step={1}
                        value={delta.y}
                        disabled={busy}
                        onChange={(e) => {
                          const value = Number(e.target.value);
                          if (Number.isFinite(value)) handleDeltaChange(component.base, { x: delta.x, y: value });
                        }}
                        className="sc-input sc-number"
                        style={{ width: 56, height: 22 }}
                      />
                    </label>
                    <div className="nudge-group" role="group" aria-label={`Dịch ${component.base}`}>
                      <button
                        type="button"
                        disabled={busy}
                        title="Sang trái 1"
                        onClick={() => handleDeltaChange(component.base, { x: delta.x - 1, y: delta.y })}
                        className="btn btn-ghost btn-icon"
                      >
                        ←
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        title="Sang phải 1"
                        onClick={() => handleDeltaChange(component.base, { x: delta.x + 1, y: delta.y })}
                        className="btn btn-ghost btn-icon"
                      >
                        →
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        title="Xuống 1"
                        onClick={() => handleDeltaChange(component.base, { x: delta.x, y: delta.y - 1 })}
                        className="btn btn-ghost btn-icon"
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        title="Lên 1"
                        onClick={() => handleDeltaChange(component.base, { x: delta.x, y: delta.y + 1 })}
                        className="btn btn-ghost btn-icon"
                      >
                        ↑
                      </button>
                    </div>
                    <button
                      type="button"
                      disabled={busy || (delta.x === 0 && delta.y === 0)}
                      onClick={() => handleDeltaChange(component.base, { x: 0, y: 0 })}
                      className="btn btn-sm"
                    >
                      Đặt lại
                    </button>
                  </div>
                </div>
              );
            })
          )}
          <p className="mm-note">
            Độ lệch lưu theo từng glyph trong &lt;lib&gt; com.scctlm.componentDeltas và được giữ khi tạo lại.
          </p>
        </div>
      )}
      </div>
    </section>
  );
}
