import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import {
  layoutText,
  lookupKerning,
  type GroupsMap,
  type KerningMap,
  type KerningSource,
  type LayoutLine,
  type PairHitBox,
} from '../core/glyph-layout';
import type { MetricField } from '../core/kerning-store';
import { defaultLocation, type DesignAxis, type DesignInstance } from '../core/designspace-store';
import type { UfoGlyph } from '../core/types';
import { VariableInterpolator, type VarMaster } from '../core/var-interpolator';
import { contoursToPathData } from './path-data';
import { resolveGlyphContours } from '../core/glyph-layout';
import { VariablePreviewBar } from './VariablePreviewBar';

export interface SelectedPair {
  left: string;
  right: string;
}

export interface ProofingVariableConfig {
  axes: DesignAxis[];
  masters: VarMaster[];
  instances: DesignInstance[];
}

export interface ProofingCanvasProps {
  glyphs: Record<string, UfoGlyph>;
  kerning: KerningMap;
  groups: GroupsMap;
  variable?: ProofingVariableConfig;
  text: string;
  unitsPerEm: number;
  ascender?: number;
  descender?: number;
  fontSize: number;
  lineHeight: number;
  tracking: number;
  theme: 'dark' | 'light';
  mode: 'paragraph' | 'waterfall';
  selectedPair: SelectedPair | null;
  selectedGlyph: string | null;
  onSelectPair(left: string, right: string): void;
  onSelectGlyph(glyphName: string): void;
  onSetPairKern(left: string, right: string, value: number): void;
  onSetMetric(glyphName: string, field: MetricField, value: number): void;
  onBeginEdit(): void;
  onEndEdit(): void;
  onUndo(): void;
  onRedo(): void;
}

interface RenderLine {
  line: LayoutLine;
  scale: number;
  originX: number;
  baselineY: number;
}

interface CachedPath {
  signature: string;
  path: Path2D;
}

type DragState =
  | {
      kind: 'kern';
      left: string;
      right: string;
      startX: number;
      startValue: number;
      scale: number;
      pointerId: number;
    }
  | {
      kind: 'metric';
      glyphName: string;
      field: MetricField;
      startX: number;
      startValue: number;
      scale: number;
      pointerId: number;
    };

type HitResult =
  | { kind: 'pair'; hit: PairHitBox; scale: number }
  | { kind: 'metric'; glyphName: string; field: 'lsb' | 'rsb'; value: number; scale: number }
  | { kind: 'glyph'; glyphName: string; scale: number };

const PADDING = 20;
const WATERFALL_LEVELS = [1, 0.72, 0.52, 0.38];
const SOURCE_COLOR: Record<KerningSource, string> = {
  exact: '#f59e0b',
  'glyph-group': '#38bdf8',
  'group-glyph': '#a78bfa',
  'group-group': '#34d399',
  none: '#71717a',
};
const SOURCE_LABEL: Record<KerningSource, string> = {
  exact: 'exact',
  'glyph-group': 'glyph›group',
  'group-glyph': 'group›glyph',
  'group-group': 'group›group',
  none: '',
};

// Stable object identities let the Path2D cache invalidate only when a glyph or
// one of its referenced components is replaced.
const glyphIds = new WeakMap<UfoGlyph, number>();
let nextGlyphId = 1;
function glyphId(glyph: UfoGlyph): number {
  let id = glyphIds.get(glyph);
  if (id === undefined) {
    id = nextGlyphId++;
    glyphIds.set(glyph, id);
  }
  return id;
}

function dependencySignature(
  name: string,
  glyphs: Record<string, UfoGlyph>,
  memo: Map<string, string>,
  active: Set<string>,
): string {
  const cached = memo.get(name);
  if (cached !== undefined) return cached;
  const glyph = glyphs[name];
  if (!glyph) return 'missing';
  if (active.has(name)) return `cycle:${name}`;
  active.add(name);
  const parts = [String(glyphId(glyph)), String(glyph.advanceWidth)];
  for (const component of glyph.components ?? []) {
    parts.push(`${component.base}@${component.xOffset ?? 0},${component.yOffset ?? 0}`);
    parts.push(dependencySignature(component.base, glyphs, memo, active));
  }
  active.delete(name);
  const signature = parts.join('|');
  memo.set(name, signature);
  return signature;
}

