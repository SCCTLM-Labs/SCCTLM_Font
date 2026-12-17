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
  empty: 'bg-neutral-600',
  direct: 'bg-emerald-400',
  component: 'bg-sky-400',
  overridden: 'bg-amber-400',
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
      <section className="space-y-2 rounded-lg border border-neutral-700 bg-neutral-800/60 p-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-400">Anchors &amp; diacritics</h2>
        <p className="text-[11px] text-neutral-500">Select a glyph cell with artwork to edit anchors or diacritic offsets.</p>
      </section>
    );
  }

  const isMarkGlyph = getCombiningMarkSpec(glyph.name) !== undefined || glyph.name.endsWith('comb');
  const anchorOptions = isMarkGlyph ? ALL_ANCHOR_NAMES : BASE_ANCHOR_NAMES;
  const selectedAnchorData = selectedAnchor ? findAnchor(anchors, selectedAnchor) : null;
  const diacriticComponents = components.slice(1);
  const isComposed = components.length > 0;

  return (
    <section className="space-y-2 rounded-lg border border-neutral-700 bg-neutral-800/60 p-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-400">Anchors &amp; diacritics</h2>
        <span className="flex items-center gap-1.5 text-[10px] text-neutral-300">
          <span className={`h-2 w-2 rounded-full ${STATUS_DOT[status]}`} />
          {glyph.name} · {status}
        </span>
      </div>

      {view && (
        <svg
          ref={svgRef}
          viewBox={view.viewBox}
          preserveAspectRatio="xMidYMid meet"
          className="h-56 w-full touch-none select-none rounded-md border border-neutral-700 bg-neutral-900"
          onPointerMove={(e) => moveDraggedAnchor(e, false)}
          onPointerUp={(e) => moveDraggedAnchor(e, true)}
          onPointerCancel={(e) => moveDraggedAnchor(e, true)}
          onDoubleClick={handleDoubleClick}
        >
          <line x1={view.vbX} x2={view.vbX + view.vbW} y1={0} y2={0} stroke="#3f3f46" strokeWidth={view.strokeWidth} strokeDasharray="10 8" />
          <line
            x1={glyph.advanceWidth}
            x2={glyph.advanceWidth}
            y1={-(view.vbY + view.vbH)}
            y2={-view.vbY}
            stroke="#0ea5e9"
            strokeWidth={view.strokeWidth}
            strokeDasharray="8 8"
          />
          <line x1={0} x2={0} y1={-(view.vbY + view.vbH)} y2={-view.vbY} stroke="#3f3f46" strokeWidth={view.strokeWidth} />
          <g transform="scale(1,-1)">
            {view.d && <path d={view.d} fill="#d4d4d8" fillOpacity={0.78} fillRule="evenodd" />}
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
                  fill={active ? '#38bdf8' : '#f59e0b'}
                  fillOpacity={dragging ? 1 : 0.85}
                  stroke="#111827"
                  strokeWidth={view.strokeWidth * 0.6}
                  style={{ cursor: busy ? 'default' : 'grab' }}
                  onPointerDown={(e) => handleAnchorPointerDown(e, anchor.name)}
                />
                <text
                  x={cx + view.markerRadius * 1.2}
                  y={cy - view.markerRadius * 0.6}
                  fontSize={view.markerRadius * 1.45}
                  fill={active ? '#7dd3fc' : '#fcd34d'}
                  style={{ userSelect: 'none' }}
                >
                  {anchor.name}
                </text>
              </g>
            );
          })}
        </svg>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        <select
          value={newAnchorName}
          onChange={(e) => setNewAnchorName(e.target.value)}
          className="rounded-md border border-neutral-700 bg-neutral-900 px-1.5 py-1 text-[10px] text-neutral-200"
        >
          {anchorOptions.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={handleAddAnchor}
          disabled={busy}
          className="rounded-md bg-neutral-700 px-2 py-1 text-[10px] font-medium hover:bg-neutral-600 disabled:opacity-40"
        >
          Add anchor
        </button>
        <button
          type="button"
          onClick={handleDeleteAnchor}
          disabled={busy || !selectedAnchor}
          className="rounded-md bg-neutral-700 px-2 py-1 text-[10px] font-medium hover:bg-neutral-600 disabled:opacity-40"
        >
          Delete selected
        </button>
        <span className="text-[10px] text-neutral-500">Double-click canvas to place · drag to move</span>
      </div>

      {selectedAnchorData && (
        <div className="rounded-md border border-neutral-700 bg-neutral-900/60 p-1.5 text-[10px] text-neutral-300">
          <span className="text-amber-300">{selectedAnchorData.name}</span> · x {formatNumber(selectedAnchorData.x)} · y{' '}
          {formatNumber(selectedAnchorData.y)}
        </div>
      )}

      {anchors.length === 0 && (
        <p className="text-[10px] text-neutral-500">
          No anchors yet. Base glyphs use top/bottom/horn/stroke; marks use _top/_bottom/_horn/_stroke (and top on stacking marks).
        </p>
      )}

      {isComposed && (
        <div className="space-y-1.5 rounded-md border border-neutral-700 bg-neutral-900/60 p-2">
          <div className="text-[10px] font-medium text-neutral-300">Per-glyph diacritic nudges</div>
          {diacriticComponents.length === 0 ? (
            <p className="text-[10px] text-neutral-500">Only a base component is present.</p>
          ) : (
            diacriticComponents.map((component, index) => {
              const delta = deltas[component.base] ?? { x: 0, y: 0 };
              const key = `${component.base}-${index}`;
              return (
                <div key={key} className="space-y-1 rounded border border-neutral-800 bg-neutral-950/60 p-1.5">
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="truncate text-sky-300">{component.base}</span>
                    <span className="text-neutral-500">
                      offset {formatNumber(component.xOffset ?? 0)}, {formatNumber(component.yOffset ?? 0)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <label className="flex items-center gap-1 text-[10px] text-neutral-400">
                      dx
                      <input
                        type="number"
                        step={1}
                        value={delta.x}
                        disabled={busy}
                        onChange={(e) => {
                          const value = Number(e.target.value);
                          if (Number.isFinite(value)) handleDeltaChange(component.base, { x: value, y: delta.y });
                        }}
                        className="w-14 rounded border border-neutral-700 bg-neutral-900 px-1 py-0.5 text-[10px] text-neutral-100"
                      />
                    </label>
                    <label className="flex items-center gap-1 text-[10px] text-neutral-400">
                      dy
                      <input
                        type="number"
                        step={1}
                        value={delta.y}
                        disabled={busy}
                        onChange={(e) => {
                          const value = Number(e.target.value);
                          if (Number.isFinite(value)) handleDeltaChange(component.base, { x: delta.x, y: value });
                        }}
                        className="w-14 rounded border border-neutral-700 bg-neutral-900 px-1 py-0.5 text-[10px] text-neutral-100"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleDeltaChange(component.base, { x: delta.x - 1, y: delta.y })}
                      className="rounded bg-neutral-700 px-1.5 py-0.5 text-[10px] hover:bg-neutral-600 disabled:opacity-40"
                    >
                      ←
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleDeltaChange(component.base, { x: delta.x + 1, y: delta.y })}
                      className="rounded bg-neutral-700 px-1.5 py-0.5 text-[10px] hover:bg-neutral-600 disabled:opacity-40"
                    >
                      →
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleDeltaChange(component.base, { x: delta.x, y: delta.y - 1 })}
                      className="rounded bg-neutral-700 px-1.5 py-0.5 text-[10px] hover:bg-neutral-600 disabled:opacity-40"
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleDeltaChange(component.base, { x: delta.x, y: delta.y + 1 })}
                      className="rounded bg-neutral-700 px-1.5 py-0.5 text-[10px] hover:bg-neutral-600 disabled:opacity-40"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      disabled={busy || (delta.x === 0 && delta.y === 0)}
                      onClick={() => handleDeltaChange(component.base, { x: 0, y: 0 })}
                      className="rounded bg-neutral-700 px-1.5 py-0.5 text-[10px] hover:bg-neutral-600 disabled:opacity-40"
                    >
                      Reset
                    </button>
                  </div>
                </div>
              );
            })
          )}
          <p className="text-[9px] text-neutral-500">
            Deltas are stored per glyph in &lt;lib&gt; com.scctlm.componentDeltas and preserved on regeneration.
          </p>
        </div>
      )}
    </section>
  );
}