function rounded(value: number): string {
  const r = Math.round(value * 10) / 10;
  return Object.is(r, -0) ? '0' : String(r);
}

function drawBadge(ctx: CanvasRenderingContext2D, x: number, y: number, text: string, color: string, strong: boolean): void {
  ctx.save();
  ctx.font = strong ? '600 11px ui-monospace, SFMono-Regular, Menlo, monospace' : '10px ui-monospace, SFMono-Regular, Menlo, monospace';
  const width = Math.ceil(ctx.measureText(text).width) + 10;
  const height = 17;
  const bx = Math.max(2, x - width / 2);
  const by = Math.max(2, y);
  ctx.fillStyle = color;
  ctx.globalAlpha = strong ? 0.95 : 0.8;
  ctx.beginPath();
  const radius = 4;
  ctx.moveTo(bx + radius, by);
  ctx.lineTo(bx + width - radius, by);
  ctx.quadraticCurveTo(bx + width, by, bx + width, by + radius);
  ctx.lineTo(bx + width, by + height - radius);
  ctx.quadraticCurveTo(bx + width, by + height, bx + width - radius, by + height);
  ctx.lineTo(bx + radius, by + height);
  ctx.quadraticCurveTo(bx, by + height, bx, by + height - radius);
  ctx.lineTo(bx, by + radius);
  ctx.quadraticCurveTo(bx, by, bx + radius, by);
  ctx.closePath();
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#0a0a0a';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(text, bx + width / 2, by + height / 2 + 0.5);
  ctx.restore();
}

export function ProofingCanvas({
  glyphs,
  kerning,
  groups,
  variable,
  text,
  unitsPerEm,
  ascender,
  descender,
  fontSize,
  lineHeight,
  tracking,
  theme,
  mode,
  selectedPair,
  selectedGlyph,
  onSelectPair,
  onSelectGlyph,
  onSetPairKern,
  onSetMetric,
  onBeginEdit,
  onEndEdit,
  onUndo,
  onRedo,
}: ProofingCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pathCacheRef = useRef<Map<string, CachedPath>>(new Map());
  const dragRef = useRef<DragState | null>(null);
  const renderLinesRef = useRef<RenderLine[]>([]);
  const [width, setWidth] = useState(720);
  const [cursor, setCursor] = useState('default');
  const [previewLocation, setPreviewLocation] = useState<Record<string, number>>(() =>
    defaultLocation(variable?.axes ?? []),
  );
  const [animating, setAnimating] = useState(false);

  // Keep the preview location aligned with the declared axes.
  useEffect(() => {
    if (!variable) return;
    setPreviewLocation((prev) => {
      const next: Record<string, number> = {};
      let changed = Object.keys(prev).length !== variable.axes.length;
      for (const axis of variable.axes) {
        const value = prev[axis.tag];
        const resolved = typeof value === 'number' && Number.isFinite(value) ? value : axis.default;
        if (resolved !== value) changed = true;
        next[axis.tag] = resolved;
      }
      return changed ? next : prev;
    });
  }, [variable]);

  const interpolator = useMemo(() => {
    if (!variable || variable.masters.length < 2 || variable.axes.length === 0) return null;
    return new VariableInterpolator(variable.axes, variable.masters);
  }, [variable]);

  useEffect(() => {
    if (!animating || !variable || variable.axes.length === 0) return;
    const axis = variable.axes[0];
    let frame = 0;
    let startedAt: number | null = null;
    const durationMs = 1600;
    const tick = (now: number) => {
      if (startedAt === null) startedAt = now;
      const cycle = ((now - startedAt) / durationMs) % 2;
      const phase = cycle <= 1 ? cycle : 2 - cycle;
      const value = axis.min + (axis.max - axis.min) * phase;
      setPreviewLocation((prev) => ({ ...prev, [axis.tag]: Math.round(value * 100) / 100 }));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [animating, variable]);

  const displayed = useMemo(() => {
    if (!interpolator) {
      return { glyphs, kerning, groups };
    }
    return {
      glyphs: interpolator.interpolateGlyphs(previewLocation),
      kerning: interpolator.interpolateKerning(previewLocation),
      groups: interpolator.interpolateGroups(previewLocation),
    };
  }, [interpolator, previewLocation, glyphs, kerning, groups]);
  const activeGlyphs = displayed.glyphs;
  const activeKerning = displayed.kerning;
  const activeGroups = displayed.groups;

  const resolvedAscender = ascender ?? unitsPerEm * 0.8;
  const resolvedDescender = descender ?? -unitsPerEm * 0.2;

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const next = Math.max(240, Math.floor(el.clientWidth));
      setWidth((prev) => (prev === next ? prev : next));
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const { renderLines, canvasHeight } = useMemo(() => {
    const lines: RenderLine[] = [];
    const originX = PADDING;
    let cursorY = PADDING;
    const normalizedText = (text ?? '').normalize('NFC');

    if (mode === 'waterfall') {
      for (const factor of WATERFALL_LEVELS) {
        const levelSize = Math.max(6, fontSize * factor);
        const scale = levelSize / unitsPerEm;
        const layout = layoutText(normalizedText, activeGlyphs, activeKerning, activeGroups, {
          unitsPerEm,
          fontSize: levelSize,
          tracking,
          lineHeight,
          ascender: resolvedAscender,
          descender: resolvedDescender,
        });
        for (const line of layout.lines) {
          const baselineY = cursorY + resolvedAscender * scale;
          lines.push({ line, scale, originX, baselineY });
          cursorY += levelSize * lineHeight;
        }
        cursorY += Math.max(4, levelSize * 0.12);
      }
    } else {
      const scale = fontSize / unitsPerEm;
      const wrapWidth = Math.max(40, (width - PADDING * 2) / scale);
      const layout = layoutText(normalizedText, activeGlyphs, activeKerning, activeGroups, {
        unitsPerEm,
        fontSize,
        tracking,
        lineHeight,
        ascender: resolvedAscender,
        descender: resolvedDescender,
        wrapWidth,
      });
      for (const line of layout.lines) {
        const baselineY = cursorY + resolvedAscender * scale;
        lines.push({ line, scale, originX, baselineY });
        cursorY += fontSize * lineHeight;
      }
    }

    const last = lines[lines.length - 1];
    const contentBottom = last ? last.baselineY - resolvedDescender * last.scale : cursorY;
    const height = Math.max(220, Math.ceil(contentBottom + PADDING));
    return { renderLines: lines, canvasHeight: height };
  }, [text, mode, fontSize, lineHeight, tracking, unitsPerEm, resolvedAscender, resolvedDescender, activeGlyphs, activeKerning, activeGroups, width]);

  renderLinesRef.current = renderLines;

  const getPath = useCallback(
    (glyphName: string, memo: Map<string, string>): Path2D | null => {
      const glyph = activeGlyphs[glyphName];
      if (!glyph) return null;
      const signature = dependencySignature(glyphName, activeGlyphs, memo, new Set());
      const cache = pathCacheRef.current;
      const cached = cache.get(glyphName);
      if (cached && cached.signature === signature) return cached.path;
      const resolved = resolveGlyphContours(glyph, activeGlyphs);
      const d = contoursToPathData(resolved.contours);
      const path = new Path2D(d);
      cache.set(glyphName, { signature, path });
      return path;
    },
    [activeGlyphs],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const cssWidth = width;
    const cssHeight = canvasHeight;
    canvas.width = Math.max(1, Math.round(cssWidth * dpr));
    canvas.height = Math.max(1, Math.round(cssHeight * dpr));
    canvas.style.height = `${cssHeight}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const dark = theme === 'dark';
    const background = dark ? '#171717' : '#fafafa';
    const textColor = dark ? '#f5f5f5' : '#171717';
    const guideColor = dark ? '#3f3f46' : '#d4d4d8';
    const mutedColor = dark ? '#a1a1aa' : '#52525b';

    ctx.fillStyle = background;
    ctx.fillRect(0, 0, cssWidth, cssHeight);

    const signatureMemo = new Map<string, string>();

    for (const renderLine of renderLines) {
      const { line, scale, originX, baselineY } = renderLine;
      const lineTop = baselineY - resolvedAscender * scale;
      const lineBottom = baselineY - resolvedDescender * scale;

      // Baseline guide.
      ctx.strokeStyle = guideColor;
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.45;
      ctx.beginPath();
      ctx.moveTo(originX, baselineY + 0.5);
      ctx.lineTo(originX + line.width * scale, baselineY + 0.5);
      ctx.stroke();
      ctx.globalAlpha = 1;

      // Glyph outlines.
      ctx.fillStyle = textColor;
      for (const run of line.runs) {
        const path = getPath(run.glyphName, signatureMemo);
        if (!path || !run.glyph) continue;
        ctx.save();
        ctx.translate(originX + run.x * scale, baselineY);
        ctx.scale(scale, -scale);
        ctx.fill(path, 'evenodd');
        ctx.restore();
      }

      // Kerning hairlines + badges.
      for (const hit of line.pairHits) {
        const active = hit.source !== 'none' || hit.kern !== 0;
        const isSelected = selectedPair !== null && selectedPair.left === hit.left && selectedPair.right === hit.right;
        if (!active && !isSelected) continue;
        const color = SOURCE_COLOR[hit.source];
        const gapX = Math.round(originX + hit.x * scale) + 0.5;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = isSelected ? 2 : 1;
        ctx.globalAlpha = isSelected ? 1 : 0.7;
        ctx.beginPath();
        ctx.moveTo(gapX, lineTop);
        ctx.lineTo(gapX, lineBottom);
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.restore();
        if (active || isSelected) {
          const sourceTag = SOURCE_LABEL[hit.source];
          const valueText = hit.kern > 0 ? `+${rounded(hit.kern)}` : rounded(hit.kern);
          const label = sourceTag ? `${valueText} ${sourceTag}` : valueText;
          drawBadge(ctx, gapX, lineTop - 18, label, color, isSelected);
        }
      }

      // Selected glyph metrics handles (LSB / RSB).
      if (selectedGlyph) {
        for (const hit of line.glyphHits) {
          if (hit.glyphName !== selectedGlyph) continue;
          const handleY = baselineY - ((resolvedAscender + resolvedDescender) / 2) * scale;
          const leftX = originX + hit.lsbHandleX * scale;
          const rightX = originX + hit.rsbHandleX * scale;
          ctx.save();
          ctx.strokeStyle = '#f97316';
          ctx.fillStyle = '#f97316';
          ctx.lineWidth = 1;
          ctx.globalAlpha = 0.8;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(leftX, lineTop);
          ctx.lineTo(leftX, lineBottom);
          ctx.moveTo(rightX, lineTop);
          ctx.lineTo(rightX, lineBottom);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.globalAlpha = 1;
          for (const [hx, label] of [
            [leftX, 'L'],
            [rightX, 'R'],
          ] as Array<[number, string]>) {
            ctx.beginPath();
            ctx.arc(hx, handleY, 6, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#0a0a0a';
            ctx.font = '700 9px ui-sans-serif, system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, hx, handleY + 0.5);
            ctx.fillStyle = '#f97316';
          }
          ctx.restore();
        }
      }
    }

    if (renderLines.length === 0) {
      ctx.fillStyle = mutedColor;
      ctx.font = '12px ui-sans-serif, system-ui, sans-serif';
      ctx.fillText('Enter a proofing string to preview glyphs.', PADDING, PADDING + 16);
    }
  }, [renderLines, canvasHeight, width, theme, selectedPair, selectedGlyph, resolvedAscender, resolvedDescender, getPath]);

  const findHit = useCallback((x: number, y: number): HitResult | null => {
    const lines = renderLinesRef.current;
    for (const renderLine of lines) {
      const { line, scale, originX, baselineY } = renderLine;
      const lineTop = baselineY - resolvedAscender * scale;
      const lineBottom = baselineY - resolvedDescender * scale;
      if (y < lineTop - 6 || y > lineBottom + 6) continue;

      if (selectedGlyph) {
        const handleY = baselineY - ((resolvedAscender + resolvedDescender) / 2) * scale;
        for (const hit of line.glyphHits) {
          if (hit.glyphName !== selectedGlyph) continue;
          const leftX = originX + hit.lsbHandleX * scale;
          const rightX = originX + hit.rsbHandleX * scale;
          if (Math.abs(x - leftX) <= 9 && Math.abs(y - handleY) <= 9) {
            return { kind: 'metric', glyphName: hit.glyphName, field: 'lsb', value: hit.lsb, scale };
          }
          if (Math.abs(x - rightX) <= 9 && Math.abs(y - handleY) <= 9) {
            return { kind: 'metric', glyphName: hit.glyphName, field: 'rsb', value: hit.rsb, scale };
          }
        }
      }

      for (const hit of line.pairHits) {
        const gapX = originX + hit.x * scale;
        if (Math.abs(x - gapX) <= 7) return { kind: 'pair', hit, scale };
      }

      for (const hit of line.glyphHits) {
        const gx1 = originX + hit.xMin * scale;
        const gx2 = originX + hit.xMax * scale;
        if (x >= gx1 - 2 && x <= gx2 + 2) return { kind: 'glyph', glyphName: hit.glyphName, scale };
      }
    }
    return null;
  }, [selectedGlyph, resolvedAscender, resolvedDescender]);

  const handlePointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    containerRef.current?.focus({ preventScroll: true });
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const hit = findHit(x, y);
    if (!hit) return;

    if (hit.kind === 'pair') {
      onSelectPair(hit.hit.left, hit.hit.right);
      const current = lookupKerning(hit.hit.left, hit.hit.right, activeKerning, activeGroups).value;
      dragRef.current = {
        kind: 'kern',
        left: hit.hit.left,
        right: hit.hit.right,
        startX: event.clientX,
        startValue: current,
        scale: hit.scale,
        pointerId: event.pointerId,
      };
      onBeginEdit();
      canvas.setPointerCapture(event.pointerId);
      event.preventDefault();
      return;
    }

    if (hit.kind === 'metric') {
      dragRef.current = {
        kind: 'metric',
        glyphName: hit.glyphName,
        field: hit.field,
        startX: event.clientX,
        startValue: hit.value,
        scale: hit.scale,
        pointerId: event.pointerId,
      };
      onBeginEdit();
      canvas.setPointerCapture(event.pointerId);
      event.preventDefault();
      return;
    }

    onSelectGlyph(hit.glyphName);
  };

  const handlePointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag) {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const hit = findHit(event.clientX - rect.left, event.clientY - rect.top);
      const nextCursor = hit ? (hit.kind === 'glyph' ? 'pointer' : 'ew-resize') : 'default';
      setCursor((prev) => (prev === nextCursor ? prev : nextCursor));
      return;
    }
    const dxFont = (event.clientX - drag.startX) / drag.scale;
    if (drag.kind === 'kern') {
      onSetPairKern(drag.left, drag.right, Math.round(drag.startValue + dxFont));
    } else {
      onSetMetric(drag.glyphName, drag.field, Math.round(drag.startValue + dxFont));
    }
  };

  const finishDrag = (event: PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    const canvas = canvasRef.current;
    if (canvas && canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    onEndEdit();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const key = event.key;
    const mod = event.ctrlKey || event.metaKey;
    if (mod && key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) onRedo();
      else onUndo();
      return;
    }
    if (mod && key.toLowerCase() === 'y') {
      event.preventDefault();
      onRedo();
      return;
    }
    if (event.altKey && selectedPair && (key === 'ArrowLeft' || key === 'ArrowRight')) {
      event.preventDefault();
      const step = event.shiftKey ? 1 : 10;
      const delta = key === 'ArrowRight' ? step : -step;
      const current = lookupKerning(selectedPair.left, selectedPair.right, activeKerning, activeGroups).value;
      onSetPairKern(selectedPair.left, selectedPair.right, Math.round(current + delta));
    }
  };

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      className="relative w-full rounded-md border border-neutral-700 bg-neutral-900 outline-none focus:border-sky-600"
      aria-label="Proofing canvas"
    >
      {variable && variable.masters.length > 1 && variable.axes.length > 0 && (
        <div className="border-b border-neutral-700 p-2">
          <VariablePreviewBar
            axes={variable.axes}
            location={previewLocation}
            onLocationChange={setPreviewLocation}
            instances={variable.instances}
            animating={animating}
            onToggleAnimate={() => setAnimating((prev) => !prev)}
            activeMasterLabel={interpolator ? undefined : 'single'}
          />
        </div>
      )}
      <canvas
        ref={canvasRef}
        className="block w-full select-none"
        style={{ width: '100%', cursor, touchAction: 'none' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onPointerLeave={() => {
          if (!dragRef.current) setCursor('default');
        }}
      />
      <div className="pointer-events-none absolute bottom-1 right-2 text-[10px] text-neutral-500">
        Click glyphs or gaps · Alt+←/→ ±10 · Shift+Alt+←/→ ±1 · Ctrl+Z/Y
      </div>
    </div>
  );
}
